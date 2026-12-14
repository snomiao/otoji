function installReading({local,on,hot,id,now,keyFor,seal,openBox,session,owner}) {
  // This transport exists only inside one userscript manager storage partition.
  // Neither selectors nor page text belong in plaintext manager storage.
  const config = 'tab-dictation.reading.v1'
  const out = config + '.event'
  const emit = (name, payload) => document.dispatchEvent(new CustomEvent('tab-dictation:' + name,
    {detail:JSON.stringify(payload)}))
  const origin = location.origin
  const privateArea = 'input,textarea,select,option,form,button,[contenteditable],[role="textbox"],[role="combobox"],[role="searchbox"],[data-private],[data-no-dictation],[data-no-reading],[hidden],[inert],[aria-hidden="true" i],script,style,noscript,template,iframe,object,canvas,audio,video,.xterm'
  const sensitive = /password|passcode|passphrase|one.time|(?:^|[-_\s])(?:otp|cvv|cvc|pin|2fa|mfa)(?:$|[-_\s])|verification.code|secret|api.key|access.token|credit.card|billing|payment|密码|密碼|验证码|驗證碼|信用卡|银行卡|暗証|パスワード/i
  const allowed = value => {
    try {
      const url = new URL(value)
      return value === url.origin && (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))
    } catch { return false }
  }
  if (window.top !== window || !globalThis.crypto?.subtle || !allowed(origin)) return () => {}
  let token = '', generation = 0, enabled = false, paused = false, manual
  let rules = [], watches = [], observer, timer, expiry, picker, mine, stopped = false
  let sending = Promise.resolve(), receiving = Promise.resolve(), configRound = 0
  const seen = new Set()
  function current() {
    if (stopped || hot?.signal.aborted || !session() || (local && owner() !== session())) return ''
    const live = GM_getValue('tab-dictation.live.v1', null)
    return live?.key === session() && Math.abs(now() - live.at) < 15000 ? session() : ''
  }
  function clearOwned(name, iv) {
    if (iv && GM_getValue(name, null)?.iv === iv) GM_deleteValue(name)
  }
  function publish(name, payload) {
    const epoch = generation, key = token, at = now()
    sending = sending.then(async () => {
      if (!key || epoch !== generation || key !== current()) return
      const box = await seal(await keyFor(key), name, {...payload, at})
      if (epoch !== generation || key !== current()) return
      if (name === config) mine = box.iv
      GM_setValue(name, box)
      if (name === out) setTimeout(() => clearOwned(out, box.iv), 8000)
    }).catch(() => {})
  }
  function validRule(r) {
    return r?.enabled === true && typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 80 &&
      allowed(r.origin) && typeof r.selector === 'string' && r.selector.trim() && r.selector.length <= 256 &&
      !/:has\s*\(|:visited|::|[{},]/i.test(r.selector)
  }
  function receive(box) {
    const key = token, round = ++configRound
    if (!key) return
    if (!local && !box) { configure({}); return }
    if (!box || typeof box.data !== 'string' || box.data.length > 65536) return
    receiving = receiving.then(async () => {
      const msg = await openBox(await keyFor(key), local ? out : config, box)
      if (token !== key || current() !== key) return
      if (!local) {
        if (round === configRound) configure(msg)
        return
      }
      if (!enabled || Math.abs(now() - msg.at) > 8000 || !allowed(msg.origin) || seen.has(box.iv)) return
      seen.add(box.iv)
      if (seen.size > 128) seen.delete(seen.values().next().value)
      clearOwned(out, box.iv)
      if (msg.picked && typeof msg.selector === 'string' && msg.selector.length <= 256)
        return emit('reading-picked', {origin:msg.origin, selector:msg.selector})
      if (typeof msg.id !== 'string' || typeof msg.text !== 'string' || !msg.text || msg.text.length > 1200) return
      if (msg.id.startsWith('manual-') || rules.some(r => r.origin === msg.origin && r.id === msg.id))
        emit('read', {text:msg.text, origin:msg.origin, id:msg.id})
    }).catch(() => {})
  }

  function safe(el) {
    if (!el?.isConnected || el.closest(privateArea) || el.isContentEditable) return false
    for (let n = el; n; n = n.parentElement) {
      if (sensitive.test([n.id, n.getAttribute('class'), n.getAttribute('aria-label'),
        n.getAttribute('autocomplete'), n.getAttribute('name')].join(' '))) return false
      const style = getComputedStyle(n)
      if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0' ||
          (style.webkitTextSecurity && style.webkitTextSecurity !== 'none')) return false
    }
    return true
  }
  // Inspect text nodes, never innerHTML or form values. Skip protected subtrees
  // entirely and cap traversal even when a site streams an unbounded feed.
  function snapshot(el, range) {
    if (!safe(el)) return ''
    const stack = [el], parts = []
    let visited = 0, count = 0
    while (stack.length && visited++ < 900 && count < 12000) {
      const n = stack.pop()
      if (range && !range.intersectsNode(n)) continue
      if (n.nodeType === 3) {
        const start = n === range?.startContainer ? range.startOffset : 0
        const end = n === range?.endContainer ? range.endOffset : n.length
        const part = n.data.slice(start, Math.min(end, start + 12000 - count)).trim()
        if (part) { parts.push(part); count += part.length }
      } else if (n.nodeType === 1 && safe(n)) {
        const max = Math.min(n.childNodes.length, 900 - stack.length)
        for (let i = max - 1; i >= 0; i--) stack.push(n.childNodes[i])
      }
    }
    return parts.join(' ').replace(/\s+/g,' ').trim()
  }
  function say(rule, text) {
    text = text.trim().slice(-1200)
    if (text && !paused && enabled && !sensitive.test(text) && !/\b(?:\d[ -]?){13,19}\b/.test(text))
      publish(out, {id:rule.id, text, origin})
  }
  // A voice command must not turn a broad document selection into a page
  // monitor. Recheck the bound on replacements as well as the first snapshot.
  function smallRegion(el) {
    if (!safe(el) || el.matches('html,body,main,[role="main"]')) return false
    const nodes = [el]
    let size = 0
    for (const node of nodes) {
      if (node.nodeType === 3) size += node.length
      if (size > 2400) return false
      if (node.nodeType !== 1) continue
      if (!safe(node) || nodes.length + node.childNodes.length > 120) return false
      nodes.push(...node.childNodes)
    }
    return true
  }
  function scan() {
    timer = null
    if (!enabled || paused || !token || token !== current()) return
    for (const w of watches) {
      let el
      try { el = document.querySelector(w.selector) } catch { continue }
      if (!el || (w.voice && !smallRegion(el))) continue
      const text = snapshot(el)
      if (!text || text === w.last) continue
      const old = w.last
      w.last = text
      if (!old) { if (w.initial) say(w, text); continue }
      // For growing lines read only the suffix. For replacement lines omit
      // the unchanged prefix and suffix, including on a DOM remount.
      let a = 0, b = 0
      while (a < old.length && a < text.length && old[a] === text[a]) a++
      while (b < old.length - a && b < text.length - a && old.at(-1-b) === text.at(-1-b)) b++
      say(w, text.slice(a, text.length - b))
    }
  }
  function disconnect() {
    clearTimeout(timer)
    timer = null
    observer?.disconnect()
    observer = null
    picker?.abort()
    picker = null
  }
  function rebind(seed) {
    disconnect()
    const targets = rules.filter(r => r.origin === origin).slice(0,8)
    if (manual && !targets.some(r => r.selector === manual.selector)) targets.push(manual)
    watches = targets.map(r => ({...r, last:r.selector === seed?.selector
      ? seed.last : watches.find(w => w.selector === r.selector)?.last}))
    if (local || paused || !enabled || !watches.length) return
    observer = new MutationObserver(() => { if (!timer) timer = setTimeout(scan, 450) })
    observer.observe(document, {subtree:true, childList:true, characterData:true,
      attributes:true, attributeFilter:['id','class','hidden','aria-hidden','data-private','data-no-reading','data-no-dictation']})
    scan()
  }
  function configure(msg) {
    enabled = msg?.enabled === true
    rules = enabled && Array.isArray(msg.rules) ? msg.rules.filter(validRule).slice(0,32) : []
    if (!enabled) {
      generation++
      manual = null
      watches = []
    }
    if (!local) rebind()
  }
  function sync() {
    const next = current()
    clearTimeout(expiry)
    if (next) expiry = setTimeout(sync, 15100)
    if (token === next) return
    disconnect()
    generation++
    configRound++
    if (local) clearOwned(config, mine)
    mine = null
    token = next
    rules = []
    watches = []
    seen.clear()
    manual = null
    enabled = paused = false
    if (token) {
      if (local) emit('reading-ready', {})
      else receive(GM_getValue(config, null))
    }
  }
  GM_addValueChangeListener(local ? out : config, (_key,_old,box) => receive(box))
  if (local) {
    on(document,'tab-dictation:reading-config', event => {
      if (!token || current() !== token) return
      try {
        configure(JSON.parse(event.detail))
        publish(config, {enabled, rules:rules.map(({id,origin,selector,initial}) =>
          ({id,origin,selector,initial:initial === true,enabled:true}))})
      } catch { /* invalid local UI message */ }
    })
  } else {
    function ready() {
      if (token && token === current() && enabled) return true
      alert('请先在常驻麦克风页开启听写和网页朗读。')
      return false
    }
    function bindRegion(target, selection = '') {
      if (!safe(target) || !enabled || !token || token !== current()) return false
      const path = []
      for (let el = target; el; el = el.parentElement) {
        if (/^[a-zA-Z][\w-]{0,60}$/.test(el.id) && document.querySelector('#' + el.id) === el) {
          path.unshift('#' + el.id)
          break
        }
        let index = 1
        for (let p = el.previousElementSibling; p; p = p.previousElementSibling)
          if (p.localName === el.localName) index++
        path.unshift(el.localName + ':nth-of-type(' + index + ')')
      }
      const selector = path.join(' > ')
      if (selector.length > 256 || document.querySelector(selector) !== target) return false
      paused = false
      manual = {id:'manual-' + id(), selector, initial:true, origin, voice:!!selection}
      publish(out, {picked:true, origin, selector})
      // Read only selected words now, then announce deltas of this small region.
      if (selection) say(manual, selection)
      rebind(selection ? {selector,last:snapshot(target)} : null)
      return true
    }
    sync.bindSelection = () => {
      if (!enabled || !token || current() !== token || document.hidden || !document.hasFocus()) return false
      if (document.activeElement?.closest(privateArea)) return false
      const sel = document.getSelection()
      if (sel?.rangeCount !== 1 || sel.isCollapsed) return false
      const range = sel.getRangeAt(0), root = range.commonAncestorContainer
      const el = root.nodeType === 1 ? root : root.parentElement
      if (!smallRegion(el)) return false
      const text = snapshot(el,range)
      if (!text || text.length > 1200 || sensitive.test(text) || /\b(?:\d[ -]?){13,19}\b/.test(text)) return false
      return bindRegion(el,text)
    }
    GM_registerMenuCommand('朗读选中文字', () => {
      if (!ready()) return
      const sel = document.getSelection()
      if (!sel?.rangeCount || sel.isCollapsed) return
      const range = sel.getRangeAt(0), root = range.commonAncestorContainer
      const el = root.nodeType === 1 ? root : root.parentElement
      if (!safe(el)) return
      paused = false
      say({id:'manual-' + id()}, snapshot(el, range))
    })
    const available = () => !!token && token === current() && enabled
    sync.monitoring = () => available() && !paused && watches.length > 0
    sync.paused = () => paused
    sync.setPaused = next => {
      if (!available() || typeof next !== 'boolean') return false
      if (paused !== next) {
        paused = next
        generation++
        rebind()
      }
      return true
    }
    sync.pick = () => {
      if (!available()) return false
      picker?.abort()
      picker = new AbortController()
      const options = {capture:true, signal:picker.signal}
      const tip = document.createElement('div')
      tip.textContent = '点击要朗读的区域 · Esc 取消'
      tip.setAttribute('data-no-reading','')
      tip.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:#153731;color:white;border-radius:10px;padding:10px 16px'
      document.documentElement.appendChild(tip)
      picker.signal.addEventListener('abort', () => tip.remove())
      document.addEventListener('keydown', e => { if (e.key === 'Escape') picker?.abort() }, options)
      document.addEventListener('click', e => {
        if (!e.isTrusted) return
        e.preventDefault()
        e.stopImmediatePropagation()
        picker?.abort()
        bindRegion(e.target)
      }, options)
      return true
    }
    GM_registerMenuCommand('选择区域并朗读更新', () => ready() && sync.pick())
    GM_registerMenuCommand('停止本页朗读监控', () => {
      paused = true
      generation++
      disconnect()
      manual = null
      watches = []
    })
  }
  on(window, 'pagehide', () => { stopped = true; sync() })
  on(window, 'pageshow', () => { stopped = false; sync() })
  hot?.dispose(() => { stopped = true; sync() })
  sync()
  return sync
}
