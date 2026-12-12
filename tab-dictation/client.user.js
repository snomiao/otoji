// ==UserScript==
// @name         随页听写 · Tab Dictation
// @namespace    http://127.0.0.1:17860/
// @version      1.8.0
// @description  由常驻本机麦克风页听写，仅向说话时获得焦点的输入框投递文字。
// @match        https://*/*
// @match        http://*/*
// @run-at       document-start
// @inject-into  content
// @sandbox      DOM
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @connect      127.0.0.1
// ==/UserScript==

(() => {
  'use strict'
  const HUB = 'http://127.0.0.1:17860'
  const STATE = 'tab-dictation.live.v1'
  const STOP = 'tab-dictation.stop.v1'
  const SITES = 'tab-dictation.sites.v1'
  const local = location.origin + location.pathname === HUB + '/'
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b => b.toString(16).padStart(2, '0')).join('')
  const now = () => Date.now()
  let session = ''
  let validUntil = 0
  let active = null
  let fields = new WeakMap()
  let composing = false
  let rendering = false
  let editTimer
  let editing
  let resumeAt = 0
  const hot = typeof __tdHot !== 'undefined' ? __tdHot : null
  let blocked = !!hot?.data.blocked
  function on(node, event, callback, options = {}) {
    if (typeof options === 'boolean') options = {capture:options}
    node.addEventListener(event, callback, hot ? {...options, signal:hot.signal} : options)
  }
  let badge = null
  let restart = 0
  let suspended = false
  let useContext = false
  let scope = 'site'
  let topK = 48
  let echo = ''
  let debug = null

  const decoder = new TextDecoder()
  const bytes = data => Uint8Array.from(atob(data), c => c.charCodeAt(0))
  const pack = data => {
    const buf = new Uint8Array(data)
    let text = ''
    for (let i = 0; i < buf.length; i += 8192)
      text += String.fromCharCode(...buf.subarray(i, i + 8192))
    return btoa(text)
  }
  async function keyFor(value) {
    // Chromium rejects raw AES-192 imports. Derive a domain-separated,
    // non-exportable AES-256 key from the random recording capability.
    const raw = await crypto.subtle.digest('SHA-256', encoder.encode('tab-dictation/aes-v1/' + value))
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt','decrypt'])
  }

  async function seal(key, name, payload) {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const encrypted = await crypto.subtle.encrypt(
      {name:'AES-GCM', iv, additionalData:encoder.encode(name)}, key, encoder.encode(JSON.stringify(payload)))
    return {iv:pack(iv), data:pack(encrypted)}
  }

  async function openBox(key, name, message) {
    const decrypted = await crypto.subtle.decrypt(
      {name:'AES-GCM', iv:bytes(message.iv), additionalData:encoder.encode(name)}, key, bytes(message.data))
    return JSON.parse(decoder.decode(decrypted))
  }

  // The hosted build supplies an encrypted manager transport at this seam.
  const relay = null

  // The shared status contains no transcript, page address or plaintext terms.
  function state(value) {
    const key = /^[a-f0-9]{48}$/.test(value?.key) && Math.abs(now() - value.at) < 15000
      ? value.key : ''
    const stale = validUntil < now()
    validUntil = key ? value.at + 15000 : 0
    const previous = [useContext, scope, topK].join()
    useContext = !!(key && value.context)
    scope = ['viewport', 'page', 'site'].includes(value?.scope) ? value.scope : 'site'
    topK = Math.min(48, Math.max(1, Number.parseInt(value?.topK, 10) || 48))
    const changed = previous !== [useContext, scope, topK].join()
    if (changed && active && !active.mode) {
      active.terms = active.sentTerms = active.frequency = undefined
      active.publicTerms = active.sentPublic = undefined
      monitorWords(active)
    }
    echo = key ? String(value.echo || '') : ''
    if (key === session && !stale) {
      if (key && !active && !document.hidden && document.hasFocus()) reconcile()
      return
    }
    if (relay && session && !key) relay.reset()
    session = key
    release(true)
    fields = new WeakMap()
    if (key) reconcile()
  }
  GM_addValueChangeListener(STATE, (_name, _old, next) => state(next))

  if (local) {
    GM_addValueChangeListener(STOP, (_name, _old, tag) => {
      if (session && session.slice(0, 12) === tag) document.dispatchEvent(new Event('tab-dictation:stop'))
    })
    on(document, 'tab-dictation:state', event => {
      let status
      try { status = JSON.parse(event.detail) } catch { return }
      if (!status || now() - status.at > 5000) return
      const previous = GM_getValue(STATE, null)
      if (!status.key && previous?.key !== status.old) return
      if (status.key !== previous?.key || (previous?.context && previous.scope === 'site' &&
          (!status.context || status.scope !== 'site'))) GM_setValue(SITES, null)
      const next = {key: status.key, at: status.at, echo: status.echo, context: status.context,
        scope:status.scope, topK:status.topK}
      GM_setValue(STATE, next)
      state(next)
    })
    const install = () => {
      document.documentElement.dataset.tabDictationProtocol = '2'
      document.documentElement.dataset.tabDictation = '1'
      document.dispatchEvent(new Event('tab-dictation:installed'))
    }
    if (document.documentElement) install()
    else on(document, 'DOMContentLoaded', install, {once: true})
  }

  function request(path, key, headers, complete, current) {
    if (relay) return relay(path, key, headers, complete, current)
    // Privileged, cookie-free loopback calls work on sites with restrictive CSP.
    // The page cannot obtain the capability or choose a destination.
    let finished = false
    const finish = res => {
      if (finished) return
      finished = true
      let value
      if (res?.status === 200) {
        try { value = JSON.parse(res.responseText) } catch { /* interrupted response */ }
      }
      complete(res?.status || 0, value)
    }
    try {
      GM_xmlhttpRequest({
        method: 'GET', url: HUB + path, anonymous: true, timeout: 2500,
        headers: {'X-TD-Session': key, ...headers},
        onload: finish, ontimeout: () => finish(), onabort: () => finish(), onerror: () => finish()
      })
    } catch { finish() }
  }

  if (window === window.top) {
    GM_registerMenuCommand('打开常驻麦克风页', () => GM_openInTab(HUB + '/', {active: true}))
    GM_registerMenuCommand('暂停或恢复此页听写', () => {
      blocked = !blocked
      if (blocked) release(true)
      reconcile()
    })
    GM_registerMenuCommand('立即关闭常驻麦克风', () => {
      const key = GM_getValue(STATE, null)?.key
      if (!key) return
      if (local) document.dispatchEvent(new Event('tab-dictation:stop'))
      else GM_setValue(STOP, key.slice(0, 12))
      state(null)
      request('/stop', key, {}, status => {
        if (status === 200 && GM_getValue(STATE, null)?.key === key) GM_setValue(STATE, null)
      })
    })
  }

  function deepFocus() {
    let el = document.activeElement
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    if (el?.isContentEditable) {
      while (el.parentElement?.isContentEditable) el = el.parentElement
    }
    return el
  }

  const sensitive = /(?:password|passcode|passphrase|one[-_ ]?time|(?:^|[\W_])(?:otp|pin|cvv|cvc|cc|2fa|mfa)(?:$|[\W_])|security[-_ ]?code|verification[-_ ]?code|card[-_ ]?(?:holder|number|no|exp|code|name)|credit[-_ ]?card|bank[-_ ]?account|iban|routing[-_ ]?number|payment|billing|pin[-_ ]?code|cvv2|cvc2|secret[-_ ]?key|api[-_ ]?key|access[-_ ]?token|current-password|new-password|密码|密碼|口令|验证码|驗證碼|校验码|动态码|信用卡|银行卡|銀行卡|卡号|卡號|支付|付款|暗証|パスワード|認証コード|カード番号)/i

  // Only follow an embedded editor when the embedding frame itself can be
  // checked. A cross-origin frame cannot prove that its parent is visible.
  function frameVisible() {
    for (let view = window; view !== view.top; view = view.parent) {
      const frame = view.frameElement
      if (!frame || frame.closest('[hidden],[inert],[aria-hidden="true"],[data-no-dictation]')) return false
      if (frame.checkVisibility && !frame.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false
      const r = frame.getBoundingClientRect()
      if (r.width < 6 || r.height < 6 || r.top >= view.parent.innerHeight || r.bottom <= 0 ||
          r.left >= view.parent.innerWidth || r.right <= 0) return false
    }
    return true
  }

  function eligible(el) {
    if ((relay && !crypto.subtle) || !el?.isConnected || !document.hasFocus() || document.visibilityState !== 'visible'
      || suspended || blocked || composing || !session || validUntil < now()
      || (el === editing && now() < resumeAt)) return false
    if (el.tagName === 'INPUT') {
      if (!['text', 'search', 'url', 'email', 'tel'].includes(el.type)) return false
    } else if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false
    if (el.readOnly || el.closest('[data-no-dictation]') || el.matches(':disabled') || el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"]')) return false
    if (el.form?.querySelector('input[type="password"], [autocomplete^="cc-"], [autocomplete="one-time-code"]')) return false
    if (!frameVisible()) return false
    const labels = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
    if (labels.some(id => sensitive.test(el.getRootNode().getElementById(id)?.textContent || ''))) return false
    const tags = ['id','name','autocomplete','aria-label','placeholder','title','data-testid']
      .map(key => el.getAttribute(key) || '').join(' ')
    if (sensitive.test(tags) || Array.from(el.labels || []).some(label => sensitive.test(label.textContent))) return false
    if (el.checkVisibility && !el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true})) return false
    const style = getComputedStyle(el)
    if (style.visibility !== 'visible' || style.opacity === '0' ||
        (style.webkitTextSecurity && style.webkitTextSecurity !== 'none')) return false
    const r = el.getBoundingClientRect()
    if (r.width < 6 || !inView(r)) return false
    const x = (Math.max(r.left, 0) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(r.top, 0) + Math.min(innerHeight, r.bottom)) / 2
    const root = el.getRootNode()
    const hit = root.elementFromPoint?.(x, y)
    return !!hit && el.contains(hit)
  }

  const value = el => el.isContentEditable ? el.textContent : el.value
  function selection(el) {
    if (!el.isContentEditable) {
      return [el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length]
    }
    const sel = el.getRootNode().getSelection?.() || window.getSelection()
    if (!sel?.rangeCount) return null
    const range = sel.getRangeAt(0)
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(range.startContainer, range.startOffset)
    const start = before.toString().length
    return [start, start + range.toString().length]
  }

  function newGroup(el) {
    if (!eligible(el) || el !== deepFocus()) return null
    const text = value(el)
    const points = selection(el)
    if (!points) return null
    const [a, b] = points
    let originalRange
    if (el.isContentEditable) {
      const sel = el.getRootNode().getSelection?.() || window.getSelection()
      originalRange = sel.getRangeAt(0).cloneRange()
    }
    return {el, expected: text, points, prefix: text.slice(0, a), suffix: text.slice(b),
      originalRange, slices: [], dead: false}
  }

  // Derived membership data: wordfreq 3.1.1 by Robyn Speer and contributors,
  // including OpenSubtitles, converted to a Bloom filter under CC BY-SA 4.0.
  // https://github.com/rspeer/wordfreq#license • https://creativecommons.org/licenses/by-sa/4.0/
  let known
  const encoder = new TextEncoder()
  function commonWord(word) {
    known ??= Uint8Array.from(atob('__COMMON_WORDS_BLOOM__'), c => c.charCodeAt(0))
    let first = 2166136261, step = 0x9e3779b9
    for (const byte of encoder.encode(word.normalize('NFKC').toLowerCase())) {
      first = Math.imul(first ^ byte, 16777619)
      step = Math.imul(step ^ byte, 2246822519)
    }
    step |= 1
    for (let i = 0; i < 9; i++) {
      const index = (first + i * step) & ((known.length * 8) - 1)
      if (!(known[index >> 3] & (1 << (index & 7)))) return false
    }
    return true
  }

  // Extraction starts only during an enabled session and follows the dashboard switch.
  // Never read field values. Scope controls whether to include offscreen text.
  let segmenter
  function candidates(raw) {
    if (typeof Intl.Segmenter !== 'function')
      return Array.from(raw.matchAll(/\p{L}[\p{L}\p{M}._+-]{1,23}/gu),
        m => ({segment:m[0], index:m.index}))
    segmenter ??= new Intl.Segmenter(undefined, {granularity:'word'})
    const items = Array.from(segmenter.segment(raw)).filter(part => part.isWordLike)
    // ICU often splits an unfamiliar Chinese name into individual characters.
    // Rejoin short, standalone runs, but never combine ordinary multiword phrases.
    for (const match of raw.matchAll(/(?<!\p{L})\p{Script=Han}{2,4}(?!\p{L})/gu)) {
      const start = match.index
      const end = start + match[0].length
      const first = items.findIndex(t => t.index === start)
      if (first < 0) continue
      let last = first + 1
      while (last < items.length && items[last].index < end) last++
      const parts = items.slice(first, last)
      if (parts.length < 2) continue
      const whole = match[0]
      if (whole.length === 4 && commonWord(whole.slice(0, 2)) && commonWord(whole.slice(2))) continue
      if (parts.every(t => t.segment.length === 1) ||
          (whole.length === 3 && parts[0].segment.length === 1)) {
        items.splice(first, parts.length, {segment:whole, index:start})
      }
    }
    return items
  }

  const inView = r => r.width >= 2 && r.height >= 6 && r.top < innerHeight &&
    r.bottom > 0 && r.left < innerWidth && r.right > 0

  const ariaAttrs = ['aria-label','aria-labelledby','aria-description','aria-describedby','aria-roledescription']
  const scopeName = () => ({viewport:'可见区域', page:'整个页面', site:'同源网站'})[scope]

  function pageWords(viewport = scope === 'viewport', cloud = false) {
    if (!useContext || !document.body || local || !document.hasFocus() || document.hidden) return []
    const words = new Map()
    const hidden = '[hidden],[inert],[aria-hidden=true],script,style,noscript,code,pre,[data-no-dictation]'
    const skip = 'input,textarea,select,form,[contenteditable],' + hidden
    const range = document.createRange()
    function visible(el, r) {
      if (!inView(r)) return false
      const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
      const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2
      return el.contains(document.elementFromPoint(x, y))
    }
    function inspect(raw, node) {
      if (!raw?.trim() || raw.length > 1600 || sensitive.test(raw) || /@|https?:\/\/|\d{4}/.test(raw)) return
      for (const {segment:word, index} of candidates(raw)) {
        if (!/^\p{L}[\p{L}\p{M}._+-]{1,23}$/u.test(word) || sensitive.test(word) || commonWord(word)) continue
        if (/^[a-z]{2,3}$/i.test(word) || /^[a-z]{17,}$/i.test(word)) continue
        if (node && viewport) {
          range.setStart(node, index)
          range.setEnd(node, index + word.length)
          if (!visible(node.parentElement, range.getBoundingClientRect())) continue
        }
        const key = word.toLowerCase()
        const item = words.get(key)
        if (item) item[1]++
        else if (words.size < 1200) words.set(key, [word, 1])
      }
    }

    // Accessible names may be the only text on an icon. Read static labels
    // only. Never use aria-valuetext, values, descriptions of sensitive inputs,
    // or the contents of a form to construct hints.
    const accessible = document.querySelectorAll(ariaAttrs.map(a => '[' + a + ']').join(','))
    let checked = 0
    for (const el of accessible) {
      if (++checked > 4000) break
      if (cloud && el.closest('form,input,textarea,select,[contenteditable],[data-private]')) continue
      if (el.closest(hidden) || el.isContentEditable || el.matches('input[type=password],input[type=hidden]')) continue
      if (el.form?.querySelector('input[type=password],[autocomplete^="cc-"],[autocomplete="one-time-code"]')) continue
      if (el.checkVisibility && !el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue
      const box = el.getBoundingClientRect()
      if (!box.width || !box.height || (viewport && !visible(el,box))) continue
      const names = new Set()
      for (const attr of ariaAttrs) {
        const label = el.getAttribute(attr)
        if (!label) continue
        if (attr.endsWith('by')) {
          for (const ref of label.trim().split(/\s+/).slice(0,8)) {
            const source = el.getRootNode().getElementById(ref)
            if (!source || source.closest(skip) || source.querySelector(skip)) continue
            if (cloud && (source.closest('[data-private]') || !visible(source,source.getBoundingClientRect()))) continue
            names.add(source.textContent.trim())
          }
        } else names.add(label.trim())
      }
      const context = ['type','autocomplete','name','id','placeholder','title','data-testid']
        .map(attr => el.getAttribute(attr) || '').concat([...names]).join(' ')
      if (sensitive.test(context)) continue
      for (const name of names) inspect(name)
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
        if (node.matches(skip) || (cloud && node.matches('[data-private]'))) return NodeFilter.FILTER_REJECT
        if (viewport && node.matches('div,section,article,li,tr,p,aside,nav')) {
          const r = node.getBoundingClientRect()
          if (r.width && r.height && !inView(r)) return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_SKIP
      }
    })
    let examined = 0
    let visibleNodes = 0
    for (let n = walker.nextNode(); n && examined++ < 12000; n = walker.nextNode()) {
      const el = n.parentElement
      if (!el || !n.textContent.trim()) continue
      if (el.checkVisibility && !el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue
      if (viewport) {
        range.selectNodeContents(n)
        if (!inView(range.getBoundingClientRect())) continue
        if (++visibleNodes > 600) break
      }
      inspect(n.textContent, n)
    }
    return [...words.values()].sort((a,b) => b[1] - a[1]).slice(0,128)
  }

  function rankPages(pages) {
    const totals = new Map()
    for (const {terms} of pages) {
      for (const [word, count] of terms) {
        const key = word.toLowerCase()
        const prior = totals.get(key)
        if (prior) prior[1] += count
        else totals.set(key, [word, count])
      }
    }
    return [...totals.values()].sort((a,b) => b[1] - a[1])
  }

  // Each path contributes its latest snapshot. Mutation frequency and
  // scrolling must not increase the weight of a term. Keep origin names, paths
  // and words out of plaintext manager storage, including on abnormal exits.
  async function siteWords(slice, terms) {
    if (!crypto.subtle || location.origin === 'null') return terms
    const {origin, pathname, search = '', hash = ''} = location
    const digest = async value => pack(await crypto.subtle.digest('SHA-256',
      encoder.encode(slice.key + '\n' + value))).slice(0,24)
    const [slot, page, key] = await Promise.all([digest(origin), digest(origin + pathname + search + hash), keyFor(slice.key)])
    const cache = GM_getValue(SITES, null) || {}
    const pages = cache[slot] ? await openBox(key, origin, cache[slot]) : []
    const next = [{page,terms}, ...pages.filter(p => p.page !== page)].slice(0,12)
    if (JSON.stringify(next) !== JSON.stringify(pages)) {
      const sealed = await seal(key, origin, next)
      if (active !== slice || scope !== 'site' || !useContext || slice.key !== session ||
          document.hidden || !document.hasFocus()) return terms
      const latest = GM_getValue(SITES, null) || {}
      delete latest[slot]
      const kept = Object.entries(latest).slice(-11)
      GM_setValue(SITES, {...Object.fromEntries(kept), [slot]:sealed})
    }
    return rankPages(next)
  }

  async function updateWords(slice) {
    if (!useContext || slice.scanning || slice.until) return
    slice.scanning = true
    const at = slice.wordsAt = now()
    const config = [scope, topK].join()
    try {
      let terms = pageWords()
      if (slice.polish && !local) {
        // Polish sees only visible uncommon words from this document. Never
        // send the accumulated same-origin cache or the manual vocabulary.
        const words = pageWords(true,true).map(([word]) => word)
          .filter(w => /^\p{L}[\p{L}\p{M}]{1,23}$/u.test(w)).slice(0, Math.min(16,topK))
        slice.publicTerms = pack(encoder.encode(JSON.stringify(words)))
      }
      if (scope === 'site' && !local) {
        try { terms = await siteWords(slice, terms) } catch { /* use the current page alone */ }
      }
      if (active !== slice || !useContext || config !== [scope, topK].join() || slice.wordsAt !== at) return
      const list = terms.slice(0, topK).map(([word]) => word)
      while (list.length && encoder.encode(JSON.stringify(list)).length > 1700) list.pop()
      slice.frequency = new Map(terms)
      slice.terms = pack(encoder.encode(JSON.stringify(list)))
    } finally { slice.scanning = false }
  }

  let monitoring
  function monitorWords(slice) {
    monitoring?.abort()
    monitoring = null
    if (!slice || !useContext || local || !document.body) return
    const controller = monitoring = new AbortController()
    let due
    slice.wordsAt = 0
    const changed = () => {
      if (due || active !== slice || document.hidden) return
      due = setTimeout(() => {
        due = 0
        if (active === slice) slice.wordsAt = 0
      }, 180)
    }
    const observer = new MutationObserver(changes => {
      if (changes.some(c => !slice.group.el.contains(c.target) || ariaAttrs.includes(c.attributeName))) changed()
    })
    observer.observe(document.body, {
      subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['hidden','aria-hidden','style','class','open','inert','id',...ariaAttrs]
    })
    const options = {passive:true, capture:true, signal:controller.signal}
    for (const type of ['scroll','resize','transitionend','animationend','popstate','hashchange']) {
      window.addEventListener(type, changed, options)
    }
    controller.signal.addEventListener('abort', () => {
      clearTimeout(due)
      observer.disconnect()
    }, {once:true})
  }

  function wordToast(words) {
    const previous = debug.previous
    debug.previous = words
    if (!previous || !debug.pop.hidden) return
    const added = words.filter(w => !previous.includes(w))
    const removed = previous.filter(w => !words.includes(w))
    const summary = (prefix, list) => list.length
      ? prefix + list.slice(0, 4).join('、') + (list.length > 4 ? ' 等 ' + list.length + ' 个' : '') : ''
    const changes = [summary('＋',added), summary('－',removed)].filter(Boolean)
    if (!changes.length) return
    const toast = debug.toast
    toast.textContent = '热词  ' + changes.join('  ')
    toast.style.opacity = '.9'
    clearTimeout(debug.dismiss)
    debug.dismiss = setTimeout(() => { toast.style.opacity = '0'; toast.textContent = '' }, 2300)
  }

  let latencyProperty

  function latencyDisplay(root, output) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let property, target, until = 0, frame
    // A registered <integer> interpolates natively. Keep counter styling in
    // this closed shadow root and register only once per page.
    try {
      if (CSS.registerProperty && 'adoptedStyleSheets' in root) {
        if (!latencyProperty) {
          const name = '--td-ms-' + id()
          CSS.registerProperty({name, syntax:'<integer>', inherits:false, initialValue:'0'})
          latencyProperty = name
        }
        const sheet = new CSSStyleSheet()
        sheet.replaceSync('.ms::before{content:counter(tdms)}')
        root.adoptedStyleSheets = [sheet]
        output.style.counterReset = 'tdms var(' + latencyProperty + ')'
        output.className = 'ms'
        if (getComputedStyle(output, '::before').content.includes('counter(')) property = latencyProperty
        output.className = ''
      }
    } catch { output.className = '' }

    return function show(raw) {
      if (raw == null || !output.isConnected) return
      const value = Math.max(0, Math.min(9999, Math.round(raw)))
      output.title = '通信往返延迟 ' + value + ' ms'
      if (target === value || (now() < until && !reduced.matches)) return
      const duration = target == null || reduced.matches ? 0 :
        Math.min(480, Math.max(110, Math.abs(value - target) * 16))
      until = now() + duration
      target = value
      if (property) {
        output.textContent = ''
        output.className = 'ms'
        output.style.transition = duration ? property + ' ' + duration + 'ms linear' : 'none'
        output.style.setProperty(property, String(value))
        return
      }
      // For managers without typed CSS properties, interpolate just the number.
      cancelAnimationFrame(frame)
      if (!duration) { output.textContent = String(value); return }
      const from = Number(output.textContent)
      const start = performance.now()
      const draw = time => {
        if (!output.isConnected) return
        const t = reduced.matches ? 1 : Math.min(1, Math.max(0, (time - start) / duration))
        output.textContent = String(Math.round(from + (value - from) * t))
        if (t < 1) frame = requestAnimationFrame(draw)
      }
      frame = requestAnimationFrame(draw)
    }
  }

  function refreshDebug(slice) {
    if (!debug || active !== slice) return
    const info = slice.info
    debug.status.textContent = !info ? '连接中' : info.speech ? '正在说话' : info.refining ? '修订中' : '已连接'
    debug.latency(slice.rtt)
    debug.stats.textContent = (slice.group.el.isContentEditable ? '富文本' : slice.group.el.tagName.toLowerCase()) +
      '  ·  通信往返 ' + (slice.rtt ?? '–') + ' ms  ·  第 ' + slice.version + ' 次更新'
    debug.echo.textContent = echo || '回声消除模式未知'
    const words = info?.hotwords || []
    debug.title.textContent = '已启用热词  ' + words.length
    const token = JSON.stringify([words, info?.manual, useContext, scope, topK,
      words.map(w => slice.frequency?.get(w))])
    if (debug.token === token) return
    debug.token = token
    if (info) wordToast(words)
    debug.words.replaceChildren()
    if (!words.length) {
      debug.words.textContent = '暂无热词。可在常驻麦克风页添加。'
    } else {
      words.forEach((word, index) => {
        const span = document.createElement('span')
        const manual = index < info.manual
        const count = manual ? 0 : (slice.frequency?.get(word) || 0)
        span.textContent = word + (count > 1 ? ' ×' + count : '')
        span.title = manual ? '自定义' : scopeName() + (count ? ' · ' + count + ' 次' : '')
        span.style.cssText = 'font-weight:550;padding:3px 8px;border-radius:7px;word-break:break-word;background:' +
          (manual ? '#d6f6de;color:#134738' : '#e1ebfc;color:#214e89')
        debug.words.appendChild(span)
      })
    }
    debug.source.textContent = '自定义 ' + (info?.manual || 0) + '   ·   ' +
      (useContext ? scopeName() + ' ' + (words.length - (info?.manual || 0)) + ' / ' + topK : '自动提取未开启')
  }

  function showBadge(visible) {
    if (!visible) {
      monitorWords(null)
      clearTimeout(debug?.dismiss)
      badge?.remove()
      badge = debug = null
      return
    }
    if (badge?.isConnected || !document.documentElement) return
    const host = badge = document.createElement('div')
    host.style.cssText = 'all:initial!important;position:fixed!important;right:14px!important;bottom:14px!important;z-index:2147483646!important;display:block!important'
    const root = host.attachShadow({mode:'closed'})
    const add = (parent, name, css, text = '') => {
      const item = document.createElement(name)
      item.style.cssText = css
      item.textContent = text
      parent.appendChild(item)
      return item
    }
    const pop = add(root, 'div', 'position:absolute;bottom:42px;right:0;box-sizing:border-box;width:min(315px,calc(100vw - 28px));max-height:calc(100vh - 78px);overflow:auto;padding:16px;background:white;color:#193c33;border:1px solid #aabeb4;border-radius:16px;font:13px/1.6 system-ui,sans-serif;box-shadow:0 6px 32px #10281f30;direction:ltr')
    pop.hidden = true
    const toast = add(root,'div','pointer-events:none!important;user-select:none;position:absolute;bottom:41px;right:0;box-sizing:border-box;width:max-content;max-width:min(350px,calc(100vw - 28px));overflow-wrap:anywhere;color:white;background:rgba(15,50,42,.78);padding:7px 12px;border-radius:12px;box-shadow:0 4px 12px #0001;font:500 12px/1.6 system-ui,sans-serif;opacity:0;transition:opacity .16s')
    toast.setAttribute('aria-hidden', 'true')
    const head = add(pop, 'div', 'display:flex;justify-content:space-between;align-items:center')
    add(head,'strong','font-size:15px','随页听写')
    const status = add(head, 'span', 'font-size:12px;color:#147353')
    const stats = add(pop, 'div', 'color:#597267;margin-top:8px')
    const echoInfo = add(pop, 'div', 'color:#597267')
    const title = add(pop,'div','border-top:1px solid #e1e9e2;margin-top:12px;padding-top:12px;font-weight:650')
    const source = add(pop,'div','font-size:12px;color:#647b70;margin:3px 0 9px')
    const words = add(pop,'div','display:flex;gap:5px;flex-wrap:wrap;color:#63766e;max-height:215px;overflow:auto')
    const tag = add(root, 'button', 'cursor:pointer;display:block;background:#103c37;color:#b2f6ce;border:1px solid #49a589;border-radius:20px;padding:6px 12px;font:600 12px/1.5 system-ui,sans-serif;box-shadow:0 2px 9px #0002', '●  听写中')
    const output = add(tag,'span','display:inline-block;width:4ch;text-align:right;font-variant-numeric:tabular-nums;color:#ecfff5;margin-left:3px', '–')
    output.setAttribute('aria-hidden','true')
    add(tag,'span','font-size:10px;opacity:.86;margin-left:2px', 'ms')
    const arrow = add(tag,'span','margin-left:6px','⌃')
    tag.type = 'button'
    tag.setAttribute('aria-label', '听写调试信息和热词表')
    tag.setAttribute('aria-expanded','false')
    // Keep the original editor focused while opening and scrolling the panel.
    for (const name of ['pointerdown','mousedown']) root.addEventListener(name, e => e.preventDefault())
    tag.addEventListener('click', e => {
      if (!e.isTrusted) return
      pop.hidden = !pop.hidden
      toast.style.opacity = '0'
      tag.setAttribute('aria-expanded', String(!pop.hidden))
      arrow.textContent = pop.hidden ? '⌃' : '⌄'
      if (!pop.hidden && active) refreshDebug(active)
    })
    document.documentElement.appendChild(host)
    debug = {status, stats, title, source, words, echo:echoInfo, pop, toast, latency:latencyDisplay(root, output)}
    monitorWords(active)
    refreshDebug(active)
  }

  const space = (a, b) => /[A-Za-z0-9.,!?:;%)\]]$/.test(a) && /^[A-Za-z0-9(\[]/.test(b) ? ' ' : ''
  function combine(parts) {
    return parts.reduce((s, t) => t ? s + space(s, t) + t : s, '')
  }
  function richInsert(group, text, caret) {
    const el = group.el
    let range = group.originalRange
    if (range && (!el.contains(range.startContainer) || !el.contains(range.endContainer))) return false
    if (!range) {
      // Rebuild from offsets if the site normalized or re-rendered text nodes.
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const from = group.prefix.length, to = group.expected.length - group.suffix.length
      let pos = 0, begin, end
      for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
        const next = pos + n.length
        if (!begin && next >= from) begin = [n, from - pos]
        if (next >= to) { end = [n, to - pos]; break }
        pos = next
      }
      if (!begin || !end) return false
      range = document.createRange()
      range.setStart(...begin)
      range.setEnd(...end)
    }
    if (range.cloneContents().querySelector('[contenteditable="false"], input, textarea, img, video')) return false
    group.originalRange = null
    const node = document.createTextNode(text)
    range.deleteContents()
    range.insertNode(node)
    range.setStart(node, caret)
    range.collapse(true)
    const sel = el.getRootNode().getSelection?.() || window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    group.originalRange = document.createRange()
    group.originalRange.selectNodeContents(node)
    return true
  }

  // Group related intervals only within this exact document and SPA route.
  // No path, query string, title, field contents or label leaves this tab.
  const tabId = hot?.data.tabId || id().slice(0,16)
  let previousUrl = location.href
  let pageId = hot?.data.pageId || id()
  function samePage() {
    return previousUrl === location.href
  }

  function headersFor(slice, stamp) {
    const fields = {'X-TD-Target':slice.id, 'X-TD-Start':String(slice.start),
      'X-TD-At':String(stamp), 'X-TD-Version':String(slice.version)}
    if (slice.mode) return {...fields, 'X-TD-Mode':slice.mode}
    fields['X-TD-Tab'] = tabId
    fields['X-TD-Page'] = slice.page
    fields['X-TD-Site'] = location.hostname
    fields['X-TD-Field'] = slice.field
    if (slice.written) {
      fields['X-TD-Written'] = String(slice.written)
      fields['X-TD-Length'] = String(slice.length)
    }
    if (slice.reason) fields['X-TD-Reason'] = slice.reason
    return fields
  }

  // Report only the version and the number of ASR characters actually accepted
  // by the editor. The trusted microphone page reconstructs the exact prefix.
  function acknowledge(group, budget) {
    let previous = ''
    for (const s of group.slices) {
      if (!s.text || s.key !== session) continue
      budget -= space(previous, s.text).length
      const length = Math.max(0, Math.min(s.text.length, budget))
      budget -= s.text.length
      previous = s.text
      if (s.written === s.version && s.length === length) continue
      s.written = s.version
      s.length = length
      s.reason = length ? 'written' : 'cancelled'
      // Active intervals piggyback on their next heartbeat. Closed intervals
      // can be rendered later, after their polling loop has finished.
      if (s.until) request('/release', s.key, headersFor(s, s.until), () => {})
    }
  }

  // A paused page or a protected field masks its interval in the local journal.
  // The mask has a random key and carries no field metadata or page vocabulary.
  function suppression(el) {
    if (!session || validUntil < now() || suspended || !document.hasFocus() ||
        document.visibilityState !== 'visible' || (relay && !crypto.subtle)) return ''
    if (blocked) return 'paused'
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
        el.isContentEditable || el.matches?.('[role="textbox"], [data-no-dictation]'))) return 'sensitive'
    return ''
  }

  function render(group) {
    const el = group.el
    if (group.dead || active?.group !== group || el !== deepFocus() || !eligible(el) || !samePage()) return
    if (group.expected !== value(el)) return invalidate(group)
    const spoken = combine(group.slices.map(s => s.text))
    if (!spoken) return
    let insert = space(group.prefix, spoken) + spoken
    let tail = space(spoken, group.suffix)
    if (!el.isContentEditable && el.maxLength >= 0) {
      const budget = Math.max(0, el.maxLength - group.prefix.length - group.suffix.length)
      if (insert.length + tail.length > budget) {
        insert = insert.slice(0, budget).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
        tail = ''
        if (!insert) return acknowledge(group, 0)
      }
    }
    const next = group.prefix + insert + tail + group.suffix
    const accepted = insert.length - space(group.prefix, spoken).length
    if (group.expected === next) return acknowledge(group, accepted)
    const cursor = group.prefix.length + insert.length
    const data = insert + tail
    const props = {inputType:'insertReplacementText', data, bubbles:true, composed:true}
    rendering = true
    try {
      if (!el.dispatchEvent(new InputEvent('beforeinput', {...props, cancelable:true}))) return invalidate(group)
      if (el !== deepFocus() || !eligible(el) || value(el) !== group.expected) return invalidate(group)
      if (el.isContentEditable) {
        if (!richInsert(group, data, insert.length)) return invalidate(group)
      } else {
        const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(el, next)
        if (el.selectionStart != null) el.setSelectionRange(cursor, cursor)
      }
      group.expected = next
      group.points = selection(el)
      el.dispatchEvent(new InputEvent('input', props))
      if (value(el) !== next) invalidate(group)
      else acknowledge(group, accepted)
    } catch {
      invalidate(group)
    } finally { rendering = false }
  }

  function invalidate(group) {
    if (active?.group === group && active.id) active.reason = 'edited'
    group.dead = true
    if (fields.get(group.el) === group) fields.delete(group.el)
    if (active?.group === group && active.id) release(true)
  }

  function release(discard = false) {
    const slice = active
    if (!slice) return
    active = null
    showBadge(false)
    clearTimeout(slice.timer)
    slice.until = now()
    if (discard) {
      slice.reason ||= 'cancelled'
      slice.group.dead = true
      fields.delete(slice.group.el)
    }
    if (slice.key === session) poll(slice)
  }

  function poll(slice) {
    const g = slice.group
    if (!slice.until) {
      const focused = deepFocus()
      if (active !== slice || !samePage() || focused !== g.el || (slice.mode
          ? eligible(focused) || suppression(focused) !== slice.mode : !eligible(g.el))) {
        if (active === slice) reconcile()
        return
      }
    }
    if (slice.key !== session || slice.done) return
    if (slice.until && now() - slice.until >= 30000) { slice.done = true; return }
    const stamp = slice.until || now()
    const round = ++slice.round
    const sent = now()
    if (!slice.until && !slice.mode && useContext && !slice.scanning && (!slice.wordsAt || sent - slice.wordsAt > 10000)) {
      setTimeout(() => {
        if (active === slice) void updateWords(slice).catch(() => { slice.terms = btoa('[]') })
      }, 0)
    }
    const unsent = !slice.until && useContext && slice.terms !== slice.sentTerms ? slice.terms : null
    const terms = unsent ? {'X-TD-Words':unsent} : {}
    const context = !slice.until && slice.polish && useContext ? slice.publicTerms : null
    if (context && context !== slice.sentPublic) terms['X-TD-Context'] = context
    request(slice.until ? '/release' : '/tick', slice.key, {
      ...terms, ...headersFor(slice, stamp)
    }, (code, response) => {
      if (round !== slice.round || slice.key !== session || g.dead) return
      if (code === 403) {
        state(null)
        return
      }
      // A lost manager reply is not a final result. Close the uncertain
      // interval at its original boundary and retrieve any late correction
      // with the same key. A fresh interval can proceed independently.
      if (code === 0 || code >= 500) {
        if (active === slice) {
          release()
          clearTimeout(restart)
          restart = setTimeout(reconcile, 150)
        } else if (slice.until && now() - slice.until < 30000 && (slice.retries || 0) < 6) {
          slice.retries = (slice.retries || 0) + 1
          slice.timer = setTimeout(() => {
            if (!g.dead && slice.key === session && now() - slice.until < 30000) poll(slice)
            else slice.done = true
          }, Math.min(900, 120 * slice.retries) + Math.random() * 70)
        } else slice.done = true
        return
      }
      if (!response || code !== 200 || response.failed) {
        slice.done = true
        if (active === slice) {
          release()
          clearTimeout(restart)
          restart = setTimeout(reconcile, 600)
        }
        return
      }
      if (slice.mode) {
        if (!slice.until && active === slice) slice.timer = setTimeout(() => poll(slice), 450)
        return
      }
      if (response.version > slice.version && typeof response.text === 'string') {
        slice.text = response.text
        slice.version = response.version
        render(g)
      }
      if (g.dead) return
      slice.retries = 0
      if (unsent) slice.sentTerms = unsent
      if (context) slice.sentPublic = context
      if (!!response.polish !== !!slice.polish) {
        slice.polish = !!response.polish
        slice.publicTerms = slice.sentPublic = undefined
        slice.wordsAt = 0
      }
      slice.rtt = now() - sent
      slice.info = response
      refreshDebug(slice)
      if (response.done || (slice.until && now() - slice.until > 30000)) {
        slice.done = true
        if (active === slice) {
          release()
          if (slice.written) request('/release', slice.key, headersFor(slice,slice.until), () => {})
          queueMicrotask(reconcile)
        }
        return
      }
      if (round === slice.round) slice.timer = setTimeout(() => poll(slice), slice.until ? 220 : 140)
    }, () => slice.round === round && slice.key === session)
  }

  function reconcile() {
    if (rendering) return
    if (!samePage()) {
      release(true)
      fields = new WeakMap()
      previousUrl = location.href
      pageId = id()
    }
    const el = deepFocus()
    if (!eligible(el)) {
      const mode = suppression(el)
      if (mode && active?.mode === mode && active.group.el === el) return
      release()
      if (mode) {
        active = {group:{el}, id:id(), mode, key:session, start:now(), version:0, round:0}
        poll(active)
      }
      return
    }
    if (!active?.mode && active?.group.el === el && active.group.expected === value(el)) return
    release()
    let group = fields.get(el)
    if (group && (group.dead || group.expected !== value(el))) {
      invalidate(group)
      group = null
    }
    // A correction to an inactive field stays in this isolated object. It can
    // be applied only if that exact field is focused again and remains intact.
    const at = now()
    if (group) {
      const old = group.slices
      active = {group}
      try { render(group) } finally { active = null }
      if (group.dead || old.every(s => s.done)) group = null
    }
    if (!group) {
      group = newGroup(el)
      if (!group) return
      fields.set(el, group)
    }
    const field = el.isContentEditable ? 'rich' : el.tagName.toLowerCase()
    const slice = active = {group, id:id(), page:pageId, field, key:session,
      start:at, version:0, text:'', round:0}
    group.slices.push(slice)
    showBadge(true)
    poll(slice)
  }

  function manual(event) {
    if (rendering || !session) return
    const el = deepFocus()
    if (!el || (event && !event.composedPath().includes(el))) return
    const group = fields.get(el)
    if (group) invalidate(group)
    if (event) {
      // Discard the audio tail of the utterance the user just edited. Hold
      // this field only, so switching to another input still works instantly.
      editing = el
      resumeAt = now() + 350
      clearTimeout(editTimer)
      editTimer = setTimeout(() => { editing = null; reconcile() }, 350)
    } else queueMicrotask(reconcile)
  }
  function caretMoved() {
    if (rendering || !active || active.mode || !eligible(active.group.el) || active.group.el !== deepFocus()) return
    const g = active.group
    const points = selection(g.el)
    if (points && g.points && (points[0] !== g.points[0] || points[1] !== g.points[1])) manual()
  }
  on(window, 'pagehide', () => { suspended = true; release(true) })
  on(window, 'pageshow', () => { suspended = false; state(GM_getValue(STATE, null)); reconcile() })
  on(window, 'blur', event => { if (event.target === window) release() }, true)
  on(window, 'focus', () => queueMicrotask(reconcile), true)
  on(document, 'visibilitychange', reconcile, true)
  function checkReturn() {
    if (active || !session || suspended || document.hidden || !document.hasFocus()) return
    clearTimeout(restart)
    restart = setTimeout(reconcile, 100)
  }
  on(window, 'scroll', checkReturn, {passive:true, capture:true})
  on(window, 'resize', checkReturn, {passive:true})
  on(document, 'focusin', () => queueMicrotask(reconcile), true)
  on(document, 'focusout', () => { if (!rendering) release() }, true)
  on(document, 'input', manual, true)
  on(document, 'compositionstart', e => { composing = true; manual(e) }, true)
  on(document, 'compositionend', e => { composing = false; manual(e) }, true)
  on(document, 'selectionchange', caretMoved, true)
  hot?.dispose(data => {
    data.blocked = blocked
    data.tabId = tabId
    data.pageId = samePage() ? pageId : id()
    suspended = true
    session = ''
    release(true)
    showBadge(false)
    fields = new WeakMap()
    clearTimeout(editTimer)
    clearTimeout(restart)
  })
  state(GM_getValue(STATE, null))
})()
