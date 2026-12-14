// ==UserScript==
// @name         随页听写 · Tab Dictation
// @namespace    http://127.0.0.1:17860/
// @version      1.12.0
// @description  由常驻本机麦克风页听写，仅向说话时获得焦点的输入框投递文字。
// @match        https://*/*
// @match        http://*/*
// @run-at       document-start
// @inject-into  content
// @sandbox      DOM
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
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
  let topK = 128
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

  // This shared marker carries only random IDs and an expiry. Candidate text
  // travels in a separate, authenticated envelope for this one lock and index.
  const LOCK = 'tab-dictation.lock.v1'
  const RECEIPT = 'tab-dictation.receipt.v1'
  const envelope = (nonce,index) => 'tab-dictation.out.' + nonce + '.' + index
  let sendMode = ''
  function currentLock() {
    const item = GM_getValue(LOCK,null)
    return item && session && item.tag === session.slice(0,12) && item.mode === sendMode &&
      item.until > now() && item.until - now() <= 7000 ? item : null
  }

  if (local) {
    // A terminated tab may be unable to delete its marker. Expire the
    // dashboard indicator even if no further manager changes arrive.
    let expiry
    const notice = () => {
      clearTimeout(expiry)
      if (hot?.signal.aborted) return
      const lock = currentLock()
      document.dispatchEvent(new CustomEvent('tab-dictation:lock-status',{detail:lock?.mode || ''}))
      if (lock) expiry = setTimeout(notice, Math.max(1, lock.until - now()))
    }
    hot?.signal.addEventListener('abort', () => clearTimeout(expiry), {once:true})
    GM_addValueChangeListener(LOCK,notice)
    GM_addValueChangeListener(RECEIPT, (_name,_old,item) => {
      if (session && item?.tag === session.slice(0,12) && Math.abs(now() - item.at) < 10000)
        document.dispatchEvent(new CustomEvent('tab-dictation:receipt',{detail:JSON.stringify(item)}))
    })
    on(document,'tab-dictation:candidate',async event => {
      const lock = currentLock()
      if (!lock || !crypto.subtle || !event.detail || event.detail.length > 8192) return
      try {
        const result = JSON.parse(event.detail)
        const {target,tab,page,index,mode} = result
        if (target !== lock.target || tab !== lock.tab || page !== lock.page || mode !== lock.mode ||
            !Number.isSafeInteger(index) || index < 0 || index > 1000000) return
        const name = envelope(lock.nonce,index)
        const packet = await seal(await keyFor(session),name,{...result,at:now()})
        if (hot?.signal.aborted || currentLock()?.nonce !== lock.nonce) return
        GM_setValue(name,packet)
        setTimeout(() => { if (GM_getValue(name,null)) GM_deleteValue(name) },30000)
      } catch { /* Any invalid or expired result is ineligible to send. */ }
    })
  }

  // Session-only snapshots. Never include URL paths, editor contents or the
  // manual dictionary in cross-tab reports. Only the hub renders the table.
  const REPORT = 'tab-dictation.word-report.v1'
  const EXCLUDED = 'tab-dictation.word-exclusions.v1'
  const catalog = (local && hot?.data?.catalog) || {origins:new Map(), removed:new Map()}
  let redrawWords, wordsSession, pendingRemoval = Promise.resolve()
  function resetWords(key) {
    if (!local || wordsSession === key) return
    wordsSession = key
    if (catalog.session !== key) {
      catalog.origins.clear()
      catalog.removed.clear()
      catalog.session = key
      redrawWords?.()
    }
  }
  async function readExclusions(token) {
    const box = GM_getValue(EXCLUDED, null)
    if (!box) return new Set()
    const entries = await openBox(await keyFor(token), EXCLUDED, box)
    return new Set(new Map(entries).get(location.origin) || [])
  }
  async function pruneSiteWords(token, key, entries) {
    const cache = GM_getValue(SITES, null)
    if (!cache) return
    for (const [origin,removed] of entries) {
      const slot = await wordDigest(token,origin)
      const prior = cache[slot]
      if (!prior) continue
      const pages = await openBox(key,origin,prior)
      const skip = new Set(removed)
      for (const page of pages) page.terms = page.terms.filter(([word]) => !skip.has(word.toLowerCase()))
      const next = await seal(key,origin,pages)
      if (session !== token || hot?.signal.aborted) return
      const latest = GM_getValue(SITES,null)
      if (latest?.[slot]?.iv === prior.iv) GM_setValue(SITES,{...latest,[slot]:next})
    }
  }
  const wordDigest = async (token,value) => pack(await crypto.subtle.digest('SHA-256',
    encoder.encode(token + '\n' + value))).slice(0,24)
  function saveExclusions() {
    const token = session
    pendingRemoval = pendingRemoval.catch(() => {}).then(async () => {
      if (!token || session !== token) return
      const entries = Array.from(catalog.removed, ([origin,set]) => [origin,[...set]])
      const key = await keyFor(token)
      const box = await seal(key, EXCLUDED, entries)
      if (session === token) {
        GM_setValue(REPORT, null)
        GM_setValue(EXCLUDED, box)
        await pruneSiteWords(token,key,entries)
      }
    })
    return pendingRemoval
  }
  GM_addValueChangeListener(EXCLUDED, () => {
    if (local || !active || active.mode || active.group.terminal) return
    active.wordsAt = 0
    active.terms = active.publicTerms = btoa('[]')
    active.sentTerms = active.sentPublic = undefined
  })
  async function reportWords(slice, terms) {
    if (local || location.origin === 'null' || !crypto.subtle) return
    const box = await seal(await keyFor(slice.key), REPORT, {origin:location.origin, terms})
    if (session === slice.key && active === slice && useContext && !hot?.signal.aborted && document.hasFocus() && !document.hidden)
      GM_setValue(REPORT, box)
  }
  if (local) GM_addValueChangeListener(REPORT, async (_name,_old,box) => {
    const token = session
    if (!token || !box || !useContext) return
    try {
      const {origin, terms} = await openBox(await keyFor(token), REPORT, box)
      if (hot?.signal.aborted || token !== session || !useContext || !Array.isArray(terms) || terms.length > 1536 ||
          !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) return
      const rows = new Map(catalog.origins.get(origin))
      for (const [word,count] of terms) {
        if (typeof word !== 'string' || word.length > 64 || !Number.isSafeInteger(count) || count < 1) continue
        if (!catalog.removed.get(origin)?.has(word.toLowerCase())) rows.set(word, count)
      }
      if (rows.size) catalog.origins.set(origin, rows)
      else catalog.origins.delete(origin)
      redrawWords?.()
    } catch { /* An expired session's report cannot be opened. */ }
  })

  function mountWords() {
    const field = document.getElementById('words')
    const parent = document.getElementById('vocabulary')
    if (!field || !parent || document.getElementById('td-catalog')) return
    function add(parent, tag, text, label) {
      const node = document.createElement(tag)
      if (text) node.textContent = text
      if (label) node.setAttribute('aria-label', label)
      if (tag === 'button') node.type = 'button'
      parent.appendChild(node)
      return node
    }
    const panel = document.createElement('section')
    panel.id = 'td-catalog'
    panel.className = 'try'
    panel.setAttribute('data-no-dictation','')
    parent.after(panel)
    const head = add(panel,'div')
    head.className = 'line'
    add(head,'h2','全部热词')
    const tally = add(head,'span')
    tally.setAttribute('role','status')
    const toolbar = add(panel,'div')
    toolbar.className = 'td-tools'
    const search = add(toolbar,'input','','搜索热词或来源')
    search.type = 'search'
    search.placeholder = '搜索热词或来源'
    search.autocomplete = 'off'
    const filter = add(toolbar,'select','','筛选来源')
    const remove = add(toolbar,'button','删除所选')
    const viewport = add(panel,'div')
    viewport.className = 'td-scroll'
    const table = add(viewport,'table','','热词与来源')
    const headers = add(add(table,'thead'),'tr')
    const all = add(add(headers,'th'),'input','','选择全部筛选结果')
    all.type = 'checkbox'
    for (const label of ['热词','来源','词频','操作']) add(headers,'th',label)
    const body = add(table,'tbody')
    const notice = add(panel,'p','仅列出自定义词与本次听写访问过的来源。删除自动词后，本次听写会忽略该来源的同名词。')
    notice.className = 'hint'
    const more = add(panel,'button','显示更多')
    let limit = 200
    const selected = new Set()
    let visible = []
    const split = /[\n,，、;；]+/
    const manual = () => field.value.split(split).map(s => s.trim()).filter(Boolean)
    function sync() {
      const count = visible.filter(row => selected.has(row.key)).length
      all.disabled = !visible.length
      all.checked = count > 0 && count === visible.length
      all.indeterminate = count > 0 && !all.checked
      remove.disabled = !count
      remove.textContent = count ? '删除所选 (' + count + ')' : '删除所选'
    }
    async function drop(rows) {
      const deleted = new Set()
      for (const {origin,word} of rows) {
        if (!origin) { deleted.add(word.toLowerCase()); continue }
        catalog.origins.get(origin)?.delete(word)
        if (!catalog.removed.has(origin)) catalog.removed.set(origin,new Set())
        catalog.removed.get(origin).add(word.toLowerCase())
      }
      if (deleted.size) {
        field.value = manual().filter(w => !deleted.has(w.toLowerCase())).join(', ')
        field.dispatchEvent(new Event('input',{bubbles:true}))
      }
      selected.clear()
      draw()
      if (rows.some(row => row.origin)) {
        try { await saveExclusions() }
        catch { notice.textContent = '无法同步删除，请关闭自动提取后再试。' }
      }
    }
    function draw() {
      const choice = filter.value
      filter.replaceChildren()
      const origins = [...catalog.origins.keys()].sort()
      add(filter,'option','全部来源').value = ''
      add(filter,'option','自定义').value = 'manual'
      for (const origin of origins) add(filter,'option',origin).value = origin
      filter.value = choice === 'manual' || origins.includes(choice) ? choice : ''
      const query = search.value.trim().toLowerCase()
      const items = []
      const seen = new Set()
      function item(origin,word,count) {
        const key = origin + '\n' + word.toLowerCase()
        if (seen.has(key)) return
        seen.add(key)
        items.push({origin, word, count, key})
      }
      for (const word of manual()) item('',word,0)
      for (const origin of origins)
        for (const [word,count] of catalog.origins.get(origin)) item(origin,word,count)
      visible = items.filter(row => (!filter.value || (row.origin || 'manual') === filter.value) &&
        (row.word + ' ' + (row.origin || '自定义')).toLowerCase().includes(query))
      tally.textContent = visible.length + ' / ' + items.length + ' 个词 · ' + origins.length + ' 个来源'
      body.replaceChildren()
      if (!visible.length) add(add(body,'tr'),'td',items.length ? '没有匹配的热词' : '添加自定义词，或在听写时切换到有输入框的网页。').colSpan = 5
      const fragment = document.createDocumentFragment()
      more.hidden = visible.length <= limit
      for (const row of visible.slice(0,limit)) {
        const tr = add(fragment,'tr')
        const check = add(add(tr,'td'),'input','','选择 ' + row.word)
        check.type = 'checkbox'
        check.checked = selected.has(row.key)
        check.onchange = () => {
          if (check.checked) selected.add(row.key)
          else selected.delete(row.key)
          sync()
        }
        add(tr,'td',row.word)
        add(tr,'td',row.origin || '自定义')
        add(tr,'td',row.count ? String(row.count) : '—')
        add(add(tr,'td'),'button','删除','删除 ' + row.word).onclick = () => drop([row])
      }
      body.appendChild(fragment)
      sync()
    }
    all.onchange = () => {
      for (const row of visible) {
        if (all.checked) selected.add(row.key)
        else selected.delete(row.key)
      }
      draw()
    }
    remove.onclick = () => drop(visible.filter(row => selected.has(row.key)))
    more.onclick = () => { limit += 200; draw() }
    search.oninput = filter.onchange = () => { limit = 200; viewport.scrollTop = 0; selected.clear(); draw() }
    on(field,'input', draw)
    redrawWords = draw
    draw()
  }
  if (local) {
    on(document,'DOMContentLoaded', mountWords)
    on(document,'tab-dictation:ready', mountWords)
    mountWords()
    hot?.dispose(data => {
      data.catalog = catalog
      document.getElementById('td-catalog')?.remove()
    })
  }


  // The shared status contains no transcript, page address or plaintext terms.
  function state(value) {
    const key = /^[a-f0-9]{48}$/.test(value?.key) && Math.abs(now() - value.at) < 15000
      ? value.key : ''
    const stale = validUntil < now()
    validUntil = key ? value.at + 15000 : 0
    sendMode = key && ['cloud','local'].includes(value.sendMode) ? value.sendMode : ''
    if (active?.group.lock && active.group.lock.mode !== sendMode) release(true)
    const previous = [useContext, scope, topK].join()
    useContext = !!(key && value.context)
    scope = ['viewport', 'page', 'site'].includes(value?.scope) ? value.scope : 'site'
    topK = Math.min(128, Math.max(1, Number.parseInt(value?.topK, 10) || 128))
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
    resetWords(key)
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
      if (status.key !== previous?.key) {
        GM_setValue(REPORT, null)
        GM_setValue(EXCLUDED, null)
      }
      const next = {key: status.key, at: status.at, echo: status.echo, context: status.context,
        scope:status.scope, topK:status.topK, sendMode:status.sendMode}
      GM_setValue(STATE, next)
      state(next)
    })
    const install = () => {
      document.documentElement.dataset.tabDictationProtocol = '2'
      document.documentElement.dataset.tabDictationAuto = '1'
      document.documentElement.dataset.tabDictationWords = '128'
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

  const privateRegions = '[data-private],[data-no-dictation]'
  const unavailable = privateRegions + ',[hidden],[inert],[aria-hidden="true" i],[aria-disabled="true" i],[aria-readonly="true" i]'
  const sensitiveFields = 'input[type="password"], [autocomplete*="cc-" i], [autocomplete~="one-time-code" i]'

  // closest() ends at a shadow root. Include the host and assigned slot, while
  // retaining opt-outs on the original light-DOM ancestors of a slotted field.
  function protectedTree(el) {
    for (let node = el; node;) {
      if (node.matches(unavailable)) return true
      if (node.assignedSlot) {
        if (node.closest(unavailable)) return true
        node = node.assignedSlot
      } else if (node.parentElement) node = node.parentElement
      else {
        const root = node.getRootNode()
        node = root.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? root.host : null
      }
    }
    return false
  }

  function privateEditor(el) {
    if (protectedTree(el)) return true
    const form = el.form || el.closest('form')
    if (form && (form.closest(privateRegions) || form.querySelector(sensitiveFields))) return true
    // A hidden description can be the only indication of a verification or
    // payment field. Inspect it locally without adding it to the vocabulary.
    for (const attr of ['aria-labelledby','aria-describedby']) {
      const ids = (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)
      if (ids.length > 32) return true
      for (const id of ids) {
        const label = el.getRootNode().getElementById(id)
        if (label && (label.closest(privateRegions) || sensitive.test(label.textContent))) return true
      }
    }
    const tags = ['id','name','autocomplete','aria-label','aria-description','aria-roledescription','placeholder','title','data-testid']
      .map(key => el.getAttribute(key) || '').join(' ')
    return sensitive.test(tags) || Array.from(el.labels || []).some(label =>
      label.closest(privateRegions) || sensitive.test(label.textContent))
  }

  // Only follow an embedded editor when the embedding frame itself can be
  // checked. A cross-origin frame cannot prove that its parent is visible.
  function frameVisible() {
    for (let view = window; view !== view.top; view = view.parent) {
      const frame = view.frameElement
      if (!frame || protectedTree(frame)) return false
      if (frame.checkVisibility && !frame.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false
      const r = frame.getBoundingClientRect()
      if (r.width < 6 || r.height < 6 || r.top >= view.parent.innerHeight || r.bottom <= 0 ||
          r.left >= view.parent.innerWidth || r.right <= 0) return false
    }
    return true
  }

  // xterm's keyboard proxy is deliberately transparent. Check the actual
  // terminal surface, keeping all opt-outs on the focused helper in force.
  function terminalScreen(el) {
    if (!el?.matches?.('textarea.xterm-helper-textarea') ||
        !el.parentElement?.classList.contains('xterm-helpers')) return null
    const screen = el.closest('.xterm')?.querySelector('.xterm-screen')
    return screen?.contains(el) ? screen : null
  }

  // Only a target and revision cross the manager's shared status channel.
  // The receiving tab already has its own transcript via the focus protocol.
  const FINAL = 'tab-dictation.final.v1'
  if (local) on(document, 'tab-dictation:final', event => {
    if (!session) return
    let msg
    try { msg = JSON.parse(event.detail) } catch { return }
    if (/^[a-f0-9]{32}$/.test(msg?.target) && Number.isSafeInteger(msg.version) && msg.version > 0)
      GM_setValue(FINAL, {target:msg.target, version:msg.version})
  })
  GM_addValueChangeListener(FINAL, (_name, _old, msg) => {
    const slice = active
    if (!slice?.group.terminal || slice.id !== msg?.target || !(msg.version > 0)) return
    slice.finalVersion = Math.max(slice.finalVersion || 0, msg.version)
    if (slice.version === slice.finalVersion) render(slice.group)
  })

  function terminalPaste(group, confirm = false) {
    const slice = active
    const el = group.el
    if (!slice || slice.group !== group || group.dead || !slice.id || slice.key !== session ||
        slice.until || deepFocus() !== el || !samePage() || !eligible(el) ||
        terminalScreen(el) !== group.terminal || el.value !== group.expected) return
    const previous = group.pasted || ''
    const text = slice.text
    const valid = text.startsWith(previous)
    const suffix = valid ? text.slice(previous.length) : ''
    const safe = !!suffix.trim() && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(suffix)
    if (debug?.paste) {
      debug.paste.hidden = !safe
      debug.paste.textContent = safe ? '粘贴到终端 · ' + suffix.slice(0, 96) : ''
    }
    if (!safe || (!confirm && slice.finalVersion !== slice.version)) return
    // The terminal owns its buffer. Never rewrite the helper, send a key
    // or touch the system clipboard. A revision may only append new text.
    const data = new DataTransfer()
    data.setData('text/plain', suffix)
    const event = new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true})
    group.pasted = text
    if (debug?.paste) debug.paste.hidden = true
    rendering = true
    try { el.dispatchEvent(event) } finally { rendering = false }
    group.expected = el.value
    group.points = selection(el)
    acknowledge(group, text.length)
  }


  function eligible(el) {
    if ((relay && !crypto.subtle) || !el?.isConnected || !document.hasFocus() || document.visibilityState !== 'visible'
      || suspended || blocked || composing || !session || validUntil < now()
      || (el === editing && now() < resumeAt)) return false
    if (el.tagName === 'INPUT') {
      if (!['text', 'search', 'url', 'email', 'tel'].includes(el.type)) return false
    } else if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false
    if (el.readOnly || el.matches(':disabled') || privateEditor(el) || !frameVisible()) return false
    const terminal = terminalScreen(el)
    if (el.classList.contains('xterm-helper-textarea') && !terminal) return false
    if (terminal && (privateEditor(terminal) || el.value || !terminal.closest('.xterm.focus'))) return false
    const surface = terminal || el
    if (surface.checkVisibility && !surface.checkVisibility({checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true})) return false
    const style = getComputedStyle(surface)
    if (style.visibility !== 'visible' || style.opacity === '0' ||
        (style.webkitTextSecurity && style.webkitTextSecurity !== 'none')) return false
    const r = surface.getBoundingClientRect()
    if (r.width < 6 || !inView(r)) return false
    const x = (Math.max(r.left, 0) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(r.top, 0) + Math.min(innerHeight, r.bottom)) / 2
    const root = surface.getRootNode()
    const hit = root.elementFromPoint?.(x, y)
    return !!hit && surface.contains(hit)
  }

  function sendControl(el) {
    // Resolve again at dispatch time. Never guess from icon shape or button order.
    if (!el || deepFocus() !== el || !eligible(el) || (el.tagName === 'INPUT' && el.type !== 'text')) return null
    const form = el.closest('form')
    if ((!el.isContentEditable && el.form !== form) || (el.hasAttribute('form') && !form)) return null
    const buttons = 'button,[role="button"],input[type="submit"]'
    let scope = form || el.parentElement
    if (!form && scope && !scope.querySelector(buttons)) scope = scope.parentElement
    if (!scope || scope === document.body || scope === document.documentElement || scope.querySelector('form')) return null
    if (form && Array.from(form.elements).some(control => !form.contains(control))) return null

    const danger = /(?:e-?mail|mailto|webmail|outlook|mail(?:box|form|compose)|sendmail|(?:^|[\s./:_-])(?:mail|pay|buy|wire|order|post)(?:$|[\s./:_-])|contact[-_ ]?form|newsletter|money|transfer|remit|wallet|paypal|checkout|purchase|invoice|donat|withdraw|delete|publish|confirm|authorize|cancel|discard|attachment|upload|邮箱|郵箱|郵件|邮件|電郵|发信|寄信|轉帳|转账|轉賬|转帐|汇款|匯款|红包|紅包|交易|下单|下單|购买|購買|删除|刪除|确认|確認|取消|停止|发布|發佈|附件|上传|上傳|メール|送金|振込|購入|削除|添付)/i
    const unsafe = text => sensitive.test(text) || danger.test(text)
    const risky = node => unsafe(['id','class','name','title','placeholder','aria-label','aria-description',
      'autocomplete','data-testid','data-action','action','formaction'].map(key => node.getAttribute(key)).join(' '))
    if (unsafe(location.hostname + location.pathname)) return null
    for (let node = el; node; node = node.parentElement) {
      if (risky(node)) return null
      if (node === scope) break
    }
    if (form) {
      const action = form.getAttribute('action')
      if (form.hasAttribute('target') || form.getAttribute('method') === 'dialog') return null
      if (action) {
        try {
          const url = new URL(action, document.baseURI)
          if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || unsafe(decodeURIComponent(url.pathname))) return null
        } catch { return null }
      }
    }
    // Never inspect the draft, attachments or another field's value.
    if (scope.querySelector('[data-attachment],[data-file-id],[data-testid*="attachment" i],[role="searchbox"],[role="combobox"]') ||
        el.querySelector('img,video,audio,object,iframe,[contenteditable="false"]')) return null
    const fields = 'input,textarea,select,[contenteditable],[role="textbox"]'
    for (const field of scope.querySelectorAll(fields)) {
      if (field !== el && !(field.tagName === 'INPUT' && field.type === 'submit')) return null
    }

    const named = /^(?:send(?: (?:a )?message)?|发送(?:消息|信息)?|發送(?:消息|訊息)?|傳送(?:訊息|消息)?|(?:メッセージを)?送信)$/i
    const marked = /^(?:(?:chat|composer)-)?send(?:-message)?-button$/i
    let result = null
    const controls = scope.querySelectorAll(buttons)
    if (!form && controls.length !== 1) return null
    for (const button of controls) {
      if (button === el || el.contains(button) || button.contains(el) || risky(button) ||
          (button.tagName === 'INPUT' && button.type !== 'submit') ||
          (button.form !== undefined && button.form !== form) || button.closest('form') !== form ||
          button.closest('a[href],[role="link"],[formaction],[formtarget],[formmethod],[popovertarget],[aria-haspopup]')) return null
      for (let parent = button.parentElement; parent && parent !== scope; parent = parent.parentElement) {
        if (risky(parent)) return null
      }
      const names = [button.getAttribute('aria-label'), button.getAttribute('title'),
        button.tagName === 'INPUT' ? button.getAttribute('value') : button.innerText ?? button.textContent]
      const refs = button.getAttribute('aria-labelledby')?.trim()
      if (refs) {
        const parts = []
        for (const id of refs.split(/\s+/)) {
          const label = button.getRootNode().getElementById(id)
          if (!label || label.closest(fields) || label.querySelector(fields)) return null
          parts.push(label.textContent)
        }
        names.push(parts.join(' '))
      }
      const labels = names.map(name => name?.trim().replace(/\s+/g, ' ')).filter(Boolean)
      const marker = marked.test(button.getAttribute('data-testid') || '')
      if (!marker && !labels.some(text => named.test(text))) {
        if (!form || button.type === 'submit' || labels.some(unsafe)) return null
        continue
      }
      if (result || labels.some(text => !named.test(text)) || button.isContentEditable) return null
      result = button
    }
    if (!result?.isConnected || result.disabled || result.matches(':disabled') ||
        result.closest('[hidden],[inert],[disabled],[data-private],[aria-hidden="true"],[aria-disabled="true"],[aria-busy="true"],[data-no-dictation]')) return null
    if (result.checkVisibility && !result.checkVisibility({checkOpacity:true, checkVisibilityCSS:true, contentVisibilityAuto:true})) return null
    const style = getComputedStyle(result)
    if (style.visibility !== 'visible' || style.pointerEvents === 'none' || Number(style.opacity) <= 0) return null
    const r = result.getBoundingClientRect()
    if (!(r.width >= 6 && r.height >= 6 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)) return null
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
    for (let node = result; node;) {
      const root = node.getRootNode()
      const hit = root.elementFromPoint?.(x, y)
      if (!hit || !node.contains(hit)) return null
      node = root.host
    }
    return document.hasFocus() && document.visibilityState === 'visible' && deepFocus() === el ? result : null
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
      terminal:terminalScreen(el), originalRange, slices: [], dead: false}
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
    const hidden = privateRegions + ',[hidden],[inert],[aria-hidden="true" i],script,style,noscript,code,pre'
    // TreeWalker does not apply its filter to the root itself.
    if (document.body.closest(hidden)) return []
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
      if (cloud && el.closest('form,input,textarea,select,[contenteditable]')) continue
      if (el.closest(hidden) || el.isContentEditable || el.matches('input[type=password],input[type=hidden]')) continue
      if (el.form && (el.form.closest(privateRegions) || el.form.querySelector(sensitiveFields))) continue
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
            if (cloud && !visible(source,source.getBoundingClientRect())) continue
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
        if (node.matches(skip)) return NodeFilter.FILTER_REJECT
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
    const digest = value => wordDigest(slice.key,value)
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

  // Count each serialized item once, including quotes and separators.
  // A long label can be skipped without discarding all shorter names.
  function encodeList(terms, bytes) {
    const accepted = []
    let available = bytes - 2
    for (const term of terms) {
      const size = encoder.encode(JSON.stringify(term)).length + (accepted.length ? 1 : 0)
      if (size > available) continue
      available -= size
      accepted.push(term)
    }
    return pack(encoder.encode(JSON.stringify(accepted)))
  }

  async function updateWords(slice) {
    if (!useContext || slice.scanning || slice.until) return
    slice.scanning = true
    const at = slice.wordsAt = now()
    const config = [scope, topK].join()
    try {
      const excluded = !local && crypto.subtle ? await readExclusions(slice.key) : new Set()
      const allowed = ([word]) => !excluded.has(word.toLowerCase())
      let terms = pageWords().filter(allowed)
      if (slice.polish && !local) {
        // Polish sees only visible uncommon words from this document. Never
        // send the accumulated same-origin cache or the manual vocabulary.
        const words = pageWords(true,true).filter(allowed).map(([word]) => word)
          .filter(w => /^\p{L}[\p{L}\p{M}]{1,23}$/u.test(w)).slice(0, Math.min(16,topK))
        slice.publicTerms = encodeList(words,1300)
      }
      if (scope === 'site' && !local) {
        try { terms = await siteWords(slice, terms) } catch { /* use the current page alone */ }
      }
      if (active !== slice || !useContext || config !== [scope, topK].join() || slice.wordsAt !== at) return
      terms = terms.filter(allowed)
      void reportWords(slice,terms).catch(() => {})
      const list = terms.slice(0, topK).map(([word]) => word)
      slice.frequency = new Map(terms)
      slice.terms = encodeList(list,1700)
    } finally { slice.scanning = false }
  }

  let monitoring
  function monitorWords(slice) {
    monitoring?.abort()
    monitoring = null
    if (!slice || slice.group.terminal || !useContext || local || !document.body) return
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
      attributeFilter:['hidden','aria-hidden','style','class','open','inert','id','data-private','data-no-dictation',...ariaAttrs]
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
    toast.style.bottom = debug.lock.hidden ? '41px' : (debug.lock.offsetHeight + 48) + 'px'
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
    displayLock()
    debug.stats.textContent = (slice.group.el.isContentEditable ? '富文本' : slice.group.el.tagName.toLowerCase()) +
      '  ·  通信往返 ' + (slice.rtt ?? '–') + ' ms  ·  第 ' + slice.version + ' 次更新'
    debug.echo.textContent = echo || '回声消除模式未知'
    // Only show candidates extracted on this page. A legacy server may
    // still echo the user's manual dictionary, so never render that array.
    const words = [...(slice.frequency?.keys() || [])].slice(0,topK)
    debug.title.textContent = '网页候选词  ' + words.length
    const token = JSON.stringify([words, info?.manual, info?.hintCost, info?.hintLimit, useContext, scope, topK,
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
        const count = slice.frequency?.get(word) || 0
        span.textContent = word + (count > 1 ? ' ×' + count : '')
        span.title = scopeName() + (count ? ' · ' + count + ' 次' : '')
        span.style.cssText = 'font-weight:550;padding:3px 8px;border-radius:7px;word-break:break-word;background:' +
          '#e1ebfc;color:#214e89'
        debug.words.appendChild(span)
      })
    }
    debug.source.textContent = '自定义 ' + (info?.manual || 0) + '   ·   ' +
      (useContext ? scopeName() + ' ' + words.length + ' / ' + topK : '自动提取未开启')
    if (Number.isSafeInteger(info?.hotwordCount)) debug.source.textContent += ' · 已采用 ' + info.hotwordCount
    if (info?.hintLimit && Number.isSafeInteger(info.hintCost))
      debug.source.textContent += '  ·  Qwen3 估算 ' + info.hintCost + ' / ' + info.hintLimit + ' tokens'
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
    const lock = add(root,'div','pointer-events:none!important;position:absolute;bottom:42px;right:0;padding:8px 12px;color:white;border-radius:12px;font:600 13px/1.45 system-ui,sans-serif;width:max-content;max-width:min(330px,calc(100vw - 28px));box-sizing:border-box;box-shadow:0 4px 16px #0002;direction:ltr')
    lock.hidden = true
    lock.setAttribute('role','status')
    const head = add(pop, 'div', 'display:flex;justify-content:space-between;align-items:center')
    add(head,'strong','font-size:15px','随页听写')
    const status = add(head, 'span', 'font-size:12px;color:#147353')
    const stats = add(pop, 'div', 'color:#597267;margin-top:8px')
    const echoInfo = add(pop, 'div', 'color:#597267')
    const title = add(pop,'div','border-top:1px solid #e1e9e2;margin-top:12px;padding-top:12px;font-weight:650')
    const source = add(pop,'div','font-size:12px;color:#647b70;margin:3px 0 9px')
    const words = add(pop,'div','display:flex;gap:5px;flex-wrap:wrap;color:#63766e;max-height:215px;overflow:auto')
    const paste = add(root, 'button', 'position:absolute;bottom:42px;right:0;border:1px solid #8ed8b0;border-radius:12px;padding:10px 14px;cursor:pointer;width:max-content;max-width:min(440px,calc(100vw - 30px));overflow-wrap:anywhere;background:#133e34;color:white;font:14px/1.5 system-ui,sans-serif')
    paste.hidden = true
    paste.addEventListener('click', event => {
      if (event.isTrusted && active?.group.terminal) terminalPaste(active.group, true)
    })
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
      lock.style.bottom = pop.hidden ? '42px' : (pop.offsetHeight + 48) + 'px'
      toast.style.opacity = '0'
      tag.setAttribute('aria-expanded', String(!pop.hidden))
      arrow.textContent = pop.hidden ? '⌃' : '⌄'
      if (!pop.hidden && active) refreshDebug(active)
    })
    document.documentElement.appendChild(host)
    debug = {paste, status, stats, title, source, words, echo:echoInfo, pop, toast, lock, latency:latencyDisplay(root, output)}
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
        el.isContentEditable || el.matches?.('[role="textbox"]') || el.closest?.(privateRegions))) return 'sensitive'
    return ''
  }

  let lockNotice = '', lockNoticeUntil = 0

  function displayLock() {
    if (!debug) return
    const l = active?.group.lock
    const message = l ? (l.busy ? '预览中 · Esc 取消' :
      (l.mode === 'cloud' ? 'DeepSeek' : '本机整理') + ' · 已锁定，逐句发送 · Esc 取消') :
      lockNoticeUntil > now() ? lockNotice : ''
    if (debug.lock.textContent === message) return
    debug.lock.textContent = message
    debug.lock.hidden = !message
    debug.lock.style.background = l ? '#863714' : '#254541'
  }

  function lockTip(text) {
    lockNotice = text
    lockNoticeUntil = now() + 3800
    displayLock()
  }

  function receipt(l,result) {
    if (!l || !session || l.key !== session) return
    GM_setValue(RECEIPT,{target:l.target,tag:session.slice(0,12),index:l.index,mode:l.mode,result,at:now()})
  }

  function writeLease(l) {
    l.until = now() + 6000
    GM_setValue(LOCK,{nonce:l.nonce,mode:l.mode,target:l.target,tab:tabId,page:pageId,
      tag:l.key.slice(0,12),until:l.until})
  }

  function endLock(group,cause) {
    const l = group.lock
    if (!l) return
    group.lock = null
    clearTimeout(l.delay)
    clearTimeout(l.confirm)
    if (!l.clicked) receipt(l,cause || 'stopped')
    if (GM_getValue(LOCK,null)?.nonce === l.nonce) GM_deleteValue(LOCK)
    GM_deleteValue(envelope(l.nonce,l.index))
  }

  function stopLock(l,message,cause) {
    if (!l || active?.group.lock !== l) return
    release(true,cause)
    if (message) lockTip(message)
    queueMicrotask(reconcile)
  }

  function locked(slice,l) {
    if (!l || active !== slice || slice.group.lock !== l || slice.group.dead || slice.until ||
        slice.id !== l.target || slice.page !== pageId || l.key !== session || l.mode !== sendMode ||
        !samePage() || currentLock()?.nonce !== l.nonce || l.el !== deepFocus() || !eligible(l.el) ||
        l.el.parentElement !== l.parent || l.el.form !== l.form || hot?.signal.aborted) return false
    const state = GM_getValue(STATE,null)
    return state?.key === session && state.sendMode === l.mode && Math.abs(now() - state.at) < 15000
  }

  function toggleLock(event) {
    if (!event.isTrusted || event.repeat || event.isComposing || composing || local ||
        window !== window.top || !session || !active || active.mode) return
    const chord = event.key === 'Enter' && event.shiftKey && !event.altKey &&
      !!event.metaKey !== !!event.ctrlKey
    if (active.group.terminal) return
    const previous = active.group.lock
    if (!chord && !(previous && event.key === 'Escape')) return
    const el = deepFocus()
    if (el !== active.group.el || !eligible(el)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (previous) return stopLock(previous,'已取消自动发送')
    if (!crypto.subtle || !sendMode)
      return lockTip('先在常驻页开启 DeepSeek 或允许本机整理')
    if (value(el) !== '' || (el.tagName === 'INPUT' && el.type !== 'text') ||
        el.closest('[data-private]') || el.querySelector('img,video,audio,iframe,object,[contenteditable="false"]'))
      return lockTip('仅能锁定没有草稿或附件的空白聊天框')
    // Start a new interval. No utterance from before the trusted shortcut may
    // acquire permission retroactively, even if its final result arrives late.
    release(true)
    reconcile()
    const slice = active
    if (!slice || slice.mode || slice.group.el !== el || slice.group.expected !== '' ||
        slice.group.slices.length !== 1) return
    const l = slice.group.lock = {nonce:id(), target:slice.id, mode:sendMode, key:session,
      el, parent:el.parentElement, form:el.form, index:0, consumed:'', busy:false, clicked:false}
    writeLease(l)
    displayLock()
  }

  // Only strip complete, previously clicked sentences. Keep the original
  // offsets for the target-wide ASR receipt, including one optional space.
  function unsentOffset(text,consumed) {
    if (!text.startsWith(consumed)) return -1
    return consumed.length + (consumed && text[consumed.length] === ' ' ? 1 : 0)
  }

  function completeSend(slice,l,end) {
    if (active?.group.lock !== l) return
    const g = slice.group
    if (!locked(slice,l)) return stopLock(l,'焦点已变化，已解除锁定')
    if (value(l.el) === '') {
      const fresh = newGroup(l.el)
      if (!fresh || fresh.expected !== '') return stopLock(l,'请检查输入框后重新锁定')
      g.expected = ''
      g.originalRange = fresh.originalRange
      g.points = fresh.points
      l.consumed = slice.text.slice(0,end)
      l.index++
      l.waiting = 0
      l.busy = l.clicked = false
      displayLock()
      render(g)
      return
    }
    if (value(l.el) !== g.expected || now() - l.clickedAt > 1800) {
      receipt(l,'stalled')
      return stopLock(l,'发送后未清空，已暂停，不会重试')
    }
    l.confirm = setTimeout(()=>completeSend(slice,l,end),60)
  }

  function preview(slice,l,reply) {
    const g = slice.group
    const skip = unsentOffset(slice.text,l.consumed)
    const matches = () => locked(slice,l) && g.expected === value(l.el) &&
      skip >= 0 && slice.text.startsWith(reply.raw,skip) && slice.text.startsWith(l.consumed)
    if (!matches() || !reply.raw || !reply.text || !reply.text.trim() ||
        reply.raw.length > 480 || reply.text.length > 480 || /[\r\n]/.test(reply.text) ||
        (!l.el.isContentEditable && l.el.maxLength >= 0 && reply.text.length > l.el.maxLength))
      return stopLock(l,'润稿未通过检查，保留草稿')
    const button = sendControl(l.el)
    if (!button || typeof button.click !== 'function') return stopLock(l,'找不到唯一安全的发送按钮，请手动发送')
    l.busy = true
    displayLock()
    if (reply.text !== g.expected) replaceDraft(g,reply.text,reply.text,reply.text.length)
    if (!matches() || g.expected !== reply.text) return stopLock(l,'内容已变化，已取消自动发送')
    receipt(l,'preview')
    const began = now()
    l.delay = setTimeout(() => {
      if (active?.group.lock !== l) return
      // A valid local focus or six-second lock alone cannot authorize a
      // click if the microphone page stopped confirming this exact interval.
      const age = now() - slice.confirmedAt
      if (!(slice.confirmedAt > began && age >= 0 && age < 1200))
        return stopLock(l,null,'interrupted')
      if (!matches() || g.expected !== reply.text || sendControl(l.el) !== button ||
          now() - began > 3500 || now() - began < 1200)
        return stopLock(l,'发送条件已变化，已取消自动发送')
      // The click is a one-way boundary. Never retry it, including when the
      // site leaves the message in place or replaces the underlying editor.
      l.clicked = true
      l.clickedAt = now()
      try { button.click() }
      catch { return stopLock(l,'无法确认已发送，请手动核对') }
      receipt(l,'clicked')
      completeSend(slice,l,skip + reply.raw.length)
    },1400)
  }

  async function drain(slice) {
    const l = slice.group.lock
    if (!l) return
    try {
      if (!locked(slice,l)) return stopLock(l,'已解除锁定')
      if (l.until - now() < 3200) writeLease(l)
      if (l.reading || l.busy || !slice.text || l.consumed === slice.text) return
      if (slice.written !== slice.version || slice.length !== slice.text.length)
        return stopLock(l,'输入框未能接收整句，保留草稿')
      if (!l.waiting) l.waiting = now()
      if (now() - l.waiting > 35000) return stopLock(l,'等待润稿超时，保留草稿')
      const name = envelope(l.nonce,l.index)
      const packet = GM_getValue(name,null)
      if (!packet) return
      l.reading = true
      const reply = await openBox(await keyFor(l.key),name,packet)
      if (!locked(slice,l)) return stopLock(l,'已解除锁定')
      GM_deleteValue(name)
      if (!reply || reply.index !== l.index || reply.mode !== l.mode || reply.tab !== tabId ||
          reply.page !== pageId || reply.target !== l.target || !Number.isSafeInteger(reply.at) ||
          Math.abs(now() - reply.at) > 30000 || typeof reply.raw !== 'string' ||
          typeof reply.text !== 'string') return stopLock(l,'润稿无效，保留草稿')
      preview(slice,l,reply)
    } catch { stopLock(l,'润稿校验中断，保留草稿') }
    finally { l.reading = false }
  }

  function render(group) {
    const el = group.el
    if (group.dead || active?.group !== group || el !== deepFocus() || !eligible(el) || !samePage()) return
    if (group.terminal) return terminalPaste(group)
    if (group.lock?.busy) return
    if (group.expected !== value(el)) return invalidate(group)
    const transcript = combine(group.slices.map(s => s.text))
    const skip = group.lock ? unsentOffset(transcript,group.lock.consumed) : 0
    if (skip < 0) return stopLock(group.lock,'识别结果已变化，已停止自动发送')
    const spoken = transcript.slice(skip)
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
    const accepted = skip + insert.length - space(group.prefix, spoken).length
    if (group.expected === next) return acknowledge(group, accepted)
    const cursor = group.prefix.length + insert.length
    const data = insert + tail
    replaceDraft(group,next,data,cursor,accepted)
  }

  function replaceDraft(group,next,data,cursor,accepted) {
    const el = group.el
    const props = {inputType:'insertReplacementText', data, bubbles:true, composed:true}
    rendering = true
    try {
      if (!el.dispatchEvent(new InputEvent('beforeinput', {...props, cancelable:true}))) return invalidate(group)
      if (el !== deepFocus() || !eligible(el) || value(el) !== group.expected) return invalidate(group)
      if (el.isContentEditable) {
        if (!richInsert(group, data, cursor - group.prefix.length)) return invalidate(group)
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
      else if (accepted !== undefined) acknowledge(group, accepted)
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

  function release(discard = false,cause) {
    const slice = active
    if (!slice) return
    if (slice.group.terminal) discard = true
    if (slice.group.lock) {
      if (cause === 'interrupted' && !slice.group.lock.clicked)
        lockTip('焦点确认中断，已取消自动发送。请检查草稿后重新锁定')
      endLock(slice.group,cause)
      discard = true
    }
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
    if (!g.terminal && !slice.until && !slice.mode && useContext && !slice.scanning && (!slice.wordsAt || sent - slice.wordsAt > 10000)) {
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
          release(false,'interrupted')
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
          release(false,'interrupted')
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
      if (!slice.until && g.lock) {
        if (response.closed || response.done || slice.rtt < 0 || slice.rtt >= 1200)
          return stopLock(g.lock,null,'interrupted')
        // Use the time at which this focus was observed, never the later
        // response time. Slow replies must not extend the confirmation.
        slice.confirmedAt = stamp
        void drain(slice)
      }
      if (g.dead) return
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
    if (!active?.mode && active?.group.el === el &&
        (active.group.expected === value(el) || (active.group.lock?.clicked && value(el) === ''))) return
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
    if (group?.lock?.clicked && event && !event.isTrusted && value(el) === '') return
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
    if (g.lock?.clicked) return
    const points = selection(g.el)
    if (points && g.points && (points[0] !== g.points[0] || points[1] !== g.points[1])) manual()
  }
  // Shell editing keys do not necessarily produce an input event.
  on(window, 'keydown', event => {
    if (event.isTrusted && active?.group.terminal && !['Shift','Control','Alt','Meta'].includes(event.key))
      manual(event)
  }, true)
  on(window, 'keydown', toggleLock, true)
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
