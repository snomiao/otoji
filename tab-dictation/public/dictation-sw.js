// Only public dashboard files are eligible. Runtime responses (including
// the native dashboard, API calls and manager scripts) never enter storage.
'use strict'
const scope = new URL(self.registration.scope)
const privateSite = scope.pathname === '/otoji/'
const assets = privateSite ? scope.pathname : '/dictation/'
const prefix = 'otoji:dictation:' + scope.pathname + ':'
const cacheName = prefix + 'page:__OTOJI_REVISION__'
const runtimeName = prefix + 'runtime:__OTOJI_RUNTIME_REVISION__'
const files = new Set([
  'install.js','offline-model.js','locations.js','latency.js','polish.js','identity.js','screen.js',
  'reading.js','engine.js','app.js','worker.js','meter.js','speaker-api.js',
  'speaker-worker.js','style.css','reading.css','screen.css','manifest.webmanifest','icon-192.png','icon-512.png'
].map(file => assets+file))
// The build computes one digest covering the four runtime files. They
// survive UI-only releases and never get selected for a different digest.
const runtime = new Set([
  'ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs','qwen-runtime.bin'
].map(file => assets+file))
const pages = new Map()
for (const path of privateSite ? ['/otoji/'] : ['/','/dictation/']) {
  const shell = privateSite ? path+'offline.html' : path
  pages.set(path,shell)
  pages.set(path+'index.html',shell)
}
const address = path => new URL(path,scope).href

const shell = new Set([...pages.values(),...files])
async function complete(name,paths) {
  if (!await caches.has(name)) return false
  const entries = new Set((await (await caches.open(name)).keys()).map(r=>r.url))
  return [...paths].every(path=>entries.has(address(path)))
}

async function installBundle(name,paths) {
  if (name===runtimeName && await complete(name,paths)) return
  const cache = await caches.open(name)
  // addAll commits one transaction. A missing file must not supersede the
  // previous offline build. Never seed a cache with the visitor's cookies.
  await cache.addAll([...paths].map(path=>new Request(address(path),{
    mode:'same-origin', credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer'
  })))
  // Some gateways return their HTML fallback with status 200 for missing assets.
  for (const path of paths) {
    const response = await cache.match(address(path))
    const html = response?.headers.get('content-type')?.toLowerCase().startsWith('text/html')
    const page = !files.has(path) && !runtime.has(path)
    if (!response || response.status!==200 || !!html!==page) {
      await caches.delete(name)
      throw new Error('Incomplete offline dashboard')
    }
  }
}

async function install() {
  await installBundle(runtimeName,runtime)
  await installBundle(cacheName,shell)
  // Installing a new snapshot must never navigate or reload an open mic page.
  await self.skipWaiting()
}
self.addEventListener('install', event=>event.waitUntil(install()))
self.addEventListener('activate', event=>event.waitUntil((async()=>{
  // An already-open page can start its first local worker after going offline
  // without a reload. Fetch handling below stays limited to dashboard URLs.
  await self.clients.claim()
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key!==cacheName && key!==runtimeName) await caches.delete(key)
  }
})()))

// The old and new documents never share a MediaStream. Hold only unsent
// frames in RAM, once, for a bounded reload. No CacheStorage or network.
const handoffs=new Map()
self.addEventListener('message',event=>{
  if(event.data?.type==='otoji:mic-handoff'){
    const port=event.ports[0], {token,frames}=event.data
    if(!port || !event.source?.url || !/^[a-f0-9-]{36}$/.test(token))return
    const page=new URL(event.source.url)
    if(page.origin!==scope.origin || !(privateSite ? /^\/otoji\/(index\.html)?$/ : /^\/(dictation\/)?(index\.html)?$/).test(page.pathname))return
    const key=page.pathname+token
    if(frames===undefined){
      const entry=handoffs.get(key)
      if(!entry)return port.postMessage(null)
      entry.close()
      port.postMessage(entry.frames,entry.frames)
      return
    }
    if(handoffs.size>=3 || handoffs.has(key) || !Array.isArray(frames) || !frames.length ||
      frames.length>15000 || frames.some(f=>!(f instanceof ArrayBuffer) || f.byteLength!==648))return port.postMessage(false)
    event.waitUntil(new Promise(resolve=>{
      const close=()=>{clearTimeout(timer);handoffs.delete(key);resolve()}
      const timer=setTimeout(close,30000)
      handoffs.set(key,{frames,close})
      port.postMessage(true)
    }))
    return
  }
  if (event.data!=='otoji:offline-ready' || !event.ports[0]) return
  event.waitUntil((async()=>{
    const ready = await complete(cacheName,shell) && await complete(runtimeName,runtime)
    event.ports[0].postMessage(ready)
  })())
})

function fallback(request) {
  if (request.method!=='GET') return
  const url = new URL(request.url)
  const detector=url.pathname===assets+'worker.js' && ['?mode=vad','?mode=vad-webrtc','?mode=smart-turn','?mode=private'].includes(url.search)
  if (url.origin!==scope.origin || (url.search && !detector) || url.hash) return
  for (const key of request.headers.keys()) {
    if (key.startsWith('x-td-') || key==='authorization' || key==='range') return
  }
  if (request.mode==='navigate') return pages.get(url.pathname)
  if (files.has(url.pathname) || runtime.has(url.pathname)) return url.pathname
}

async function serve(request,path) {
  if (runtime.has(path)) {
    try {
      const binary=await caches.match(address(path),{cacheName:runtimeName})
      if (binary) return binary
    } catch { /* Continue online when local storage is unavailable. */ }
    return fetch(request)
  }
  // Online always wins, even just after installing a new release. A 401,
  // 403 or deleted resource is authoritative; only outages use the snapshot.
  let response
  try {
    response = await fetch(request,{cache:'no-store'})
    if (response.status<500 && response.status!==408) return response
  } catch { /* Offline, including a disconnected private network. */ }
  try {
    const stored = await caches.match(address(path),{cacheName})
    // A cached response carries the original worker URL without its mode.
    // Give the offline worker its requested URL so self.location.search survives.
    if (stored && new URL(request.url).search) return new Response(stored.body,{headers:stored.headers})
    if (stored) return stored
  } catch { /* Storage may have been evicted or disabled. */ }
  return response || Response.error()
}
self.addEventListener('fetch',event=>{
  const path = fallback(event.request)
  if (path) event.respondWith(serve(event.request,path))
})
