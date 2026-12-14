// The two installations have different manager storage. Coordinate only in
// this document, including at document-start before <html> exists. These
// events carry no code, manager handles, capabilities, URLs or session data.
function dictationEdition(role, start) {
  const probe = 'tab-dictation:dev-probe'
  const changed = 'tab-dictation:edition-change'
  const supported = typeof document !== 'undefined' && document.addEventListener &&
    document.dispatchEvent && typeof Event === 'function'
  if (role === 'dev') {
    let active = false
    if (supported) document.addEventListener(probe, event => {
      if (active) event.preventDefault()
    })
    return next => {
      if (active === next) return
      active = next
      if (supported) document.dispatchEvent(new Event(changed))
    }
  }
  if (!supported) return start()

  let current, asleep = false, pending = false, retry
  function sync() {
    pending = false
    if (asleep) return
    clearTimeout(retry)
    // A notification alone never controls the installer. Probe for a currently
    // mounted Dev client, including when production arrived second.
    if (document.dispatchEvent(new Event(probe, {cancelable:true})) === false) {
      const old = current
      current = null
      old?.dispose()
      // A manager may tear down an isolated world without notifying us.
      retry = setTimeout(sync, 5000)
    } else if (!current) {
      current = start()
    }
  }
  document.addEventListener(changed, () => {
    if (pending || asleep) return
    pending = true
    queueMicrotask(sync)
  })
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pagehide', () => { asleep = true; clearTimeout(retry) })
    window.addEventListener('pageshow', () => { asleep = false; sync() })
  }
  sync()
}

// Run the statically bundled production client. No remote-code evaluation or
// development update channel is needed for this lifecycle.
function mountProduction(run) {
  const add = typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : undefined
  const remove = typeof GM_removeValueChangeListener === 'function' ? GM_removeValueChangeListener : undefined
  const register = typeof GM_registerMenuCommand === 'function' ? GM_registerMenuCommand : undefined
  const request = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined
  if (typeof AbortController === 'undefined' || typeof document === 'undefined' || !document.addEventListener) {
    run(undefined, add, register, setTimeout, clearTimeout, request, remove)
    return {dispose() {}}
  }
  const controller = new AbortController()
  const cleanups = [], listeners = new Set(), menus = new Set(), timers = new Set(), requests = new Set()
  const lifetime = {
    production:true, data:{}, signal:controller.signal,
    dispose(callback) { cleanups.push(callback) }
  }
  const active = callback => (...args) => {
    if (!controller.signal.aborted) return callback?.(...args)
  }
  const listen = add && active((name, callback) => {
    const key = add(name, active(callback))
    listeners.add(key)
    return key
  })
  const unlisten = remove && (key => { listeners.delete(key); remove(key) })
  const menu = register && active((name, callback, ...options) => {
    const key = register(name, active(callback), ...options)
    menus.add(key)
    return key
  })
  const later = active((fn, delay, ...args) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      if (!controller.signal.aborted) fn(...args)
    }, delay)
    timers.add(timer)
    return timer
  })
  const cancel = timer => { timers.delete(timer); clearTimeout(timer) }
  const send = request && active(options => {
    let handle, done = false
    const finish = callback => (...args) => {
      done = true
      requests.delete(handle)
      if (!controller.signal.aborted) callback?.(...args)
    }
    handle = request({...options, onload:finish(options.onload), onerror:finish(options.onerror),
      onabort:finish(options.onabort), ontimeout:finish(options.ontimeout)})
    if (handle?.abort && !done) requests.add(handle)
    return handle
  })
  const safely = fn => { try { fn() } catch { /* continue releasing other resources */ } }
  function dispose() {
    if (controller.signal.aborted) return
    controller.abort()
    for (const fn of cleanups) safely(() => fn(lifetime.data))
    for (const key of listeners) safely(() => remove?.(key))
    for (const key of menus) safely(() => GM_unregisterMenuCommand(key))
    for (const timer of timers) clearTimeout(timer)
    for (const req of requests) safely(() => req.abort())
  }
  try {
    run(lifetime, listen, menu, later, cancel, send, unlisten)
  } catch (error) {
    dispose()
    throw error
  }
  return {dispose}
}
