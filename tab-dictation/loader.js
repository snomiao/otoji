// This installer stays in the manager's isolated world. Only the microphone
// page receives Vite events. Other tabs receive an opaque revision, never code.
/*__TD_EDITION__*/
const setDevActive = typeof dictationEdition === 'function' ? dictationEdition('dev') : () => {}
const base = '__TAB_DICTATION_BASE__'
const client = base + '/tab-dictation.user.js'
const state = 'tab-dictation.live.v1'
const quiet = 'tab-dictation.quiet.v1'
const changes = 'tab-dictation.hmr.v1'
const isHub = location.origin + location.pathname === base + '/' ||
  (location.pathname === '/otoji/' && [location.origin+'/dictation',location.origin+'/dictation-dev'].includes(base)) /*__browser_home__*/
let requested, current, socket, retry
const stored = GM_getValue(changes, '')
let wanted = typeof stored==='string' && /^\d{1,24}$/.test(stored) ? stored : 'initial'
let applied = ''
const data = {}

function mount(run) {
  const controller = new AbortController()
  const listeners = new Set()
  const menus = new Set()
  const timers = new Set()
  const requests = new Set()
  const cleanups = [], guards = []
  const hot = {
    data, signal:controller.signal,
    dispose(callback) { cleanups.push(callback) },
    guard(callback) { guards.push(callback) },
  }
  const track = (set, add) => (...args) => {
    const id = add(...args)
    set.add(id)
    return id
  }
  const remove = (set, del) => id => { set.delete(id); del(id) }
  const later = (fn, ms, ...args) => {
    const id = setTimeout(() => {
      timers.delete(id)
      if (!controller.signal.aborted) fn(...args)
    }, ms)
    timers.add(id)
    return id
  }
  const request = options => {
    let handle
    const finish = fn => event => {
      requests.delete(handle)
      if (!controller.signal.aborted) fn?.(event)
    }
    handle = GM_xmlhttpRequest({...options, onload:finish(options.onload), onerror:finish(options.onerror),
      onabort:finish(options.onabort), ontimeout:finish(options.ontimeout)})
    if (handle?.abort) requests.add(handle)
    return handle
  }
  const safely = fn => { try { fn() } catch { /* complete the rest of disposal */ } }
  function dispose() {
    controller.abort()
    for (const fn of cleanups) safely(() => fn(data))
    for (const id of listeners) safely(() => GM_removeValueChangeListener(id))
    for (const id of menus) safely(() => GM_unregisterMenuCommand(id))
    for (const id of timers) clearTimeout(id)
    for (const req of requests) safely(() => req.abort())
  }
  try {
    run(GM_getValue, GM_setValue, track(listeners, GM_addValueChangeListener),
      remove(listeners, GM_removeValueChangeListener), GM_deleteValue, request,
      track(menus, GM_registerMenuCommand), GM_openInTab, hot, later, remove(timers, clearTimeout))
  } catch (error) {
    dispose()
    throw error
  }
  return {run, dispose, canSwap:()=>guards.every(check=>{
    try { return check() === true } catch { return false }
  })}
}

// A successful Dev client also owns idle names and typed sessions. Keep that
// exact instance alive until a complete replacement can safely take over.
let expiry, staged, swapTimer, installing=false
function safeToMount() {
  clearTimeout(expiry)
  if (!isHub && (document.hidden || !document.hasFocus())) return false
  if (!current) return true
  const live = GM_getValue(state,null)
  const now = Date.now(), age = now - live?.at
  if (!live?.key || !(Math.abs(age)<15000)) return true
  const marker = GM_getValue(quiet,null)
  if (marker?.key===live.key && marker.quiet===true && Number.isSafeInteger(marker.at) &&
      marker.at<=now && now-marker.at<5500) return true
  // A killed microphone tab may never write a final state transition.
  expiry = setTimeout(load,15001-age)
  return false
}

function warn() {
  console.warn('Tab Dictation Dev could not activate the latest client. The previous version was retained.')
}

function install() {
  clearTimeout(swapTimer)
  if (!staged || staged.revision!==wanted || !safeToMount()) return
  // Silence alone cannot authorize a swap during editor writes, a pending
  // command or a delivery confirmation. Each guard can veto independently.
  if (current && !current.canSwap()) {
    swapTimer=setTimeout(install,250)
    return
  }
  const {run,revision} = staged
  staged = null
  // A newly mounted hub can synchronously publish live/quiet state.
  // Do not start a second installer from those manager callbacks.
  installing=true
  try { replace(run,revision) }
  finally {
    installing=false
    if (wanted!==revision) queueMicrotask(load)
  }
}
function replace(run,revision) {
  const previous = current
  previous?.dispose()
  const saved = {...data}
  current = null
  try { current = mount(run) }
  catch {
    for (const key of Object.keys(data)) delete data[key]
    Object.assign(data, saved)
    try { if (previous) current = mount(previous.run) } catch { applied = '' }
    setDevActive(!!current)
    return warn()
  }
  applied = revision
  setDevActive(true)
  if (revision!=='initial' && revision===wanted) {
    // Never advertise a pending or failed candidate, or roll back a newer
    // announcement from another hub that this page hasn't heard yet.
    if (isHub) {
      const published=GM_getValue(changes,'')
      if (newer(published)) return revise(published)
      if (published!==revision) GM_setValue(changes,revision)
    }
    document.dispatchEvent(new CustomEvent('tab-dictation:client-updated',{detail:revision}))
  }
}

