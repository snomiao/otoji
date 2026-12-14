// This installer stays in the manager's isolated world. Only the microphone
// page receives Vite events. Other tabs receive an opaque revision, never code.
/*__TD_EDITION__*/
const setDevActive = typeof dictationEdition === 'function' ? dictationEdition('dev') : () => {}
const base = '__TAB_DICTATION_BASE__'
const client = base + '/tab-dictation.user.js'
const state = 'tab-dictation.live.v1'
const changes = 'tab-dictation.hmr.v1'
const isHub = location.origin + location.pathname === base + '/' ||
  (location.pathname === '/otoji/' && [location.origin+'/dictation',location.origin+'/dictation-dev'].includes(base)) /*__browser_home__*/
let requested = false, current, socket, retry
let wanted = GM_getValue(changes, '') || 'initial'
let applied = ''
const data = {}

function mount(run) {
  const controller = new AbortController()
  const listeners = new Set()
  const menus = new Set()
  const timers = new Set()
  const requests = new Set()
  const cleanups = []
  const hot = {
    data, signal:controller.signal,
    dispose(callback) { cleanups.push(callback) },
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
  return {run, dispose}
}

// The hub itself remains useful before the microphone starts. In ordinary
// documents only a mounted client for a fresh Dev recording takes precedence.
let expiry
function refreshEdition() {
  clearTimeout(expiry)
  if (!isHub && current) {
    const live = GM_getValue(state, null)
    const age = Date.now() - live?.at
    if (!live?.key || !(Math.abs(age) < 15000)) {
      current.dispose()
      current = null
      applied = ''
    } else if (typeof dictationEdition === 'function') {
      expiry = setTimeout(refreshEdition, 15001 - age)
    }
  }
  setDevActive(!!current)
}

function load() {
  if (requested || applied === wanted) return
  if (!isHub && (!document.hasFocus() || document.hidden)) return
  const live = GM_getValue(state, null)
  if (!isHub && !(live?.key && Math.abs(Date.now() - live.at) < 15000)) return
  requested = true
  const revision = wanted
  const fail = () => {
    requested = false
    console.warn('Tab Dictation Dev could not activate the latest client. The previous version was retained.')
    if (wanted !== revision) queueMicrotask(load)
  }
  GM_xmlhttpRequest({
    method:'GET', url:client, anonymous:true, nocache:true, timeout:12000,
    onerror:fail, onabort:fail, ontimeout:fail,
    onload(response) {
      if (response?.status !== 200 || typeof response.responseText !== 'string' || (response.finalUrl && response.finalUrl !== client) ||
          !response.responseText.startsWith('// ==UserScript==') ||
          !response.responseText.includes("const HUB = '" + base + "'")) return fail()
      if (revision !== wanted) { requested = false; return load() }
      if (!isHub) {
        const latest = GM_getValue(state, null)
        if (document.hidden || !document.hasFocus() || !latest?.key || !(Math.abs(Date.now() - latest.at) < 15000)) {
          requested = false
          return
        }
      }
      let run
      try {
        run = new Function('GM_getValue', 'GM_setValue', 'GM_addValueChangeListener',
          'GM_removeValueChangeListener', 'GM_deleteValue', 'GM_xmlhttpRequest',
          'GM_registerMenuCommand', 'GM_openInTab', '__tdHot', 'setTimeout', 'clearTimeout',
          response.responseText)
      } catch { return fail() }
      const previous = current
      previous?.dispose()
      const saved = {...data}
      current = null
      try { current = mount(run) }
      catch {
        for (const key of Object.keys(data)) delete data[key]
        Object.assign(data, saved)
        try { if (previous) current = mount(previous.run) } catch { applied = '' }
        refreshEdition()
        return fail()
      }
      applied = revision
      requested = false
      refreshEdition()
    }
  })
}

function revise(revision) {
  if (typeof revision !== 'string' || !/^\d{1,24}$/.test(revision) || revision === wanted) return
  if (/^\d+$/.test(wanted) && BigInt(revision) <= BigInt(wanted)) return
  wanted = revision
  if (!isHub && (document.hidden || !document.hasFocus())) {
    current?.dispose()
    current = null
    applied = ''
    refreshEdition()
  }
  load()
}
GM_addValueChangeListener(changes, (_key, _old, value) => revise(value))
GM_addValueChangeListener(state, () => { refreshEdition(); load() })
window.addEventListener('pageshow', () => { refreshEdition(); load() })
window.addEventListener('focus', load, true)
document.addEventListener('visibilitychange', load, true)
if (!isHub) GM_registerMenuCommand('打开常驻页 · Dev', () => GM_openInTab(base + '/', {active:true}))

if (isHub) {
  document.addEventListener('tab-dictation:update', event => {
    let change
    try { change = JSON.parse(event.detail) } catch { return }
    if (!Array.isArray(change?.files) || !/^\d{1,24}$/.test(change.revision)) return
    const relevant = ['client.user.js','reading-client.js','wake-client.js','edition.js','common-words.bloom','browser/relay.js','loader.js']
    if (change.files.some(name => relevant.includes(name))) {
      GM_setValue(changes, String(change.revision))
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
      if (!payload.initial || (applied && revision !== '0' && revision !== wanted))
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
    data.tabDictationLoaderVersion = '1.4.2'
    if (data.tabDictation === '1') document.dispatchEvent(new Event('tab-dictation:installed'))
    connect()
  }
  if (document.documentElement) mark()
  document.addEventListener('DOMContentLoaded', mark, {once:true})
  window.addEventListener('pageshow', mark)
  window.addEventListener('pagehide', () => { clearTimeout(retry); const previous=socket; socket=null; previous?.close() })
}
load()