function load() {
  if (installing || requested || applied===wanted) return
  if (staged) return install()
  if (!safeToMount()) return
  const revision = wanted
  // Identify individual attempts, including retries of the same revision.
  // Managers can still dispatch callbacks after an error or timeout.
  const attempt = requested = {}
  const fail = () => {
    if (requested !== attempt) return
    requested = null
    warn()
    if (wanted !== revision) queueMicrotask(load)
  }
  const receive = response => {
    if (requested !== attempt) return
    if (revision !== wanted) { requested = null; return load() }
    if (response?.status !== 200 || typeof response.responseText !== 'string' ||
        (response.finalUrl && response.finalUrl !== client) ||
        !response.responseText.startsWith('// ==UserScript==') ||
        !response.responseText.includes("const HUB = '" + base + "'")) return fail()
    let run
    try {
      run = new Function('GM_getValue', 'GM_setValue', 'GM_addValueChangeListener',
        'GM_removeValueChangeListener', 'GM_deleteValue', 'GM_xmlhttpRequest',
        'GM_registerMenuCommand', 'GM_openInTab', '__tdHot', 'setTimeout', 'clearTimeout',
        response.responseText)
    } catch { return fail() }
    requested = null
    staged = {revision,run}
    // Speech may have resumed, the owner may have changed, or this page may
    // now be hidden. Hold the latest validated client until the next safe edge.
    install()
  }
  try {
    GM_xmlhttpRequest({
      method:'GET', url:client, anonymous:true, nocache:true, timeout:12000,
      onerror:fail, onabort:fail, ontimeout:fail, onload:receive
    })
  } catch { fail() }
}

function newer(revision) {
  return typeof revision==='string' && /^\d{1,24}$/.test(revision) && revision!==wanted &&
    (!/^\d+$/.test(wanted) || BigInt(revision)>BigInt(wanted))
}
function revise(revision) {
  if (!newer(revision)) return
  wanted = revision
  clearTimeout(swapTimer)
  staged = null
  load()
}
function resume() {
  // A restored page may have missed manager callbacks while frozen.
  const revision = GM_getValue(changes,'')
  if (newer(revision)) revise(revision)
  else load()
}
GM_addValueChangeListener(changes, (_key, _old, value) => revise(value))
GM_addValueChangeListener(state, load)
GM_addValueChangeListener(quiet, load)
window.addEventListener('pageshow', resume)
window.addEventListener('focus', resume, true)
document.addEventListener('visibilitychange', resume, true)
if (!isHub) GM_registerMenuCommand('打开常驻页 · Dev', () => GM_openInTab(base + '/', {active:true}))

if (isHub) {
  document.addEventListener('tab-dictation:update', event => {
    let change
    try { change = JSON.parse(event.detail) } catch { return }
    if (!Array.isArray(change?.files) || !/^\d{1,24}$/.test(change.revision)) return
    const relevant = ['client.user.js','reading-client.js','wake-client.js','badge-panel.js','badge-data.js','edition.js','common-words.bloom','browser/relay.js','loader.js']
    if (newer(String(change.revision)) && change.files.some(name => relevant.includes(name))) {
      revise(String(change.revision))
    }
  })
  function connect() {
    clearTimeout(retry)
    if (document.documentElement.dataset.dev !== 'true' ||
        document.documentElement.dataset.browser === 'true' || socket) return
    const ws = socket = new WebSocket(base.replace(/^http/, 'ws') + '/__hot')
    ws.onmessage = event => {
      let payload
      try { payload = JSON.parse(event.data) } catch { return }
      if (socket !== ws || !payload || typeof payload !== 'object') return
      const {files, revision} = payload
      if (!Array.isArray(files) || !/^\d{1,24}$/.test(revision)) return
      if (!payload.initial || (String(revision)!=='0' && newer(String(revision))))
        document.dispatchEvent(new CustomEvent('tab-dictation:update', {detail:JSON.stringify({files,revision})}))
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      retry = setTimeout(connect, 2500)
    }
  }
  const mark = () => {
    const data = document.documentElement.dataset
    data.tabDictationDev = '1'
    data.tabDictationLoaderVersion = '1.4.3'
    if (data.tabDictation === '1') document.dispatchEvent(new Event('tab-dictation:installed'))
    connect()
  }
  if (document.documentElement) mark()
  document.addEventListener('DOMContentLoaded', mark, {once:true})
  window.addEventListener('pageshow', mark)
  window.addEventListener('pagehide', () => { clearTimeout(retry); const previous=socket; socket=null; previous?.close() })
}
load()
