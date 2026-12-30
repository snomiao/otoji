// ==UserScript==
// @name         随页听写 · Tab Dictation
// @namespace    http://127.0.0.1:17860/
// @version      1.19.81
// @description  正式版 · 可与开发版同时启用，开发版加载成功后本页正式版自动暂停。最近更新: 2026-12-30 · 确认两条不同消息后学习回复区域，减少朗读回声误触发。
// @match        https://*/*
// @match        http://*/*
// @run-at       document-start
// @inject-into  content
// @sandbox      DOM
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_removeValueChangeListener
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        window.close
// @grant        GM_openInTab
// @connect      127.0.0.1
// @connect      otoji.org
// ==/UserScript==

(() => {
  'use strict'
  /*__edition__*/
  if (typeof __tdHot !== 'undefined') {
    run(__tdHot, GM_addValueChangeListener, GM_registerMenuCommand, setTimeout, clearTimeout,
      typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined,
      typeof GM_removeValueChangeListener === 'function' ? GM_removeValueChangeListener : undefined)
  } else dictationEdition('prod', () => mountProduction(run))
  function run(__tdHot, GM_addValueChangeListener, GM_registerMenuCommand,
    setTimeout, clearTimeout, GM_xmlhttpRequest, GM_removeValueChangeListener) {
  const HUB = 'http://127.0.0.1:17860'
  const STATE = 'tab-dictation.live.v1'
  const STOP = 'tab-dictation.stop.v1'
  const SITES = 'tab-dictation.sites.v1'
  const onMicPage = () => location.origin + location.pathname === HUB + '/' ||
    (location.pathname === '/otoji/' && [location.origin+'/dictation',location.origin+'/dictation-dev'].includes(HUB)) /*__browser_home__*/
  const local = onMicPage()
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b => b.toString(16).padStart(2, '0')).join('')
  const now = () => Date.now()
  let closePanel, panelSession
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
  let browserSession = false
  const privateRelay = null

  // This shared marker carries only random IDs and an expiry. Candidate text
  // travels in a separate, authenticated envelope for this one lock and index.
  const LOCK = 'tab-dictation.lock.v1'
  const REWRITE = 'tab-dictation.rewrite.v1'
  const TITLE = 'tab-dictation.title.v1'
  const RECEIPT = 'tab-dictation.receipt.v1'
  const envelope = (nonce,index) => 'tab-dictation.out.' + nonce + '.' + index
  let ordinary = false, wakeMode = false, syncWake, focusTime = true
  let transform = null
  let sendDelay = 1500, cancelledFocus
  let sendMode = '', level = 1, autoSend = false, micOwner = local ? hot?.data.micOwner || '' : '', syncReading
  let autoInput = true, inputSince = 0
  // Re-read the shared switch at each delivery boundary. A suspended tab
  // can miss both edges of the switch and resume with its old editor intact.
  function inputAllowed(live = GM_getValue(STATE,null)) {
    return !!session && autoInput && live?.key === session && live.autoInput !== false &&
      (live.inputSince || 0) === inputSince
  }

  function inputSettings(status,previous) {
    const enabled = status.autoInput !== false
    const same = status.key && status.key === previous?.key
    const since = same ? (enabled && previous.autoInput === false ? status.at : previous.inputSince || 0) : 0
    const ordinary = enabled && (!status.wake || status.ordinary === true)
    const phraseOnly = ordinary && status.phraseSend === true && status.focusSend !== true
    const focusSend = ordinary && (status.focusSend === true || phraseOnly)
    const focusSince = focusSend && same && previous.focusSend && !!previous.phraseOnly === phraseOnly && previous.sendPhrase === status.sendPhrase && previous.sendMode === status.sendMode
      ? previous.focusSince : focusSend ? status.at : 0
    return {ordinary, autoInput:enabled, inputSince:since, autoSend:enabled && status.autoSend === true, phraseOnly, focusSend, focusSince,
      nameStyle:['kana','en'].includes(status.nameStyle) ? status.nameStyle : 'zh',
      autoNames:enabled && status.autoNames === true, wake:enabled && status.wake === true, wakeSend:enabled && status.wake === true && status.wakeSend === true}
  }

  // Wake commands can originate from a no-target journal entry. Ignore
  // delayed finals whose audio predates re-enabling automatic input.
  function onWake(node,name,fn,options) {
    if (name !== 'tab-dictation:wake-log') return on(node,name,fn,options)
    on(node,name,event => {
      if (!inputAllowed()) return
      if (inputSince) {
        let start
        try { start = JSON.parse(event.detail)?.start } catch { return }
        if (!Number.isFinite(start) || start <= inputSince) return
      }
      fn(event)
    },options)
  }

  function currentLock() {
    if (!autoInput) return null
    const item = GM_getValue(LOCK,null)
    return item && session && item.tag === session.slice(0,12) &&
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
      document.dispatchEvent(new CustomEvent('tab-dictation:lock-status',{detail:lock?.draft ? 'draft' : lock?.mode || ''}))
      if (lock) expiry = setTimeout(notice, Math.max(1, lock.until - now()))
    }
    hot?.signal.addEventListener('abort', () => clearTimeout(expiry), {once:true})
    GM_addValueChangeListener(LOCK,notice)
    const sounded = new Set()
    GM_addValueChangeListener(RECEIPT, (_name,_old,item) => {
      if (!session || hot?.signal.aborted || item?.tag !== session.slice(0,12) ||
          !(Math.abs(now() - item.at) < 10000)) return
      if (item.result === 'sent' && micOwner === session) {
        const key = item.target + '/' + item.index
        if (sounded.has(key)) return
        sounded.add(key)
        if (sounded.size > 256) sounded.delete(sounded.values().next().value)
        document.dispatchEvent(new CustomEvent('tab-dictation:cue',{detail:'send'}))
      }
      document.dispatchEvent(new CustomEvent('tab-dictation:receipt',{detail:JSON.stringify(item)}))
    })
    on(document,'tab-dictation:candidate',async event => {
      const lock = currentLock()
      if (!inputAllowed() || !crypto.subtle || !event.detail || event.detail.length > 8192) return
      try {
        const result = JSON.parse(event.detail)
        const {target,tab,page,index,mode} = result
        // Independent encrypted display receipt. It cannot authorize a send.
        if(result.processed && mode==='cloud' && result.raw && result.text && !lock?.paused &&
           /^[a-f0-9]{32}$/.test(target) && Number.isSafeInteger(index) && index>=0 && index<=1000000){
          const key=session,name=envelope('edit-'+target,index)
          const packet=await seal(await keyFor(key),name,{...result,at:now()})
          if(hot?.signal.aborted || key!==session || !inputAllowed())return
          GM_setValue(name,packet)
          setTimeout(()=>{if(GM_getValue(name,null)?.iv===packet.iv)GM_deleteValue(name)},30000)
          if(result.failed)return
        }
        if (lock?.draft || lock?.paused) return
        if (lock && !autoSend) {
          const live=GM_getValue(STATE,null)
          if (!lock.phraseOnly || !live?.phraseOnly || live.focusSince!==lock.since || live.level!==lock.level) return
        }
        if (!lock) {
          // A focus-bound result is addressed only to its random interval.
          // No destination lease, title, focus beacon or background authority.
          const live = GM_getValue(STATE,null)
          if (live?.focusSend === true && live.sendMode === mode && (!live.wake || live.ordinary) &&
              /^[a-f0-9]{32}$/.test(target) && Number.isSafeInteger(index) && index >= 0 && index <= 1000000) {
            const name = envelope('focus-'+target,index)
            const key = session
            const box = await seal(await keyFor(key),name,{...result,at:now()})
            const next = GM_getValue(STATE,null)
            if (hot?.signal.aborted || key !== session || !inputAllowed(next) || currentLock() ||
                next.focusSend !== true || next.focusSince !== live.focusSince || next.sendMode !== mode) return
            GM_setValue(name,box)
            setTimeout(() => { if (GM_getValue(name,null)?.iv === box.iv) GM_deleteValue(name) },30000)
          }
          if (mode !== 'cloud' || !result.rewrite || !result.text || result.raw === result.text) return
          const key = session
          const packet = await seal(await keyFor(key),REWRITE,{...result,at:now()})
          if (key !== session || currentLock() || hot?.signal.aborted) return
          GM_setValue(REWRITE,packet)
          setTimeout(() => {
            if (GM_getValue(REWRITE,null)?.iv === packet.iv) GM_deleteValue(REWRITE)
          },10000)
          return
        }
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
  const defaultWeights = '320210110'
  let wordWeights = defaultWeights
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
    active.wordRound = null
    active.wordsAt = 0
    active.observed = active.visible = active.hints = active.ranked = active.frequency = undefined
    active.terms = active.publicTerms = btoa('[]')
    active.sentTerms = active.sentPublic = undefined
  })
  async function reportWords(slice, terms, origin = location.origin) {
    if (local || location.origin === 'null' || !crypto.subtle) return
    const box = await seal(await keyFor(slice.key), REPORT, {origin, terms:terms.slice(0,1536)})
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
    if (!key || key !== session) transform = null
    sendDelay = delayMs(value?.sendDelay)
    focusTime = value?.focusTime !== false
    filterVoice = value?.filterVoice !== false
    const enabled = value?.autoInput !== false
    const since = value?.inputSince || 0
    const switched = enabled !== autoInput || since !== inputSince
    if (switched) {
      // Cancel outstanding wake commands even after a missed off/on pair.
      autoInput = false
      syncWake?.()
      transform = null
      inputSince = since
      autoInput = enabled
    }
    const wake = !!(enabled && key && value?.wake)
    if (wakeMode !== wake || switched || (wake && ordinary !== !!value?.ordinary)) {
      ordinary = !!value?.ordinary
      wakeMode = wake
      if (!active?.mode) release(true)
      fields = new WeakMap()
      if (remoteNonce) syncLock()
    }
    if(active?.group.lock && !active.group.lock.busy)active.group.lock.phrase=value?.sendPhrase
    const previousRule = level + '/' + autoSend
    level = Number.isInteger(value?.level) && value.level >= 0 && value.level <= 4 ? value.level : 1
    autoSend = !!(autoInput && key && level && value?.autoSend === true)
    sendMode = key && ['cloud','local'].includes(value.sendMode) ? value.sendMode : ''
    if (active?.group.lock?.focusOnly) {
      const l = active.group.lock
      if (!value?.focusSend || value.focusSince !== l.since || sendMode !== l.mode) release(true)
    } else if (active?.group.lock && key === session && key) {
      const l = active.group.lock
      if (!level || (l.phraseOnly && (!value.phraseOnly || value.focusSince!==l.since)) ||
          (l.busy && previousRule !== level + '/' + autoSend) || (l.mode !== sendMode && previousRule === level + '/' + autoSend)) release(true)
      else if (previousRule !== level + '/' + autoSend) {
        pausePin(active,l)
        if (active?.group.lock === l) {
          l.mode = sendMode
          l.phrase=value.sendPhrase
          l.phraseOnly=!!value.phraseOnly
          l.since=value.focusSince
          l.draft = (!autoSend && !l.phraseOnly) || !sendMode || !l.chat || !!active.group.expected
          writeLease(l)
        }
      }
    }
    const previous = [useContext, scope, topK, wordWeights].join()
    useContext = !!(key && value.context)
    scope = ['viewport', 'page', 'site'].includes(value?.scope) ? value.scope : 'site'
    topK = Math.min(128, Math.max(1, Number.parseInt(value?.topK, 10) || 128))
    wordWeights = typeof value?.wordWeights === 'string' && /^[0-3]{9}$/.test(value.wordWeights)
      ? value.wordWeights : defaultWeights
    const changed = previous !== [useContext, scope, topK, wordWeights].join()
    if (changed && active && !active.mode) {
      active.wordRound = null
      active.terms = active.sentTerms = active.frequency = undefined
      active.observed = active.visible = active.hints = active.ranked = undefined
      active.publicTerms = active.sentPublic = undefined
      monitorWords(active)
    }
    echo = key ? String(value.echo || '') : ''
    if (key === session && !stale) {
      syncWake?.()
      syncReading?.()
      refreshFocus()
      if (key && !active && !remoteNonce && !document.hidden && document.hasFocus()) reconcile()
      return
    }
    if (relay && session && !key) relay.reset()
    if (browserSession && !key) privateRelay?.reset()
    browserSession = !!(key && value?.browserSession)
    if (session !== key) { closePanel?.(); idleSince=0; pendingSpeech=null }
    session = key
    panelSession?.sync(key)
    syncWake?.()
    syncReading?.()
    resetWords(key)
    release(true)
    fields = new WeakMap()
    if (key) reconcile()
    else if (remoteNonce) syncLock()
    refreshFocus()
  }
  const RESUME_GATE = 'tab-dictation.resume-gate.v1'
  function resumeGate(source) {
    if (local || !session || validUntil<now() || suspended || blocked || hot?.signal.aborted || !foreground()) return
    const live=GM_getValue(STATE,null)
    if (live?.key!==session || !live.sleeping) return
    GM_setValue(RESUME_GATE,{source,tag:session.slice(0,12),at:now()})
  }
  GM_addValueChangeListener(STATE, (_name, _old, next) => {
    state(next)
    debug?.showSleep(next)
  })

  // Only hubs in this userscript's storage partition can negotiate a handoff.
  // The shared live key alone does not prove that this document owns the mic.
  function handoff() {
    const request = 'tab-dictation.handoff.v1'
    const released = request + '.released'
    const started = request + '.started'
    let owner = hot?.data.micOwner || ''
    let incoming, outgoing
    // An already recording pre-handoff dashboard would restart its socket if
    // the upgrade remounted it. Defer that update until capture has stopped.
    let deferred
    if (hot && !hot.production && !document.documentElement?.dataset.tabDictationHandoff) {
      on(document,'tab-dictation:update',event => {
        if (!owner || document.documentElement?.dataset.tabDictationHandoff) return
        let update
        try { update = JSON.parse(event.detail) } catch { return }
        if (!update?.files?.includes('public/app.js')) return
        event.stopImmediatePropagation()
        deferred = event.detail
      },true)
    }
    hot?.dispose(data => { data.micOwner = owner })
    const fresh = (msg,ms) => msg && Math.abs(now() - msg.at) < ms
    const live = () => GM_getValue(STATE,null)
    on(document,'tab-dictation:check-owner',event => {
      const current = live()
      if (fresh(current,15000) && current.key && current.key!==owner) event.preventDefault()
    })
    on(document,'tab-dictation:claim',event => {
      const current = live()
      outgoing = incoming = null
      if (!fresh(current,15000) || !current.key || current.key === owner) return
      event.preventDefault()
      incoming = {ticket:id(),tag:current.key.slice(0,12),at:now()}
      GM_setValue(request,incoming)
    })
    GM_addValueChangeListener(request,(_name,_old,msg) => {
      if (!owner || !fresh(msg,5000) || owner !== live()?.key ||
          GM_getValue(request,null)?.ticket !== msg.ticket || msg.tag !== owner.slice(0,12) || !/^[0-9a-f]{32}$/.test(msg.ticket)) return
      outgoing = msg
      document.dispatchEvent(new Event('tab-dictation:stop'))
      if (owner || live()?.key) { outgoing = null; return }
      const detail = document.getElementById('detail')
      if (detail) detail.textContent = '麦克风已释放，正在等待新标签页接手。'
      GM_setValue(released,{ticket:msg.ticket,at:now()})
    })
    GM_addValueChangeListener(released,(_name,_old,msg) => {
      if (!incoming || msg?.ticket !== incoming.ticket || !fresh(msg,5000)) return
      const pending = incoming
      // Let the previous socket finish its close handshake before reconnecting.
      setTimeout(() => {
        if (incoming === pending && !live()?.key)
          document.dispatchEvent(new Event('tab-dictation:released'))
      },250)
    })
    on(document,'tab-dictation:started',() => {
      if (owner && incoming && live()?.key === owner)
        GM_setValue(started,{ticket:incoming.ticket,tag:owner.slice(0,12),at:now()})
      incoming = null
    })
    on(document,'tab-dictation:cancel-claim',() => {
      if (incoming && GM_getValue(request,null)?.ticket === incoming.ticket) GM_setValue(request,null)
      incoming = null
    })
    GM_addValueChangeListener(started,(_name,_old,msg) => {
      if (owner || !outgoing || outgoing.ticket !== msg?.ticket || !fresh(msg,5000) ||
          live()?.key?.slice(0,12) !== msg.tag || !onMicPage()) return
      outgoing = null
      const detail = document.getElementById('detail')
      if (detail) detail.textContent = '已交给新标签页听写。若浏览器未自动关闭此页，可直接关闭。'
      window.close()
    })
    return status => {
      if (status.key) owner = status.key
      else if (status.old === owner) {
        owner = ''
        if (deferred && !outgoing) {
          const detail = deferred
          deferred = null
          queueMicrotask(() => document.dispatchEvent(new CustomEvent('tab-dictation:update',{detail})))
        }
      }
    }
  }

  if (local) {
    const noteOwner = handoff()
    if(hot && !hot.production){
      // A quiet lease is valid only for this manager's current owner.
      // No waveform, recognition or page context is shared with the loader.
      on(document,'tab-dictation:quiet',event=>{
        let status
        try{status=JSON.parse(event.detail)}catch{return}
        if(!micOwner || status?.key!==micOwner || typeof status.quiet!=='boolean' ||
           GM_getValue(STATE,null)?.key!==micOwner)return
        GM_setValue('tab-dictation.quiet.v1',{key:micOwner,at:now(),quiet:status.quiet})
      })
    }
    GM_addValueChangeListener(RESUME_GATE,(_name,_old,item)=>{
      if (!item || !session || session!==micOwner || hot?.signal.aborted || validUntil<now() ||
          item.tag!==session.slice(0,12) || !Number.isFinite(item.at) || Math.abs(now()-item.at)>2000 ||
          !['click','focus'].includes(item.source)) return
      const live=GM_getValue(STATE,null)
      if (live?.key===session && live.sleeping)
        document.dispatchEvent(new CustomEvent('tab-dictation:resume-gate',{detail:item.source}))
    })
    GM_addValueChangeListener(STOP, (_name, _old, tag) => {
      if (session && session.slice(0, 12) === tag) document.dispatchEvent(new Event('tab-dictation:stop'))
    })
    on(document, 'tab-dictation:state', event => {
      let status
      try { status = JSON.parse(event.detail) } catch { return }
      if (!status || now() - status.at > 5000) return
      noteOwner(status)
      micOwner = status.key || ''
      const previous = GM_getValue(STATE, null)
      if (!status.key && previous?.key !== status.old) return
      if (status.key !== previous?.key || (previous?.context && previous.scope === 'site' &&
          (!status.context || status.scope !== 'site'))) GM_setValue(SITES, null)
      if (status.key !== previous?.key) {
        GM_setValue(REPORT, null)
        GM_setValue(TITLE, null)
        GM_setValue(EXCLUDED, null)
      }
      const next = {key: status.key, at: status.at, browserSession:status.browserSession===true, sleeping:!!status.sleeping,
        wakePhase:['on','light','deep','word','loading','disabled'].includes(status.wakePhase)?status.wakePhase:'', echo: status.echo, context: status.context,
        voiceRouting:status.voiceRouting===true,voiceRoute:typeof status.voiceRoute==='string'?status.voiceRoute.slice(0,60):'',
        voicePTT:['F8','F9','Space','KeyV'].includes(status.voicePTT)?status.voicePTT:'',
        holdPolish:status.holdPolish===true, scope:status.scope, wordWeights:status.wordWeights, topK:status.topK, sendMode:status.sendMode, level:status.level, sendDelay:delayMs(status.sendDelay), sendPhrase:status.sendPhrase,
        focusTime:status.focusTime !== false, filterVoice:status.filterVoice !== false, ...inputSettings(status,previous)}
      GM_setValue(STATE, next)
      if (!next.autoInput && next.key && GM_getValue(LOCK,null)?.tag === next.key.slice(0,12)) GM_deleteValue(LOCK)
      state(next)
    })
    const install = () => {
      document.documentElement.dataset.tabDictationVersion = '1.19.81'
      if(privateRelay)document.documentElement.dataset.tabDictationBrowser='1'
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
    if (browserSession) return privateRelay ? privateRelay(path,key,headers,complete,current) : complete(0)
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
    if (!inputAllowed() || !slice || slice.group !== group || group.dead || !slice.id || slice.key !== session ||
        slice.until || deepFocus() !== el || !samePage() || !eligible(el) ||
        terminalScreen(el) !== group.terminal || el.value !== group.expected) return
    const previous = group.pasted || ''
    const text = slice.text
    const valid = text.startsWith(previous)
    const suffix = valid ? quietVoice(text.slice(previous.length)) : ''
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
    recordDelivery(slice.id,text)
  }


  function slackEditor(el) {
    return location.hostname === 'app.slack.com' && /^\/client\/[^/]+\/[^/]+\/?$/.test(location.pathname) &&
      el.matches('.ql-editor[data-qa="texty_input"][contenteditable="true"]') &&
      el.closest('.p-workspace__input .c-wysiwyg_container')
  }

  function slackButton(el, inspect = false) {
    const scope = slackEditor(el)
    if (!scope || scope.querySelectorAll('.ql-editor').length !== 1 ||
        scope.parentElement.querySelector('[data-file-id],[data-attachment],[data-qa*="attachment"],[data-qa*="upload_preview"],.c-files_container,[data-private]') ||
        el.querySelector('img,video,audio,object,iframe,[contenteditable="false"]')) return null
    const buttons = scope.querySelectorAll('button[data-qa="texty_send_button"]')
    const button = buttons[0]
    if (buttons.length !== 1 || button.type === 'submit' && button.form ||
        button.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]') ||
        (!inspect && (button.disabled || button.closest('[disabled],[aria-disabled="true"]'))) ||
        !button.classList.contains('c-wysiwyg_container__button--send')) return null
    const r = button.getBoundingClientRect()
    if (inspect && r.width >= 6 && r.height >= 6 && inView(r)) return button
    if (r.width < 6 || r.height < 6 || !inView(r) || getComputedStyle(button).pointerEvents === 'none') return null
    return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) ? button : null
  }

  // Keep a single plain paragraph and the selection in any other focused editor.
  function slackInsert(el,text,caret) {
    const p = el.firstElementChild
    if (!p || p.tagName !== 'P' || el.childNodes.length !== 1 || p.querySelector(':not(br)') ||
        /[\r\n]/.test(text)) return false
    const node = document.createTextNode(text)
    p.replaceChildren(node)
    if (deepFocus() === el && document.hasFocus()) window.getSelection()?.collapse(node,caret)
    return true
  }

  function pinned(el) {
    const l = active?.group.lock
    return !!l && !l.focusOnly && l.el === el && l.key === session && samePage() && currentLock()?.nonce === l.nonce
  }

  function eligible(el, routed = false, late = false, visualOnly = false, named = false) {
    if ((relay && !crypto.subtle) || !el?.isConnected || (!routed && !pinned(el) && (!document.hasFocus() || document.visibilityState !== 'visible'))
      || suspended || blocked || (named==='idle' ? false : named ? !routeKey() : !session || validUntil < now())
      || (!visualOnly && (composing || (el === editing && now() < resumeAt)))) return false
    if (el.tagName === 'INPUT') {
      if (!['text', 'search', 'url', 'email', 'tel'].includes(el.type)) return false
    } else if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false
    if (el.readOnly || el.matches(':disabled') || privateEditor(el) || !frameVisible()) return false
    const terminal = terminalScreen(el)
    if (el.classList.contains('xterm-helper-textarea') && !terminal) return false
    // xterm briefly fills its transparent proxy before consuming an input.
    // Only the existing visual anchor may survive that transient value.
    const heldProxy = visualOnly && !named && debug?.held===el && (composing || el===editing)
    if (terminal && (privateEditor(terminal) || (!heldProxy && el.value) || !terminal.closest('.xterm.focus'))) return false
    const surface = terminal || el
    if (surface.checkVisibility && !surface.checkVisibility({checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true})) return false
    const style = getComputedStyle(surface)
    if (style.visibility !== 'visible' || style.opacity === '0' ||
        (style.webkitTextSecurity && style.webkitTextSecurity !== 'none')) return false
    const r = surface.getBoundingClientRect()
    if (late) return r.width >= 6 && r.height >= 6
    if (r.width < 6 || !inView(r)) return false
    const x = (Math.max(r.left, 0) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(r.top, 0) + Math.min(innerHeight, r.bottom)) / 2
    const root = surface.getRootNode()
    const hit = root.elementFromPoint?.(x, y)
    return !!hit && surface.contains(hit)
  }

  function dotPage() {
    return location.origin==='https://chatgpt.com' &&
      /^\/dots\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}~[a-f\d]{32}\/?$/i.test(location.pathname)
  }

  function sendControl(el,routed = false,inspect = false,namedRoute = false) {
    const fixed = routed || pinned(el)
    // Resolve again at dispatch time. Never guess from icon shape or button order.
    if (!el || (deepFocus() !== el && !fixed) || !eligible(el,routed,false,false,namedRoute) || (el.tagName === 'INPUT' && el.type !== 'text')) return null
    if (location.hostname === 'app.slack.com') return slackButton(el,inspect)
    const form = el.closest('form')
    // ChatGPT keeps dormant file inputs in its text composer even when
    // there is no attachment. Match its form and editor on the exact origin
    // before classifying those controls; other sites retain the generic rule.
    const chatgpt = location.origin === 'https://chatgpt.com' &&
      form?.hasAttribute('data-chatgpt-composer') && el.isContentEditable &&
      el.hasAttribute('data-composer-markdown') && el.getAttribute('role') === 'textbox'
    const dormantPicker = field => chatgpt && field.tagName === 'INPUT' && field.type === 'file' &&
      field.form === form && getComputedStyle(field).display === 'none' && field.files?.length === 0
    const chatgptPicker = button => chatgpt && button.tagName === 'BUTTON' && button.type === 'button' &&
      button.hasAttribute('data-composer-navigation-target') &&
      /^(?:add (?:files|photos)(?: and more)?|添加文件等内容)$/i.test(button.getAttribute('aria-label') || '')
    if ((!el.isContentEditable && el.form !== form) || (el.hasAttribute('form') && !form)) return null
    const buttons = 'button,[role="button"],input[type="submit"]'
    // Dot uses a formless composer nested in a five-level editor wrapper.
    // Never widen the ancestor search or accept sibling controls on other sites.
    const dot = !form && dotPage() &&
      el.isContentEditable && el.getAttribute('role')==='textbox' &&
      /^(?:消息|訊息|message|メッセージ)$/i.test(el.getAttribute('aria-label')||'')
    let scope = form || el.parentElement
    for(let depth=1;!form && depth<(dot?5:2) && scope && !scope.querySelector(buttons);depth++)
      scope = scope.parentElement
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
      if (field !== el && !(field.tagName === 'INPUT' && field.type === 'submit') && !dormantPicker(field)) return null
    }

    const named = /^(?:send(?: (?:a )?message)?|发送(?:消息|信息)?|發送(?:消息|訊息)?|傳送(?:訊息|消息)?|(?:メッセージを)?送信)$/i
    const marked = /^(?:(?:chat|composer)-)?send(?:-message)?-button$/i
    let result = null
    const controls = scope.querySelectorAll(buttons)
    if (!form && controls.length !== (dot?3:1)) return null
    const add = /^(?:添加文件等内容|新增檔案等內容|add (?:files|photos)(?: and more)?|ファイルなどを追加)$/i
    const dictate = /^(?:听写|聽寫|dictate|音声入力)$/i
    let hasAdd=false, hasDictate=false
    for (const button of controls) {
      if (button === el || el.contains(button) || button.contains(el) ||
          (button.tagName === 'INPUT' && button.type !== 'submit') ||
          (button.form !== undefined && button.form !== form) || button.closest('form') !== form ||
          button.closest('a[href],[role="link"],[formaction],[formtarget],[formmethod],[popovertarget],[aria-haspopup]')) return null
      for (let parent = button.parentElement; parent && parent !== scope; parent = parent.parentElement) {
        if (risky(parent)) return null
      }
      // Never select the attachment menu, even if it has a nearby Send
      // button. If the menu is open or the control changes, fail closed.
      if (chatgptPicker(button)) {
        if (button.getAttribute('aria-expanded') !== 'false') return null
        continue
      }
      if (risky(button) || (chatgpt &&
          /(?:remove|cancel|移除|删除|取消|削除).*(?:file|attach|文件|附件|添付)/i.test(button.getAttribute('aria-label') || ''))) return null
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
      if(dot){
        if(button.tagName!=='BUTTON' || button.type!=='button' || button.hasAttribute('form') ||
           !button.getAttribute('aria-label')?.trim() || button.getAttribute('aria-expanded')==='true' ||
           button.closest('[hidden],[inert],[aria-hidden="true"],[aria-busy="true"]'))return null
        if(!marker && !hasAdd && labels.every(label=>add.test(label))){hasAdd=true;continue}
        if(!marker && !hasDictate && labels.every(label=>dictate.test(label))){hasDictate=true;continue}
        if(!labels.length || labels.some(label=>!named.test(label)))return null
      }
      if (!marker && !labels.some(text => named.test(text))) {
        if (!form || button.type === 'submit' || labels.some(unsafe)) return null
        continue
      }
      if (result || labels.some(text => !named.test(text)) || button.isContentEditable ||
          (chatgpt && (button.tagName !== 'BUTTON' || button.type !== 'submit' || !labels.length))) return null
      result = button
    }
    if (dot && (!hasAdd || !hasDictate)) return null
    if (!result?.isConnected ||
        result.closest('[hidden],[inert],[data-private],[aria-hidden="true"],[aria-busy="true"],[data-no-dictation]')) return null
    // An empty composer may disable its button. This identity check never
    // authorizes a click: both preview and dispatch require normal resolution.
    if (!inspect && (result.disabled || result.matches(':disabled') || result.closest('[disabled],[aria-disabled="true"]'))) return null
    if (result.checkVisibility && !result.checkVisibility({checkOpacity:true, checkVisibilityCSS:true, contentVisibilityAuto:true})) return null
    const style = getComputedStyle(result)
    if (style.visibility !== 'visible' || (!inspect && style.pointerEvents === 'none') || Number(style.opacity) <= 0) return null
    const r = result.getBoundingClientRect()
    if (!(r.width >= 6 && r.height >= 6 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)) return null
    if (inspect) return result
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
    for (let node = result; node;) {
      const root = node.getRootNode()
      const hit = root.elementFromPoint?.(x, y)
      if (!hit || !node.contains(hit)) return null
      node = root.host
    }
    return fixed || (document.hasFocus() && document.visibilityState === 'visible' && deepFocus() === el) ? result : null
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

  function focusControl(el,text) {
    if (local || window !== window.top || !crypto.subtle || !sendMode || (wakeMode && !ordinary) || text !== '' ||
        cancelledFocus === el || terminalScreen(el) || !foreground() || currentLock()) return
    const state = GM_getValue(STATE,null)
    if (!inputAllowed(state) || state.focusSend !== true || (state.wake && !state.ordinary) || state.sendMode !== sendMode) return
    const button = sendControl(el,false,true)
    // Some chat apps mount Send only after the first edit. Only an explicit
    // phrase can use this path. Never grant a timer permission to a future button.
    const deferred = !button && state.phraseOnly && !!state.sendPhrase &&
      (el.closest?.('form,[data-qa="message_input"],[data-chatgpt-composer]') ||
        /^(?:message|消息|訊息|メッセージ)$/i.test(el.getAttribute('aria-label')||''))
    if (button || deferred) return {button,since:state.focusSince,phraseOnly:state.phraseOnly,phrase:state.sendPhrase}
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
    return {el, expected: text, points, focusControl:focusControl(el,text), prefix: text.slice(0, a), suffix: text.slice(b),
      owner:el.parentElement, form:el.form, label:el.getAttribute('aria-label'),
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
  const scopeName = () => ({viewport:'可见区域', page:'激活页', site:'同源网站'})[scope]

  function pageWords(viewport = scope === 'viewport', cloud = false, peer = false) {
    if (!useContext || !document.body || local || ((!peer || cloud) && (!document.hasFocus() || document.hidden))) return []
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
    for (const {terms, factor = 1} of pages) {
      if (!factor) continue
      for (const [word, count] of terms) {
        const key = word.toLowerCase()
        const prior = totals.get(key)
        if (prior) prior[1] += count * factor
        else totals.set(key, [word, count * factor])
      }
    }
    return [...totals.values()].sort((a,b) => b[1]-a[1])
  }

  const queryWords = 'tab-dictation.words-query.v1'
  const replyWords = 'tab-dictation.words-reply.v1'
  const factorAt = (row,col) => [0,1,2,4][wordWeights[row*3+col]]
  const visibilityRow = () => document.hidden ? 2 : document.hasFocus() ? 0 : 1
  const sharing = token => token && token === session && !blocked && !suspended && !hot?.signal.aborted &&
    useContext && scope === 'site' && validUntil >= now() && /^https?:\/\//.test(location.origin)

  // Query only already-open documents. Tickets expire even if a background
  // tab's event loop was frozen. No URLs or vocabulary in plaintext storage.
  async function collectWords(slice) {
    const round = slice.wordRound
    if (!round || !sharing(slice.key) || visibilityRow() !== 0) return
    const ticket = round.ticket = pack(crypto.getRandomValues(new Uint8Array(16)))
    round.at = now()
    const box = await seal(await keyFor(slice.key),queryWords,{
      ticket,at:round.at,slot:round.slot,page:round.page,weights:wordWeights
    })
    if (active === slice && round === slice.wordRound && sharing(slice.key)) GM_setValue(queryWords,box)
  }

  if (!local && typeof window !== 'undefined' && window === window.top) {
    GM_addValueChangeListener(queryWords,async (_,old,box,remote) => {
      const token = session
      if (!remote || !box || !sharing(token)) return
      try {
        const key = await keyFor(token)
        const q = await openBox(key,queryWords,box)
        if (active?.wordRound?.ticket === q.ticket || q.weights !== wordWeights || Math.abs(now()-q.at)>4000) return
        const {origin,pathname,search='',hash=''} = location
        const slot = await wordDigest(token,origin)
        const page = await wordDigest(token,origin+pathname+search+hash)
        const col = slot !== q.slot ? 2 : page === q.page ? 0 : 1
        const row = visibilityRow()
        if ((!factorAt(row,col) && (col !== 1 || !factorAt(2,1))) || !sharing(token) || q.weights !== wordWeights) return
        const skip = await readExclusions(token)
        const terms = !factorAt(row,col) ? [] : pageWords(row===1,false,true).filter(([word])=>!skip.has(word.toLowerCase()))
        const reply = await seal(key,replyWords,{ticket:q.ticket,origin,page,row,terms})
        if (sharing(token) && wordWeights === q.weights && visibilityRow() === row && now()-q.at<=4000)
          GM_setValue(replyWords,reply)
      } catch { /* unrelated or expired session */ }
    })
    GM_addValueChangeListener(replyWords,async (_,old,box) => {
      const slice = active, round = slice?.wordRound
      if (!round?.ticket || !box || !sharing(slice.key) || visibilityRow() !== 0) return
      try {
        const {ticket,origin,page,row,terms} = await openBox(await keyFor(slice.key),replyWords,box)
        if (active !== slice || round !== slice.wordRound || ticket !== round.ticket || now()-round.at>4000 ||
            !sharing(slice.key) || visibilityRow() !== 0 || ![0,1,2].includes(row) || terms.length>128) return
        const col = origin !== location.origin ? 2 : page === round.page ? 0 : 1
        const factor = factorAt(row,col)
        const prior = round.pages.get(page)
        if ((!factor && (!prior || col !== 1)) || (prior?.live && prior.factor >= factor) || (!prior && round.pages.size>=64)) return
        round.pages.set(page,{terms,factor,live:true})
        slice.frequency = new Map(rankPages(round.pages.values()).filter(round.allowed))
        prioritize(slice)
        void reportWords(slice,terms,origin).catch(()=>{})
      } catch { /* unrelated or expired session */ }
    })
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
    const next = [{page,terms}, ...pages.filter(p => p.page !== page && p.terms.length)]
    if (JSON.stringify(next) !== JSON.stringify(pages)) {
      const sealed = await seal(key, origin, next)
      if (active !== slice || scope !== 'site' || !useContext || slice.key !== session ||
          document.hidden || !document.hasFocus()) return terms
      const latest = GM_getValue(SITES, null) || {}
      delete latest[slot]
      const kept = Object.entries(latest).slice(-11)
      GM_setValue(SITES, {...Object.fromEntries(kept), [slot]:sealed})
    }
    const snapshots = new Map(next.map((item,i)=>[item.page,{
      terms:item.terms, factor:i ? factorAt(2,1) : factorAt(visibilityRow(),0), live:!i
    }]))
    slice.wordRound = {slot,page,pages:snapshots}
    return rankPages(snapshots.values())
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

  // Generated by scripts/pinyin.cjs. Syllable groups use the primary reading without tone.
  /* pinyin-pro data
MIT License

Copyright (c) 2022-present zh-lx

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
  */
  const syllables = '㑇㤘伷侜僽冑周呪咒咮啁喌噣嚋妯婤宙州帚徟昼晝晭洲淍炿烐珘甃疛皱皺盩睭矪碡箒籀籒籕粙粥紂縐纣绉肘胄舟荮菷葤薵詋謅譸诌诪賙赒軸輈輖轴辀週郮酎銂霌駎駲騆驟骤鯞鵃鸼|㑊一乁乂义乊乙乛亄亦亿仡以仪伇伊伿佁佚佾侇依俋倚偯儀億兿冝刈劓劮勚勩匇匜医吚呓呭呹咦咿唈噫囈圛圯坄垼埶埸墿壱壹夁夷奕姨媐嫕嫛嬄嬑嬟宐宜宧寱寲屹峄峓崺嶧嶬嶷已巸帟帠幆庡廙异弈弋弌弬彛彜彝彞役忆忔怈怡怿恞悒悘悥意憶懌懿扅扆抑拸挹揖撎攺敡敼斁旑旖易昳晹暆曀曎杙杝枍枻柂栘栧桋棭椅椬椸榏槸檍檥檹欭歝殔殪殹毅毉沂沶泆洟洢浂浥浳渏湙溢漪潩澺瀷炈焲熠熤熪熼燚燡燱狋猗獈玴珆瑿瓵畩異疑疫痍痬瘗瘞瘱癔益眙睪瞖矣礒祎禕移稦穓竩笖篒簃籎縊繄繶繹绎缢羛羠義羿翊翌翳翼耴肄肊胰膉臆舣艗艤艺芅苅苡苢荑萓萟蓺薏藙藝蘙虉蚁蛜蛡蛦蜴螔螘螠蟻衣衤衪袘袣裔裛裿褹襼觺訲訳詍詒詣誃誼謻譩譯議讉讛议译诒诣谊豙豛豷貖貤貽贀贻跇跠踦軼輢轙轶辷迆迤迱迻逘逸遗遺邑郼鄓酏醫醳醷釔釴鈘鈠鉯銥鎰鏔鐿钇铱镒镱阣隿霬頉頤頥顊顗颐飴饐饴駅驛驿骮鮧鮨鯣鳦鴺鶂鶃鶍鷁鷊鷖鷧鷾鸃鹝鹢鹥黓黟黳齮齸|㕮㳇乀乶付伏伕俌俘俛俯偩傅冨凫刜副匐呋呒咈咐哹嘸坿垘复夫妇妋姇娐婏婦媍嬔孚孵富尃岪峊巿帗幅幞府弗弣彿復怤怫懯扶抚拂拊捬撫敷斧旉服枎柎柫栿桴棴椨椱榑氟泭洑浮涪滏澓炥烰焤父玞玸琈甫甶畉畐癁盙砆砩祓祔福禣秿稃稪竎符笰筟箙簠粰糐紨紱紼絥綍綒緮縛绂绋缚罘罦翇肤胕腐腑腹膚艀艴芙芣苻茀茯荂荴菔萯葍蕧虙蚥蚨蚹蛗蜅蜉蝜蝠蝮衭袚袝袱複褔襆襥覄覆訃詂諨讣豧負賦賻负赋赙赴趺跗踾輔輹輻辅辐邞郙郛鄜酜釜釡鈇鉘鉜鍑鍢阜阝附韍韨頫颫馥駙驸髴鬴鮄鮒鮲鰒鲋鳆鳧鳬鳺鴔鵩鶝麩麬麱麸黻黼|㘎丆佄傼兯函凾厈含哻唅喊圅垾娢嫨寒屽崡嵅悍憨憾扞捍撖撼旱晗晘暵梒椷汉汗浛浫涆涵漢澏瀚焊焓熯爳猂琀甝皔睅筨罕翰肣莟菡蔊蚶蛿蜬蜭螒譀谽豃輚邗邯酣釬銲鋎鋡閈闬雗韓韩頇頷顄顸颔馠馯駻魽鶾鼾|㙍亸凙刴剁剟剫咄哆哚喥嚉嚲垛垜埵堕墮墯多夛夺奪奲媠尮崜惰憜挅挆掇敓敚敠敪朵朶柮桗椯毲沲畓痥綞缍舵裰趓跥跺踱躱躲軃鈬鐸铎陊陏飿饳鵽|㙘仸倄偠傜吆咬喓嗂垚堯夭妖姚婹媱宎尧尭岆峣崾嶢嶤幺徭愮抭揺搖摇摿暚曜杳枖柼楆榚榣殀殽溔滧烑熎燿爻狕猺獟珧瑤瑶眑矅磘祅穾窅窈窑窔窯窰筄繇纅耀肴腰舀艞苭药葯葽蓔薬藥蘨袎要覞訞詏謠謡讑谣軺轺遙遥邀邎鎐钥铫闄靿顤颻飖餆餚騕鰩鱙鳐鴁鴢鷂鷕鹞鼼齩|㙦些亵伳偕偞偰僁写冩劦勰协協卨卸嗋噧嚡垥塮夑奊娎媟孈寫屑屟屧峫嶰廨徢恊愶懈拹挟挾揳携撷擕擷攜斜旪暬械楔榍榭歇泄泻洩渫澥瀉瀣灺炧炨烲焎熁燮燲爕獬瑎祄禼糏紲絏絬綊緤緳縀繲纈绁缬缷翓胁脅脇脋膎薢薤藛蝎蝢蟹蠍蠏衺褉褻襭諧謝讗谐谢躞躠邂邪靾鞋鞢鞵韰齂齘齛齥龤|㛃丯介借倢偼傑刦刧刼劫劼卩卪吤唶喈喼嗟堦堺姐婕媎媘媫嫅孑寁尐屆届岊岕崨嵥嶻巀幯庎徣悈戒截拮捷接掲掶揭搩擑擮昅杢杰桀桝椄楐楬楶榤檞毑洁湝滐潔煯犗狤玠琾界畍疌疖疥痎癤皆睫砎碣礍秸稭竭節結絜结羯脻节芥莭菨蓵藉蚧蛣蛶蜐蝔蠘蠞蠽街衱衸袺裓褯解觧訐詰誡誱謯讦诘诫踕迼鉣鍻鎅镼阶階鞂鞊頡颉飷骱魪鮚鲒鶛|㛚仝佟僮勭同哃嗵峂峝庝彤恸慟憅捅晍曈朣桐桶樋橦氃浵潼炵烔燑犝狪獞痌痛眮瞳砼秱穜童筒筩粡絧統綂统膧茼蓪蚒衕詷赨通酮鉖鉵銅铜餇鮦鲖|㛹偏囨媥楄楩片犏篇翩胼腁覑諞谝貵賆蹁鍂駢騈騗騙骈骗骿魸鶣|㟃丝亖伺似佀価俟俬儩兕凘厮厶司咝嗣嘶噝四姒娰媤孠寺巳廝思恖撕斯杫柶楒榹死汜泀泗泤洍洠涘澌瀃燍牭磃祀禗禠禩私竢笥糹絲緦纟缌罳耜肂肆蕬蕼虒蛳蜤螄蟖蟴覗貄釲鈶鈻鉰銯鋖鍶鐁锶颸飔飤飼饲駟騃騦驷鷥鸶鼶|㠇丩久乆九乣倃僦勼匓匛匶厩咎啾奺就廄廏廐慦捄揂揪揫摎救旧朻杦柩柾桕樛欍殧汣灸牞玖疚究糺糾紤纠臼舅舊舏萛赳酒镹阄韭韮鬏鬮鯦鳩鷲鸠鹫麔齨|㠓儚冡勐夢夣孟尨幪懜懞懵掹擝曚朦梦橗檬氋溕濛猛獴甍甿癦盟瞢矇矒礞艋艨莔萌蒙蕄虻蜢蝱蠓鄳鄸錳锰霥霿靀顭饛鯍鯭鸏鹲鼆|㥄令伶凌刢另呤囹坽夌姈婈孁岭岺崚嶺彾掕昤朎柃棂櫺欞泠淩澪灵炩燯爧狑玲琌瓴皊砱祾秢竛笭紷綾绫羐羚翎聆舲苓菱蓤蔆蕶蘦蛉衑袊裬詅跉軨輘酃醽鈴錂铃閝陵零霊霗霛霝靈領领駖魿鯪鲮鴒鸰鹷麢齡齢龄龗|㧐倯傱凇娀宋崧嵩嵷庺忪怂悚愯慫憽松枀枩柗梥楤檧淞濍硹竦耸聳菘訟誦讼诵送鎹頌颂餸駷鬆|㧑会僡儶匯卉咴喙嘒噅噕嚖囘回囬圚婎媈嬒寭屶屷幑廻廽彗彙彚徻徽恚恛恢恵悔惠慧憓懳拻挥揮撝晖晦暉暳會楎槥橞檅檓櫘毀毁毇汇泋洃洄浍湏滙潓濊瀈灰灳烠烣烩煇燬燴獩珲璤璯痐睳瞺硊禈秽穢篲絵繢繪绘缋翙翚翬翽芔茴荟蔧蕙薈薉藱蘳虺蚘蛔蛕蜖蟪袆褘詯詼誨諱譓譭譿讳诙诲豗賄贿輝辉迴逥鏸鐬闠阓隓隳靧頮顪颒餯鮰鰴麾|㧟侩儈凷哙噲圦块塊墤巜廥快擓旝欳澮狯獪筷糩脍膾蒯郐鄶駃鱠鲙|㫰㮾勆啷埌塱嫏崀廊斏朖朗朤桹榔樃欴浪烺狼琅瑯硠稂筤艆莨蒗蓈蓢蜋螂誏躴郎郒郞鋃鎯锒閬阆|㬊唤喚喛嚾圜堚奂奐孉宦寏寰峘嵈幻患愌懽换換擐攌桓梙槵欢歓歡洹浣涣渙漶澣澴烉焕煥狟獂獾环瑍環瓛痪瘓睆糫綄緩繯缓缳羦肒荁萈萑藧讙豢豲貆貛轘逭還郇酄鍰鐶锾镮闤阛雈驩鬟鯇鯶鰀鲩鴅鵍鹮|㬎仙仚伭佡僊僩僲僴先冼县咁咞咸哯啣嗛嘕垷塪奾妶姭姺娊娴娹婱嫌嫺嫻嬐宪尟尠屳岘峴崄嶮幰廯弦忺憪憲憸挦掀搟撊撏攇攕显晛暹杴枮橌橺櫶毨氙涀涎湺澖瀗灦烍燹狝猃献獫獮獻玁现珗現甉痫癇癎県睍礥祆禒秈稴筅箲籼粯糮絃絤綫線縣繊纎纖纤线缐羡羨胘腺臔臽舷苋苮莧莶薟藓藖蘚蚬蚿蛝蜆衔衘褼襳誢誸諴譣豏賢贒贤赻跣跹蹮躚輱酰醎銑銛銜銽鋧錎鍁鍌鑦铣铦锨閑閒闲限陥险陷険險霰韅韯韱顕顯餡馅馦鮮鱻鲜鶱鷳鷴鷼鹇鹹麙麲鼸|㬚伡俥偖勶唓坼屮彻徹扯掣撤撦澈烢爡瞮砗硨硩聅莗蛼车迠頙|㭎冈冮刚剛堈堽岗岡崗戅戆掆摃杠棡槓港焵焹牨犅疘矼筻綱纲缸罁罡肛釭鋼鎠钢鿍|㭕䓛伹佉佢刞劬匤区區厺去取呿坥娶屈岖岨岴嶇忂憈戵抾敺斪曲朐欋欔氍浀淭渠灈煀爠璖璩癯瞿磲祛竘竬筁籧粬紶絇翑耝胊胠臞菃葋蕖蘧蛆蛐蝺螶蟝蠷蠼衐衢袪覰覷覻觑詓詘誳诎趋趍趣趨躣躯軀軥鑺閴闃阒阹駆駈驅驱髷魼鰸鱋鴝鶌鸜鸲麮麯麴麹黢鼁鼩齲龋|㰀丽例俐俚俪傈儮儷凓刕利剓剺劙力励勵历厉厘厤厯厲叓吏呖哩唎唳喱嚟嚦囄囇坜塛壢娌娳婯嫠孋孷屴岦峢峲巁廲悡悧悷慄戾搮擽攊攦攭斄暦曆曞朸李枥栃栎栗栛梨梩梸棃棙樆檪櫔櫟櫪欐欚歴歷沥沴浬涖溧漓澧濿瀝灕爄爏犁犂犡狸猁珕理琍瑮璃瓅瓈瓑瓥疠疬痢癘癧皪盠盭睙睝砅砺砾磿礪礫礰礼禮禲离秝穲立竰笠筣篥篱籬粒粝粴糎糲綟縭纚缡罹脷艃苈苙茘荔荲莅莉菞蒚蒞蓠蔾藜藶蘺蚸蛎蛠蜊蜧蝷蟍蟸蠇蠡蠣蠫裏裡褵觻詈謧讈豊貍赲躒轢轣轹逦邌邐郦酈醨醴里釐鉝鋫鋰錅鏫鑗锂隶隷隸離雳靂靋驪骊鬁鯉鯏鯬鱧鱱鱺鲡鲤鳢鳨鴗鵹鷅鸝鹂麗麜黎黧|㳘充冲嘃宠寵崇崈徸忡憃憧揰摏沖浺漴爞珫罿翀舂艟茺虫蝩蟲衝褈蹖銃铳隀|㳚伵侐俆偦冔勖勗卹叙吁喐喣嘘噓圩垿墟壻姁婿媭嬃序徐怴恤慉戌揟敍敘旭旴昫晇暊朂栩楈槒欨欰歔歘殈汿沀洫湑溆漵潊烅烼煦燸獝珝珬疞盢盨盱瞁禑稰稸糈絮綇続緒緖縃繻續绪续聓聟胥芧蒣蓄蓲蓿蕦藚虗虚虛蝑裇訏許訹詡諝諿譃许诩谞賉鄦酗醑銊鑐需須頊须顼驉鬚魆魖鱮|㴔丮乩亟亼亽伋伎佶偈偮僟兾冀几击刉刏剂剞剤劑勣卙即卽及叝叽吉咭哜唧喞嗘嘰嚌圾坖垍基堲塈塉墼妀妓姞姬嫉季寂寄屐岌嵆嵇嵴嶯己幾庴廭彐彑彶徛忌忣急悸惎愱憿懻戟戢技挤掎揤撃撠擊擠攲旡既旣暨暩曁朞机极枅梞棘楖楫極槉槣樭機橶檕檝檵櫅殛毄汲泲洎济済湒漃漈潗激濈濟瀱焏犄犱玑璣璾畸畿疾痵瘠癠癪皀皍矶磯磼祭禝禨积稘稩稷稽穄穊積穖穧笄笈筓箕箿簊籍紀紒級継綨緁緝績繋繼级纪继绩缉罽羁羇羈耤耭肌脊膌臮艥芨芰茍茤葪蒺蓟蔇蕀蕺薊薺蘎蘮蘻虀虮蝍螏蟣裚襀襋覉覊覬觊觙觭計記誋諅譏譤计讥记谻賫賷赍趌跡跻跽踑踖蹐蹟躋躤躸輯轚辑迹郆銈銡錤鍓鏶鐖鑇鑙际際隮集雞雧霁霵霽鞿韲飢饑饥驥骥髻鬾魕魝魢魥鮆鯚鯽鰶鰿鱀鱭鱾鲚鲫鳮鵋鶏鶺鷄鷑鸄鸡鹡麂齌齎齏齑|㵐亅倔决刔劂匷厥噊噘噱孒孓屩屫崛崫嶡嶥弡彏憠憰戄抉挗捔掘撅撧攫桷橛橜櫭欮氒決泬灍焳熦爑爝爴爵獗玃玦玨珏瑴璚疦瘚矍矡砄絕絶绝臄芵蕝蕨虳蚗蟨蟩覐覚覺觉觖觮觼訣譎诀谲貜赽趉蹶蹷躩鈌鐍鐝钁镢鳜鴂鴃鷢|㵘僈墁姏娨嫚屘幔悗慢慲摱曼槾樠満满滿漫澷熳獌瞒瞞矕縵缦蔄蔓蘰蛮螨蟎蠻襔謾谩鄤鏋鏝镘鞔顢颟饅馒鬗鬘鰻鳗|㶲佣俑傭勇勈咏喁嗈噰埇塎墉壅嫞嵱庸廱彮怺恿悀惥愑愹慂慵拥擁柡栐永泳涌湧滽澭灉牅用甬痈癕癰砽硧臃苚蒏蛹詠踊踴邕郺鄘醟鏞镛雍雝顒颙饔鯒鰫鱅鲬鳙鷛|㸆丂尻嵪拷攷栲洘烤焅犒考薧銬铐靠髛鮳鯌鲓|㸌伙佸俰剨劐吙咟嚄嚯嚿夥奯彠惑或捇掝擭攉旤曤檴沎活湱漷瀖火灬煷獲癨眓矆矐祸禍秮秳秴穫窢耠耯臛艧获蒦藿蠖謋豁貨货邩鈥鍃鑊钬锪镬閄雘霍靃韄騞|㺄与乻予于亐伃伛余俁俞俣俼偊傴僪儥兪匬唹喅喩喻噳圄圉域堉堣堬妤妪娛娯娱媀嫗嬩宇寓寙屿峪崳嵎嵛嶎嶼庽庾彧御忬悆惐愈愉愚慾懙戫扜扝扵挧揄敔斔斞旟昱杅桙棛棜棫楀楡楰榆櫲欎欝欤欥欲歈歟歶毓浴淢淤淯渔渝湡滪漁潏澞澦灪焴煜燏燠爩牏狱狳獄玉玗玙琙琟瑀瑜璵瘀瘉瘐癒盂盓睮矞砡硢硲礇礖礜祤禦禹禺秗稢稶穥穻窬窳竽箊篽籅籞籲粖紆緎纡罭羭羽聿肀育腴臾舁舆與艅艈芋芌茟茰萭萮萸蒮蓣蓹蕍蕷薁藇蘌蘛虞虶蜟蜮蝓螸衧袬裕褕覦觎誉語諛諭謣譽语谀谕豫貐踰軉輍輿轝込迂迃逳逾遇遹邘郁鄅酑醧釪鈺銉鋊錥鍝鐭钰閾阈陓隃隅隩雓雤雨雩霱預頨预飫餘饇饫馀馭騟驈驭骬髃鬰鬱鬻魊魚魣鮽鯲鰅鱊鱼鳿鴥鴧鴪鵒鷠鷸鸆鸒鹆鹬麌齬齵龉|㻬兎兔凃凸吐唋図图圖圗土圡堍堗塗宊屠峹嵞嶀庩廜徒怢悇捈捸揬梌汢涂涋湥潳瑹痜瘏禿秃稌突筡腯荼莵菟葖蒤跿迌途酴釷鈯鋵鍎钍馟駼鵌鵚鵵鶟鷋鷵鼵|㽏仠倝凎凲坩尲尴尶尷干幹忓感擀攼敢旰杆柑桿榦橄檊汵泔淦漧澉澸灨玕甘疳皯盰矸秆稈竿笴筸簳粓紺绀肝芉苷虷衦詌贑贛赣赶趕迀酐骭魐鱤鳡鳱|㿠偟兤凰喤堭塃墴奛媓宺崲巟幌徨怳恍惶愰慌揘晃晄曂朚楻榥櫎湟滉潢炾煌熀熿獚瑝璜癀皇皝皩磺穔篁簧縨肓艎荒葟蝗蟥衁詤諻謊谎趪遑鍠鎤鐄锽隍韹餭騜鰉鱑鳇鷬黃黄|䁖剅喽嘍塿娄婁寠屚嵝嶁廔慺搂摟楼樓溇漊漏熡甊瘘瘺瘻瞜篓簍耧耬艛蒌蔞蝼螻謱軁遱鏤镂陋鞻髅髏鷜|䂮圙寽掠略畧稤鋝鋢锊|䃅䗖仾低俤偙僀厎呧哋唙啇啲嘀嚁地坔坘坻埅埊埞堤墆墑墬奃娣媂嫡岻嵽嶳帝底廸弟弤彽怟慸抵拞掋揥摕敌敵旳杕枤柢梊梑棣楴樀氐涤渧滌滴焍牴狄玓珶甋疐眱睇砥碲磾祶禘秪笛第篴籴糴締缔羝聜腣苐苖荻菂菧蒂蔋蔐蔕藡蝃蝭螮袛覿觌觝詆諦诋谛豴趆踶蹢軧迪递逓遞遰邸釱鉪鏑镝阺隄靮鞮頔馰骶髢鯳鸐|䃎乍偧劄厏吒咤哳喳奓宱扎抯拃挓揸搾摣札柞柤楂榨樝渣溠灹炸牐痄皶皻眨砟箚紥紮耫苲蚱蚻觰詐譇譗诈醡鍘铡閘闸霅鮓鮺鲊鲝齄齇|䅟傪儏参參叄叅喰嬠惨惭慘慙慚憯朁残殘湌澯灿燦爘璨粲薒蚕蝅蠶蠺謲飡餐驂骖黪黲|䌹侰僒冂冋冏囧坰埛扃泂浻澃炅炯烱煚煛熲燛窘絅綗蘏蘔褧迥逈顈颎駉駫|䎃冄冉呥嘫姌媣染橪然燃珃繎肰苒蒅蚦蚺衻袇袡髥髯|䎖囎増增憎曽橧熷璔甑矰磳繒缯罾譄贈赠鄫鋥锃鱛|䏝专僎叀啭囀堟塼嫥孨専專撰灷瑑瑼甎砖磗磚竱篆篹籑縳耑腞膞蒃蟤襈諯譔賺赚転轉转鄟顓颛饌馔鱄|䏡䴓世丗乨乭亊事仕使侍兘冟势勢十卋史呞呩嗜噬埘塒士失奭始姼嬕实実室宩寔實尸屍屎峕崼嵵市师師式弑弒徥恀恃戺拭拾揓施时旹是昰時枾柹柿栻榁榯氏浉湜湤湿溡溮溼澨濕炻烒煶狮獅瑡眂眎眡睗矢石示礻祏秲竍笶筮箷簭籂絁舐舓莳葹蒒蒔蓍虱蚀蝕蝨螫褷襫襹視视觢試詩誓諟諡謚識识试诗谥豕貰贳軾轼辻适逝遈適遾邿釃釈释釋釶鈰鉂鉃鉇鉐鉽銴鍦铈食飠飾餙餝饣饰駛驶鮖鯴鰘鰣鰤鲥鲺鳲鳾鶳鸤鼫鼭|䏲䴘体倜偍剃剔厗啼嗁嚏嚔媞屉屜崹徲悌悐惕惖惿戻挮掦提擿替朑梯歒殢涕漽瑅瓋睼碮禵稊笹籊綈緹绨缇罤蕛薙裼褅褆謕趧踢蹄蹏躰軆逖逷遆醍銻鍗锑題题騠骵體髰鬀鬄鮷鯷鳀鵜鶗鶙鷈鷉鷤鹈|䐃俊儁军君呁均埈姰寯峻懏捃攈攟晙桾棞汮浚濬焌燇珺畯皲皸皹碅竣箘箟莙菌葰蚐蜠袀覠賐軍郡鈞銁銞鍕钧陖隽雋頵餕馂駿骏鮶鲪鵔鵕鵘麇麏麕|䓖儝卭嬛宆惸憌桏橩焪焭煢熍琼瓊瓗睘瞏穷穹窮竆笻筇舼茕藑藭蛩蛬赹跫邛銎|䓨偀僌啨営嘤噟嚶塋婴媖媵嫈嬰嬴孆孾巆巊应廮影応愥應摬撄攍攖映暎朠桜梬楹樱櫻櫿浧渶溁溋滢潁潆濙濚濴瀅瀛瀠瀯瀴灐灜煐熒營珱瑛瑩璎瓔甇甖瘿癭盁盈眏矨硬碤礯禜穎籝籯緓縈纓绬缨罂罃罌膡膺英茔荥荧莹莺萤营萦萾蓥藀蘡蛍蝇蝧蝿螢蠅蠳褮覮謍譍譻賏贏赢軈迎郢鎣鐛鑍锳霙韺頴颍颕颖鱦鴬鶑鶧鶯鷪鷹鸎鸚鹦鹰|䓫七丌乞亓亝企倛傶僛其凄剘启呮咠唘唭啓啔啟嘁噐器圻埼墄夡奇契妻娸婍屺岂岐岓崎嵜帺弃忯悽愭慼慽憇憩懠戚捿掑摖敧斉斊旂旗晵暣期杞柒栔栖桤桼棄棊棋棨棲榿槭檱櫀欫欹欺歧气気氣汔汽沏泣淇淒湆湇滊漆濝炁猉玂玘琦琪璂甈畦疧盀盵矵砌碁碕碛碶磜磧磩祁祇祈祺禥竒簯簱籏粸紪綥綦綺緀绮罊耆肵脐臍艩芑芞芪荠萁萋萕葺蕲藄藒蘄蚑蚔蚚蛴蜝蜞螧蟿蠐褀褄訖諆諬讫豈起跂蹊軝迄迉邔郪鄿釮錡鏚鐑锜闙陭霋頎颀騎騏騹骐骑鬐鬿魌鯕鰭鲯鳍鵸鶀鶈麒麡齊齐|䓬䦃丵倬劅卓叕啄啅圴妰娺彴拙捉撯擆擢斀斫斮斱斲斵晫桌梲棁棳椓槕汋浊浞涿濁濯灂灼炪烵犳琢琸硺禚穛穱窡窧篧籗籱罬茁蠗蠿諁諑謶诼酌鋜鐯鐲镯鵫鷟|䖯亏傀刲匮匱喟喹嘳夔奎媿嬇尯岿巋巙悝愦愧憒戣揆晆暌楏楑櫆殨溃潰煃犪盔睽窥窺篑簣籄聧聩聭聵膭葵蒉蕢藈蘷虁虧蝰謉跬蹞躨逵鄈鍨鍷闚頍頯顝餽饋馈馗騤骙魁|䗛休俢修咻嗅嚊岫峀庥朽樇溴滫潃烌珛琇璓秀糔綉繍繡绣羞脙脩臹苬螑袖褎褏貅銝銹鎀鏅鏥鏽锈飍饈馐髤髹鮴鱃鵂鸺齅|䗪乽厇哲啠啫喆嗻嚞埑嫬悊折摺晢晣柘樜歽浙淛着矺砓磔籷粍者蔗虴蛰蜇蟄蟅袩褶襵詟謫謺讁讋谪赭踷輒輙轍辄辙这這遮銸鍺锗鮿鷓鹧|䗴亭侹停厅厛听圢娗婷嵉庁庭廰廳廷挺桯梃楟榳汀涏渟烃烴烶珽町甼筳綎耓聤聴聼聽脡艇莛葶蜓蝏誔諪邒鋌铤閮霆鞓頲颋鼮|䜣伈伩信俽噷噺囟妡嬜孞廞心忄忻惞新昕杺枔欣歆炘焮盺脪舋芯薪衅襑訢訫軐辛邤釁鈊鋅鐔鑫锌阠顖馨馫馸鬵|䝙䢺亍俶傗储儊儲処出刍初厨嘼埱处媰岀幮廚怵憷搐摴敊斶杵椘楚楮榋樗橱檚櫉櫥欪歜泏滀滁濋犓珿琡璴畜矗础礎禇竌竐篨絀绌耡臅芻蒢蒭藸處蜍蟵褚触觸諔豖豠貙趎蹰躇躕鄐鉏鋤锄閦除雏雛鶵黜齣齭齼|䢼侊供公共功匑匔厷唝嗊塨宫宮工巩幊廾弓恭愩慐拱拲攻杛栱汞熕珙硔碽篢糼糿肱蚣觥觵貢贡躬躳輁鞏髸龏龔龚|䣘伖倘偒傏傥儻劏唐啺嘡坣埫堂塘帑戃搪摥曭棠榶橖汤淌湯溏漟烫煻燙爣瑭矘磄禟篖糃糖糛羰耥膅膛蓎薚蝪螗螳赯趟踼蹚躺鄌醣鎕鎲鏜鐋钂铴镋镗闛隚鞺餹饄饧鶶鼞|䥽叵嘙嚩坡婆尀岥岶廹敀昢櫇泼洦湐溌潑烞珀皤破砶笸箥粕蒪蔢迫鄱醗醱釙鉕鏺钋钷頗颇駊魄|䲟乑侌凐印吟吲唫喑噖噾嚚囙因圁垔垠垽堙堷夤姻婣婬寅尹峾崟崯嶾廕廴引愔慇慭憖憗懚斦朄栶檃檭檼櫽歅殥殷氤泿洇洕淫淾湚溵滛濥濦烎犾狺猌珢璌瘖瘾癊癮硍碒磤禋秵筃粌絪緸胤茚茵荫荶蒑蔩蔭蘟蚓螾蟫裀訔訚訡誾諲讔赺趛輑鄞酳鈏鈝銀銦铟银闉阥阴陰陻隂隐隠隱霒霠霪靷鞇音韾飮飲饮駰骃鮣鷣齗齦龂龈|䲠偆唇堾媋惷旾春暙杶椿槆橁櫄浱淳湻滣漘犉瑃睶箺純纯脣莼萅萶蒓蓴蝽蠢賰輴醇醕錞陙鯙鰆鶉鶞鹑|䲢儯幐滕漛熥疼痋籐籘縢腾膯藤虅螣誊謄邆霯駦騰驣鰧鼟|䴔交佼侥僥僬儌剿劋勦叫呌嘂嘄嘐嘦噍噭嚼姣娇嬌嬓孂峧嶕嶠嶣徺徼憍挍挢捁搅摷撟撹攪敎教敫敽敿斍斠晈暞曒椒浇滘漖潐澆灚烄焦煍燋燞狡獥珓璬皎皦皭矫矯礁穚窌窖笅筊簥絞繳纐绞缴胶脚腳膠膲臫艽茭茮蕉藠虠蛟蟜蟭角訆譑譥賋趭跤踋較轇轎轿较郊酵醮釂鉸鐎铰餃饺驕骄鮫鱎鲛鵁鷦鷮鹪龣|䴕儠冽列劣劽咧哷埒埓姴峛巤挒挘捩栵毟洌浖烈烮煭犣猎猟獵聗脟茢蛚裂趔躐迾颲鬛鬣鮤鱲鴷|䴖丼井京亰俓傹儆兢净凈刭剄坓坕坙境妌婙婛婧宑巠幜弪弳径徑惊憬憼敬旌旍景晶暻曔桱梷橸殌汫汬泾浄涇淨澋瀞猄獍璄璟璥痉痙睛秔稉穽竞竟竧竫競竸箐粳精経經綡经聙肼胫脛腈茎荆荊莖菁葏蟼誩警踁迳逕鏡镜阱靖静靚靜頚頸颈驚鯨鲸鵛鶁鶄麖麠鼱|䴗举乬侷俱倨倶具凥剧劇勮匊句啹埧埾壉姖娵婅婮局居屦屨岠崌巈巨巪弆怇惧愳懅懼抅拒拘拠挙挶据掬據擧昛桔梮椇椈椐榉榘橘檋櫸欅歫毩毱沮泃泦洰涺淗湨澽炬烥焗犋犑狊狙琚疽眗矩砠秬窭窶筥簴粔粷繘罝耟聚聥腒舉艍苣苴莒菊蒟蘜虡蚷蜛袓裾襷詎諊讵豦貗趄趜跔跙距跼踘踞踽蹫躆躹車輂遽邭郹醵鉅鋦鋸鐻钜锔锯閰陱雎鞠鞫颶飓駏駒駶驧驹鮈鮔鴡鵙鵴鶋鶪鼰鼳齟龃|䴙丕仳伓伾僻劈匹啤噼噽嚭圮坯埤壀媲嫓屁岯崥嶏庀悂憵批披抷揊擗旇枇枈毗毘淠潎澼炋焷狉狓琵甓疈疋疲痞癖皮睥砒磇礔礕秛秠稫篺紕纰罴羆翍耚肶脴脾腗膍芘苉蚍蚽蜱螷蠯諀譬豼豾貔辟邳郫釽鈚鈹鉟銔銢錃錍铍闢阰陴隦霹鞞駓髬魮魾鮍鲏鴄鵧鷿鸊鼙|䶮严乵俨偃偐傿儼兖兗剡剦匽厌厣厭厳厴咽唁唌啱喦喭噞嚈嚥嚴堰塩墕壛壧夵奄妍妟姲姸娫娮嫣嬊嬮嬿孍宴岩崦嵃嵒嵓嶖巌巖巗巘巚延弇彥彦恹愝懕懨戭扊抁掞掩揅揜敥昖晏暥曕曣曮棪椻椼楌樮檐檿櫩欕沇沿淊淹渰渷湮溎滟演漹灎灔灧灩炎炏烟烻焉焑焔焰焱煙熖燄燕爓牪狿猒珚琂琰甗盐眼研砚硏硯硽碞礹筵篶簷綖縯罨胭腌臙艳艶艷莚菸萒蔅虤蜒蝘衍裺褗覎觃觾言訁訮詽諺讌讞讠谚谳豓豔贋贗赝躽軅遃郔郾鄢酀酓酽醃醶醼釅閆閹閻闫阉阎阽隁隒雁顏顔顩颜餍饜騐験騴驗驠验鬳魇魘鰋鳫鴈鴳鶠鷃鷰鹽麣黡黤黫黬黭黶鼴鼹齞齴龑|丁仃叮啶奵定嵿帄忊椗濎玎疔盯矴碇碠磸耵聢腚艼萣薡虰蝊訂订酊釘錠鐤钉锭靪頂顁顶飣饤鼎鼑|丄上伤傷商垧墒尙尚恦慯扄晌樉殇殤滳漡熵緔绱蔏螪裳觞觴謪賞贘赏鋿鏛鑜鞝鬺|丅下乤侠俠傄匣吓呷圷埉夏夓峡峽懗敮暇柙梺炠烚煆狎狭狹珨瑕疜睱瞎硖硤碬磍祫筪縖罅翈舝舺蕸虲虾蝦谺赮轄辖遐鍜鎋鎼鏬閕閜陜陿霞颬騢魻鰕鶷黠|万丸倇刓剜卍卐唍埦塆壪夗妧婉婠完宛岏帵弯彎忨惋抏挽捖捥晚晥晩晼杤梚椀汍湾潫澫灣烷玩琓琬畹皖盌睕瞣碗笂紈綩綰纨绾翫脕脘腕芄莞菀萖萬薍蜿蟃豌貦贃贎踠輐輓鋄鋔錽鎫頑顽|丈仉仗傽墇嫜嶂帐帳幛幥张張彰慞扙掌暲杖樟涨涱漲漳獐璋痮瘬瘴瞕礃章粀粻胀脹蔁蟑賬账遧鄣鏱障餦騿鱆麞|三伞俕傘厁叁壭弎散毵毶毿潵犙糝糣糤繖鏾閐饊馓鬖|不佈勏卜卟吥咘哺埗埠峬布庯廍怖悑抪捕捗晡柨步歨歩瓿篰荹蔀补補誧踄轐逋部郶醭鈈鈽錻钚钸餔餢鳪鵏鸔|丏偭免冕勉勔喕娩婂媔嬵宀愐杣棉檰櫋汅沔渑湎澠眄眠睌矈矊矏糆綿緜緬绵缅腼臱芇葂蝒面靣靦鮸麪麫麵麺黾|丐乢侅匃匄垓姟峐忋戤摡改晐概槩槪溉漑瓂畡盖祴絠絯胲荄葢蓋該该豥賅賌赅郂鈣钙陔隑|丑丒仇侴俦偢儔吜嬦帱幬惆愁懤抽搊杽栦椆殠燽犨犫畴疇瘳皗瞅矁稠筹篘籌紬絒綢绸臭臰菗詶讎讐踌躊遚酧酬醜醻雔雠雦魗鮘|且切匧厒妾怯悏惬愜慊挈朅洯淁穕窃竊笡箧篋籡聺苆茄蛪踥鍥锲鯜|丘丠俅厹叴唒囚坵媝崷巯巰恘恷扏搝梂楸殏毬求汓泅浗渞湫湬湭煪犰玌球璆皳盚秋秌穐篍糗紌絿緧肍芁莍萩蘒虬虯蚯蛷蝵蟗蠤裘觓觩訄訅賕赇趥逎逑遒邱酋醔釚釻銶鞦鞧頄鮂鯄鰌鰍鰽鳅鶖鹙鼽龝|丙並仌仒併倂偋傡兵冫冰垪寎屛并幷庰怲抦掤摒昞昺柄栟栤棅氷炳琕病眪禀秉稟窉竝絣苪蛃誁邴鈵鉼鋲陃靐鞆餅餠饼鮩|业也亪亱倻僷冶叶吔嘢噎埜墷壄夜嶪嶫抴捓捙掖揶擛擨擪擫晔暍曄曅曗曳曵枼枽椰業歋殗洂液漜潱澲烨煠燁爗爷爺瑘璍皣瞱瞸礏耶腋葉蠮謁谒邺鄴野鋣鍱鎁鎑鐷铘靥靨頁页餣饁馌驜鵺鸈|丛从匆叢囪囱婃孮従徔徖從忩怱悤悰愡憁暰枞棇樅樬樷欉淙漎漗潀潈潨灇熜爜琮瑽璁瞛篵繱聡聦聪聰苁茐葱蓯蔥藂蟌誴謥賨賩錝鍯鏓鏦騘驄骢|东侗倲働冬冻凍动動咚垌埬姛娻嬞岽峒崠崬徚恫懂戙挏昸東栋棟氡氭洞涷湩硐笗箽胨胴腖苳菄董蕫蝀諌迵霘駧鮗鯟鶇鶫鸫鼕|丞乗乘侱偁呈城埕堘塍塖娍宬峸庱徎悜惩憆憕懲成承挰掁揨摚撐撑撜晿朾枨柽棖棦樘橕橙檉檙泟洆浾溗澂澄瀓爯牚珵珹琤畻睈瞠碀秤称程稱穪窚竀筬絾緽罉脭荿蛏蟶裎誠诚赪赬逞郕酲鋮鏿鐣铖阷靗頳饓騁騬骋鯎|丟丢銩铥|両两亮俍倆倞兩凉哴唡啢喨墚悢掚晾梁椋樑涼湸粮粱糧緉脼良蜽裲諒谅踉輌輛輬辆辌量鍄靓駺魉魎|丣亴优佑佦侑偤優冘卣又友右呦哊唀嚘囿姷孧宥尤峟峳幼幽庮忧怞怣怮悠憂懮攸斿有柚栯梄楢槱櫌櫾沋油泑浟游湵滺瀀牖牗牰犹狖猶猷由甴疣祐禉秞纋羑羪耰聈肬苃莜莠莤莸蕕蚰蚴蜏蝣蝤訧誘诱貁輏輶迶逌逰遊邮郵鄾酉酭釉鈾銪铀铕駀魷鮋鱿鲉麀黝鼬|丧喪嗓搡桑桒槡磉褬鎟顙颡|丨惃棍滚滾睔磙緄绲蓘蔉衮袞謴輥辊鮌鯀鲧|个亇佫佮個割匌各呄咯哥哿嗝嗰圪塥彁愅戈戓戨挌搁搿擱敋格槅櫊歌滆滒牫犵獦疙硌箇肐胳膈臵舸茖葛虼蛒袼觡諽謌輵轕鉻鎘鎶铬镉閣阁隔革鞈鞷韐韚饹騔骼鬲鮯鴚鴿鸽|丫亚亜亞伢俹冴劜厊压厑厓呀哑唖啞圔圠圧垭埡堐壓娅婭孲岈崕崖庌庘押挜掗揠枒桠椏氩氬涯漄牙犽猚猰玡琊疨痖瘂睚砑稏窫笌聐芽蕥蚜衙襾覀訝讶軋轧迓釾錏鐚铔雅鴉鴨鵶鸦鸭齖齾|丬冸判叛坢媻幋搫攀柈槃沜泮洀溿潘瀊炍爿牉畔盘盤盼眅磐磻縏聁萠蒰蟠袢襻詊跘蹒蹣鋬鎜鑻鞶頖鵥|中仲伀众偅冢刣喠堹塚妐妕媑尰幒彸忠柊歱汷泈炂煄狆瘇盅眾祌种種筗籦終緟终肿腫舯茽蔠蚛蜙螤螽衆衳衶衷諥踵蹱重鈡銿鍾鐘钟锺鴤鼨|丰仹俸偑僼冯凤凨凬凮唪堸奉妦寷封峯峰崶摓枫桻楓檒沣沨浲渢湗溄漨灃烽焨煈熢犎猦琒疯瘋盽砜碸篈綘縫缝艂葑蘴蜂蠭覂諷讽豐賵赗逢鄷酆鋒鎽鏠锋霻靊風飌风馮鳯鳳鴌麷|丱倌关冠官悹悺惯慣掼摜棺樌欟毌泴涫潅灌爟琯璭瓘痯瘝癏盥矔礶祼窤筦管罆罐舘蒄覌観觀观貫贯躀輨遦錧鏆鑵関闗關雚館馆鰥鱞鱹鳏鳤鸛鹳|串传傳僢剶喘巛川暷椽歂氚汌猭玔瑏穿篅舛舡舩船荈賗踳輲遄釧钏鶨|丳产僝儃儳冁刬剗剷劖嚵囅壥婵嬋孱嵼巉幝幨廛忏懴懺掺搀摌摲摻攙斺旵梴棎欃毚浐湹滻潹潺澶瀍瀺灛煘燀獑產産硟磛禅簅緾繟纏纒缠羼艬苂蒇蕆蝉蟐蟬蟾裧襜覘觇誗諂譂讇讒谄谗躔辿鄽酁醦鋋鋓鏟鑱铲镵閳闡阐韂顫颤饞馋骣|临亃僯冧凛凜厸吝啉壣崊嶙廩廪恡悋懍懔拎撛斴晽暽林橉檁檩淋潾澟瀶焛燐獜琳璘甐疄癛癝瞵碄磷箖粦粼繗翷膦臨菻蔺藺賃赁蹸躏躙躪轔轥辚遴邻鄰鏻閵阾隣霖驎鱗鳞麐麟|丶主乼伫佇住侏劚助劯嘱囑坾墸壴孎宔嵀帾拀拄斸曯朮朱杼柱柷株槠樦橥櫡櫧櫫欘殶注洙渚潴濐瀦灟炢炷烛煑煮燝燭爥猪珠疰瘃眝瞩矚砫硃祝祩秼竚竹竺笁笜筑筯箸築篫簗紵紸絑纻罜羜翥舳苎苧茱茿莇著蓫蕏蛀蛛蝫蠋蠩蠾袾註詝誅諸诛诸豬貯贮跓跦躅軴迬逐逫邾鉒銖鋳鑄钃铢铸陼飳馵駐駯驻鮢鯺鱁鴸鸀麆麈鼄|丷仈八叐叭吧哵坝垻壩夿妭岜峇巴弝扒扷把抜拔捌朳柭欛灞炦爸犮玐疤癹矲笆粑罢罷羓胈芭茇菝蚆覇詙豝跋軷釟鈀钯霸靶颰魃魞鮁鲃鲅鲌鼥|丹亶伔但僤儋刐勯匰单単啖啗啿單嘾噉嚪妉媅帎弾彈惔惮憚憺抌担掸撢撣擔旦柦殚殫氮沊泹淡澹狚玬瓭甔疍疸瘅癉癚眈砃禫窞箪簞紞繵耼耽聃聸胆腅膽萏蓞蛋蜑衴褝襌觛訑誕诞賧贉赕躭郸鄲酖霮頕餤饏馾駳髧鴠黕黮黵|为亹伟伪位偉偎偽僞儰卫危厃叞味唯喂喡喴囗囲围圍墛壝委威娓媁媙媦寪尉尾屗峗峞崣嵔嵬嶉嶶巍帏帷幃徫微惟愄愇慰懀捤揋揻撱斖暐未桅梶椲椳楲欈沩洈洧浘涠渨渭湋溈溦潍潙潿濰濻瀢炜為烓煒煟煨熭燰爲犚犩猥猬玮瑋畏痏痿癓矀硙碨磈磑維緭緯縅纬维罻胃腲艉芛苇苿荱菋萎葦葨葳蒍蓶蔚蔿薇藯蘶蜲蜼蝛蝟螱衛衞褽覣覹詴諉謂讆讏诿谓踓躗躛軎轊违逶違鄬醀鍏鍡鏏闈闱隇隈隗霨霺韋韑韙韡韦韪頠颹餧餵饖骩骪骫魏鮇鮠鮪鰃鰄鲔鳂鳚|丿嫳撆撇暼氕瞥苤覕鐅|乃倷奈奶妳嬭孻廼摨柰氖渿疓耐腉艿萘螚褦迺釢錼鼐|乄乌五仵伍侮俉倵儛兀剭务務勿午卼吳吴吾呉呜唔啎嗚圬坞塢墲奦妩娒娪娬婺嫵寤屋屼岉峿嵍嵨巫庑廡弙忢忤怃悞悟悮憮戊扤捂摀敄於无旿晤杇杌梧橆歍武毋汙汚污洖洿浯溩潕烏焐無熃熓物牾玝珷珸瑦璑甒痦瞴矹碔祦窏窹箼粅膴舞芜芴茣莁蕪蘁蜈螐蟱誈誣誤譕诬误躌迕逜邬郚鄔鋈鋘鋙鎢钨铻阢陚隖雺雾霚霧靰騖骛鯃鰞鴮鵐鵡鶩鷡鹀鹉鹜鼯鼿齀|乇仛佗侂咃咜唾圫坨堶妥嫷岮嶞庹彵托扡拓拕拖挩捝杔柁柝椭楕槖橐橢毤毻汑沰沱涶狏砣砤碢箨籜紽脫脱莌萚蘀袉袥託詑讬跅跎酡阤陀陁飥饦馱馲駄駝駞騨驒驝驮驼鬌魠鮀鮵鰖鴕鵎鸵鼉鼍鼧|么嚒嚜嚰庅濹|之乿侄俧倁値值偫傂儨凪制劕劧卮厔只吱咫址坁坧垁埴執墌夂妷姪娡嬂寘峙崻巵帋帙帜幟庢庤廌彘徏徝徴徵志忮恉慹憄懥懫戠执扺扻抧挃指挚掷搘搱摭摯擲擳支旘旨晊智枝枳栀栉栺桎梔梽植椥榰樴櫍櫛止歭殖汁汥汦沚治泜洔洷淔淽滍滞滯漐潌潪瀄炙熫狾猘璏瓆瓡畤疷疻痔痣瘈直知砋礩祉祑祗祬禃禔秇秓秖秩秷稙稚稺穉窒筫紙紩絷綕緻縶織纸织置翐聀职職肢胑胝脂膣膱至致臸芖芝芷茋藢蘵蛭蜘螲蟙衹衼袟袠製襧覟觗觯觶訨誌豑豒豸貭質贄质贽趾跖跱踬踯蹠躑躓軄軹輊轵轾迣郅酯釞銍鋕鑕铚锧阯陟隲隻雉馶馽駤騭騺驇骘鯯鳷鴙鴲鷙鸷黹鼅|乎乕乯互俿冱匢匫呼唬唿喖嗀嘑嘝嚛囫垀壶壷壺婟媩嫭嫮寣岵帍幠弖弧忽怘怙恗惚戱戶户戸戽扈抇护搰摢斛昈昒曶枑楜槲槴歑汻沍沪泘浒淴湖滬滸滹濩瀫烀焀煳熩狐猢琥瑚瓠瓳祜笏箶簄粐糊絗綔縠胡芐苸萀葫蔛蔰虍虎虖虝蝴螜衚觳謼護豰軤轷鄠醐錿鍙鍸雐雽頀頶餬鬍魱鯱鰗鱯鳠鳸鵠鶘鶦鸌鹄鹕鹘鹱|乏伐佱傠冹发坺垡墢姂峜彂栰橃沷法浌灋珐琺疺発發瞂砝笩筏罚罰罸茷蕟藅酦鍅閥阀髪髮|乐仂勒叻嘞忇扐楽樂氻泐玏砳竻簕艻阞韷餎鰳鱳鳓|乒俜凭凴呯坪塀娉屏岼帡帲幈平慿憑枰檘洴涄焩玶瓶甁甹砯竮箳簈缾聠胓艵苹荓萍蓱蚲蛢評评軿輧郱頩鮃鲆|乓厐嗙夆嫎庞彷徬旁滂炐眫篣耪肨胖胮膖舽螃覫逄雱霶鰟鳑龎龐|乔侨俏僑僺劁勪喬嘺墝墧墽嫶峤峭巧帩幧悄愀憔撬撽敲桥槗樵橇橋櫵殻毃燆犞癄睄瞧硗硚碻磽礄窍竅繑繰缲翘翹荍荞菬蕎藮誚譙诮谯趫趬跷踍蹺蹻躈郻鄡鄥釥鍫鍬鏒鐈鐰锹陗鞒鞘鞩鞽韒頝顦髚髜|乖叏夬怪恠拐枴柺箉|乚傐儫号呺哠嗥嘷噑嚆嚎壕好恏悎昊昦晧暠暤暭曍椃毜毫浩淏滈澔濠灏灝獆獋獔皓皜皞皡皥秏竓籇耗聕茠蒿薃薅號蚝蠔諕譹豪郝鄗镐顥颢鰝|乜啮嗫噛嚙囁囓圼孼孽嵲嶭巕帇捏掜揑摰敜枿槷櫱涅湼痆篞籋糱糵聂聶臬臲苶菍蘖蠥讘踂踗踙蹑躡錜鎳鑈鑷钀镊镍闑陧隉顳颞齧|习係俙傒僖兮凞匸卌卥厀吸呬咥唏唽喜喺嘻噏嚱囍墍壐夕奚娭媳嬆嬉屃屓屖屣屭嵠嶍巂巇希席徆徙徯忚忥怬怸恄恓息悉悕惁惜慀憘憙戏戯戲扱扸昔晞晰晳暿曦析枲桸椞椺榽槢樨橀橲檄欯欷歖歙氥汐洗浠淅渓溪漇漝潝潟澙烯焁焈焟焬煕熂熄熈熙熹熺熻燨爔牺犀犔犠犧狶玺琋璽瘜皙盻睎瞦矖矽硒磎磶礂禊禧稀稧穸窸粞糦系細綌緆縘縰繥繫细绤羲習翕翖肸肹膝舃舄舾莃菥葈葸蒠蒵蓆蓰蕮薂虩蜥螅螇蟋蟢蠵衋袭襲西覡覤觋觹觽觿諰謑謵譆谿豀豨豯貕赥赩趇趘蹝躧邜郄郋郤鄎酅醯釳釸鈢鉨鉩錫鎴鏭鐊鑴锡闟阋隙隟隰隵霫霼飁餏餼饎饩饻騱騽驨鬩鯑鰼鱚鳛鵗鸂黖鼷|乡享亯佭像勨厢向响嚮姠嶑巷庠廂忀想晑曏栙楿橡欀湘珦瓖瓨相祥稥箱絴緗缃缿翔膷芗萫葙薌蚃蟓蠁衖襄襐詳详象跭郷鄉鄊鄕銄鐌鑲镶響項项飨餉饗饟饷香驤骧鮝鯗鱌鱜鱶鲞麘|书侸倏倐儵叔咰塾墅姝婌孰尌尗属屬庶庻怷恕戍抒捒掓摅攄数數暑曙書术束杸枢树梳樞樹橾殊殳毹毺沭淑漱潄潻澍濖瀭焂熟璹疎疏癙秫竖竪糬紓絉綀纾署腧舒荗菽蒁蔬薥薯藷虪蜀蠴術裋襡襩豎贖赎跾踈軗輸输述鄃鉥錰鏣陎霔鮛鱪鱰鵨鶐黍鼠鼡|乧兜兠吺唗唞抖斗斣枓梪橷毭浢痘窦竇篼脰荳蔸蚪豆逗郖都酘鈄閗闘阧陡餖饾鬥鬦鬪鬬鬭|乪儾嚢囊囔擃攮曩欜灢蠰饢馕齉|乫价伽佳假傢價加叚唊嘉圿夹夾婽嫁家岬幏徦忦恝戛戞扴抸拁斚斝架枷梜椵榎榢槚檟毠泇浃浹犌猳玾珈甲痂瘕稼笳糘耞胛脥腵荚莢葭蛱蛺袈袷裌豭貑賈贾跏跲迦郏郟鉀鉫鋏鎵钾铗镓頬頰颊駕驾鴐鴶鵊麚|乮冃冇冐冒卯堥夘媢峁帽愗懋戼旄昴暓枆柕楙毛毷氂泖渵牦犛猫瑁皃眊瞀矛笷罞耄芼茂茅茆萺蓩蝐蝥蟊袤覒貌貓貿贸軞鄚鄮酕鉚鉾錨铆锚髦髳鶜|买佅劢勱卖唛嘪埋売脈脉荬蕒衇買賣迈邁霡霢霾鷶麥麦鿏|乱亂卵圝圞奱娈孌孪孿峦巒挛攣曫栾欒滦灓灤癴癵羉脔臠虊釠銮鑾鵉鸞鸾|乳侞儒入嗕嚅如媷嬬孺嶿帤扖擩曘杁桇汝洳渪溽濡筎縟缛肗茹蒘蓐蕠薷蝡蠕袽褥襦辱邚鄏醹銣铷顬颥鱬鳰鴑鴽|乴吷坹壆学學岤峃嶨斈桖樰泶澩瀥燢狘疶瞲穴膤艝茓蒆薛血袕觷謔谑趐踅轌辥辪雪靴鞾鱈鳕鷽鸴|乷倽傻儍厦唦唼啥喢帹廈摋杀桬榝樧歃殺毮沙煞猀痧砂硰箑粆紗繺纱翜翣莎萐蔱裟鎩铩閯閷霎髿魦鯊鯋鲨|乸吶呐哪嗱妠娜拏拿挐捺搻笝納纳肭蒳衲袦豽貀軜那郍鈉鎿钠镎雫靹魶|乹乾亁仟仱伣佥俔倩偂傔僉儙刋前千圱圲堑塹墘壍奷婜媊嬱孅孯岍岒嵌嵰忴悓悭愆慳扦扲拑拪掔掮搴撁攐攑攓杄棈椠榩槏槧橬檶櫏欠欦歉歬汘汧浅淺潛潜濳灊煔牵牽皘竏签箝篏篟簽籖籤粁綪縴繾缱羬肷膁臤芊芡茜茾荨葥蒨蔳蕁虔蚈蜸褰諐謙譴谦谴谸軡輤迁遣遷釺鈆鈐鉗鉛銭錢鎆鏲鑓钎钤钱钳铅阡靬韆顅騚騝騫骞鬜鬝鰬鵮鹐黔黚|乺傞唆唢嗍嗦嗩娑惢所挱摍暛桫梭溑溹琐琑瑣睃簑簔索縮缩羧莏蓑蜶褨趖逤鎍鎖鎻鏁锁鮻|亀佹刽刿劊劌匦匭厬圭垝妫姽媯嫢嬀宄嶲帰庋庪廆归恑摫撌攰攱昋晷朹柜桂桧椝椢槶槻槼樻檜櫃櫷歸氿湀猤珪瑰璝瓌癐癸皈瞆瞡瞶硅祪禬筀簋胿茥蓕蘬蛫螝蟡袿襘規规觤詭诡貴贵趹跪軌轨邽郌鐀鑎閨闺陒雟鞼騩鬶鬹鬼鮭鱖鱥鲑龜龟|了僚嘹嫽寥寮尞尥尦屪嵺嶚嶛廖廫憀憭撂撩敹料暸曢橑漻潦炓燎爎爒獠璙疗療瞭窷竂簝繚缭聊膋膫蓼藔蟟豂賿蹘蹽辽遼鄝釕鐐钌镣镽飉髎鷯鹩|争佂凧埩塣姃媜峥崝崢幁征徰怔愸抍拯挣掙掟揁政整晸正氶炡烝爭狰猙症癥眐睁睜筝箏篜糽聇脀蒸証諍證证诤踭郑鄭鉦錚鏳钲铮靕鬇鴊|二佴侕儿児兒刵咡唲尒尓尔峏弍弐栭栮樲毦洏洱爾珥粫而耏耳聏胹荋薾衈袻誀貮貳贰趰輀轜迩邇鉺铒陑隭餌饵駬髵髶鮞鲕鴯鸸|云伝傊允勻匀喗囩夽奫妘孕恽惲愠愪慍抎抣昀晕暈枟橒殒殞氲氳沄涢溳澐煴熅熉熨狁畇眃磒秐筠筼篔紜緷緼縕縜纭耘耺腪芸荺蒀蒕蒷蕓蕴薀藴蘊蝹褞貟賱贇赟运運郓郧鄆鄖酝醖醞鈗鋆阭陨隕雲霣韗韞韫韵韻餫馧馻齫齳|亗倠哸埣夊嬘岁嵗旞檖歲歳浽滖澻濉瀡煫燧璲瓍眭睟睢砕碎祟禭穂穗穟綏繀繐繸绥膸芕荽荾虽襚誶譢谇賥遀遂邃鐆鐩隋随隧隨雖鞖韢髄髓|亘亙哏揯搄根艮茛跟|亠偷偸头妵婾媮投敨斢紏緰蘣透鋀鍮钭頭骰黈|亡亾仼兦妄尢尣尩尪尫彺往徃忘惘旺暀望朢枉棢汪瀇王網网罒罓罔罖莣菵蚟蛧蝄誷輞辋迋魍|亢伉匟囥嫝嵻康忼慷扛抗槺漮炕犺砊穅粇糠躿邟鈧鏮钪閌闶鱇|亣剳匒呾咑哒嗒噠垯墶大妲怛打搭撘汏溚炟燵畗畣瘩眔笚笪答繨羍耷荅荙薘蟽褡詚跶达迏迖迚逹達鎉鎝鐽靼鞑韃龖龘鿎|亥咍咳嗐塰妎孩害氦海烸还酼醢餀饚駭駴骇骸|亨哼啈堼姮恆恒悙撗桁横橫涥烆珩胻脝蘅衡鑅鴴鵆鸻|亩仫凩募坶墓姆峔幕幙慔慕拇暮暯木楘母毣毪氁沐炑牟牡牧牳狇畂畆畒畝畞畮目睦砪穆胟艒苜莯蚞踇鉧鉬钼雮霂|亲侵兓勤吢吣唚嗪噙坅埐媇嫀寑寝寢寴嵚嶔嶜庈懃懄抋捦揿搇撳擒斳昑梣梫檎欽沁澿瀙珡琴琹瘽禽秦笉綅耹芩芹菣菦菳藽蚙螓螼蠄衾覃親誛赾鈙鈫鋟钦锓雂靲顉駸骎鮼鳹鵭|亳仢伯侼僠僰勃博哱啵嚗孹嶓帛愽懪拨挬搏撥播擘桲檗欂泊波浡淿渤溊煿牔狛猼玻瓝瓟癶癷盋砵碆礡礴秡箔簙簸簿糪紴缽肑胉脖膊舶艊菠萡葧蔔蘗蚾袯袰袹襏襮謈譒趵跛踣蹳郣鈸鉑鉢鋍鎛鑮钵钹铂镈餑餺饽馎馛馞駁駮驋驳髆髉鮊鱍鵓鹁|亷僆劆匲匳嗹噒堜奁奩媡嫾嬚帘廉怜恋慩憐戀摙敛斂梿楝槤櫣歛殓殮浰涟湅溓漣潋澰濂濓瀮瀲炼煉熑燫琏瑓璉磏簾籢籨練縺纞练羷翴联聨聫聮聯脸臁臉莲萰蓮蔹薕蘝蘞螊蠊裢裣褳襝覝謰蹥连連鄻錬鍊鎌鏈鐮链镰鬑鰊鰱鲢|人亻仁仞仭任刃刄壬妊姙屻岃忈忍忎扨朲杒栠栣梕棯牣祍秂秹稔紉紝絍綛纫纴肕腍芢荏荵衽袵訒認认讱躵軔轫鈓銋靭靱韌韧飪餁饪魜鵀|什伸侁侺兟呻哂堔妽娠婶嬸审宷審屾峷弞愼慎扟敒昚曋曑柛椹榊氠沈涁深渖渗滲瀋燊珅甚甡甧申瘆瘮眒眘瞫矤矧砷神祳穼籶籸糁糂紳绅罙罧肾胂脤腎莘葚葠蓡蔘薓蜃蜄裑覾訠訷詵諗讅诜谂谉身邥鉮鋠頣駪魫鯓鯵鰰鰺鲹鵢|仄则則啧嘖嫧崱帻幘庂択择捑擇昃昗樍歵汄沢泎泽溭滜澤皟瞔矠礋笮箦簀舴蔶蠌襗諎謮責賾责赜迮鸅齚齰|仅今仐伒侭僅僸儘凚劤劲勁卺厪噤嚍堇堻墐壗妗嫤嬧寖尽巹巾廑惍慬搢斤晉晋枃槿歏殣津浕浸溍漌濅濜烬煡燼珒琎琻瑨瑾璡璶盡矜矝砛祲禁筋紟紧緊縉缙荕荩菫蓳藎衿襟覲觐觔謹谨賮贐赆近进進金釒釿錦钅锦靳饉馑鹶黅齽|仆僕匍噗圃圑圤埔墣扑撲擈攴攵普暜曝朴樸檏氆浦溥潽濮瀑炇烳獛璞痡瞨穙纀脯舖舗莆菐菩葡蒱蒲諩譜谱贌蹼酺鋪鏷鐠铺镤镨陠鯆|仍扔礽芿辸陾|仏佛坲梻|仑伦侖倫囵圇埨婨崘崙惀抡掄棆沦淪溣碖磮稐綸纶耣腀芲菕蜦論论踚輪轮錀陯鯩|仓仺倉傖凔嵢欌沧滄濸獊舱艙苍蒼藏螥賶鑶鶬鸧|仔傤儎再哉在宰崽扗栽洅渽溨災灾烖甾畠睵縡賳載载酨|他侤傝嚃嚺塌塔墖她它崉挞搨撻榙榻橽毾沓涾溻澾濌牠狧獭獺祂禢粏褟誻譶趿踏蹋蹹躂躢遝遢鉈錔铊闒闥闧闼阘鞜鞳鮙鰨鳎|仜叿吰吽呍哄嚝垬妅娂宏宖屸弘彋揈撔晎汯沗泓洪浤渱渹潂澒灴烘焢玒玜硡竑竤篊粠紅紘紭綋红纮羾翃翝耾苰荭葒葓蕻薨虹訇訌讧谹谼谾軣輷轟轰鈜鉷銾鋐鍧閎閧闀闂闳霐霟鞃鬨魟鴻鸿黉黌|代侢傣叇呆呔垈埭岱帒带帯帶廗待怠懛戴曃柋歹殆瀻獃玳瑇甙簤紿緿绐艜蚮蝳袋襶貣貸贷跢蹛軑軚軩轪迨逮霴靆骀鴏黛黱|仦仯吵嘲巐巢巣弨怊抄晁朝樔欩漅潮炒焣焯煼牊眧窲窼罺耖觘訬謿超轈鄛鈔钞麨鼂鼌|仧仩伥倀倡偿僘償兏厂厰唱嘗嚐场場塲娼嫦尝常廠徜怅悵惝敞昌昶暢椙氅淐焻猖琩瑒瑺瓺甞畅畼肠腸膓苌菖萇裮誯鋹錩锠長镸长閶阊韔鬯鯧鱨鲳鲿鼚|仨卅挲撒櫒洒灑脎萨蕯薩訯鈒钑隡靸颯飒馺|们們呇悶懑懣扪捫暪椚焖燜玧璊穈菛虋鍆钔門閅门闷|仮凡凢凣勫匥反噃墦奿嬎嬏帆幡忛憣払旙旛杋柉梵棥樊橎氾汎泛滼瀪瀿烦煩燔犯犿璠畈畨番盕矾礬笲笵範籓籵緐繁繙羳翻膰舤舧范蕃薠藩蘩蠜襎訉販贩蹯軓軬輽轓返釩鐇鐢钒颿飜飯飰饭鱕鷭|仰佒佯傟养劷咉坱垟央姎岟崵崸徉怏恙慃懩扬抰揚攁敭旸昜暘杨柍样楊楧様樣殃氜氧氱泱洋漾瀁炀炴烊煬玚珜疡痒瘍癢眻礢禓秧紻羊羏羕胦蛘蝆詇諹軮輰鉠鍈鍚钖阦阳陽雵霷鞅颺飏飬養駚鰑鴦鴹鸉鸯|仴倭偓卧唩喔婐婑媉幄我挝捾握斡枂楃沃涡涴涹渥渦濣焥猧瓁瞃硪窝窩肟腛臒臥莴萵薶蜗蝸踒齷龌|件侟俭俴倹健僭儉兼冿减剑剣剪剱劍劎劒劔囏囝坚堅堿墹奸姦姧寋尖帴幵建弿彅徤惤戋戔戩戬拣挸捡揀揃揵搛撿擶旔暕枧柬栫梘检検椾楗榗樫檢檻櫼歼殱殲毽洊涧渐減湔湕溅漸澗濺瀐瀸瀽煎熞熸牋牮犍猏玪珔瑊瑐监監睑睷瞯瞷瞼硷碊碱磵礀礆礛礷笕笺筧简箋箭篯簡籛糋絸緘縑繝繭缄缣翦肩腱臶舰艦艰艱茧荐菅菺葌蒹蔪蕑蕳薦藆虃螹蠒袸裥襇襉襺見覵覸见詃諓諫謇謭譛譼譾谏谫豜豣賎賤贱趝趼跈践踐踺蹇轞鉴鋻鍳鍵鏩鐗鐧鐱鑑鑒鑬鑯鑳锏键間间雃鞬鞯韀韉餞餰饯馢鬋鰎鰔鰜鰹鲣鳒鳽鵑鵳鶼鹣鹸鹻鹼麉|份偾僨分吩坋坟墳奋奮妢岎帉幩弅忿愤憤昐朆枌梤棻棼橨氛汾瀵炃焚燌燓獖瞓秎竕粉粪糞紛纷羒羵翂膹芬蒶蕡蚠蚡衯訜豮豶躮轒酚鈖鐼隫雰餴饙馚馩魵鱝鲼黂黺鼖鼢|仿倣匚坊堏妨房放方旊昉昘枋汸淓牥瓬眆紡纺肪舫芳蚄訪访趽邡鈁錺钫防髣魴鲂鴋鶭|伂佩俖呸培姵帔怌斾旆毰沛浿犻珮肧胚蓜衃裴裵賠赔轡辔配醅錇锫阫陪霈馷|伄凋刁刟叼吊奝屌弔弴彫扚掉汈琱瘹盄瞗碉窎窵竨簓蓧藋虭蛁訋誂調貂釣鈟銚銱鋽錭鑃钓铞雕雿魡鮉鯛鲷鳭鵰鼦|伅吨噸墩墪庉惇撉撴敦楯沌潡炖燉犜獤盹盾砘碷礅蜳趸踲蹲蹾躉逇遁遯鈍钝镦頓顿驐|伆刎吻呅呡問塭妏彣抆揾搵文昷桽榅榲歾殟汶渂温溫炆珳瑥璺瘒瘟稳穏穩紊紋絻繧纹缊聞肳脗芠莬蕰蚉蚊螡蟁豱輼轀辒鎾閺閿闅闦问闻阌雯鞰顐饂馼駇魰鰛鰮鳁鳼鴍鼤|伌僾凒叆哀哎唉啀嗌嗳嘊噯埃堨塧壒娾嫒嬡嵦愛懓懝挨捱敱敳昹暧曖欸毐溰溾濭爱瑷璦癌皑皚皧瞹矮砹硋碍礙艾蔼薆藹譪譺賹躷銰鎄鑀锿隘霭靄靉餲馤鱫鴱|伜倅催凗啐啛墔崔嵟忰悴慛摧榱槯毳淬漼濢焠熣獕琗璀疩瘁皠磪竁粋粹紣綷縗翆翠脃脆脺膬膵臎萃襊趡鏙顇|伧儭嗔嚫塵墋夦宸尘忱愖抻捵敐敶晨曟栕桭棽榇樄櫬沉煁琛疢瘎瞋硶碜磣綝臣茞莀莐蔯薼螴衬襯訦諃諶謓讖谌谶賝贂趁趂趻踸軙辰迧郴鈂鍖陈陳霃鷐麎齓齔龀|伨侚偱勋勛勲勳卂噀噚嚑坃埙塤壎壦奞寻尋峋巡巺巽廵徇循恂愻揗攳旬曛杊栒桪樳殉殾毥汛洵浔潠潯灥熏燅燖燻爋狥獯珣璕畃矄稄窨紃纁臐荀蕈薫薰蘍蟳訊訓訙詢训讯询迅迿逊遜鄩醺鑂顨馴駨驯鱏鱘鲟|伬侈侙傺勅勑匙卶叱叺吃呎哧啻喫嗤噄垑墀妛媸尺弛彨彲彳恜恥慗憏懘抶持摛攡敕斥杘欼歯殦池湁漦灻炽烾熾瓻痓痴痸瘛癡眵瞝竾笞筂箎篪粚絺翄翅翤翨耛耻肔胣胵腟茌荎蚇蚩蚳螭袲袳裭褫訵誺謘豉貾赤赿趩踟迟迡遅遟遫遲郗鉓鉹銐鍉雴飭饬馳驰魑鴟鵄鶒鷘鸱麶黐齒齝齿|伮傉努奴孥弩怒搙砮笯胬駑驽|估傦僱凅古咕唂唃啒嘏固堌夃姑嫴孤尳崓崮巬巭愲扢故杚柧梏棝榖榾橭毂汩沽泒淈濲瀔牯牿痼皷皼盬瞽祻稒穀笟箍箛篐糓縎罛罟羖股脵臌苽菇菰蓇薣蛄蛊蠱觚詁诂谷軱軲轂轱辜逧酤鈲鈷錮钴锢雇顧顾餶馉骨鮕鯝鲴鴣鶻鸪鼓鼔|伱伲你倪儗儞匿坭埿堄妮婗嫟嬺孴尼屔屰怩惄愵抳拟擬旎昵晲暱柅棿檷氼泥淣溺狔猊眤睨秜籾縌聣聻胒腻膩臡苨薿蚭蜺觬誽貎跜輗逆郳鈮铌隬霓馜鯢鲵麑齯|伴办半坂姅岅怑扮扳拌搬攽斑斒昄朌板湴版班瓣瓪瘢癍秚粄絆绊肦舨般蝂螁螌褩辦辬鈑鉡钣闆阪靽頒颁魬鳻|伻嘣埄埲塴奟崩嵭揼泵琣琫甏甭甮痭祊綳繃绷菶跰蹦迸逬鏰镚閍鞛|佃傎典厧嚸坫垫墊壂奌奠婝婰嵮巅巓巔店惦扂掂攧敁敟椣槇槙橂殿淀滇澱点玷琔电甸瘨癜癫癲碘簟蒧蕇蜔跕踮蹎鈿钿電靛顚顛颠驔點齻|佊佖俾偪匕吡咇哔啚嗶坒堛壁夶奰妣妼婢嬖嬶屄币幣幤庇庳廦弊弻弼彃彼必怭怶愊愎敝斃朇朼柀柲梐楅榌比毕毖毙毞毴沘湢滗滭潷濞煏熚狴獘獙珌璧畀畁畢疕疪痹痺皕睤碧祕禆秕笓笔筆筚箅箆篦篳粃粊綼縪繴罼聛腷臂舭苾荜荸萆萞蓖蓽蔽薜蜌螕袐裨襅襞襣觱詖诐豍貏貱賁贔赑跸蹕躃躄逼避邲鄙鄨鄪鉍鎞鏎鐴铋閇閉閟闭陛鞸韠飶饆馝駜驆髀髲魓鮅鰏鲾鵖鷝鷩鼊鼻|佋兆召垗妱巶找招旐昭曌枛棹櫂沼炤照燳爫狣瑵皽瞾笊箌罀罩羄肁肇肈詔诏赵趙釗鉊鍣钊駋鮡|佌佽偨刺刾呲垐嬨庛慈朿柌栨次此泚濨玼珁瓷甆疵皉磁礠祠糍絘縒茦茨莿薋蛓螆蠀詞词賜赐趀跐辝辞辤辭雌飺餈骴髊鴜鶿鷀鹚齹|佐作侳做咗唑嘬坐岝岞左座怍捽昨祚秨稓穝筰糳繓胙莋葃葄蓙袏鈼阼飵|佔偡占噡嫸展岾崭嶃嶄嶘嶦惉战戦戰搌斩斬旃旜枬栈栴桟棧榐橏毡氈氊沾湛琖盏盞瞻站綻绽菚薝蘸虥虦蛅覱詀詹譧譫讝谵趈輾轏邅醆閚霑颭飐飦饘驏驙魙鱣鳣鸇鹯|何劾合呵咊和哬啝喝嗃嗬嚇垎壑姀寉峆惒抲敆曷柇核楁欱毼河涸渮澕焃煂熆熇燺爀狢猲癋皬盇盉盍盒碋礉禾篕籺粭紇纥翮翯荷菏萂螛蠚袔褐覈訶訸詥謞诃賀贺赫郃釛鉌鑉閡閤闔阂阖隺靍靎靏鞨頜颌餄饸魺鲄鶡鶮鶴鸖鹖鹤麧齕龁龢|佘厍厙奢射弽慑慴懾捨摂摄攝檨欇涉涻渉滠灄猞畬畭畲社舌舍舎蔎虵蛇蛥蠂設设賒賖赊赦輋韘騇麝|佝傋冓勾啂坸垢够夠姤媾岣彀搆撀构枸構沟溝煹狗玽痀笱篝簼緱缑耇耈耉芶苟蚼袧褠覯觏訽詬诟豿購购遘鈎鉤钩雊鞲韝|佞侫倿儜凝咛嚀嬣宁寍寕寗寜寧拧擰柠橣檸泞澝濘狞獰甯矃聍聹薴鑏鬡鸋|佤劸咓哇嗗嗢坬娃娲媧屲徍挖搲攨洼溛漥瓦瓾畖砙穵窊窐窪聉腽膃蛙袜襪邷韈韤鼃|佧卡咔咖喀垰擖胩裃鉲|佨保儤剝剥勹勽包堡堢報媬孢宝宲寚寳寶忁怉报抱暴曓枹煲爆犦珤窇笣緥胞苞菢葆蕔薄藵虣蚫袌裦褒褓襃豹賲鉋鑤铇闁雹靌飹飽饱駂骲髱鮑鲍鳵鴇鸨齙龅|佪咶坏壊壞徊怀懐懷槐櫰淮瀤耲蘹蘾褢褱踝|佬僗劳労勞咾哰唠嗠嘮姥嫪崂嶗恅憥憦捞撈朥栳橯浶涝澇烙牢狫珯痨癆硓磱窂簩粩老耂耢耮荖蛯蟧躼軂轑酪醪銠鐒铑铹顟髝鮱|佰呗庍拜拝挀捭掰摆擺敗柏栢猈白百稗竡粨粺絔薭襬贁败韛|佲冥凕名命姳嫇慏掵明暝朙榠洺溟猽眀眳瞑茗螟覭詺鄍酩銘铭鳴鸣|佷很恨拫狠痕詪鞎|佺全券劝勧勸啳圈圏埢奍姾婘峑巏弮恮悛惓拳搼权棬椦楾権權泉洤湶烇牶牷犈犬犭瑔畎痊硂筌箞絟綣縓绻荃葲虇蜷蠸觠詮诠跧踡輇辁醛銓鐉铨闎韏顴颧駩騡鬈鰁鳈齤|佻嬥宨岧岹庣恌挑旫晀朓条條樤眺祒祧窕窱笤粜糶絩聎脁芀苕萔蓚蓨蜩覜调趒跳迢鋚鎥鞗髫鯈鰷鲦齠龆|侀倖兴刑哘型垶姓娙婞嬹幸形性悻惺擤星曐杏洐涬滎煋狌猩瑆皨睲硎箵篂緈腥臖興荇莕葕蛵行觪觲謃邢郉醒鈃鉶銒鋞钘铏陉陘餳騂骍鮏鯹|侃偘冚凵刊勘坎埳堪墈崁嵁惂戡栞槛欿歁看瞰矙砍磡竷莰衎輡轗闞阚顑鬫龕龛|來俫倈唻婡崃崍庲徕徠来梾棶涞淶濑瀨瀬猍琜癞癩睐睞筙箂籁籟莱萊藾襰賚賴赉赖逨郲錸铼頼顂騋鯠鵣鶆麳|侉咵垮夸姱挎胯舿誇趶跨銙骻|侎冖冞冪咪嘧塓孊宓宻密峚幂幎幦弥弭彌怽戂擟攠敉榓樒櫁汨沕沵泌洣淧渳滵漞濔濗瀰灖熐爢猕獼瓕眯瞇祢禰秘簚米粎糜糸縻羃羋脒芈葞蒾蓂蔝蔤藌蘪蘼蜜袮覓覔覛觅詸謎謐谜谧迷醚醾醿釄銤镾靡鸍麊麋麛麿鼏|侒俺偣儑唵啽垵埯堓媕安屵岸峖庵按揞晻暗案桉氨洝犴玵痷盦盫罯胺腤荌菴萻葊蓭誝諳谙豻貋銨錌铵闇隌雸鞌鞍韽馣鮟鵪鶕鹌黯|侓僇剹勎勠卢卤噜嚕嚧圥坴垆塶塷壚娽峍庐廘廬彔录戮掳摝撸擄擼攎曥枦栌椂樐樚橹櫓櫨氇氌泸淕淥渌滷漉潞澛瀂瀘炉熝爐獹玈琭璐璷瓐甪盝盧睩矑硉硵碌磠祿禄稑穋穞箓簏簬簵簶籙籚粶纑罏胪膔臚舮舻艣艪艫芦菉蓾蔍蕗蘆虂虏虜螰蠦謢賂赂趢路踛蹗輅轆轤轳辂辘逯醁鈩錄録錴鏀鏕鏴鐪鑥鑪镥陆陸露顱颅馿騄騼髗魯魲鯥鱸鲁鲈鴼鵦鵱鷺鸕鸬鹭鹵鹿麓黸|侔劺哞恈某眸繆蛑謀谋踎鍪鞪鴾麰|侘偛刹剎叉嗏嚓垞奼姹察岔嵖差扠挿插揷搽杈查査槎檫汊猹疀碴秅紁臿艖茬茶衩詧詫诧蹅銟鍤鑔锸镲靫餷馇|侣侶偻僂儢勴吕呂垏屡屢履嵂律慮挔捋捛旅梠榈櫖櫚氀氯滤濾焒爈率祣稆穭箻絽綠緑縷繂绿缕膂膐膟膢葎藘虑褛褸郘鋁鑢铝閭闾驢驴|侦侲偵圳塦姫嫃寊屒帧帪幀弫抮挋振揕搸斟昣朕枕栚桢楨榛樼殝浈湞溱潧澵獉珍珎瑧甄甽畛疹眕眞真眹砧碪祯禎禛稹箴籈紖絼縝縥纼缜聄胗臻萙葴蒖蓁薽袗裖覙診誫诊貞賑贞赈軫轃轸辴遉酙針鉁鋴錱鍼鎭鎮针镇阵陣震駗鬒鱵鴆鸩黰|侧側冊册厕厠夨廁恻惻憡拺敇测測畟笧策筞筴箣簎粣荝萗萴蓛|侪儕喍囆拆柴犲瘥祡肞芆茝虿蠆袃訍豺釵钗|侬儂农哝噥弄挊挵檂欁浓濃燶癑禯秾穠繷脓膿蕽襛譨農辳醲鬞齈|侯候厚后吼呴喉垕堠帿後洉犼猴瘊睺矦篌糇翭翵茩葔豞逅郈鄇銗鍭餱骺鮜鯸鱟鲎鲘齁|侻俀僓娧尵弚推橔煺穨腿蓷藬蘈蛻蜕褪蹆蹪退隤頹頺頽颓駾骽魋|侽南喃囡娚婻戁抩揇暔枏柟楠湳煵男畘腩莮萳蝻諵赧遖难難|侾俲傚削効咲哓哮啸嘋嘨嘯嘵嚻囂婋孝宯宵小崤庨彇恔憢揱撨效敩斅斆晓暁曉枭枵校梟櫹歊歗毊洨消涍淆潇瀟灱灲烋焇熽猇獢痚痟皛皢硝硣穘窙笑筱筿箫箾篠簘簫綃绡翛肖膮萧蕭藃虈虓蟂蟏蟰蠨訤詨誟誵謏踃逍郩銷销霄颵驍骁骹髇髐魈鴞鴵鷍鸮|便匾卞变変峅弁徧忭惼扁抃揙昪汳汴炞煸牑猵獱玣甂砭碥稨窆笾箯籩糄編緶缏编艑苄萹藊蝙褊覍諚變貶贬辡辧辨辩辫辮辯边遍邉邊釆鍽閞鞕鞭鯾鯿鳊鴘|促噈媨徂怚憱橻殂猝瘄瘯簇粗縬脨蔟觕誎趗踧踿蹙蹴蹵酢醋顣麁麄麤鼀|俄偔僫匎卾厄吪呃呝咢咹噁噩囮垩堊堮妸妿姶娥娿婀屙岋峉峨峩崿廅恶悪惡愕戹扼搤搹擜枙櫮歞歺涐湂珴琧皒睋砈砐砨硆磀礘腭苊莪萼蕚蚅蛾蝁覨訛誐諤譌讍讹谔豟軛軶轭迗遌遏遻鄂鈋鈪鋨鍔鑩锇锷閼阏阨阸頋頞頟額顎颚额餓餩饿騀魤鰐鰪鱷鳄鵈鵝鵞鶚鹅鹗齃齶|俇僙光咣垙姯广広廣桄洸灮炗炚炛烡犷獷珖胱臦臩茪輄逛銧黆|俈刳哭喾嚳圐堀库庫廤枯桍楛狜瘔矻秙窋窟絝绔苦袴裤褲跍郀酷骷鮬|俎卆卒哫唨崒崪族椊爼珇祖租箤組组菹葅蒩詛诅足踤鎺鏃镞阻靻|俒倱圂婚婫尡忶惛慁掍昏昬棔殙浑涽混渾溷焄焝琿睧睯睴碈荤葷蔒觨諢诨轋閽阍餛馄魂鼲|俗傃僳嗉囌塐塑夙嫊宿愫憟梀榡樎樕橚櫯殐泝涑溯溸潚潥玊珟璛甦碿稣穌窣簌粛粟素縤肃肅膆苏蔌藗蘇蘓觫訴謖诉谡趚蹜速遡遬酥鋉餗驌骕鯂鱐鷫鹔|俩|俳哌徘拍排棑沠派渒湃牌犤猅箄簰簲蒎輫鎃|俵儦墂婊嫑幖彪摽标標檦淲滮瀌熛爂猋瘭磦穮脿膘臕藨表裱褾諘謤贆錶鏢鑣镖镳颩颮颷飆飇飈飊飑飙飚驫骉髟鰾鳔麃|俷剕匪厞吠啡奜妃婓婔屝废廃廢悱扉斐昲暃曊朏棐榧櫠沸淝渄濷狒猆疿痱癈篚緋绯翡肥肺胇胏胐腓芾菲萉蕜蜚蜰裶誹诽費费鐨镄陫霏靅非靟飛飝飞餥馡騑騛鯡鲱鼣|俻倍偝偹備僃北卑唄备孛悖悲惫愂憊揹昁杮杯柸桮梖椑焙牬犕狈狽珼琲盃碑碚禙糒背苝蓓藣蛽被褙誖貝贝軰輩辈邶郥鄁鉳鋇鐾钡陂鞁鞴骳鵯鹎|倊倧偬傯堫宗嵏嵕嵸总惣惾捴揔搃摠昮朡棕椶焧熧燪猔猣疭瘲碂磫稯粽糉糭綜緃総緫緵縂縦縱總繌纵综翪腙葼蓗蝬豵踨踪蹤鍐鑁騌騣骔鬃鬉鬷鯮鯼|倎兲唺塡填天婖屇忝恬悿掭搷晪殄沺淟添湉琠瑱璳甛甜田畋畑痶盷睓碵磌窴紾緂胋腆舔舚菾覥觍賟酟錪闐阗靔靝餂鴫鷆鷏黇|倒刀刂到叨噵壔导導岛島嶋嶌嶹忉悼捣捯搗擣朷椡槝檤氘燾瓙盗盜祷禂禱稲稻纛翢翿舠艔菿螩衜衟裯蹈軇辺道釖陦隝隯魛鱽|倓僋叹啴嗿嘆嘽坍坛坦埮墰墵壇壜婒弹忐怹憛憳憻探摊擹攤昙暺曇榃橝檀歎毯湠滩潬潭灘炭燂璮痑痰瘫癱碳磹罈罎舑舕菼藫袒襢談譚譠谈谭貚貪贪郯醈醓醰鉭錟钽锬镡顃|倕吹圌垂埀捶搥桘棰槌炊箠腄菙錘鎚锤陲顀龡|倗傰剻匉嘭堋塜塳弸彭怦恲憉抨捀捧掽搒朋梈棚椖椪槰樥泙淎淜漰澎烹皏砰硑硼碰磞稝竼篷纄膨芃莑蓬蘕蟚蟛袶踫軯輣錋鑝閛韸韼駍騯髼鬅鬔鵬鹏|倥埪孔崆恐悾控涳硿空箜躻錓鞚鵼|倦劵勌勬卷呟埍奆姢娟巻帣慻捐捲朘桊涓淃焆狷獧瓹眷睊睠絭絹绢罥羂腃臇菤蔨蠲裐讂鄄鋑鋗錈鎸鐫锩镌鞙餋鹃|倮儸剆啰囉囖峈捰摞攞曪椤欏泺洛洜漯濼犖猡玀珞瘰癳砢硦笿箩籮絡纙络罗羅脶腡臝荦萝落蓏蘿螺蠃裸覶覼詻跞躶逻邏鏍鑼锣镙雒頱饠駱騾驘骆骡鮥鵅鸁|倰冷唥堎塄愣棱楞睖碐稜薐踜|倳兹剚吇呰咨啙嗞嗭姉姊姕姿子字孜孳孶崰嵫恣杍栥梓椔榟橴淄渍湽滋滓漬澬牸玆眥眦矷禌秄秭秶稵笫籽粢紎紫緇緕纃缁耔胔胾自芓茈茊茡茲荢菑葘蓻虸觜訾訿諮谘貲資赀资赼趑趦輜輺辎鄑釨鈭錙鍿鎡锱镃頾頿髭鯔鰦鲻鶅鼒齍齜龇|倴坌奔奙捹撪本桳楍泍渀犇畚笨翉苯蟦贲逩錛锛|倸偲啋埰婇寀彩才採材棌毝猜睬綵縩纔菜蔡裁財财跴踩采|债債夈宅寨捚摘斋斎榸檡瘵砦窄粂翟鉙齋|倾傾儬凊剠勍卿圊埥夝寈庆庼廎情慶掅擎擏晴暒棾樈檠檾櫦殑殸氢氫氰淸清漀濪甠硘碃磬綮罄苘葝蜻請謦请軽輕轻郬錆鑋靑青靘頃顷鯖鲭黥|偄堧壖媆撋朊瑌瓀碝礝緛耎腝軟輭软阮|偌叒婼嵶弱挼捼楉焫爇箬篛若蒻鄀鰙鰯鶸|偗剩剰勝升呏圣墭声嵊憴斘昇晟晠曻枡椉榺橳殅泩渻湦焺牲珄琞生甥盛省眚竔笙縄繉繩绳聖聲胜苼蕂譝貹賸鉎鍟阩陞陹鵿鼪|偳剬塅媏断斷椴段毈煅瑖短碫端簖籪緞缎腶葮褍躖鍛鍴锻|偶吘呕嘔塸怄慪櫙欧歐殴毆沤漚熰瓯甌耦腢膒蕅藕藲謳讴鏂鴎鷗鸥|偺儧儹兂咱喒噆揝撍攅攒攢昝暂暫橵濽灒瓉瓒瓚禶篸簪簮糌襸讃讚賛贊赞趱趲蹔鄼酂酇錾鏨鐕鐟饡鵤|傁凁叜叟嗖嗽嗾廀廋捜搜摉摗擞擻櫢溲獀瘶瞍籔艘蒐蓃薮藪螋鄋醙鎪锼颼飕餿馊騪|傆元円冤剈原厡厵员員噮囦园圆圎園圓垣垸塬妴媛媴嫄嬽寃怨悁惌愿掾援杬棩楥榞榬橼櫞沅淵渁渆渊渕湲源溒灁爰猨猿瑗盶眢禐笎箢緣縁缘羱肙芫苑茒葾蒝蒬薗薳蚖蜎蜵蝝蝯螈衏袁裫裷褑褤謜贠轅辕远逺遠邍邧酛鈨鋺鎱院願駌騵魭鳶鴛鵷鶢鶰鸢鸳鹓黿鼋鼘鼝|傇傛冗坈媶嫆嬫宂容峵嵘嵤嶸戎搈搑曧栄榕榮榵槦毧氄溶瀜烿熔爃狨瑢穁穃絨縙绒羢肜茙茸荣蓉蝾融螎蠑褣軵鎔镕駥|傌吗嗎嘛嘜妈媽嫲孖杩榪溤犘犸獁玛瑪痲痳睰码碼祃禡罵蔴蚂螞蟆蟇遤鎷閁馬駡马骂鬕鰢鷌麻|傍垹塝帮幇幚幫挷捠梆棒棓榜浜牓玤磅稖綁縍绑膀艕蒡蚌蜯謗谤邦邫鎊镑鞤髈|傓僐删刪剼善嘇圸埏墠墡姍姗嬗山幓彡扇挻搧擅敾晱杉柵栅椫樿檆歚汕潸澘灗炶煽熌狦珊疝痁睒磰禪穇笘縿繕缮羴羶脠膳膻舢芟苫蟮蟺衫覢訕謆譱讪贍赡赸跚軕邖鄯釤銏鐥钐閃閊闪陕陝饍騸骟鯅鱓鱔鳝|傕却卻埆塙崅悫愨慤搉榷炔燩琷瘸皵硞确碏確礐礭缺缼蒛趞闋闕阕阙雀鵲鹊|傧儐宾彬摈擯斌梹椕槟檳殡殯汃滨濒濱濵瀕玢瑸璸繽缤膑臏虨豩豳賓賔邠鑌镔霦頻顮髌髕髩鬂鬓鬢|傩儺喏愞懦懧挪掿搦梛榒橠稬穤糑糥糯諾诺蹃逽鍩锘|傫儡儽厽垒塁壘壨嫘擂攂樏檑櫐櫑欙泪洡涙淚灅瓃畾瘣癗矋磊磥礌礧礨禷类累絫縲纇纍纝缧罍羸耒肋蔂蕌蕾藟蘱蘲蘽虆蠝誄讄诔轠酹銇錑鐳鑘鑸镭雷靁頛頪類颣鱩鸓鼺|傮凿唕唣喿噪慥早枣栆梍棗澡灶煰燥璅璪皁皂竃竈簉糟艁薻藻蚤譟趮蹧躁造遭醩鑿|傲凹厫嗷嗸嚣坳垇墺奡奥奧媪媼嫯岙岰嶅嶴廒慠懊抝拗摮擙敖柪梎滶澚澳熬爊獒獓璈磝翱翶翺聱艹芺蔜螯袄襖謷謸軪遨鏊鏖镺隞驁骜鰲鳌鷔鼇|傸刅创刱剏剙創噇床怆愴摐牀牎牕疮瘡磢窓窗窻闖闯|僄剽勡嘌嫖彯徱慓旚殍漂犥瓢皫瞟票篻縹缥翲莩蔈薸螵醥闝顠飃飄飘驃骠魒|僔噂墫尊嶟捘撙樽瀳繜罇譐遵銌鐏鱒鳟鶎鷷|僜凳噔墱嬁嶝戥櫈灯燈璒登瞪磴竳等簦艠覴豋蹬邓鄧鐙镫隥|僣呫帖怗聑萜蛈貼贴鉄銕鐡鐵铁飻餮驖|僧鬙|僵勥匞匠塂壃夅奖奨奬姜将將嵹弜弶摪摾桨槳橿櫤殭江洚浆滰漿犟獎畕畺疅疆礓糡糨絳繮绛缰翞耩膙茳葁蒋蔣薑螀螿講謽讲豇酱醤醬降韁顜鱂鳉|僶冺刡勄垊姄岷崏忞忟怋悯惽愍慜憫抿捪敃敏敯旻旼暋民泯湣潣玟珉琘琝瑉痻皿盿砇笢笽簢緍緡缗罠苠蠠鈱錉鍲閔閩闵闽鰵鳘鴖黽|僿嗮嘥噻塞愢揌毢毸簺腮賽赛顋鰓鳃|儅党凼噹圵垱壋婸宕嵣当愓挡擋攩档檔欓氹潒澢灙珰璗璫瓽當盪瞊砀碭礑筜簜簹艡荡菪蕩蘯蟷裆襠譡讜谠趤逿鐺铛闣雼黨|儇吅咺喧塇夐媗嫙宣弲怰悬愃愋懁懸揎旋昍昡晅暄暶梋楦檈泫渲漩炫烜煊煖玄玹琁琄瑄璇璿痃癣癬眩眴睻矎碹禤箮絢縼繏绚翧翾萱萲蓒蔙蕿藼蘐蜁蝖蠉衒袨諠諼譞谖贙軒轩选選鉉鍹鏇铉镟颴駽鰚|儓冭台囼坮太夳嬯孡忕忲态態抬擡旲枱檯汰汱泰溙炱炲燤箈籉肽胎臺舦苔菭薹跆邰酞鈦钛颱駘鮐鲐|儖兰厱嚂囒壈壏婪嬾孄孏岚嵐幱惏懒懢懶拦揽擥攔攬斓斕栏榄欄欖欗浨滥漤澜濫瀾灆灠灡烂燗燣燷爁爛爤爦璼瓓篮籃籣糷繿纜缆罱葻蓝藍蘫蘭褴襕襤襴襽覧覽览譋讕谰躝醂鑭钄镧闌阑韊顲|儣况劻匡匩卝哐圹壙夼岲忹恇懬懭抂旷昿曠框況洭爌狂狅眖眶矌矿砿硄礦穬筐筺絋絖纊纩誆誑诓诳貺贶軖軠軦軭邝邼鄺鉱鋛鑛鵟黋|儱咙哢嚨垄垅壟壠嶐巃巄徿拢攏昽曨朧栊梇槞櫳泷湰滝漋瀧爖珑瓏癃眬矓砻礱礲窿竉竜笼篭籠聋聾胧茏蘢蠪蠬襱豅贚躘鏧鑨陇隆隴霳靇驡鸗龍龒龓龙|儴勷嚷壌壤懹攘瀼爙獽瓤禳穣穰纕蘘譲讓让躟鬤|兄兇凶匂匈哅忷恟敻汹洶焸焽熊熋胷胸芎訩詗詾讻诇賯雄|兊兌兑垖堆塠对対對怼憝憞懟濧瀩痽碓磓祋綐薱譈譵轛鐓鐜队陮隊頧鴭|克刻勀勊匼可嗑坷堁壳娔客岢嵑嵙嶱恪愘愙揢搕敤柯棵榼樖殼氪渇渴溘炣牁牱犐珂疴痾瞌碦磕礊礚科稞窠緙缂翗艐苛萪薖蚵蝌衉課课趷軻轲醘鈳錁钶锞頦顆颏颗騍骒髁|內内娞氝氞脮腇錗餒馁鮾鯘|六刘劉嚠塯媹嬼嵧廇懰旈旒柳栁桞桺榴橊橮流浏溜澑瀏熘熮珋琉瑠瑬璢畄留畱疁瘤癅硫磂磟綹绺罶羀翏蒥蓅藰蟉裗蹓遛鋶鎏鎦鏐鐂锍镏镠雡霤飀飂飅飗餾馏駠駵騮驑骝鬸鰡鶹鷚鹠鹨麍|兽収受售垨壽夀守寿手扌授收涭狩獣獸痩瘦綬绶膄艏鏉首|冎刮剐剮劀卦叧呱啩寡挂掛栝桰歄煱瓜絓緺罣罫胍褂詿诖趏踻颪颳騧鴰鸹|冣厜咀嗺嘴噿嶊嶵晬最栬槜樶檇檌璻祽稡絊纗罪脧蕞蟕辠酔酻醉鋷錊|冦剾劶口叩宼寇彄怐扣抠摳敂滱眍瞉瞘窛筘簆芤蔲蔻釦鷇|冾圶峠帢恰拤掐殎洽硈胢葜跒酠鞐髂|凂坆堳塺妹媄媒媚媺嬍寐嵄嵋徾抺挴攗旀昧枚栂梅楣楳槑毎每沒没沬浼渼湄湈煝煤燘猸玫珻瑂痗眉眛睂睸祙禖篃美羙脄脢腜苺莓葿蝞袂跊躾郿酶鋂鎂鎇镁镅霉韎鬽魅鶥鹛黣黴|准凖埻宒準稕窀綧肫衠訰諄谆迍|凑楱湊腠輳辏|凟剢匵厾嘟堵妒妬嬻度暏杜椟櫝殬殰毒涜渎渡瀆牍牘犊犢独獨琽瓄皾督睹秺笃篤肚芏荰螙蠧蠹裻覩読讀讟读豄賭贕赌醏錖鍍鑟镀闍阇靯韇韣韥騳髑黩黷|凯凱剀剴勓嘅垲塏奒开忾恺愒愷愾慨揩暟楷欬炌烗蒈輆鍇鎎鎧鐦铠锎锴開闓闿颽|刌吋壿存寸忖拵村澊皴竴籿膥踆邨|划劃化华呚哗嘩埖夻姡婲婳嫿嬅崋搳摦撶杹枠桦椛槬樺滑澅猾画畫畵砉硴磆糀繣舙花華蒊蕐蘤螖觟話誮諙諣譁譮话釫錵鏵铧驊骅鷨黊|刖哕啘噦妜嬳岄岳嶽彟恱悅悦戉抈捳曰曱月樾泧瀹爚玥矱礿禴箹篗籆籥籰粤粵約约蘥蚎蚏説越趯跀跃躍軏鈅鉞鑰钺閱閲阅鸑鸙黦龠|別别彆徶憋瘪癟癿莂虌蛂蟞襒蹩鱉鳖鼈龞|刨匏咆垉奅庖抛拋泡炮炰爮狍疱皰砲礟礮脬萢袍褜跁跑軳靤鞄麅麭|刯哽埂堩峺庚挭暅更梗椩浭焿畊絙絚綆緪縆绠羮羹耕耿莄菮賡赓郠骾鯁鲠鶊鹒|刷唰耍誜|剉剒厝夎嵯嵳挫措搓撮棤瑳痤睉矬磋脞莝莡蒫蓌蔖虘蹉逪遳醝銼錯鎈锉错鹺鹾|剋尅|剌啦喇嚹垃拉揦揧搚擸攋旯柆楋櫴溂爉瓎瘌砬磖翋腊臈臘菈藞蜡蝋蝲蠟辢辣邋鑞镴鞡鬎鯻|剖咅哣垺娝婄抔抙捊掊犃箁裒|剸团団圕團墥彖慱抟摶槫檲湍湪漙煓猯畽疃篿糰褖貒鏄鷒鷻|劗攥籫繤纂纉纘缵躜躦鉆鑚鑽钻|劘嗼嚤圽塻墨妺嫫嫼嬤嬷寞尛帓帞懡抹摩摸摹擵昩末枺模橅歿殁沫漠瀎爅獏瘼皌眜眽眿瞐瞙砞磨礳秣糢絈縸纆耱膜茉莈莫蓦藦蘑蛨蟔謨謩谟貃貈貉貊貘銆鏌镆陌靺饃饝馍驀髍魔魩魹麼麽默黙|劥吭坑妔挳摼牼硁硜硻誙銵鍞鏗铿阬|劭勺卲哨娋少弰捎旓杓柖梢潲烧焼燒玿稍筲紹綤绍艄芍莦萷蕱蛸袑輎邵韶髾鮹|劰喵妙媌嫹庙庿廟描杪淼渺玅眇瞄秒竗篎緢緲缈苗藐邈鶓鹋|勂吿告夰峼搞杲槀槁槔槹橰檺櫜皋皐睾祮祰禞稁稾稿筶篙糕縞缟羔膏臯菒藁藳誥诰郜鋯鎬锆韟餻高髙鷎鷱鼛|勜嗡塕奣嵡攚暡滃瓮甕瞈罋翁聬蓊蕹螉鎓鶲鹟齆|匋咷啕夲套嫍幍弢慆掏搯桃梼槄檮洮涛淘滔濤焘瑫祹絛綯縚縧绦绹萄蜪裪討詜謟讨轁迯逃醄鋾陶鞀鞉鞱韜韬飸饀饕駣騊鼗|匘呶垴堖夒嫐孬峱嶩巎怓恼悩惱憹挠撓淖猱獶獿瑙硇碙碯脑脳腦臑蛲蟯詉譊鐃铙閙闹鬧|匝咂咋囃囋囐帀拶杂桚沞沯砸臜臢襍迊鉔雑雜雥韴魳|匨塟奘弉牂羘脏臓臟臧葬蔵賍賘贓贜赃銺駔驵髒|匴狻痠祘笇筭算蒜酸|卄哖唸埝姩年廿念惗拈捻撚撵攆涊淰焾碾秊秥簐粘艌蔫蹍蹨躎輦辇辗鮎鯰鲇鲶鵇黏|卛帅帥摔甩缞蟀衰|卬岇昂昻枊盎肮醠骯|厖吂哤壾娏庬忙恾杗杧氓汒浝漭牤牻狵痝盲盳硥硭笀芒茫茻莽莾蘉蛖蟒蠎邙釯鋩铓駹|双塽孀孇慡欆漺灀爽礵縔艭鏯雙霜騻驦骦鷞鸘鹴|叠啑喋垤堞峌幉恎惵戜挕揲曡柣楪殜氎爹牃牒瓞畳疂疉疊眣眰碟絰绖耊耋胅臷艓苵蜨蝶褋褺詄諜谍趃跌跮蹀迭镻鰈鲽鴩|叡壡枘桵橤汭瑞甤睿緌繠芮蕊蕋蕤蘂蘃蚋蜹銳鋭锐|吀咩哶孭幭懱搣櫗滅灭烕礣篾蔑薎蠛衊鑖鱴鴓|吖啊嗄錒锕阿|吞呑啍噋囤坉屯忳旽暾朜氽涒焞臀臋芚蛌豘豚軘霕飩饨魨鲀黗|否妚殕紑缶缹缻雬鴀|吮橓瞚瞤瞬舜蕣順顺鬊|呙啯嘓囯囶囻国圀國埚堝墎崞帼幗彉彍惈慖懖掴摑果椁楇槨淉漍濄猓瘑簂粿綶聒聝腂腘膕菓蔮虢蜾蝈蟈裹褁輠过過郭鈛鍋鐹锅餜馃馘|呛唴啌嗆嗴墏墙墻嫱嬙嶈廧強强彊戕戗戧抢搶摤斨枪椌槍樯檣溬漒炝熗牄牆猐獇玱瑲篬繈繦羌羗羟羥羫羻腔艢蔃蔷薔蘠蜣襁謒跄蹌蹡鎗鏘鏹锖锵镪|呠喯喷噴歕湓濆瓫盆翸葐|呢抐疒眲訥讷|呣|咼喎外崴歪竵顡|品嚬姘娦嫔嬪拚拼榀汖牝玭矉砏礗穦聘薲蘋蠙貧贫顰频颦馪驞|哈奤紦蛤鉿铪|哟唷喲|哦噢筽|哾啜嚽娕娖婥惙戳擉歠涰磭綽繛绰趠踀踔輟辍辵辶逴酫鑡餟齪龊|啃垦墾恳懇掯肎肯肻裉褃豤貇錹|啪妑帊帕怕掱杷潖爬琶皅筢耙舥苩葩袙趴|啬嗇懎摵擌栜歮歰洓涩渋澀澁濇濏瀒瑟璱瘷穑穡穯繬色譅轖銫鏼铯閪雭飋|嗨嘿潶黑黒|嗯|嗲|嘈嶆愺慅慒懆撡操曹曺槽漕糙肏艚艸草蓸螬褿襙鄵鏪騲鼜|嘎嘠噶尕尜尬旮玍釓錷钆魀|嘚得徳德恴悳惪棏淂的脦鍀锝|噌层層嶒曾竲蹭驓|囜您拰脌|困坤堃堒壸壼崐崑悃捆昆晜梱涃潉焜熴猑琨瑻睏硱祵稇稛綑菎蜫裈裍裩褌醌錕锟閫閸阃騉髠髡髨鯤鲲鵾鶤鹍|囷夋宭峮帬羣群裙裠逡|囸日衵釰釼鈤馹驲|坠墜娷惴椎沝甀畷硾礈笍綴縋缀缒腏膇諈贅赘追醊錐錣鑆锥隹騅骓鵻|垳夯斻杭沆笐筕絎绗航苀蚢裄貥迒頏颃魧|埁岑嵾涔笒|埽嫂扫掃掻搔氉溞瘙矂繅缫臊螦颾騒騷骚髞鰠鱢鳋|壮壯壵妆妝娤幢庄庒戇撞桩梉樁湷焋状狀粧糚荘莊装裝|奀峎恩摁煾蒽|奏掫揍棷棸箃緅菆諏诹走赱邹郰鄒鄹陬騶驺鯐鯫鲰黀齱齺|女恧朒沑籹衂衄釹钕|奻暖渜煗餪|妁愬搠朔槊欶洬烁爍獡矟硕碩蒴說说鎙鑠铄|妞忸扭杻汼炄牛牜狃紐纽莥鈕钮靵|娆嬈扰擾桡橈繞绕荛蕘襓遶隢饒饶|娘嬢孃酿醸釀|婩疟瘧硸虐|媃宍揉柔楺渘煣瑈瓇禸粈糅肉脜腬葇蝚譳蹂輮鍒鞣韖騥鰇鶔|嫋嬝嬲尿樢脲茑蔦袅裊褭鳥鸟|嫩嫰恁|孙孫损損搎榫槂狲猻笋筍箰簨荪蓀蕵薞鎨隼飧飱鶽|宽寛寬梡欵款歀窽窾臗鑧髋髖|巑撺攛櫕欑殩汆熶爨穳窜竄篡簒蹿躥鑹镩|帨水氵氺涗涚睡祱稅税脽裞誰谁閖|廓扩拡括挄擴濶筈萿葀蛞闊阔霩鞟鞹韕頢髺鬠|忑忒慝特犆蟘鋱铽|怎譖谮|惹渃热熱|戝蠈賊贼鰂鱡鲗|扥扽|抓撾檛爪簻膼髽|拴栓涮腨閂闩|拽跩|揣搋膗膪踹|擦攃礤礸遪|晒曬筛篩簁簛籭酾|森椮槮襂|槈檽獳羺耨鎒鐞|橍润潤膶閏閠闰|欻|給给|缪謬谬|能|誒诶|鞥'
  const nameSounds = '㑇㤘伷侜僽冑周呪咒咮啁喌噣嚋妯婤宙州帚徟掫昼晝晭椆洲淍炿烐珘甃疛皱皺盩睭矪碡箒籀籒籕粙粥紂縐繇纣绉翢肘胄胕舟荮菷葤薵詋謅譸诌诪调賙赒軸輈輖轴辀週郮酎銂霌駎駲騆驟骤鯞鵃鸼|㑊一乁乂义乊乙乚乛亄亦亿仡以仪伇伊伿佁佚佾侇依俋倚偯儀億儗儗兿冝刈劓劮勚勩匇匜医叆叕吚呓呭呹咦咿唈嗌噫囈圛圯坄垼埶埸墿壱壹夁夷奕妷姨媐嫕嫛嬄嬑嬟宐宜宧寱寲射尾屹峄峓崺嶧嶬嶷已巸帟帠幆庡廙异弈弋弌弬彛彜彝彞彵役忆忔怈怡怿恞悒悘悥意憶懌懝懿扅扆扡抑拸挹掜揖撎攲攺敡敧敼斁旑旖易昳晹暆曀曎杙杝枍枻柂栘栧栺桋棭椅椬椸榏槸檍檥檹欥欭欹歝殔殪殹毅毉沂沶泄泆洟洢浂浥浳渏湙溢漪潩澺瀷炈焬焲煕熠熤熪熼燚燡燱狋狏猗獈玴珆瑿瓵畩異疑疙疫痍痬瘗瘞瘱癔益眙睪瞖矣礒祎禕秇移稦穓竩笖箷篒簃籎縊繄繶繹绎缢羛羠義羿翊翌翳翼耴肄肊胰膉臆舣艗艤艺艾芅苅苡苢荑萓萟蓺薏藙藝蘙虉蚁蛇蛜蛡蛦蛾蜴螔螘螠蟻衣衤衪袘袣裔裛裿褹襼觺訲訳詍詒詣誃誼謻譩譯議讉讛议译诒诣谊豙豛豷貖貤貽贀贻跇跠踦軼輢轙轶辷迆迤迱迻逘逸遗遺邑郼鄓酏醫醳醷釔釴釶鈘鈠鉯銥鎰鏔鐿钇铱镒镱阣隿霬頉頤頥顊顗颐食飴饐饴駅驛驿骮鮧鮨鯣鳦鴺鶂鶃鶍鷁鷊鷖鷧鷾鸃鹝鹢鹥黓黟黳齮齸|㕮㳇乀乶付伏伕佛俌俘俛俯偩傅冨凫刜副匐呋呒咈咐哹嘸坿垘垺复夫妇妋姇娐婏婦媍嬔孚孵宓富尃岪峊巿帗幅幞府弗弣彿復怤怫懯払扶抙抚拂拊捊捬撫敷斧旉服枎枹柎柫柭栿桴棴椨椱榑氟泭洑浮涪滏澓炥烰焤父玞玸琈璷甫甶畉畐畗癁盙砆砩祓祔福禣秿稃稪竎符笰筟箁箙簠粰糐紨紱紼絥綍綒緮縛纀绂绋缚罘罦翇肤胕脯腐腑腹膚艀艴芙芣芾苻茀茯荂荴莩菔萯葍蓲蕧虙蚥蚨蚹蛗蜅蜉蝜蝠蝮衭袚袝袱複褔襆襥覄覆訃詂諨讣豧負賦賻负赋赙赴趺跗踾輔輹輻辅辐邞郙郛鄜酜釜釡鈇鉘鉜鍑鍢阜阝附韍韨頫颫颰馥駙驸髴鬴鮄鮒鮲鰒鲋鳆鳧鳬鳺鴔鵩鶝麩麬麱麸黻黼|㘎丆仠佄傼兯函凾厂厈含哻唅喊圅垾娢嫨寒屽崡嵅忓悍憨憾扞捍撖撼攼旰旱晗晘暵梒椷歛汉汗汵浛浫涆涵漢澏瀚焊焓熯爳犴猂琀甝皔睅笒筨罕翰肣肣莟菡蔊虷蚶蛿蜬蜭螒譀谽豃輚邗邯酣釬銲鋎鋡閈闞闬阚雗韓韩頇頷顄顸颔馠馯駻魽鳱鶾鼾|㙍亸仛凙刴剁剟剫咄哆哚喥嚉嚲垛垜埵堕墮墯多夛夺奪奲媠尮崜度惰憜挅挆掇敓敚敠敪朵朶杕杝枤柁柂柮桗椯毲沰沲畓痥硾綞缍舵袳裰趓跢跥跺踱躱躲軃鈬鐸铎陊陏隋隓隳飿饳馱駄驮鵽|㙘么乐仸侥倄偠傜僥匋吆咬喓嗂垚堯夭妖姚婹媱宎尧尭岆峣崾嶢嶤幺徭徺怮恌愮抭揺搖摇摿撽暚曜杳枖柼楆榚榣樂殀殽溔滧烄烑熎燿爻狕猺獟珧瑤瑶疟瘧皐眑矅磘祅穾窅窈窑窔窕窯窰筄箹約繇纅约耀肴腰舀艞苭药葯葽蓔薬藥蘨袎要覞訞詏謠謡讑谣軺轺遙遥邀邎銚鎐钥铫闄陶隃靿顤颻飖餆餚騕鰩鱙鳐鴁鴢鷂鷕鹞鼼齩|㙦些亵伳偕偞偰僁儶写冩劦勰协協卨卸叶嗋噧嚡垥塮夑奊契娎媟孈寫屑屟屧峫嶰廨徢恊愶慀懈拹挟挾揳搚携撷擕擷攜斜旪暬枻栧梋械楔榍榝榭樧歇泄泻洩渫滊澥瀉瀣灺炧炨烲焎熁燮燲爕猲獦獬瑎碿祄禼糏紲絏絜絬綊緤緳縀繲纈绁缬缷翓胁脅脇脋膎薢薤藛蝎蝢蟹蠍蠏血衺褉褻襭觟解觧諧謝讗谐谢躞躠邂邪靾鞋鞢鞵韘韰颉鮭鲑齂齘齛齥龤|㛃丯介价借倢偈偼傑價刦刧刼劫劼卩卪吤哜唶啑喈喼嗟嚌堦堺她妎姐婕媎媘媫嫅孑家寁尐屆届岊岕崨嵑嵥嶰嶱嶻巀幯庎徣悈戒截扢拮捷接掲掶揭搩擑擮擳斺昅杢杰桀桔桝椄楐楬楶楷榤檞毑洁洯湝滐潔煯犗狤玠琾瑎界畍疌疖疥痎癤皆睫砎碣礍秸稭竭節紒結絜结羯耤脻节芥莭菨蓵藉蚧蛣蛶蜐蝔蠘蠞蠽街衱衸袓袷袺裓褯解觧訐詰誡誱謯讦诘诫趌踕迼鉣鍻鎅镼阶階鞂鞊頡颉飷骱魪鮚鲒鶛鶡|㛚仝佟侗偅僮勭同哃嗵囲垌峂峒峝庝彤恫恸慟憅捅晍曈朣桐桶樋橦氃洞浵潼炵烔燑犝狪獞痌痛眮瞳砼硧秱穜童筒筩粡絧統綂统膧茼蓪蚒衕詷赨通酮鉖鉵銅铜餇鮦鲖|㛹便偏囨媥扁楄楩片犏猵獱瑸璸篇緶缏翩胼腁覑諞谝貵賆跰蹁鍂駢騈騗騙骈骗骿魸鶣|㟃丝亖伺似佀価俟俬偲傂儩兕凘厮厶司咝嗣嘶噝四姒娰媤孠寺巳廝思恖愢撕斯杫枱柶梩楒榹死汜泀泗泤洍洠涘澌瀃燍牭磃祀禗禠禩私竢笥簛糸糹絲緦纟缌罳耛耜肂肆蕬蕼虒蛳蜤螄蟖蟴覗貄釲鈶鈻鉰銉銯鋖鍶鐁锶颸飔食飤飴飼饲駟騃騦驷鯣鷥鸶鼶|㠇丩久乆九乣倃僦剹勼匓匛匶厩咎啾奺就廄廏廐慦捄揂揪揫摎救旧朻杦柩柾桕樛欍殧氿汣灸牞玖疚稵究糺糾紤纠臼舅舊舏萛赳酒镹阄韭韮鬏鬮鯦鳩鷲鸠鹫麔齨|㠓儚冡勐夢夣孟尨幪庬懜懞懵掹擝曚朦梦橗檬氋氓溕濛猛獴甍甿癦盟瞢矇矒礞艋艨莔萌蒙蕄虻蜢蝱蟒蠓鄳鄸鋂錳锰雺霥霿靀顭饛髳鯍鯭鸏鹲黾鼆|㥄令伶凌刢另呤囹坽夌姈婈孁岭岺崚嶺彾掕昤朎柃棂棱櫺欞泠淩澪灵炩燯爧狑玲琌瓴皊砱祾秢稜竛笭紷綾绫羐羚翎聆舲苓菱蓤蔆蕶蘦蛉衑袊裬詅跉軨輘酃醽鈴錂铃閝陵零霊霗霛霝靈領领駖魿鯪鲮鴒鸰鹷麢齡齢龄龗|㧐倯傱凇吅娀宋崧嵩嵷庺忪怂悚愡愯慫憽捒揔摗松枀枩柗梥棇楤檧淞漎濍硹竦耸聳菘訟誦讼诵送鎹頌颂餸駷鬆|㧑会佪僡儶匯卉咴哕喙嘒噅噕噦嚖囘回囬圚堕墮婎媈嬒孈寭屶屷幑廆廻廽彗彙彚徻徽恚恛恢恵悔惠慧憓懳拻挥揮撝晖晦暉暳會桧椲楎槥橞檅檓檜櫘殨毀毁毇汇泋洃洄浍湏溃滙潓潰澮濊瀈灰灳烠烣烩煇燬燴獩珲琿璤璯痐瘣睳瞺硊禈秽穢篲絵繢繪绘缋翙翚翬翽芔茴荟蔧蕙薈薉藱蘳虺蚘蛔蛕蜖螝蟪袆褘詯詼誨諱譓譭譿讳诙诲豗賄贿輝辉迴逥銊鏸鐬闠阓隓隳靧頮顪颒餯鮰鰴麾|㧟会侩儈凷哙噲圦块塊墤巜廥快擓旝會欳浍澮狯獪璯筷糩脍膾蒉蒯郐鄶駃鱠鲙|㫰㮾勆哴啷埌塱嫏崀廊斏朖朗朤桹榔樃欴浪烺狼琅瑯硠稂筤艆莨蒗蓈蓢蜋螂誏躴郎郒郞鋃鎯锒閬阆駺|㬊唤喚喛嚾圜垸堚奂奐嬛孉宦寏寰峘嵈幻患愌懁懽换換擐攌桓梙槵欢歓歡洹浣涣渙漶澣澴烉焕煥犿狟獂獾环瑍環瓛痪瘓睆瞏糫絙綄緩繯缓缳羦肒荁萈萑蒝藧讙豢豲貆貛轘还逭還郇酄鍰鐶锾镮闤阛雈雚驩鬟鯇鯶鰀鲩鴅鵍鹮|㬎仙仚伭佡僊僩僲僴先冼县咁咞咸哯唌啣嗛嘕垷埳塪壏奾妶姭姺娊娴娹婱嫌嫺嫻嬐孅宪尟尠屳岘峴崄嶮幰廯弦彡忺憪憲憸懢挦掀掺搚搟撊撏攇攕显晛暹杴枮槏橌橺櫶欦毨氙洗涀涎湺溓澖瀗灦烍燹狝猃献獫獮獻玁现玹珗現甉痫癇癎盷県睍瞯礥祆禒秈稴筅箲籼粯糮絃絤綅綖綫線縣繊纎纖纤线缐羡羨羬胘腺臔臤臽舷苋苮莧莶薟藓藖蘚蚬蚿蛝蜆衔衘褼襳見见誢誸諴譣豏賢贒贤赻跣跹蹮躚軐輱酰醎醶銑銛銜銽鋧錎鍁鍌鏾鑦铣铦锨锬閑閒闲限陥险陷険險霰韅韯韱顕顯餡馅馦鮮鱻鲜鶱鷳鷴鷼鹇鹹麙麲鼸|㬚伡俥偖勶呫唓坼奲尺屮彻徹扯掣揊摰撤撦澈烢烲焎爡瞮砗硨硩聅莗蛼車车迠頙|㭎亢冈冮刚剛堈堽岗岡崗戅戆戇扛掆摃杠棡槓港焵焹牨犅犺疘矼碙筻綱纲缸罁罡肛釭鋼鎠钢鿍|㭕䓛伹佉佢刞劬匤区區厺去取呿坥娶屈岖岨岴嶇忂憈戌戵抾敺斪曲朐欋欔欪氍浀淭渠灈焌煀爠璖璩癯瞿磲祛竘竬筁籧粬紶絇翑翵耝胊胠臞苣菃葋蕖蘧蚼蛆蛐蝺螶蟝蠷蠼衐衢袪覰覷覻觑詓詘誳诎趋趍趣趨躣躯軀軥鑺閴闃阒阹駆駈驅驱髷魼鰸鱋鴝鶌鸜鸲麮麯麴麹黢鼁鼩齲龋|㰀丽例俐俚俪傈儮儷凓刕利剓剺劙力励勵历厉厘厤厯厲叓叕吏呖哩唎唳喱嚟嚦囄囇坜塛壢娌娳婯嫠孋孷屴岦峢峲巁廲悝悡悧悷慄戾扐扚搮擽攊攦攭斄暦曆曞朸李杝枥柂栃栎栗栛梨梩梸棃棙樆檪櫔櫟櫪欐欚歴歷沥沴沵浬浰涖溧漓澧濿瀝灕爄爏犁犂犛犡狸猁珕理琍瑮璃瓅瓈瓑瓥疠疬痢癘癧皪盠盭睙睝砅砬砺砾磿礪礫礰礼禮禲离秝穲立竰笠筣篥篱籬粒粝粴糎糲綟縭纅纚纚缡罹脷艃苈苙茘荔荲莅莉菞蒚蒞蓠蔾藜藶蘺蚸蛎蛠蜊蜧蝷蟍蟸蠇蠡蠣蠫裏裡褵觻詈謧讈豊貍赲跞躒轢轣轹迣逦邌邐郦酈醨醴里釐鉝銐鋫鋰錅鎘鏫鑗锂镉隶隷隸離雳靂靋驪骊鬁鬲鯉鯏鯬鱧鱱鱺鲡鲤鳢鳨鴗鵹鷅鸝鹂麗麜黎黧|㳘充冲嘃宠寵崇崈徸忡憃憧揰摏沖浺涌漴爞珫痋种緟罿翀舂艟茺虫蝩蟲衝褈蹖重銃铳隀|㳚休伵侐俆偦冔勖勗卹叙吁呴喐喣嘘嘼噓圩垿墟壻妶姁婿媭嬃序徐怴恓恤惐慉戌掝揟敍敘旭旴昫晇暊朂朐栩楈槒欨欰欻歔歘殈汿沀洫浒淢湏湑溆滀滸漵潊烅烼煦燸獝珝珬畜疞盢盨盱眗瞁矞砉禑稰稸糈絮綇続緒緖緰縃繻續绪续聓聟胥芧蒣蓄蓲蓿蕦藇藚虗虚虛蚼蛡蝑裇訏許訹詡諝諿譃许诩谞賉邪鄦酗醑銊鑐需須頊须顼驉鬚魆魖鱮|㴔丌丮乁乩亟亼亽伋伎佶偈偮僟其兾冀几击刉刏剂剞剤劑勣卙即卽及叝叽吉咭哜唧喞嗘嘰嚌圾坖垍基堲塈塉墼奇妀妓姞姬嫉季寂寄尐屐屰岌嵆嵇嵴嶯己帺幾庴廭彐彑彶徛忌忣急悸惎愱憿懠懻戟戢技挤掎揤摖撃撠撽擊據擠攲敧旡既旣暨暩曁朞期机极枅梞棘楖楫極槉槣樭機橶檕檝檵櫅櫭殛毄汥汲泲洎济淁済湒漃漈潗激濈濟瀱焏犄犱玑璣璾畟畸畿疾痵瘠癠癪皀皍瞉矶磯磼祭禝禨积稘稩稷稽穄穊積穖穧笄笈筓箕箿簊簎籍系紀紒級給継綨緁緝績繋繫繼级纪给继绩缉罽羁羇羈耤耭肌脊膌臮艥芨芰苙茍茤荠葪蒺蓟蔇蕀蕺薊薺藉蘎蘮蘻虀虮蝍螏蟣裚襀襋覉覊覬觊觙觭計記誋諅諔譏譤计讥记诘谻賫賷赍趌趞跡跻跽踑踖蹐蹟躋躤躸輯轚辑迹郆銈銡錤鍓鏶鐖鑇鑙际際隮集雞雧霁霵霽革鞊鞿韲飢饑饥驥骥髻鬾魕魝魢魥鮆鯚鯽鰶鰿鱀鱭鱾鲚鲫鳮鵋鶏鶺鷄鷑鸄鸡鹡麂齌齎齏齐齑|㵐亅倔傕决刔劂匷厥叕吷噊噘噱嚼埆壆妜孒孓屩屫崛崫嶡嶥弡彏憠憰戄抉挗捔掘撅撧攫桷橛橜櫭欮氒決泬灍焳熦燋爑爝爴爵獗玃玦玨珏瑴璚疦瘚矍矞矡砄穱絕絶繘绝脚臄芵蕝蕨虳蚗蟨蟩袦覐覚覺觉角觖觮觼訣誳譎诀谲貜赽趉趹蹶蹷躩鈌鐍鐝钁镢駃髉鳜鴂鴃鷢|㵘僈埋墁姏娨嫚屘幔悗慢慲摱曼槾樠満满滿漫澫澷熳獌瞒瞞矕絻縵缦蔄蔓蔓蘰蛮螨蟎蠻襔謾谩鄤鏋鏝镘鞔顢颟饅馒鬗鬘鰻鳗|㶲佣俑傭勇勈咏喁嗈噰埇塎墉壅嫞嵱庸廱彮怺恿悀惥愑愹慂慵拥揘擁柡栐槦永泳涌湧滽澭灉牅牗用甬痈癕癰砽硧臃苚蒏蛹詠踊踴邕郺鄘醟銿鏞镛雍雝顒颙饔鯒鰫鱅鲬鳙鷛|㸆丂尻嵪拷攷栲洘烤焅犒考薧銬铐靠髛鮳鯌鲓|㸌伙佸俰剨劐吙和咟喐嚄嚯嚿夥奯姡彠惑或捇掝擭攉旤曤檴沎活湱漷漷濊濩瀖火灬煷獲癨眓矆矐礊祸禍秮秳秴穫窢篧耠耯臛艧获蒦藿蠖謋豁貨货趏邩鈥鍃鑊钬锪镬閄雘霍靃韄騞|㺄丂与乻予于亐伃伛余俁俞俞俣俼偊傴僪儥兪匬叞吁吾唹喁喅喩喻噳圄圉域堉堣堬奥奧妤妪娛娪娯娱婾媀媮嫗嬩宇寓寙尉屿峪崳嵎嵛嶎嶼庽庾彧御忬悆惐愈愉愚慾懙戫扜扝扵挧捓捥揄敔斔斞於旟昱杅栯桙棛棜棫楀楡楰榆櫲欎欝欤欥欲歈歟歶毓浴淢淤淯渔渝湡滪漁潏澚澞澦灪灹焴煜熨燏燠爩牏狱狳獄玉玗玙琙琟瑀瑜璵畬痏瘀瘉瘐癒盂盓睮矞砡硢硲礇礖礜祤禦禹禺秗稢稶穥穻窬窳竽箊篽籅籞籲粖粥紆緎纡罭羭羽翑聿肀育腴臾舁舆與艅艈芋芌茟茰菀萭萮萸蒮蓣蓹蔚蕍蕷薁藇蘌蘛虞虶蜟蜮蝓螸衧袬裕褕覦觎誉語諛諭謣譽语谀谕谷豫貐踰軉輍輿轝込迂迃逳逾遇遹邘邪郁鄅酑醧釪鈺銉鋊錥鍝鐭钰閾阈陓隃隅隩雓雤雨雩霱預頨预飫餘饇饫馀馭騟驈驭骬髃鬰鬱鬻魊魚魣鮽鯲鰅鱊鱼鳿鴥鴧鴪鵒鷠鷸鸆鸒鹆鹬麌齬齵龉|㻬兎兔凃凸吐唋啚図图圖圗土圡堍堗塗墿宊屠峹嵞嶀庩廜徒怢悇捈捸揬摕梌檡汢涂涋湥潳瑹痜瘏禿秃稌突筡腯荼莵菟葖蒤趃跿迌途酴釷鈯鋀鋵鍎钍馟駼鵌鵚鵵鶟鷋鷵鼵|㽏乾仠佄倝凎凲咁坩尲尴尶尷干幹忓感擀攼敢旰杆柑桿榦橄檊汵泔淦漧澉澸灨玕玵甘疳皯盰矸秆稈竿笴筸篢簳粓紺绀肝芉苷虷衦詌贑贛赣赶趕迀酐骭魐鱤鳡鳱|㿠偟兤凰喤堭塃墴奛媓宺崲巟幌徨怳恍惶愰慌揘晃晄曂朚楻榥櫎汻湟滉潢炾煌熀熿獚瑝璜癀皇皝皩磺穔篁簧縨肓艎荒葟蝗蟥衁詤諻謊谎趪遑鍠鎤鐄锽隍韹餭騜鰉鱑鳇鷬黃黄|䁖偻僂剅喽嘍塿娄婁寠屚嵝嶁廔慺搂摟楼樓溇漊漏熡甊瘘瘺瘻瞜篓簍耧耬艛蒌蔞蝼螻謱貗軁遱鏤镂陋露鞻髅髏鷜|䂮圙寽掠略畧稤鋝鋢锊|䃅䗖仾低俤偙僀厎呧哋唙啇啲嘀嚁地坔坘坻埅埊埞堤墆墑墬奃娣媂嫡岻嵽嶳帝底廸弟弤彽怟慸扚抵拞掋提揥摕敌敵旳杕枑枤柢梊梑棣楴樀氐涤渧渧滌滴焍牴狄玓珶甋疐的眱睇砥碮碲磾祶禘秪笛第篴籴糴締缔羝翟聜肑腣苐苖茋荻菂菧蒂蓧蔋蔐蔕藡蝃蝭螮袛覿觌觝詆諟諦诋谛豴趆踶蹢軧迪递逓遆遞適遰邸釱鉪鏑镝阺隄靮鞮頔馰骶髢鯳鸐|䃎乍偧剳劄厏吒咋咤哳喋喥喳奓宱怍扎扎抯拃挓揸搾摣札柞柤查査栅楂榨樝渣溠潳灹炸煠牐甴痄皶皻眨砟箚紥紮耫苲蚱蚻蜡觰詐諎譇譗诈軋轧醡鍘铡閘闸霅飵馇鮓鮺鲊鲝齄齇|䅟傪儏参參叄叅喰嘇囋嬠孱惨惭慘慙慚憯掺摲朁残殘湌澯灿燦爘璨穇篸粲薒蚕蝅蠶蠺謲鏒飡餐驂骖黪黲|䌹侰僒冂冋冏囧坰埛扃扄泂浻澃炅炯烱煚煛熲燛窘絅綗臦臩蘏蘔褧迥逈銄顈颎駉駫|䎃冄冉呥嘫姌媣染橪然熯燃珃繎肰苒蒅蚦蚺衻袇袡髥髯|䎖囎増增憎曽曾橧熷璔甑矰磳竲綜縡繒综缯罾譄贈赠鄫鋥锃鱛|䏝专传傳僎僝剸叀啭囀堟塼嫥孨専專恮撰沌漙灷瑑瑼甎砖磗磚竱篆篹篿簨籑縳耑腞膞膞蒃蟤襈諯譔賺贃赚転轉转鄟顓颛饌馔鱄|䏡䴓世丗乨乭亊事什仕似使侍兘冟势勢匙十卋厔史呞呩咶啫嗜嘘噓噬埘埶塒士失奭始姼媞嬕实実室宩宲寔實尸屍屎峕峙崻崼嵵市师師式弑弒徥忕忯恀恃惿戺拭拾揓施时旹是昰時枾柹柿栅栻楴榁榯檡殖氏泽浉湜湤湿溡溮溼澤澨濕炻烒煶狧狮狶獅瑡畤痑眂眎眡睗矢石硕碩示礻祏秲竍笶筮箷簭籂絁耆舐舓莳葹蒒蒔蓍虱蚀蝕蝨螫褷襫襹視视觢試詩誓諟諡謚識识试诗谥豕貰贳軾轼辻适逝遈適遾邿酾醳釃釈释釋釶鈰鉂鉃鉇鉐鉽銴鍦铈食飠飾餙餝饣饰馶駛驶鮖鯴鰘鰣鰤鲥鲺鳲鳾鶳鸤鼫鼭|䏲䴘体俶倜偍傂剃剔厗啑啼嗁嚏嚔奃媂媞屉屜屟崹弟徥徲悌悐惕惖惿戻挮掦提揥擿替朑桋梯棣歒殢涕渧漽珶瑅瓋眣睼碮磃禔禵稊笹籊綈緹绨缇罤苐荑蕛薙裼褅褆謕趧趯踢蹄蹏躰軆逖逷遆醍銻鍗锑題题騠骵體髰鬀鬄鮷鯷鳀鵜鶗鶙鷈鷉鷤鹈|䐃俊儁军君呁均埈姰寯峻懏捃攈攟晙桾棞汮浚濬焌燇珺畯皲皸皹碅竣筠箘箟莙菌葰蚐蜠袀覠賐軍郡鈞銁銞鍕钧陖隽雋頵餕馂駿骏鮶鲪鵔鵕鵘麇麏麕龜龟|䓖儝卭嬛宆惸憌桏橩焪焭煢熍琁琼璚瓊瓗睘瞏穷穹窮竆笻筇舼茕藑藭蛩蛬赹跫邛銎|䓨偀僌啨営嘤噟嚶塋夃婴媖媵嫈嬰嬴孆孾嵤巆巊应廮影応愥應摬撄攍攖旲映景暎朠柍桜桯梬楧楹樱櫻櫿浧浧渶溁溋滎滢潁潆濙濚濴瀅瀛瀠瀯瀴灐灜焸焽煐熒營爃珱瑛瑩璎瓔甇甖瘿癭盁盈眏矨硬碤礯禜穎籝籯緓縈纓绬缨罂罃罌耺膡膺英茔荥荧莹莺萤营萦萾蓥藀蘡蛍蝇蝧蝿螢蠅蠳褮覮謍譍譻賏贏赢軈迎郢鎣鐛鑍锳霙鞕韺頴颍颕颖鱦鴬鶑鶧鶯鷪鷹鸎鸚鹦鹰|䓫七丌乞亓亝亟企伎俟倛傶僛其凄剘启呇呚呮咠唘唭啐啓啔啟喰嘁噐器圻埼墄夡奇契妻娸婍屺岂岐岓崎嵜帺弃忔忯恓悽愒愭慼慽憇憩懠戚扱捿掑揭摖攲敧斉斊旂旗晵暣期杞枝柒栔栖桤桼梩棄棊棋棨棲榿槭檱櫀欫欹欺歧气気氣汔汽沏泣洓淇淒湆湇滊漆濝炁焏猉玂玘琦琪璂甈畁畦疧盀盵矵砌碁碕碛碶磜磧磩礘祁祇祈祺禥稘稽竐竒簯簱籏粸紪綥綦綨綮綺緀緝绮缉罊耆肵脐臍艩芑芞芪荠萁萋萕葺蕲薺藄藒蘄蚑蚔蚚蛴蜝蜞螇螧蟿蠐袳褀褄觭訖諆諬讫豈起趞跂蹊軝迄迉邔郪鄿釮錡鏚鐑锜闙陭隑霋頎颀騎騏騹骐骑鬐鬿魌鯕鰭鲯鳍鵸鶀鶈麒麡齊齐|䓬䦃丵倬剢劅卓叕啄啅噣圴墌妰娺彴拙捉捔撯擆擢斀斫斮斱斲斵晫桌梲棁棳棹椓槕櫡汋浊浞涿淖濁濯灂灼炪烵焯燋犳琢琸着硺禚穛穱窡窧篧籗籱繳缴罬聉茁著蓔藋蠗蠿諁諑謶诼趠酌鋜鐯鐲镯鵫鷟|䖯亏傀刲匮匱喟喹嘳夔奎媿嬇尯岿巋巙悝愦愧憒戣揆晆暌楏楑櫆殨溃潰煃犪盔睽瞆瞶磈窥窺篑簣籄聧聩聭聵胿膭葵蒉蕢藈蘷虁虧蝰謉跬蹞躨逵鄈鍨鍷闚隗頍頯顝餽饋馈馗騤骙魁鮭|䖯佤凹劸咓哇唲啘嗗嗢坬娃娲婠媧屲帓徍挖搲攨洼溛漥瓦瓾畖砙穵窊窐窪聉腽膃蛙袜襪邷韈韎韤鮭鼃|䗛休俢修咻嗅嚊宿岫峀庥朽樇溴滫潃烌珛琇璓秀糔綉繍繡绣羞脙脩臭臹苬螑袖褎褏貅銝銹鎀鏅鏥鏽锈飍饈馐髤髹鮴鱃鵂鸺齅|䗪乇乽厇哲啠啫喆嗻嗻嚞埑嫬悊慹扸折折搩摺晢晣杔柘棏樜歽浙淛着矺砓磔籷粍者聑著蔗虴蛰蜇螫蟄蟅袩褶襵詟謫謺讁讋谪赭踷輒輙轍辄辙这這適遮銸鍺锗馲鮿鷓鹧|䗴亭侱侹停厅厛听圢娗婷嵉庁庍庭廰廳廷忊挺桯梃楟榳汀涏渟濎烃烴烶珽町甼筳綎耓聤聴聼聽脡艇莛葶蜓蝏誔諪邒鋌铤閮霆鞓頲颋鼮|䜣伈伩信俽噷噺囟妡嬜孞廞心忄忻惞愖新昕杺枔欣歆炘焮盺礥脪舋芯莘薪衅襑訢訫軐辛邤釁鈊鋅鐔鑫锌镡阠顖馨馫馸鬵|䝙䢺亍俶傗储儊儲処出刍初助厨嘼埱处媰岀幮廚怵慉憷搐摢摴敊斶杵柷椘楚楮榋樗橱橻檚櫉櫖櫥欪歜泏滀滁濋炪犓珿琡璴畜矗础礎禇竌竐篨絀绌耝耡臅芻菆蒢蒭藸處蜍蟵褚触觸諔豖豠貙趎蹰躇躕鄐鉏鋤锄閦除雏雛鶵黜齣齭齼|䢼侊供公共功匑匔厷唝唝嗊嗊塨宫宮工巩幊廾弓恭愩慐拱拲攻杛栱汞澒熕珙硔碽篢糼糿紅红羾肱蚣觥觵貢贛贡躬躳輁銾鞏髸龏龔龚|䣘伖倘偒傏傥儻劏唐啺嘡坣埫堂塘嵣帑惝愓戃搪摥曭棠榶樘橖汤淌湯溏漟灙烫煻燙爣瑭矘磄禟篖糃糖糛羰耥膅膛蓎薚蝪螗螳赯趟踼蹚躺鄌醣鎕鎲鏜鐋钂铴镋镗闛隚鞺餹饄饧鶶鼞|䥽叵哱嘙嚩坡奤婆尀岥岶廹搫敀昢朴桲櫇泊泺泼洦湐溌潑濼烞猼珀皤破砶笸箥粕繁翍蒪蔢迫鄱酦醗醱釙鉕鏺钋钷陂頗颇駊髲魄|䲟乑伒侌冘凐印吟吲唫喑噖噾嚚囙因圁圻垔垠垽堙堷夤姻婣婬寅尹峾崟崯嶾廕廴引愔慇慭憖憗懚斦朄栶梀檃檭檼櫽欭歅殥殷殷氤泿洇洕淫淾湚湮溵滛濥濦烎犾狺猌珢璌瘖瘾癊癮硍碒磤禋秵窨筃粌絪緸縯胤苂茚茵荫荶蒑蔩蔭蘟蚓螾蟫裀訔訚訡誾諲讔赺趛輑鄞酓酳鈏鈝銀銦铟银闉阥阴陰陻隂隐隠隱霒霠霪靷鞇音韾飮飲饮駰骃鮣鷣齗齦龂龈|䲠偆唇堾媋惷旾春暙朐杶椿槆橁櫄浱淳湻滣漘犉瑃睶箺純纯肫脣膞芚莼萅萶蒓蓴蝽蠢賰輴醇醕錞陙鯙鰆鶉鶞鹑|䲢儯幐滕漛熥疼痋籐籘縢腾膯藤虅螣誊謄邆霯駦騰驣鰧鼟|䴔交佼侥僥僬儌剿劋勦叫呌喬嘂嘄嘐嘦噍噭嚼嚼姣娇嬌嬓孂峤峧嶕嶠嶣徺徼恔悎憍憢憿挍挢捁搅摎摷撟撹攪敎教敫敽敿斍斠晈暞曒校椒樔浇湫湬滘漖潐澆灂灚烄焦煍燋燞爝狡獥珓璬癄皎皦皭矫矯礁穚窌窖笅筊簥絞繳纐绞缴胶脚腳膠膲臫艽茭茮蕉藠虠蛟蟜蟭覐覚覺觉角訆譑譥賋趭跤踋較轇轎轿较郊酵醮釂釥鉸鐎铰餃饺驕骄鮫鱎鲛鵁鷦鷮鹪龣|䴕儠冽列劣劦劽咧哷埒埓姴峛巁巤忚挒挘捩擸栵棙毟洌浖烈烮煭燤爄爉犣猎猟獦獵綟聗脟茢蛚裂趔躐迾颲鬛鬣鮤鱲鴷|䴖丼井京亰俓倞傹儆兢净凈刭剄劤劲勁坓坕坙境妌婙婛婧宑巠幜弪弳径徑惊憬憼擏敬旌旍景晶暻曔桱梷橸殌殑汫汬泾浄涇淨澋瀞猄獍璄璟璥痉痙睛秔稉穽竞竟竧竫競竸箐粇粳精経經綡经聙肼胫脛腈茎荆荊莖菁葏蟼誩警踁迳逕鋞鏡镜阱靓靖静靚靜頚頸颈驚鯨鲸鵛鶁鶄麖麠鼱|䴗且举乬伡侷俥俱倨倶僪具凥剧劇勮匊句咀啹埧埾壉姖娵婅婮寠局居屦屨岠岨崌巈巨巪弆忂怇怐怚惧愳懅懼抅拒拘拠挙挶据掬揟據擧昛枸柜桔梮椇椈椐榉榘橘檋櫸欅歫毩毱沮泃泦洰涺淗渠湨澽炬烥焗焣犋犑狊狙珇琚疽眗瞿矩砠秬窭窶筥簴粔粷繘罝耟聚聥腒舉艍苣苴莒菊菹蒟蒩蓻蘜虡蚷蜛螶袓裾襷詎諊讵豦貗趄趜跔跙距跼踘踞踽蹫躆躹車輂车遽邭郹醵鉅鋦鋸鐻钜锔锯閰陱雎鞠鞫颶飓駏駒駶驧驹鮈鮔鴡鵙鵴鶋鶪鼰鼳齟龃|䴙丕仳伓伾僻劈匹吡否啤噼噽嚊嚭圮坏坯埤壀妚媲嫓屁岯崥嶏庀怶悂憵批披抷揊擗旇朇枇枈椑榌毗毘淠潎澼濞炋焷狉狓猈琵甓疈疋疲痞癖皮睥砒磇礔礕禆秛秠稫笓篺紕纰罢罴罷羆翍耚肶脴脾腗膍芘苉蚍蚽蚾蜱螕螷蠯被裨諀譬豼豾貔辟邳郫釽鈚鈹鉟銔銢錃錍鎞铍闢阰陂陴隦霹鞞駓髬魮魾鮍鲏鴄鵧鷿鸊鼙|䶮严乵俨偃偐傿儼兖兗剡剦匽厃厌厣厭厳厴咽咽唁唌啱喦喭噞嚈嚥嚴囐埏堰塩墕壛壧夵奄妍妟姲姸娫娮嫣嬊嬐嬮嬿孍宴岩崦嵃嵒嵓嶖巌巖巗巘巚延弇彥彦恹愝懕懨戭扊抁掞掞掩揅揜敥昖晏晻暥曕曣曮梴棪椻椼楌樮橪檐檿櫩欕歅殗殷沇沿洝淊淹渰渷湮溎滟演漹灎灔灧灩炎炏烟烻焉焑焔焰焱煙熖燄燕爓牪狿猏猒珚琂琰甗盐眼研砚硏硯硽碞礹窴筵篶簷綖縯罨羬胭腌臙艳艶艷芫莚菸萒蔅虤蜒蝘衍裺褗覎觃觾言訁訮詽諺讌讞讠谚谳豓豔豣贋贗赝躽軅遃郔郾鄢酀酓酽醃醶醼釅铅閆閹閻閼闫阉阎阏阽隁隒雁顏顔顩颜餍饜騐験騴驗驠验鬳魇魘鰋鳫鳱鴈鴳鶠鷃鷰鹽麣黡黤黫黬黭黰黶鼴鼹齞齴龂龑|丁仃叮啶奵定嵿帄忊掟椗濎玎町甼疔盯矴碇碠磸耵聢腚艼萣薡虰蝊訂订酊釘鋌錠鐤钉铤锭靪頂顁顶飣饤鼎鼑|丁争佂凧埥埩塣姃媜峥崝崢幁征徎徰徴徵怔愸憕抍拯挣掙掟揁撜政整晸正氶氶炡烝爭狰猙症癥眐睁睜筝箏篜糽綪聇脀蒸証諍證证诤踭郑鄭鉦錚鏳钲铮靕鬇鲭鴊|丂乔侨俏偢僑僺劁勪喬喿嘺噭墝墧墽壳嫶峤峭嵪嶠巧帩幓幧悄愀憔摮撬撽敲桥槗樵橇橋橾櫵殻殼毃潐煍燆燋犞癄睄瞧硗硚碻磝磽礄礉窍竅箾繑繰缲翘翹荍荞菬蕎藮誚譙诮谯趫趬跷踍蹺蹻躈郻鄡鄥釥鍫鍬鏒鐈鐰锹陗雀鞒鞘鞩鞽韒頝顦骹髚髜|丄上伤傷商垧墒尙尚恦愓慯扄晌樉殇殤汤湯滳漡熵禓緔绱蔏螪裳觞觴謪賞贘赏鋿鏛鑜鞝鬺|丅下乤侠俠傄匣厦叚吓呷唬嚇圷埉夏夓夹夾峡峽廈徦懗捾敮暇柙梺炠烚煆狎狭狹珨瑕疜疨瘕睱瞎硖硤碬磍祫笚筪縖罅翈舝舺芐蕸虲虾蝦螛諕谺赮轄辖遐鍜鎋鎼鏬閕閜陜陿霞颬騢魻鰕鶷黠|万丸倇刓剜卍卐唍埦塆壪夗夗夘妧婉婠完宛岏帵弯彎忨惋惌抏挽捖捥掔晚晥晩晼杤杬梚椀槾毌汍涴湾潫澫灣烷玩琓琬畹皖盌睕瞣碗笂箢紈絻綄綩綰纨绾翫脕脘腕芄莞莬菀萖萬蔓薍蚖蜿蟃豌貦贃贎踠輐輓鋄鋔鋺錽鎫頑顽|万么冒劘嗼嘿嚜嚤圽塻墨妺嫫嫼嬤嬷寞尛帓帞懡戂抹摩摸摹擵攠无昩末枺模橅歾歿殁沒没沫漠瀎爅狢獏瘼皌眜眽眿瞐瞙砞磨礳秣糢絈絔縸纆耱脉膜茉莈莫蓦藦蘑蛨蟆蟔袹謨謩谟貃貈貉貊貘銆鏌镆陌靺饃饝馍驀骳髍魔魩魹麼麽麿默黙|丈仉仗仧傽兏墇嫜嶂帐帳幛幥张弡張彰慞扙掌暲杖樟涨涱漲漳獐璋痮瘬瘴瞕礃章粀粻胀脹蔁蟑賬账遧鄣鏱長长障鞝餦騿鱆麞|三仐伞俕傘厁叁参參叄叅壭帴弎散毵毶毿潵犙糁糝糣糤繖鏒鏾閐饊馓鬖|不佈勏卜卟吥咘哺埔埗埠堡婄峬布庯廍怖悑抪捕捗捬晡柨步歨歩瓿箁篰簿荹蔀补補誧踄轐逋部郶醭鈈鈽錻钚钸餔餢鯆鳪鵏鸔|不否妚殕炰紑缶缹缻雬鴀|丏偭免冕勉勔喕娩婂媔嬵宀愐杣棉檰櫋汅沔渑湎澠牑眄眠睌矈矊矏糆絻綿緜緬绵缅腼臱芇莬葂蝒面靣靦鮸麪麫麵麺黾|丐乢侅匃匄垓姟峐忋戤摡改晐杚概槩槪溉漑瓂畡盖磑祴絠絯胲芥荄葢蓋該该豥賅賌赅郂鈣钙陔隑|丑丒仇侴俦偢儔吜嚋婤嬦帱幬怞惆愁懤抽掫搊杻杽栦梼椆殠燽牰犨犫畤畴疇瘳皗盩瞅矁稠筹篘籌紬絒綢绸臭臰菗薵裯詶讎讐诪跾踌躊遚酧酬醔醜醻雔雠雦魗鮘|且伽切匧厒契妾帹怯悏惬愜慊挈朅栔椄洯淁猰疌砌稧穕窃竊笡箧篋籡聺苆茄蛪趄跙踥郄鍥锲鯜|丘丠仇俅厹叴唒囚坵塸媝崷巯巰恘恷扏搝朹梂楸橚殏毬求汓泅浗渞湫湬湭煪牫犰玌球璆皳盚秋秌穐篍糗紌絿緧肍艽芁莍萩蓲蘒虬虯蚯蛷蝤蝵蟗蠤裘觓觩訄訅賕赇趥逎逑遒邱酋醔釚釻銶鞦鞧頄鮂鯄鰌鰍鰽鳅鶖鹙鼽龜龝龟|丙並仌仒併倂偋傡兵冫冰垪寎屏屛并幷庰怲抦掤摒昞昺枋柄栟栤梹棅槟檳氷炳琕病眪禀秉稟窉竝絣苪蛃誁邴鈵鉼鋲陃靐鞆鞞鞸餅餠饼鮩|业也亪亱倻僷冶叶吔咽喝嘢噎埜堨墷壄夜射峫嶪嶫抴拽捓捙掖揲揶擛擨擪擫晔暍曄曅曗曳曵枼枽椰楪業歋殗洂液漜潱澲烨焆煠燁爗爷爺瑘璍瓛痷皣瞱瞸礏窫緤耶腋葉蠮謁谒邪邺鄴野釾鋣鍱鎁鎑鐷铘靥靨頁页餣饁馌驜鵺鸈|丛从匆叢囪囱婃孮従徔徖從忩怱悤悰愡慒憁暰枞棇楤樅樬樷欉淙漎漗潀潈潨灇焧熜爜琮瑽璁瞛碂篵繱聡聦聪聰苁茐葱蓯蔥藂蟌誴謥賨賩錝鍯鏓鏦騘驄骢|东侗倲働冬冻凍动動勭咚垌埬墥姛娻嬞岽峒崠崬徚恫懂戙挏揰昸東栋棟氡氭洞涷湩烔燑狪硐笗箽絧胨胴腖苳菄董蕫蝀諌迵霘駧鮗鯟鶇鶫鸫鼕|丞乗乘侱偁净凈呈噌城埕埩堘塍塖娍宬峸庱徎悜惩憆憕懲成承抢挰掁揨搶摚撐撑撜晟晿朾枨柽棖棦椉樘橕橖橙檉檙氶泟洆浧浾淨溗澂澄瀓爯牚珵珹琤畻盛睈瞠矃碀秤称称程稱稱穪窚竀筬絾緽罉脭荿蛏蟶裎誠诚赪赬逞郕酲鋮鎗鏿鐣鐺铖铛阷靗頳饓騁騬骋鯎|丟丢銩铥颩|両两亮俍俩倆倞兩凉哴唡啢喨墚悢掚晾梁椋樑涼湸粮粱糧緉脼良莨蜽裲諒谅踉輌輛輬辆辌量鍄靓靚駺魉魎|丣亴优佑佦侑偤優冘卣又友右呦哊唀嚘囿妋姷孧宥尢尤峟峳幼幽庮忧怞怣怮悠憂懮揂攸斿有柚栯梄梎楢槱櫌櫾汼沋油泑浟游湵滺瀀牖牗牰犹狖猶猷獶獿由甴疣痏祐禉秞繇纋羑羪耰聈肬苃莜莠莤莸蕕蚰蚴蜏蝣蝤訧誘诱貁輏輶迶逌逰遊邮郵鄾酉酭釉鈾銪铀铕駀魷鮋鱿鲉麀黝鼬|丧喪嗓搡桑桒槡磉褬鎟顙颡|丨惃棍滚滾睔磙緄緷绲蓘蔉衮袞裷謴輥辊鮌鯀鲧|个亇仡佫佮個割匌各合吤呄咯哥哿嗝嗰嘅圪塥彁愅戈戓戨扢挌搁搿擱敋格槅櫊歌滆滒牫犵猲獦疙盖硌箇紇纥肐胳膈臈臵舸茖葛蓋虼蛒蛤袼裓觡諽謌輵轕鉻鎑鎘鎶铬镉閣閤阁隔革鞈鞷韐韚颌饹騔骼鬲鮥鮯鲄鴚鴿鸽|丫亚亜亞伢俹冴劜厊压厑厓吖呀哑唖啞圔圠圧垭埡堐壓姶娅婭孲岈崕崖庌庘押拁挜掗揠枒桠椏椻氩氬涯漄牙犽猚猰玡琊瓛疋疨痖瘂睚砑碣磍稏窫笌聐芽蕥蚜衙襾覀訝讶軋轧迓邪釾錏鐚铔雅鴉鴨鵶鸦鸭齖齾|丬冸判叛坢媻幋扳拌拚搫攀柈槃沜泮洀湴溿潘瀊炍爿牉畔畨番盘盤盻盼眅眫磐磻籓縏聁肨胖膰般萠蒰蟠袢襻詊跘蹒蹣鋬鎜鑻闆鞶頖鵥|中仲伀众偅冢刣喠堹塚夂妐妕媑尰幒彸徸忠忪斔柊歱汷泈炂煄狆瘇盅眾祌种種穜筗籦終緟终肿腫舯茽蔠蚛蚣蜙螤螽衆衳衶衷諥踵蹱重鈡銿鍾鐘钟锺鴤鼨|丰仹俸偑僼冯凤凨凬凮唪埄堸夆奉妦寷封峯峰崶摓枫桻楓檒沣沨浲渢湗溄漨灃炐烽焨煈熢犎猦琒疯瘋盽砜碸篈綘縫缝艂莑葑蘴蜂蠭覂諷讽豐賵赗逢鄷酆鋒鎽鏠锋霻靊風飌风馮鳯鳳鴌麷|丱倌关冠卝官悹悺惯慣掼摜斡棺樌欟毌泴涫淉潅灌爟琯璭瓘痯瘝癏盥矔矜矝礶祼窤筦管綸纶罆罐舘莞蒄覌観觀观貫贯躀輨遦錧鏆鑵閞関闗關雚館馆鰥鱞鱹鳏鳤鸛鹳|丱俇儣况劻匡匩卝哐圹壙夼岲忹恇懬懭抂旷昿曠框況洭爌狂狅眖眶矌矿砿硄礦穬筐筺絋絖纊纩誆誑诓诳貺贶軖軠軦軭迋邝邼鄺鉱鋛鑛鵟黋|串传傳僢剶喘圌巛川暷椯椽歂氚汌猭玔瑏穿篅膞舛舡舩船荈賗踳輲遄釧钏鶨|丳产僝儃儳冁刬剗剷劖单啴單嘽嚵囅壥婵嬋孱崭嵼嶃嶄巉幝幨廛忏懴懺掺搀摌摲摻攙斺旵梴棎欃毚浐湹滻潹潺澶瀍瀺灛煘燀燀獑產産硟磛禅禪簅緂緾繟繵纏纒缠羼艬苂蒇蕆蝉螹蟐蟬蟾裧襜覘觇誗諂譂讇讒谄谗躔辿鄽酁醦鋋鋓鏟鑱铲镡镵閳闡阐韂顫颤饞馋骣|临亃僯冧凛凜厸吝啉壣崊嶙廩廪恡悋惏懍懔拎撛斴晽暽林橉檁檩淋潾澟瀶焛燐獜琳璘甐疄痳癛癝瞵碄磷箖粦粼綝繗翷膦臨菻蔺藺賃赁蹸躏躙躪轔轥辚遴邻鄰鏻閵阾隣霖驎鱗鳞麐麟|丶主乼伫佇住侏劚助劯嗻嘱囑坾墸壴孎宔尌属屬嵀帾拀拄敱敳斀斸曯朮术朱杼柱柷株槠樦橥櫡櫧櫫欘殶注洙渚潴澍濐瀦灟炢炷烛煑煮燝燭爥猪珠疰瘃眝瞩矚砫硃磩祝祩秼窋竚竹竺笁笜筑筯箸築篫篴簗紵紸絑纻罜羜翥舳芧苎苧茱茿莇著蓫蕏藸蛀蛛蝫蠋蠩蠾袾褚註詝誅諸诛诸豬貯贮跓跦躅軴迬逐逫邾鉒銖鋳鑄钃铢铸陼飳馵駐駯驻鮢鯺鱁鴸鸀麆麈鼄|丷仈八叐叭吧哱哵坝垻壩夿妭岜峇巴弝扒扷把抜拔捌朳柭欛灞炦爸犮玐疤癹皅矲笆粑罢罷羓耙胈芭茇菝蚆覇詙豝跁跋軷釟鈀钯霸靶颰魃魞鮁鮊鲃鲅鲌鼥|丹丼亶伔但僤儋刐勯匰单単呾唌啖啗啿單嘾噉嚪妉媅帎弹弾彈惔惮愖憚憺抌担掸撢撣擔旦柦殚殫氮沊泹淡澹燀狚玬瓭甔疍疸瘅癉癚皽眈石砃禫窞箪簞紞繵耼耽聃聸胆腅膻膽萏蓞蛋蜑衴褝襌觛訑誕诞賧贉赕躭郸鄲酖醈霮頕餤饏馾駳髧鴠黕黮黵|为亹伟伪位倭偉偎偽僞儰卫危厃叞味唩唯喂喡喴囗囲围圍圩墛壝委威娓媁媙媦寪尉尾屗峗峞崣崴嵔嵬嶉嶶巍帏帷幃廆徫微惟愄愇慰懀捤捼揋揻撝撱斖暐未桅梶椲椳楲欈沩洈洧浘涠渨渭湋溈溦潍潙潿濰濻瀢炜為烓煒煟煨熭燰爲犚犩猚猥猬玮琟瑋瓗畏痏痿癐癓瞆矀硙碨磈磑維緭緯縅纬维罻胃腲艉芛苇苿荱菋萎葦葨葳蒍蓶蔚蔿薇薳藯蘶蜲蜼蝛蝟螱衛衞褽覣覹詴諉謂讆讏诿谓踓躗躛軎轊违逶違遗鄬醀鍏鍡鏏闈闱隇隈隗隹霨霺韋韑韙韡韦韪頠颹餧餵饖骩骪骫魏鮇鮠鮪鰃鰄鲔鳂鳚|丿嫳撆撇暼氕潎瞥苤覕鐅|乃佴倷哪奈奶妳嬭孻廼搱摨柰氖渿疓耏耐能腉艿萘螚褦迺釢錼鼐|乄乌五亡仵伍侮俉倵僫儛兀剭务務勿午卼吳吴吾呉呜唔啎嗚圬坞堥塢墲奦妩娒娪娬婺嫵寤屋屼岉峿嵍嵨巫庑廡弙忢忤怃恶恶悞悟悮惡惡憮戊扜扝扤捂摀敄於无旿晤杅杇杌柮梧橆歍武毋汙汚污沕洖洿浯渞溩潕烏焐無熃熓物牾玝珷珸瑦璑甒痦瞴矹碔祦窏窹箼粅膴舞芜芴茣莁蕪蘁蜈螐蟱誈誣誤譕诬误趶躌迕逜邬郚鄔釫鋈鋘鋘鋙鎢钨铻阢陚隖雺雾霚霧靰騖骛鯃鰞鴮鵐鵡鶩鷡鹀鹉鹜鼯鼿齀|乇仛佗侂侻咃咜唾啴圫坨堶妥媠嫷岮嶞庹彵托扡拓拕拖挩捝撱杔柁柝椭楕槖橐橢毤毻汑沰沱沲涶狏砣砤碢箨籜紽脫脱莌萚蘀袉袥託詑讬跅跎酡鉈鋖铊阤陀陁飥饦馱馲駄駝駞騨驒驝驮驼鬌魠鮀鮵鰖鴕鵎鸵鼉鼍鼧|么嚒嚜嚰庅濹麼麽|么亇傌吗嗎嘛嘜妈媽嫲孖抹摩杩榪溤犘犸獁玛瑪痲痳睰码碼祃禡罵菻蔴蚂螞蟆蟇遤鎷閁馬駡马骂鬕鰢鷌麻麽|之乿侄俧倁値值偫傂儨凪制剬劕劧卮厔只吱呮咫址坁坧垁埴執墆墌夂妷姪娡嬂寘峙崻巵帋帙帜幟庢庤廌彘徏徝徴徵志忮恉慹憄懥懫戠执扺扻抧拓挃指挚捗掷搘搱摕摨摭摯擲擳擿支斦旘旨晊智杝杫枝枳柣栀栉栺桎梔梽植椥楖榰槯樴櫍櫛止歭殖氏汁汥汦沚治泜洔洷淔淽滍滞滯漐潌潪瀄炙熫犆狾猘璏瓆瓡畤疐疷疻痔痣瘈直眰知砋礩祇祉祑祗祬禃禔秇秓秖秩秲秷稙稚稺穉窒筫紙紩絷絺綕緻縶織纸织置翐聀职聜職肢胑胝脂膣膱至致臷臸芖芝芷茋菭藢蘵蚔蛭蜘螲蟙衹衼袟袠製襧覟觗觯觶訨誌識识豑豒豸貭質贄质贽趾跖跱踬踯蹠蹢躑躓軄軹輊轵轾迣郅郦酯釞銍銴鋕鑕铚锧阯陟隲隻雉馶馽駤騭騺驇骘鯯鳷鴙鴲鶨鷙鸷黹鼅|乎乕乯互俿冱匢匫呼和唬唿喖嗀嗃嘑嘝嚛囫垀壶壷壺姱婟媩嫭嫮寣岵帍幠弖弧忽怘怙恗惚戏戯戱戲戶户戸戽扈抇护搰摢斛昈昒曶枑核楛楜槲槴歑汻沍沪泘浒淲淴湖滬滸滹濩瀫烀焀煳熩狐猢琥瑚瓠瓡瓳礐祜笏箶簄粐糊絗綔縎縠胡膴芐芔芴苸萀葫蔛蔰虍虎虖虝蝴螜衚觳觷謼護许豰軤轷鄠醐錿鍙鍸隺雐雽頀頶餬鬍魱鯱鰗鱯鳠鳸鵠鶘鶦鶮鶻鸌鹄鹕鹘鹱|乏伐佱傠冹发坺垡墢姂峜彂栰橃沷法浌灋珐琺疺発發瞂砝笩筏罚罰罸茷蕟藅酦醗醱鍅閥阀髪髮|乐了仂勒叻嘞忇扐楽樂氻泐牞玏砳竻簕肋艻阞韷餎饹鰳鱳鳓|乐兊兌兑刖哕哾啘噦妜嬳岄岳嶽彟恱悅悦戉扚抈捳擽曰曱月枂栎楽樂樾櫟泧瀹爚玥矆矱礿禴箹篗籆籥籰粤粵約约臒蘥蚎蚏說説说越趯跀跃躍軏鈅鉞鑰钥钺閱閲阅髺鸑鸙黦龠|乐佬僗劳労勞咾哰唠嗠嘮姥嫪崂嶗恅憥憦捞撈朥栳樂橯浶涝潦澇烙牢狫珯痨癆硓磱窂簩粩絡络老耂耢耮荖落蛯蟧躼軂轑酪醪銠鐒铑铹顟髝鮱|乒俜冯凭凴呯坪塀娉屏岼帡帲幈平庰慿憑枰檘泙洴涄淜焩玶瓶甁甹砯硑竮箳簈缾聠胓艵苹荓萍蓱蘋蚲蛢評评軿輧郱鉼頩馮鮃鲆|乓厐嗙夆嫎尨庞庬彷徬旁汸沗滂炐眫磅篣耪肨胖胮膀膖舽螃覫趽逄雱霶髈鰟鳑龎龐|乖叏夬怪恠拐掴枴柺箉罫|乗乘偗剩剰勝升呏圣墭声娍嵊憴斘昇晟晠曻枡椉榺橳殅殸泩渑渻湦澠焺牲狌珄琞生甥甸盛省眚竔笙縄繉繩绳聖聲胜苼蕂譝貹賸鉎鍟阩陞陹鵿鼪|乚傐儫号呺哠嗥嘷噑嚆嚎壕好恏悎昊昦晧暠暤暭曍椃毜毫浩淏滈滜澔濠灏灝獆獋獔皋皓皜皞皡皥秏竓籇耗聕茠蒿薃薅薧藃號蚝蠔諕譹豪貉郝鄗鎬镐顥颢鰝|乜啮嗫噛嚙囁囐囓圼孼孽峊嵲嶭巕帇捏捻掜揑摄摰攝敜枿槷櫱涅湼痆篞籋糱糵聂聶臬臲苶菍蘖蠥讘踂踗踙蹑躡銸鋷錜鎳鑈鑷钀镊镍闑陧隉顳颞齧|乜吀咩哶孭幭懱搣櫗滅瀎灭烕眜礣篾簚蔑薎蠛衊覕鑖鱴鴓|习係俙傒僖兮凞匸卌卥厀吸呬咥咭唏唽喜喺嘻噏嚱囍墍壐夕奚娭媳嬆嬉屃屓屖屣屭嵠嶍嶲巂巇希席徆徙徯忚忥忾怬怸恄恓息悉悕惁惜愾慀憘憙戏戯戱戲扢扱扸摡昔晞晰晳暿曦杫析枲栖桸椞椺榽槢樨橀橲檄欪欯欷歖歙氥汐洒洗浠淅渓溪滊漇漝潝潟澙烯焁焈焟焬煕熂熄熈熙熹熺熻燨爔牺犀犔犠犧狶獡玺琋璽瓕瘜皙盻睎瞦矖矽硒碏磎磶礂禊禧稀稧穸窸粞糦系細綌緆縘縰繥繫纚细绤羛羲習翕翖肸肹腊膝舃舄舾茜莃菥葈葸蒠蒵蓆蓰蕮薂虩蜥螅螇蟋蟢蠵衋袭裼襲西覡覤觋觹觽觿誒諰謑謵譆诶谿豀豨豯貕赥赩趇趘蹊蹝躧邜郄郋郗郤鄎酅醯釐釳釸鈢鉨鉩銑錫鎴鏭鐊鑴钑铣锡閪闟阋隙隟隰隵雟雭霫霼飁餏餼饎饩饻騱騽驨鬩鯑鰼鱚鳃鳛鵗鸂黖鼷|乡享亯佭像儴勨勷厢向响啍嚮夅姠嶑巷庠廂忀想晑曏栙楿橡欀湘潒珦瓖瓨相祥稥箱絴緗纕缃缿羊羏翔膷芗萫葙薌蚃蟓蠁衖襄襐詳详象跭郷鄉鄊鄕銄銗鐌鑲镶閧闂降響項项飨餉饗饟饷香驤骧鮝鯗鱌鱜鱶鲞麘|书侸俞倏倐儵兪叔咰塾墅姝婌孰尌尗属屬庶庻忬怷怸恕悆戍抒捈捒掓摅攄数數暏暑曙書朮术朱束杸枢树梳樞樹橾殊殳毹毺沭淑漱潄潻澍濖瀭焂熟瑹璹疋疎疏癙秫稌竖竪籔糬紓絉綀緰纾署腧舒荗菽蒁蒣蔬薥薯藷虪蜀蠴術裋襡襩豎贖赎跾踈軗輸输述鄃鉥錰鏣陎隃霔鮛鱪鱰鵨鶐黍鼠鼡|乧侸兜兠吋吺唗唞抖斗斣枓梪橷毭浢渎瀆狵痘瞗窦竇篼脰荳蔸蚪读豆逗郖都酘鈄鋀钭閗闘阧陡餖饾鬥鬦鬪鬬鬭|乪儾嚢囊囔憹搑擃攮曩欜涳灢蠰饟饢馕齉|乫价伽佳假傢價加叚哿唊嘉嘏圿埉夹夾婽嫁宊家岬幏徍徦忦恝戛戞扴抸拁拮挟挾斚斝架枷梜椵榎榢槚檟毠泇浃浹犌猰猳玾珈甲痂瘕稼笳糘耞胛脥腵茄荚莢葭蛱蛺袈袷裌豭貑賈賈贾跏跲迦郏郟鉀鉫鋏鎵钾铗镓頬頰颉颊駕驾鴐鴶鵊麚|乮冃冇冐冒卯堥夘媢峁嵍帽愗懋戼旄昴暓枆柕楙毛毷氂泖渵牦犛猫瑁皃眊瞀矛秏笷緢罞耄芼茂茅茆萺蓩蝐蝥蟊袤覒貌貓貿贸軞鄚鄮酕鉚鉾錨铆锚髦髳鶜|买佅劢勱卖唛嘪埋売脈脉荬蕒薶衇買賣迈邁霡霢霾鷶麥麦鿏|乱乿亂卵圝圞奱娈孌孪孿峦巒挛攣曫栾欒滦灓灤癴癵羉脔臠臡薍虊覶釠銮鑾鵉鸞鸾|乳侞儒入吺嗕嚅女如媷嬬孺嶿帤扖挐擩曘杁桇檽汝洳渪溽濡獳筎縟缛肗茹蒘蓐蕠薷蝡蠕袽褥襦辱邚鄏醹銣铷顬颥鱬鳰鴑鴽|乴削吷噱坹壆学學岤峃嶨彐怴敩斈桖樰泬泶滈澩瀥燢狘疦疶瞲穴膤艝茓蒆薛血袕觷謔谑趐踅轌辥辪雪靴鞾鱈鳕鷽鸴|乷倽傻儍刹剎厦唦唼啑啥喢嗄帹廈挱挲摋杀杉桬榝樧歃歰殺毮沙濈煞猀痧砂硰箑粆紗繺纱翜翣莎菨萐蔱裟鎩铩閯閷霎髿魦鯊鯋鲨|乸内南吶呐哪嗱妠娜抐拏拿挐捺搻秅笚笝納纳肭蒘蒳衲袦誽豽貀軜那那郍鈉鎿钠镎雫靹魶|乹乾亁仟仱伣佥俔倩偂傔僉儙凵刋前千厱唊嗛圱圲堑塹墘壍奷婜媊嬱孅孯岍岒嵌嵰忴悓悭愆慊慳扦扲拑拪挳掅掔掮揵搴摼撁撍攐攑攓朁杄棈椠榩槏槧橬檶櫏欠欦欿歉歬汘汧浅淺潛潜濳灊炶煔牵牽犍玪皘磏竏签箝篏篟簽籖籤粁綪縴繾纤缱羟羬肷膁臤芊芡茜茾荨葥蒨蔳蕁虔蚈蚙蜸褰諐謙譴谦谴谸軡輤迁遣遷釺鈆鈐鉗鉛銭錢鎆鏲鑓钎钤钱钳铅阡靬韆顅騚騝騫骞鬜鬝鰬鳽鵮鹐黔黚|乺些傞唆唢嗍嗦嗩娑嫅惢所挱挲摍暛桫梭溑溹琐琑瑣璅睃簑簔索縒縮缩羧莎莏葰蓑蜶褨趖逤鎍鎖鎻鏁锁鮻|亀佹傀刽刿劊劌匦匭匮匱厬圭垝妫姽媯嫢嬀宄嶡嶲巂帰庋庪廆归恑摫撌攰攱昋晷朹柜桂桧椝椢槣槶槻槼樻檜櫃櫰櫷歸氿湀溎炅猤珪瑰璝瓌癐癸皈瞆瞡瞶硅祪禬窐筀簂簋胿茥蓕蘬蛫螝蟡袿襘規规觤詭诡貴贵趹跪軌軓轨邽郌鐀鑎閨闺陒雟鞼騩鬶鬹鬼鮭鱖鱥鲑鳜鳺龜龟|了僚嘹嫽寥寮尞尥尦屪嵺嶚嶛廖廫憀憭摎撂撩敹料暸曢樛橑漻潦炓燎爎爒獠璙疗療瞭窌窷竂簝繆繚缪缭聊膋膫蓼藔蟟蟧豂賿蹘蹽辽遼鄝釕鐐钌镣镽飂飉髎鷯鹩|二佴侕儿児兒刵咡唲尒尓尔峏弍弐杒栭栮梕樲毦洏洱爾珥粫而耏耳聏胹荋薾衈袻誀貮貳贰趰輀轜迩邇鉺铒陑隭餌饵駬髵髶鮞鲕鴯鸸|云伝傊允勻匀员員喗囩夽奫妘孕恽惲愠愪慍抎抣昀晕暈枟榅橒殒殞氲氳沄涒涢溳澐煇煴煾熅熉熨狁玧畇眃磒秐筠筼篔紜緷緼縕縜纭缊耘耺腪芸荺蒀蒕蒷蕓蕴薀藴蘊蝹褞貟賱贇贠赟运運郓郧鄆鄖酝醖醞鈗鋆阭陨隕雲霣鞰韗韞韫韵韻餫馧馻齫齳|亗倠哸嗺埣夊娞嬘尿岁嵗旞檖歲歳毸浽滖澻濉瀡煫熣燧璲瓍眭睟睢砕碎祟禭穂穗穟綏繀繐繸绥缞膸芕荽荾虽襚誶譢谇賥遀遂邃鏸鐆鐩隋随隧隨雖鞖韢髄髓|亘亙哏揯搄根艮茛跟|亝侧债側債厇厏哜嚌夈宅寨抧择捚摘擇擿斋斎榸檡瘵砦祭窄粂翟豸責责鉙齊齋齐|亠偷偸埱头妵婾媮愉投敨斢紏緰蘣透鋀鍮钭頭飳骰黈|亡亾仼兦妄尢尣尩尪尫彺往徃徍忘忹惘抂旺暀朚望朢枉棢汪瀇王盳網网罒罓罔罖莣菵蚟蛧蝄誷輞辋迋迬魍|亢伉匟囥嫝嵻康忼慷扛抗槺漮炕犺砊穅粇糠躿邟鈧鏮钪閌闶鱇|亢吭垳夯妔巷忼斻杭桁沆笐筕絎绗航苀蚢行裄貥迒邟頏颃魧|亣剳匒呾咑哒嗒噠垯墶大妲怛惮憚打搭撘汏沓溚炟燵畗畣疸瘩眔笚笪答繨羍耷荅荙薘蟽褡詚跶达迏迖迚逹達鎉鎝鐽靼鞑韃龖龘鿎|亥咍咳嗐嗨嚡塰妎孩害拸氦海烸猲絯胲蓋还還郂酼醢餀饚駭駴骇骸|亨哼啈堼姮恆恒悙撗桁横橫涥烆珩胻脝蘅行衡鑅鴴鵆鸻|亨倗傰剻匉嘭堋塜塳弸彭怦恲憉抨挷捀捧掽搒摓朋梈棚椖椪槰樥泙淎淜漨漰澎烹熢痭皏砰硑硼碰磞稝竼篣篷絣纄胓膨芃苹莑蓬蘕蟚蟛袶踫軯輣錋鑝閛韸韼駍騯髼鬅鬔鵬鹏|亩仫凩募坶墓姆姥娒峔幕幙慔慕拇暮暯木朷楘模樢母毣毪氁沐炑牟牡牧牳狇畂畆畒畝畞畮目睦砪穆縸缪胟艒苜莫莯蚞踇鉧鉬钼雮霂鞪|亲侵兓勤吢吣唚嗪噙坅埐堇媇嫀寑寖寝寢寴嵚嵰嶔嶜庈廑忴慬懃懄扲抋捦揿搇撳擒斳昑梣梫檎欽沁溱澿瀙珡琴琹瘽矜矝禽秦笉綅耹肣芩芹菣菦菳藽蚙螓螼蠄衾覃親誛赾鈙鈫鋟钦锓雂靲顉駸骎鮼鳹鵭|亲倾傾儬凊剠勍卿啨圊埥夝寈庆庼廎情慶掅擎擏晴暒棾樈檠檾櫦殑殸氢氫氰淸清渹漀濪甠硘碃磬箐綪綮罄苘葝蜻親請謦请軽輕轻郬錆鑋靑青靘頃顷鯖鲭黥|亳仢伯佛侼僠僰剝剥勃博卜哱啵噃嚗壆孛孹嶓帛彴愽懪拨挬搏撥播擗擘柏柭桲榑檗檘欂殕泊波浡淿渤溊煿牔狛猼玻瓝瓟癶癷皪盋砵碆磻礡礴秡穛箔簙簸簿糪紴缽肑胉脖膊般舶艊艴苩菠萡葧蔔蔢蕃薄蘗蚾袯袰袹襏襮誖謈譒趵跛踣蹳郣鈸鉑鉢鋍鎛鑮钵钹铂镈餑餺饽馎馛馞駁駮驋驳髆髉鮊鱍鲌鵓鹁|亷僆劆匲匳嗹噒堜奁奩媡嫾嬚帘廉怜恋慩憐戀摙敛斂梿楝槏槤檶櫣歛殓殮浰涟湅溓漣潋澰濂濓瀮瀲炼煉熑燫琏瑓璉磏稴簾籢籨練縺纞练羷翴联聨聫聮聯脸臁臉莲莶萰蓮蔹薕薟蘝蘞螊蠊裢裣褳襝覝謰蹥连連鄻醶錬鍊鎌鏈鐮链镰鬑鰊鰱鲢|亹们們呇怋悗悶惛懑懣扪捫斖暪椚汶焖燜玧璊瞒瞞穈菛虋鍆钔門閅门闷鞔|人亻仁仞仭任刃刄壬妊姙屻岃忈忍忎扨朲杒栠栣梕棯牣祍秂秹稔紉紝絍綛纫纴肕腍芢荏荵菍葚衽袵訒認认讱躵軔轫釰釼鈓銋靭靱韌韧飪餁饪魜鵀|什伸侁侺信兟参參叄叅吲呻哂堔妽姺娠婶嫀嬸审宷審屾峷幓弞愼慎扟抌搷敒昚曋曑柛棯棽椹榊氠沈涁淰深渖渗滲瀋燊珅甚甡甧申瘆瘮眒眘瞫矤矧砷神祳穼籶籸糁糂糝糣紳绅罙罧肾胂脤腎莘葚葠蓡蔘薓蜃蜄裑覾訠訷詵諗讅诜谂谉谌身邥鉮鋠頣駪魫鯓鯵鰰鰺鲹鵢黮|仄侧側则則咋啧嘖嫧崱帻幘庂択择捑擇昃昗樍歵汄沢泎泽溭滜澤灂皟睪瞔矠礋稄笮箦簀耫舴蔶蠌襗諎謮責賾责赜迮飵鸅齚齰|仅今仐伒侭僅僸儘凚劤劲勁卺厪唫噤嚍埐堇堇堻墐壗妗婜嫤嬐嬧寖尽巹巾廑惍慬慬搢斤晉晋枃榗槿歏殣津浕浸溍漌濅濜烬煡燼珒琎琻瑨瑾璡璶盡矜矝砛祲禁竻笒筋紟紧緊縉缙臸荕荩菫菳蓳藎衿襟覲觐觔謹谨賮贐赆近进進金釒釿錦钅锦靳饉馑馸鹶黅齽|仆僕匍卜噗圃圑圤埔堡墣扑抪捗撲擈攴攵普暜暴曝朴柨樸檏氆浦溥潽濮瀑炇烳獛璞痡瞨秿穙箁纀脯舖舗莆菐菩葡蒱蒲諩譜谱贌蹼酺鋪鏷鐠铺镤镨陠鯆|仍扔礽芿辸陾|仏仸佛坲梻|仑伦侖倫囵圇埨婨崘崙惀抡掄棆沦淪溣碖磮稐綸纶耣腀芲菕蜦論论踚輪轮錀陯鯩|仓仺伧倉傖凔匨嵢欌沧滄濸獊玱瑲篬舱艙苍蒼藏螥賶鑶鶬鸧|仔傤儎再哉在宰崽扗抂栽洅渽溨災灾烖甾畠睵縡菑賳載载酨|仔倳兹剚吇吱呰呲咨啙嗞嗭姉姊姕姿子孖字孜孳孶崰嵫恣杍栥梓椔榟橴沝洓淄渍湽滋滓漬澬牸玆璾甾畠眥眦矷禌秄秭秶稵笫籽粢紎紫緇緕纃缁耔胏胔胾自芓茈茊茡茲荢菑葘蓻薋虸觜訾訿諮谘貲資赀资赼趑趦輜輺辎鄑釨鈭錙鍿鎡锱镃頾頿髭鯔鰦鲻鶅鼒齍齐齜龇|他侤傝嗒嚃嚺塌塔墖她它崉拓挞搨撻榙榻橽毾沓涾溚溻漯澾濌牠狧獭獺祂禢粏褟誻譶趿踏蹋蹹躂躢遝遢鉈錔鎉鎑铊闒闟闥闧闼阘鞈鞜鞳鮙鰨鳎鿎|仛侘偛刹剎叉喳嗏嚓垞奼姹察岔嵖差扠扱挿捈插揷搽摖杈查査梌楂槎檫汊猹疀碴秅紁臿艖芆苴茬茶衩詧詫诧蹅銟鍤鎈鑔锸镲靫餷馇|仜厷叿吰吽呍哄唝嗊嚝垬妅娂宏宖屸巆弘彋愩慐揈撔晎汯沗泓洪浤浲渱渹溄潂澒灴烘焢玒玜瓨硔硡竑竤篊粠紅紘紭綋红纮羾翃翝耾苰荭葒葓蕻薨虹訇訌讧谹谼谾軣輷轟轰鈜鉷銾鋐鍧閎閧闀闂闳霐霟鞃鬨魟鴻鸿黉黌|代侢傣叇呆呔垈埭大岱帒带帯帶廗待怠懛戴曃柋棣歹殆毒瀻獃玳瑇甙箉簤紿緿绐艜蚮蝳袋襶詒诒貣貸贷跢蹛軑軚軩轪迨逮釱隸霴靆駘骀鮘鴏黛黱|仦仯剿劋勦吵嘲巐巢巣弨怊抄摷晁朝槱樔樔欩漅潮炒焣焯煼牊眧窲窼粆綽绰罺耖觘訬謿超轈鄛鈔钞麨鼂鼌|仧仩伥倀倘倡偿僘償兏厂厰唱嘗嚐场場塲娼嫦尝常廠徜怅悵惝敞昌昶暢椙氅淌淐焻猖玚琩瑒瑺瓺甞畅畼肠腸膓苌菖萇裮裳誯鋹錩锠長镸长閶闛阊韔鬯鯧鱨鲳鲿鼚|仨卅挲摋撒攃櫒泧洒潵灑纚脎萨蕯薩訯躠鈒鏾钑隡靸鞈颯飒馺|仮凡凢凣勫匥反噃墦奿婏嬎嬏帆幡忛憣払拚旙旛杋柉桳梵棥樊橎氾汎泛滼瀪瀿烦煩燔犯犿璠畈畨番盕矾礬笲笵範籓籵緐繁繙羳翻膰舤舧范蕃薠藩蘩蠜襎訉販贩蹯軓軬輽轓返釩鐇鐢钒颿飜飯飰饭鱕鷭|仯劰厸喵妙媌嫹庙庿廟描杪淼渺玅眇瞄秒竗篎緢緲繆缈缪苗藐邈鶓鹋|仰佒佯傟养劷勜卬咉坱垟央姎婸岟崵崸徉怏恙愓慃懩扬抰揚攁敭旸昜暘杨柍样楊楧様樣殃氜氧氱泱洋漾瀁炀炴烊煬玚珜瑒疡痒瘍癢眏眻礢禓秧紻羊羏羕胦蛘蝆詇諹详軮輰鉠鍈鍚钖阦阳陽雵霷鞅颺飏飬養駚鰑鴦鴹鸉鸯|仰卬岇昂昻枊盎肮醠骯|仴倭偓卧咼唩喔婐婑媉幄我挝捰捾握撾斡枂楃沃涡涴涹渥渦濄濣焥猧瓁瞃硪窝窩緺肟腛臒臥莴萵薶蜗蝸踒馧齷龌龏|件侟俭俴倹健傔僣僭儉兼冿减剑剣剪剱劍劎劒劔囏囝坚堅堑堿塹墹奸姦姧寋尖帴幵建弿彅徤惤戋戔戩戬拣挸捡揀揃揵揵搛撿擶攕旔暕朁枧柬栫梘检検椷椾楗榗槛樫橏檢檻櫼歼殱殲毽洊浅涧渐減湔湕溅漸澗濺瀐瀳瀸瀽煎熞熸牋牮犍猏玪珔瑊瑐监監睑睷瞯瞷瞼硷碊碱磵礀礆礛礷稴笕笺筧简箋箭篯簡籈籛糋絸緘縑繝繭缄缣翦聻肩腱臶舰艦艰艱茧荐菅菺葌蒹蔪蕑蕳薦藆虃螹蠒袸裥襇襉襺見覵覸见詃諓諫謇謭譛譼譾谏谫豜豣賎賤贱趝趼跈践踐踺蹇轞釰釼鉴鋄鋑鋻鍳鍵鎫鏩鐗鐧鐱鑑鑒鑬鑯鑳锏键閒間间雃鞬鞯韀韉餞餰饯馢鬋鰎鰔鰜鰹鲣鳒鳽鵑鵳鶼鹣鹸鹻鹼麉|份偾僨分吩噴坆坋坟墳奋奮妢岎帉幩弅忿愤憤昐朆朌枌梤棻棼橨氛汾濆瀵炃焚燌燓獖玢瞓砏秎竕粉粪糞紛纷羒羵翂膹芬蒶蕡蚠蚡衯訜豮豶躮轒酚鈖鐼隫雰餴饙馚馩魵鱝鲼鳻黂黺鼖鼢|份傧儐宾彬摈擯斌梹椕槟檳殡殯汃滨濒濱濵瀕玢瑸璸砏繽缤膑臏虨豩豳賓賔邠鑌镔霦頻顮频髌髕髩鬂鬓鬢|仿倣匚坊埅堏妨彷房放方旊昉昘枋汸淓牥瓬眆眪祊紡纺肪舫芳蚄訪访趽邡鈁錺钫防髣魴鲂鴋鶭|伂佩俖呸坏坏培妃妚姵婄媐嶏帔怌抷攈斾旆昢柭柸棑毰沛浿淠犻珮琣肧胚茷蓜衃裴裵賠赔轡辔配醅錇锫阫陪霈馷|伄凋刁刟叼吊奝屌弔弴彫扚掉椆汈琱瘹盄瞗碉窎窵竨簓絩蓧藋虭蛁訋誂調调貂釣鈟銚銱鋽錭鑃钓铞铫雕雿魡鮉鯛鲷鳥鳭鵰鼦|伅吨噸囤坉墩墪墫庉忳惇憞撉撴敦楯橔沌潡炖燉犜獤盹盾砘碷礅蜳趸踲蹲蹾躉逇遁遯鈍钝镦頓顿驐|伆刎吻呅呡問塭妏彣忞忟抆揾搵文昷桽榅榲歾殟汶渂温溫炆玟珳瑥璺瘒瘟稳穏穩紊紋絻緼縕繧纹缊聞肳脗芠莬蕰蚉蚊螡蟁豱輼轀辒鎾閺閿闅闦问闻阌雯鞰韫顐饂馼駇魰鰛鰮鳁鳼鴍鼤|伌僾儗凒叆哀哎唉啀嗌嗳嘊噯埃堨塧壒娭娾嫒嬡嵦愛懓懝挨捱敱敳昹暧曖欬欸毐溰溾濭焥爱瑷璦癌皑皚皧瞹矮砹硋硙碍磑礙絠艾蔼薆藹諰譪譺賹躷銰鎄鑀锿隑隘霭靄靉餲馤鱫鴱|伜倅催凗啐啛墔崒崔嵟忰悴慛摧椊榱槯毳淬漼濢焠熣獕琗璀疩瘁皠磪竁粋粹紣綷縗缞翆翠脃脆脺膬膵臎萃衰襊趡鏙隹顇|伧偁傖儭嗔嚫塵墋夦宸尘忱愖抻捵敐敶晨曟栕桭梣棽榇樄櫬沈沉煁爯琛疢瘎瘨瞋硶碜磣称稱綝臣茞莀莐蔯薼螴衬襯訦諃諶謓讖谌谶賝贂趁趂趻跈踸軙辰迧郴醦鈂鍖陈陳霃鷐麎齓齔龀|伨侚偱勋勛勲勳卂咰噀噚嚑坃埙塤壎壦奞姰孙孫寻尋峋巡巺巽廵徇循恂愻揗攳旬曛杊栒桪樳殉殾毥汛洵浔浚潠潯濬灥焄煇熏燅燖燻爋爓狥獯珣璕畃眴矄稄窨紃纁臐荀荨蕁蕈薫薰蘍蟫蟳訊訓訙詢训讯询迅迿逊遜郇鄩醺鑂顨馴駨驯鱏鱘鲟鶽|伬佁侈侙俿傺勅勑匙卶叱叺吃呎哧啻喫嗤噄噭坻垑墀妛媸尺弛彨彲彳徲恜恥慗慸憏懘扡抶拸持捇摛攡敕斥杘柅柢樆欼歭歯殦池沶湁漦灻炽烾熾狋瓻痓痴痸瘈瘛癡眙眵瞝竾笞筂箈箎篪粚絺翄翅翤翨耛耻肔胣胵腟茌荎菭蚇蚩蚳螭袲袳裭褫訵誃誺謘豉貾赤赿趩跢踟迟迡遅遟遫遲邌郗鉓鉹銐鍉雴飭饬馳驰魑鴟鵄鶒鶗鶙鷘鸱麶黐齒齝齿|伭儇券县吅咺喛喧塇夐妶媗嫙嬛宣弲怰悬愃愋懁懸揎敻旋昍昡晅暄暶梋楥楦檈泫渲漩炫烜煊煖玄玹琁琄瑄璇璿痃癣癬眩眴睻矎碹禤箮絢縣縼繏绚翧翾萱萲蓒蔙蕿藼蘐蜁蝖蠉衒袨諠諼譞讂谖贙軒轩选選鉉鋗鍹鏇铉镟鞙颴駨駽鰚|伮傉努奴孥帑弩怒搙砮笯胬駑驽|伯佰呗唄庍拜拝挀捭掰摆擘擺敗柏栢猈白百稗竡粨粺絔薭襬贁败韛|估傦僱凅古呱咕唂唃啒嗗嘏固堌夃姑嫴孤尳崓崮巬巭怘愲扢抇故杚柧梏棝榖榾橭櫎毂汩沽泒淈濲瀔牯牿痼皷皼盬瞽磆祻稒穀笟箍箛篐糓縎罛罟羖股脵臌苽菇菰蓇薣蛄蛊蠱觚詁诂谷賈贾軱軲轂轱辜逧酤鈲鈷錮钴锢雇顧顾餶馉骨鮕鯝鲴鴣鶻鸪鹄鹘鼓鼔|伱伲你倪儗儞匿呢坭埿堄妮妳婗嫟嬺孴尼屔屰怩惄愵懝抐抳拟掜擬旎昵晲暱柅棿檷氼泥淣溺濔狔猊疑眤睨秜籾縌聣聻胒腻膩臡苨薿蚭蛪蜺觬誽貎跜輗逆郳鈮铌隬霓馜鯢鲵麑齯|伴办半坂坢姅岅怑扮扳拌搫搬攽斑斒昄朌板柈湴版班瓣瓪瘢癍秚粄絆绊肦舨般蝂螁螌褩跘辦辬鈑鉡钣闆阪靽頒颁魬鳻|伺佌佽偨兹刺刾呰呲啙垐嬨差庛慈朿柌栨次此泚濨玼珁瓷甆疵皉磁礠祠糍絘縒茈茦茨莿薋蛓螆蠀詞词賜赐趀跐辝辞辤辭雌飺餈骴髊鮆鴜鶿鷀鹚齹|伻嗙嘣埄埲堋塴奟崩嵭揼泵琣琫甏甭甮痭祊絣綳繃绷菶蚌跰蹦迸逬鏰镚閍鞛|伽呷咖嘎嘠噶夹夾尕尜尬戛旮玍胳軋轧釓錷钆魀|佃傎典厧嚸坫垫墊壂奌奠婝婰嵮巅巓巔店惦扂掂攧敁敟椣槇槙橂橝殿淀滇澱点玷琔电甸痁痶瘨癜癫癲碘窴簟蒧蕇蜔跕踮蹎鈿钿阽電靛顚顛颠驔點齻|佃倎兲呑唺塡填天奵婖屇忝恬悿捵掭搷晪殄沺淟添湉琠瑱璳甛甜田甸畋畑畠痶盷睓碵磌窴紾緂胋腆舔舚菾覥觍賟酟銛銽錪钿铦闐阗靔靝餂鴫鷆鷏黇|佊佖佛俾偪匕吡咇哔啚嗶坒堛壁夶奰妣妼娝婢嬖嬶屄崥币幣幤庇庳廦弊弻弼彃彼必怭怶愊愎拂敝斃旇朇朼柀柲梐楅榌比毕毖毙毞毴沘泌湢滗滭潷濞煏熚狴獘獙珌璧畀畁畐畢疕疪痹痺皀皕睤睥碧祕禆秕秘稫笓笔筆筚箅箆篦篳粃粊紕紴綼縪繴纰罼翍聛肶胇腷臂舭芘苾荜荸萆萞蓖蓽蔽薜蜌螕袐裨襅襞襣觱詖诐豍貏貱賁贔贲赑跸蹕躃躄辟逼避邲鄙鄨鄪鉍鎞鎞鏎鐴铋閇閈閉閟闬闭陛鞞鞸韠飶饆馝駜驆髀髲魓鮅鰏鲾鵖鶝鷝鷩鼊鼻|佋兆召啁啅嘲垗妱巶找招旐昭曌朝枛棹櫂沼濯炤照燳爪爫狣瑵皽着瞾笊箌罀罩羄肁肇肈菬詔诏赵趙釗釽鉊鍣钊駋鮡鳭鼂|佋劭勺卲召哨娋少弰捎旓杓柖梢潲烧焼燒玿睄稍筲紹綤绍艄芍苕莦萷蕱蛸袑輎邵鞘韶髾鮹|佐作侳做咗唑嘬坐岝岞左座怍捽撮昨柞柮琢祚秨稓穝笮筰糳繓胙苲莋葃葄蓙袏諎酢鈼阼飵|佔偡僝占噡嫸展岾崭嵁嶃嶄嶘嶦怗惉战戦戰搌斩斬旃旜枬栈栴桟棧榐橏欃毡氈氊沾湛琖皽盏盞瞻碊站粘綻绽菚薝蘸虥虦蛅覱詀詹譧譫讝谵趈輾轏辗邅醆閚霑颤颭飐飦饘驏驙魙鱣鳣鳽鸇鹯黵|何佫劾合吓呵咊和咼哬啝喛喝嗃嗬噈嚇垎壑姀寉峆惒抲敆曷朅柇核楁欱毼河涸渮澕焃煂熆熇燺爀狢猲癋皬盇盉盍盒盖碋礉禾篕籺粭紇纥翮翯苛荷菏萂蓋螛蠚袔褐覈訶訸詥謞诃貈貉賀贺赫郃釛鉌鑉閡閤闔阂阖隺靍靎靏鞨頜颌餄饸魺鲄鶡鶮鶴鸖鹖鹤麧齕龁龢|佘厍厙奢射弽慑慴懾折拾挕捨揲摂摄攝檨欇歙泏涉涻渉滠灄猞畬畭畲磼社舌舍舎蔎虵蛇蛥蠂設设賒賖赊赦輋闍阇韘騇麝|佚叠咥哋啑喋垤堞峌崼嵽幉怢恎惵戜挕揲昳曡柣楪槢殜氎泆爹牃牒瓞畳疂疉疊眣眰碟絰绖耊耋胅臷艓苵蜨蝶螲褋褺詄諜谍趃跌跕跮蹀軼迭镻鞢鰈鲽鴩|佝傋冓勾句呴啂坸垢够夠姤媾岣彀拘搆撀构枸枸構沟溝煹狗玽痀笱篝簼糓緱缑耇耈耉芶苟蚼袧褠覯觏訽詬诟豿購购遘鈎鉤钩雊鞲韝|佞侫倿儜凝咛嚀嬣宁寍寕寗寜寧拧擰柠橣檸泞澝濘狞獰甯矃聍聹苧薴鑏鬡鸋|佧卡咔咖咯喀垰擖胩裃鉲|佨保儤刨剝剥勹勽包嚗堡堢報媬孢宝宲寚寳寶忁怉报抱暴曓曝枹瀑炮煲爆犦犳珤窇笣緥胞苞菢葆蕔薄藵虣蚫袌裦褒褓襃豹賲趵鉋鑤铇闁雹靌飹飽饱駂骲髱鮑鲍鳵鴇鸨齙龅|佪咶坏壊壞徊怀懐懷槐櫰淮瀤耲蘹蘾褢褱踝|佲冥凕名命姳嫇慏掵明暝朙榠洺溟猽眀眳瞑茗蓂螟覭詺鄍酩銘铭鳴鸣|佷哏噷很恨拫狠痕詪鞎|佺全券劝勧勸啳圈圏埢奍姾婘孉峑巏弮恮悛惓拳捲搼权棬椦椦楾槫権權泉洤湶灥烇牶牷犈犬犭犮狋瑔畎痊矔硂筌箞絟綣縓绻荃葲虇蜷蠸觠詮诠跧踡輇辁醛銓鐉铨闎韏顴颧駩騡鬈鰁鳈齤|佻啁嬥宨岧岹庣恌挑斢旫晀朓朷条條樤眺祒祧窕窱笤粜糶絩聎脁芀苕萔蓚蓧蓨蜩覜誂調调趒跳迢銚鋚鎥铫鞗髫鯈鰷鲦齠龆|侀倖兴刑哘型垶姓娙婞嬹巠幸形性悻惺擤星曐杏洐涬滎煋狌猩瑆皨省睲硎箵篂緈腥臖興荇荥莕葕蛵行觪觲謃邢郉醒鈃鉶銒鋞钘铏陉陘餳饧騂骍鮏鯹|侃偘冚凵刊勘坎埳堪墈崁嵁嵌惂戡扻栞槛檻欿歁看瞰矙砍磡竷莰衎輡轗闞阚顑鬫龕龛|來俫倈唻娕婡崃崍庲徕徠攋来梾棶櫴涞淶濑瀨瀬猍琜疠癘癞癩睐睞筙箂籁籟莱萊藾襰誺賚賴赉赖逨郲錸铼頼顂騋鯠鵣鶆麳|侉咵垮夸姱恗挎晇楇絓胯舿誇趶跨銙骻|侎冖冞冪咪嘧塓孊宓宻密峚幂幎幦弥弭彌怽戂摵擟攠敉枈榓樒檷櫁汨沕沵泌洣淧渳滵漞濔濗瀰灖熐爢猕獼瓕眯瞇瞴祕祢禰秘簚米粎糜糸縻羃羋脒芈葞蒾蓂蔝蔤藌蘪蘼蜜袮覓覔覛觅詸謎謐谜谧迷醚醾醿釄銤镾靡鸍麊麋麛麿鼏|侒俺偣儑厂厈咹唵啽垵埯堓婩媕安屵屽岸峖广庵按揞晻暗案桉氨洝犴玵痷盦盫罯胺腤荌菴萻葊蓭裺誝諳谙豻貋銨錌铵闇隌雸鞌鞍韽馣鮟鵪鶕鹌黯|侓僇六剹勎勠卢卤噜嚕嚧圥坴垆塶塷壚娽峍庐廘廬彔录戮掳摝撸擄擼攎曥枦栌椂樐樚橹櫓櫨氇氌泸淕淥渌滷漉潞澛瀂瀘炉熝爐獹玈琭璐璷瓐甪盝盧睩矑硉硵碌磠祿禄稑穋穞箓簏簬簵簶籙籚粶緑纑绿罏胪膔臚舮舻艣艪艫芦菉蓼蓾蔍蕗蘆虂虏虜螰蠦觻謢賂赂趢路踛蹗輅轆轤轳辂辘逯醁鈩錄録錴鏀鏕鏴鐪鑥鑪镥陆陸露顱颅馿騄騼髗魯魲鯥鱸鲁鲈鴼鵦鵱鷺鸕鸬鹭鹵鹿麓黸|侔劺厶呣哞堥恈敄某桙牟眸繆缪蛑謀谋踎鍪鞪鴾麰|侟刌吋壿存寸忖拵村澊皴竴籿膥踆蹲邨|侣侶偻僂儢勴卛吕呂哷垏屡屢履嵂律慮慺挔捋捛旅梠榈櫖櫚氀氯滤濾焒爈率瞜祣稆穭箻絽綠緑縷繂绿缕膂膐膟膢菉葎藘虑褛褸郘鋁鑢铝閭闾驢驴鷜|侦侲偵圳塦填姫嫃寊屒帧帪幀弫抮挋振揕搸斟昣朕枕枮栚桢桭椹楨榐榛槙樼殝浈湞溱潧澵獉珍珎瑧瑱甄甽畛疹眕眞真眹砧碪祯禎禛稹竧箴籈紖紾絼縝縥纼缜聄胗臻萙葴蒖蓁薽袗裖覙診誫诊貞賑贞赈軫轃轸辴遉酙針鉁鋴錱鍼鎭鎮针镇阵陣震駗鬒鱵鴆鸩黰|侧側冊册厕厠夨廁恻惻憡拺敇栅测測畟笧策筞筴箣簎粣荝萗萴蓛|侪儕喍囆差拆柴犲瘥祡肞芆茝虿蠆袃訍豺釵钗|侬儂农哝噥弄挊挵檂欁浓濃燶癑禯秾穠繷脓膿蕽襛譨農辳醲鬞齈|侯候厚后吼吽呴喉垕堠帿後洉犼猴瘊睺矦篌糇翭翵茩葔豞逅郈鄇銗鍭餱骺鮜鯸鱟鲎鲘齁|侻俀僓墤娧尵弚弟忒推橔煺穨聉腿蓷藬蘈蛻蜕褪讉蹆蹪退隤頹頺頽颓駾骽魋|侽南喃囝囡妠娚婻嫨戁抩揇暔枏柟楠湳煵男畘腩莮萳蝻諵赧遖难難|侾俏俲傚削効呺咲哓哮啸嗃嘋嘐嘨嘯嘵嚣嚻囂姣婋孝宯宵小崤庨彇恔憢揱撨效敩斅斆晓暁曉枭枵校梟櫹歊歗殽毊洨消涍淆滧潇瀟灱灲烋焇熇熽猇獟獢痚痟皛皢睄硝硣穘窙笑筱筿箫箾篠簘簫綃绡翛肖膮莦萧蕭薂藃虈虓蛸蟂蟏蟰蠨訤詨誟誵謏踃逍郩銷销霄颵驍骁骹髇髐魈鴞鴵鷍鸮|便匾卞变変峅弁徧忭惼扁抃揙昪汳汴炞煸牑猵獱玣甂疺砭碥稨窆笾箯籓籩糄編緶缏编臱艑苄萹藊蝙褊覍覵諚變貶贬辡辧辨辩辫辮辯边辺遍邉邊釆鍽閞鞕鞭鯾鯿鳊鴘鶣|促卒噈媨徂怚憱橻殂猝瘄瘯皻簇粗縬脨蔟觕誎趋趗趣趨踧踿蹙蹴蹵酢醋顣麁麄麆麤鼀|俄偔僫匎卾厄吪呃呝咢咹哦啞噁噩囮垩堊堨堮妸妿姶娥娾娿婀屙岋峉峨峩崿廅恶恶悪惡惡愕戹扼搕搤搹擜敋枙櫮歞歺洝涐湂珴琧痷痾皒睋砈砐砨硆磀礘腭苊莪萼蕚蚅蛾蝁覨訛誐諤譌讍讹谔豟軛軶轭迗遌遏遻鄂鈋鈪鋨鍔鑩锇锷閼阏阨阸阿頋頞頟額顎颚额餓餩饿騀魤鰐鰪鱷鳄鵈鵝鵞鶚鹅鹗齃齶|俇僙光咣垙姯广広廣挄撗桄洸潢灮炗炚炛烡犷獷珖硄胱臦臩茪輄逛銧黆|俈刳哭喾嚳圐堀库庫廤扝挎捁朏枯桍楛狜瘔矻硞秙窋窟絝绔胐苦袴裤褲跍郀酷骷鮬|俎倅卆卒哫唨崒崪怚族柤椊爼珇祖租稡箤組组菹葅蒩詛诅足踤鎐鎺鏃镞阻靻|俒倱圂婚婫尡忶惛慁掍昏昬棍棔殙浑涽混渾湣湷溷焄焝珲琿眃睧睯睴碈荤葷蔒觨諢诨轋閽阍餛馄魂鼲|俗傃僳嗉囌圱埣塐塑夙嫊宿愫愬憟摵梀棴榡樎樕橚櫯殐泝洬涑溯溸潚潥玊珟璛甦碿稡稣穌窣簌粛粟素縤縮缩肃肅膆苏莤蔌藗蘇蘓觫訴謖诉谡趚蹜速遡遬酥鋉餗驌骕鯂鱐鷫鹔|俩倆|俳哌廹徘拍排棑沠派渒湃牌犤猅箄簰簲蒎輫迫鎃|俵僄儦墂婊嫑幖彪摽杓标標檦淲滮瀌灬熛爂猋瘭磦穮篻脿膔膘臕藨表裱褾諘謤贆錶鏢鑣镖镳颩颮颷飆飇飈飊飑飙飚驫骉骠髟鰾鳔麃|俷剕匪厞吠啡奜妃婓婔屝废廃廢悱扉斐昲暃曊朏杮柹棐榧橃橨櫠沸淝渄濷犻狒猆疿痱癈砩笰篚緋绯翡肥肺胇胏胐腓芾菲萉蕜蜚蜰蟦裶誹诽費费鐨镄陫霏靅非靟飛飝飞餥馡騑騛鯡鲱鼣|俻倍偝偹備僃勃北卑呗唄备孛悖悲惫愂憊揹昁杮杯柸桮梖棑棓椑焙牬犕狈狽珼琲盃碑碚禙箄糒背臂苝蓓藣蛽被褙誖諀貝贝軰輩辈邶郥鄁鉳鋇鐾钡陂鞁鞞鞴骳鵯鹎|倊倧偬傯堫宗嵏嵕嵸從总惣惾捴揌揔搃摠昮朡枞棕椶樅潀潈潨焧熜熧燪猔猣疭瘲碂磫稯粽糉糭綜綜緃総緫緵縂縦縱總繌纵综翪腙葼蓗蝬豵踨踪蹤鍐鑁騌騣骔鬃鬉鬷鯮鯼|倒刀刂到叨嘄噵壔导導岛島嶋嶌嶹帱幬忉悼捣捯搗擣朷梼椡槝檤氘焘燾瓙盗盜祷禂禱稲稻箌絩纛翢翿舠艔菿螩衜衟裯蹈軇辺道釖陦隝隯魛鱽|倓傝僋儃叹啴嗿嘆嘽嘾坍坛坦埮墰墵壇壜婒宕弹弾彈忐怹惔憛憳憻探摊擹攤昙暺曇榃橝檀歎毯湠滩潬潭澹灘炭燂璮痑痰瘫癱碳磹緂繵罈罎舑舕菼藫袒襢覃談譚譠谈谭貚貪贪郯醈醓醰鉭錟钽锬镡顃|倕吹圌垂埀惙捶搥桘棰椎槌炊硾箠腄菙錘鎚锤陲顀龡|倥埪孔崆恐悾控椌涳矼硿空箜羫躻錓鞚鵼|倦劵勌勬卷呟圈圏埍奆奍姢娟婘嶲巂巻帣弮悁惓慻捐捲朘桊梋棬椦涓淃焆狷獧瓹眷睊睠絭絹縳绢罥羂脧腃臇菤蔨蠲裐讂鄄鋑鋗鋗錈鎸鐫锩镌闂隽雋鞙飬餋鹃|倮儸剆咯啰囉囖寽峈捋捰摞擽攊攎攞攭曪椤欏泺洛洜渃漯濼烙犖猡玀珞瘰癳皪砢硌硦磱笿箩籮絡纙络罗羅脶腡臝荦萝落落蓏蘿蛒螺蠃裸覶覼詻跞躒躶逻邏鏍鑼锣镙雒頱饠駱騾驘骆骡鮥鵅鸁|倰冷唥堎塄崚愣棱楞睖碐稜薐踜|倴喯坋坌夯夲奔奙捹撪本栟桳楍泍渀漰炃犇畚笨翉苯蟦賁贲逩錛锛|倸偲啋埰婇寀彩才扐採揌材棌毝猜睬綵縩纔菜蔡裁財财跴踩采|偄堧壖媆撋朊檽瑌瓀碝礝緛耎腝軟輭软阮|偌叒婼嵶弱挼捼楉渃焫爇箬篛若蒻鄀鰙鰯鶸|偒儅党凼噹圵垱壋婸宕崵嵅嵣当愓挡擋攩档檔欓氹潒澢灙珰瑒璗璫瓽當盪瞊砀碭礑筜簜簹艡荡菪蕩蘯蟷裆襠譡讜谠趤逿鐺铛闣雼黨|偳剬塅媏断斷椴段毈煅瑖短碫端簖籪緞缎耑腶葮褍躖鍛鍴锻|偶区區吘吽呕嘔塸怄慪櫙欧歐殴毆沤漚熰瓯甌禺耦腢膒蕅藕藲謳讴鏂鴎鷗鸥|偺儧儹兂咱咱喒噆囋堑寁拶揝撍攅攒攢攢昝暂暫桚橵濽灒瓉瓒瓚禶穳篸簪簮糌襸讃讚賛贊赞趱趲蹔鄼酂酇錾鏨鏩鐕鐟饡鵤|偺匝咂咋咱噈囃囋囐帀扎拶杂桚沞沯砸紥紮臜臢襍迊鉔雑雜雥韴魳|傁凁叜叟嗖嗽嗾廀廋捒捜搜摉摗撨擞擻棷櫢欶溲獀瘶瞍籔艘蒐蓃薮藪螋鄋醙鎪鏉锼颼颾飕餿馊騪|傆元円冤剈原厡厵员員喛噮囦园圆圎園圓圜垣垸塬夗夗妧妴媛媴嫄嬽宛寃弲怨悁惌愿掾援杬棩楥榞榬橼櫞沅涴淵渁渆渊渕湲源溒灁爰猨猿瑗盶眢禐笎箢緣縁缘羱肙芫苑茒葾蒝蒬薗薳蚖蜎蜵蝝蝯螈衏袁裫裷褑褤謜贠轅辕远逺遠邍邧酛鈨鋺鎱院願駌騵魭鳶鴛鵷鶢鶰鸢鸳鹓黿鼋鼘鼝|傇傛冗坈媶嫆嬫宂容峵嵘嵤嶸戎搈搑曧栄榕榮榵槦毧氄溶瀜烿熔爃狨瑢穁穃絨縙绒羢肜茙茸荣蓉蝾融螎蠑褣軵鎔镕駥|傋僵勥匞匠塂壃夅奖奨奬姜将將嵹弜弶強强彊摪摾桨槳橿櫤殭江洚浆港滰漿犟獎畕畺疅疆礓糡糨絳繮绛缰翞耩膙茳葁蒋蔣薑虹螀螿講謽讲豇酱醤醬降韁顜鱂鳉|傍垹塝帮幇幚幫彭挷捠搒旁梆棒棓榜浜牓玤硥磅稖綁縍绑膀艕蒡蚄蚌蛖蜯謗谤邦邫鎊镑鞤髈|傓僐儃删刪剡剼单善單嘇圸埏墠墡姍姗嬗山嶦幓彡扇挻掞掸掺搧撣擅敾晱杉柵栅椫樿檆歚汕潬潸澘灗炶炶烻煔煽熌狦珊疝痁睒磰禅禪穇笘縿繕缮羴羶脠膳膻舢芟苫蟮蟺衫覢訕謆譱讪贍赡赸跚軕邖鄯釤銏鐥钐閃閄閊闪陕陝饍騸骟鯅鱓鱔鳝鳣|傕却卻埆塙墧崅悫愨慤搉敠敪榷汋炔燩琷瘸皵硞确碏確碻礐礭缺缼芍蒛蚗趞闋闕阕阙雀鵲鹊|傩儺喏娜愞懦懧挪掿搙搦搻梛榒橠毭稬穤糑糥糯耎袲袳諾诺蹃逽鍩锘难|傫儡儽勒厽嘞垒塁壘壨嫘擂攂樏檑櫐櫑欙泪洡涙淚灅瓃畾瘣癗矋磊磥礌礧礨祱禷类累絫縲纇纍纝缧罍羸耒肋蔂蕌蕾藟蘱蘲蘽虆蠝誄讄诔轠酹銇錑鐳鑘鑸镭雷靁頛頪類颣鱩鸓鼺|傮凿唕唣喿噪慥早枣栆梍棗澡灶煰燥璅璪皁皂竃竈簉糟繰艁薻藻蚤譟趮蹧躁造遭醩鑿|傮嘈屮嶆愺慅慒懆撡操曹曺槽漕糙肏艚艸草蓸螬褿襙鄵鏪騲鼜|傲凹厫嗷嗸嚣坳垇墺墽奡奥奧媪媼嫯岙岰嶅嶴廒慠懊扷抝拗摮擙敖柪梎泑滶澚澳熝熬爊獒獓璈眑磝翱翶翺聱艹芺蔜薁螯袄襖謷謸軪遨郩鏊鏕鏖镺隞隩驁骜鰲鳌鷔鼇|傶凑楱湊腠輳辏|傸刅创刱剏剙創喠噇幢床怆愴摐朣橦牀牎牕疮瘡磢窓窗窻闖闯|僄剽勡嘌嫖彯徱慓旚朴殍漂犥瓢皫瞟票篻縹缥翲莩蔈薸螵醥闝顠飃飄飘驃骠魒|僔噂墫尊嶟拵捘撙栫樽瀳繜罇袸譐遵銌鐏鱒鳟鶎鷷|僜凳噔墱嬁嶝憕戥櫈澄瀓灯燈璒登瞪磴竳等簦艠覴豋蹬邓鄧鐙镫隥|僣呫帖怗聑萜蛈貼贴跕鉄銕鐡鐵铁飻餮驖|僧鬙|僮壮壯壵奘妆妝娤幢庄庒戅戆戇撞桩梉樁湷焋状狀粧糚荘莊装裝贛|僶冺刡勄呡垊姄岷崏忞忞忟忟怋悯惽愍慜憫抿捪敃敏敯旻旼暋民泯渂湏湣潣玟珉琘琝瑉痻皿盿砇笢笽簢緍緡缗罠苠蠠賯鈱錉鍲閔閩闵闽鰵鳘鴖黽黾|僿嗮嘥噻塞思愢揌毢毸簺腮賽赛顋鰓鳃|儓冭台呔囼坮太夳奤嬯孡忕忲态態抬擡斄旲枱檯汏汰汱泰溙炱炲燤珆箈籉肽胎臺舦苔菭薹跆邰酞鈦钛颱駘骀鮐鲐|儖兰厱啉嚂囒坔壈壏婪嬾孄孏岚嵐幱惏懒懢懶拦揽擥攔攬斓斕暕栏榄欄欖欗浨滥漤澜濫瀾灆灠灡烂燗燣燷爁爛爤爦璼瓓篮籃籣糷繿纜缆罱葻蓝藍蘫蘭褴襕襤襴襽覧覽览譋讕谰躝醂鑭钄镧闌阑韊顲|儱咙哢嚨垄垅壟壠尨屸嶐巃巄弄徿拢攏昽曨朧栊梇槞櫳泷湰滝漋瀧爖珑瓏癃眬矓砻硦礱礲窿竉竜笼篢篭籠聋聾胧茏蘢蠪蠬襱豅贚躘鏧鑨陇隆隴霳靇驡鸗龍龒龓龙|儴勷嚷壌壤懹攘瀼爙獽瓤禳穣穰纕蘘譲讓让躟鬤|兄兇凶匂匈哅夐忷恟敻汹洶焸焽熊熋胷胸芎訩詗詾讻诇賯雄|兊兌兑啍垖堆塠对対對怼憝憞懟敓敚敦杸濧濻瀢瀩痽碓磓祋綐薱譈譵轛追鐓鐜镦队陮隊頧鴭|兊兌兑叡壡惢抐枘桵橤汭瑞甤睿笍緌繠芮苼蕊蕋蕤蘂蘃蚋蜹銳鋭鏸锐|克刻剋勀勊匼可咳嗑坷堁壳娔客尅岢峇嵑嵙嶱恪悈愘愙揢搕敤柯棵榼樖歁殼氪渇渴溘濭炣牁牱犐珂疴痾瞌砢硞碦磆磕礊礚科稞窠窼緙缂翗艐苛萪薖蚵蝌衉袔課课趷軻轲醘鈳鉿錁钶铪锞閜頦顆颏颗騍骒髁|內内哪娞氝氞浽脮腇那錗餒馁鮾鯘|六刘劉嚠塯媹嬼嵧廇懰摎斿旈旒柳栁桞桺榴橊橮流浏溜漻澑瀏熘熮珋琉瑠瑬璢畄留畱疁瘤癅硫碌磂磟窌綹绺罶羀翏蒥蓅藰蟉裗蹓遛鋶鎏鎦鏐鐂锍镏镠陆雡霤飀飂飅飗餾馏駠駵騮驑骝鬸鰡鶹鷚鹠鹨麍|兽収受售嘼垨壽夀守寿手扌授收敊涭熟狩獣獸痩瘦綬绶膄艏鏉首|冎刮剐剮劀卦叧呱呱咼啩坬寡括挂掛栝桰歄煱瓜絓緺罣罫胍袿褂詿諣诖趏踻銛銽铦颪颳騧鴰鸹|冣厜咀嗺嘴噿嶊嶵晬最朘栬槜樶檇檌欈濢璻睟祽稡絊纗罪脧蕞蟕觜辠酔酻醉鋷錊|冦剾劶口叩宼寇彄怐扣抠摳敂滱眍眗瞉瞘窛竘筘簆芤蔲蔻釦鷇|冾匼卡咭圶峠帢恰愘抲拤掐揢殎洽硈磍胢葜袷跒酠鞐髂|凂嚜坆堳塺妹娒媄媒媚媺嬍寐嵄嵋徾抺挴攗旀昧枚栂梅楣楳槑櫗殙毎每沒没沬浼渼湄湈煝煤燘猸玫珻瑂痗眉眛睂睸祙禖穈篃糜美羙脄脢腜苺莓葿蝞袂谜跊躾郿酶鋂鎂鎇镁镅霉韎鬽魅鶥鹛黣黴|准凖啍埻宒屯忳旽淳準稕窀綧肫衠訰諄谆迍|凟剢匵厾嘟堵妒妬姤嬻度斁晵暏杜椟櫝殬殰毒涜渎渡瀆牍牘犊犢独獨琽瓄皾督睹秺竺笃篤肚芏荰螙蠧蠹裻覩読讀讟读豄賭贕赌都醏錖鍍鑟镀闍阇靯韇韣韥頓顿騳髑黩黷|凯凱剀剴勓嘅垲塏奒岂嵦开忾恺愒愷愾慨揩暟楷欬欯濭炌烗蒈豈輆鍇鎎鎧鐦铠锎锴開闓闿颽|划劃化华吪呚哗嘩埖夻姡婲婳嫿嬅崋搳摦撶杹枠桦椛槬樺滑澅猾画畫畵砉硴磆糀繣舙花芲華蒊蕐蘤螖觟話誮諙諣譁譮话豁釪釫鋘錵鏵铧驊骅鷨黊|別别彆徶憋柭柲瘪癟癿莂虌蛂蟞襒蹩鱉鳖鼈龞|刨匏咆嚗垉奅庖抛拋泡炮炰烰爮狍瓟疱皰砲礟礮穮脬萢藨袌袍褜跁跑軳靤鞄麃麅麭|刯哽埂堩峺庚挭暅更梗椩浭焿畊絙絚綆緪縆绠羮羹耕耿莄菮賡赓郠颈骾鯁鲠鶊鹒|刷唰耍誜|剉剒厝夎嵯嵳庴挫措搓撮棤瑳痤瘥睉矬磋縒脞莝莡蒫蓌蔖虘諎蹉逪遳酂酇醝銼錯鎈锉错鹺鹾|剋尅|剌啦喇嚹垃拉揦揧搚擸攋旯柆楋櫴溂爉瓎瘌砬砬磖翋腊臈臘菈落藞蜡蝋蝲蠟辢辣邋鑞镴鞡鬎鯻|剖咅哣垺娝婄抔抙捊掊棓犃箁裒|剸团団圕團塼墥彖慱抟揣摶槫檲湍湪漙煓猯畽疃篿糰褖貒鏄鷒鷻|劗揝攢攥篹籑籫繤纂纉纘缵賺赚躜躦鉆鑚鑽钻|劥吭坈坑妔挳揁摼殸牼硁硜硻誙銵鍞鏗铿阬|勂吿告夰峼搞杲槀槁槔槹橰檺櫜獋皋皐睪睾祮祰禞稁稾稿筶篙糕縞缟羔羙膏臯菒藁藳誥诰郜鋯鎬锆镐韟餻高髙鷎鷱鼛|勜嗡塕奣嵡攚暡滃瓮甕瞈罋翁聬蓊蕹螉鎓鶲鹟齆|匋叨咷啕夲夵套嫍幍弢慆抭掏搯桃梼槄檮洮涛涭淘滔濤焘瑫祹絛綯縚縧绦绹萄蜪裪討詜謟讨跳轁迯逃醄鋾陶鞀鞉鞱韜韬飸饀饕駣騊鼗|匘呶垴堖夒婥嫐孬峱嶩巎怓恼悩惱憹挠摎撓桡橈淖猱獶獿瑙硇碙碯脑脳腦臑蛲蟯詉譊鐃铙閙闹鬧|匨塟奘弉牂羘脏臓臟臧葬蔵藏賍賘贓贜赃銺駔驵髒|匴狻痠祘笇筭算篹蒜酸|卄哖唸埝姩年廿念悥惗拈捻撚撵攆榐涊淰溓焾碾秊秥簐粘艌蔫蹍蹨躎輦辇辗鮎鯰鲇鲶鵇黏|卛帅帥摔率甩縗缞蟀衰|厖吂哤壾娏尨庬忙恾朚杗杧氓汒浝漭牤牻狵痝盲盳硥硭笀芒茫茻莽莾蘉蛖蟒蠎邙釯鋩铓駹|厹媃宍揉柔楺渘煣瑈瓇禸粈糅肉脜腬葇蝚譳蹂輮鍒鞣韖騥鰇鶔|参參叄叅埁岑嵾梣汵涔穇笒篸|双塽孀孇慡欆泷漴漺瀧灀爽礵縔艭鏯雙霜騻驦骦鷞鸘鹴|吖呵啊嗄腌錒锕阿|吞呑啍噋囤坉屯庉忳憞旽暾朜氽涒焞臀臋芚蛌褪豘豚軘霕飩饨魨鲀黗|吮楯橓眴瞚瞤瞬舜蕣順顺鬊|吶呢哪抐疒眲訥讷|吷哾啜嚽娕娖婥婼孎惙戳拺擉歠涰淖磭箹綽繛绰趠踀踔輟辍辵辶逴酫鋜鏃鑡餟齪龊|呒呣嘸|呙咼啯喐嘓囗囯囶囻国圀國埚堝墎崞帼幗彉彍惈慖懖掴摑敋果椁楇槨櫎涡淉渦漍濄猓瘑矌簂粿綶聒聝腂腘膕菓蔮虢蜾蝈蟈裹褁輠过過郭鈛鍋鐹锅餜馃馘|呛唴啌嗆嗴墏墙墻嫱嬙将嶈廧強强彊彊戕戗戧抢搶摤摪斨枪椌槍樯檣溬漒炝熗牄牆猐獇玱瑲疆矼篬繈繦羌羗羟羥羫羻腔艢蔃蔷薔蘠蜣襁謒跄蹌蹡鎗鏘鏹锖锵镪鶬|呠喯喷噴歕湓濆瓫盆翸葐|咯|咼喎外崴歪瀤竵顡|品嚬姘娦嫔嬪拚拼榀汖牝玭琕矉砏礗穦聘薲蘋蠙貧贫頻顰频颦馪驞|哈奤紦虾蛤蝦鉿铪|哟唷喲育|哦喔噢嚄筽|哼|唔嗯|唔|啃垦墾恳懇掯珢肎肯肻裉褃豤貇錹龂龈|啜嘬揣搋欼膗膪踹|啪妑帊帕怕扒掱杷汃潖爬琶皅筢耙舥苩葩袙趴鈀钯|啬嗇塞廧懎拺摵擌栜槭歮歰洓涩渋澀澁濇濏瀒琗瑟璱瘷穑穡穯粣繬色薔譅轖銫鎍鏼铯閪闟雭飋|喏惹捼渃热熱若|喰孙孫扻损損搎摌榫槂狲猻笋筍箰簨荪蓀蕵薞鎨隼飧飱鶽|嗨嘿潶黑黒|嗲|嘚地嶳底得得徳德恴悳惪棏淂的脦蚮鍀锝|嘚得|噋廓扩拡括挄擴栝漷濶秮秳筈萿葀蛞适銛銽铦闊阔霩鞟鞹韕頢髺鬠|噌层層嶒曽曾橧竲蹭驓|嚓囃拆擦攃礤礸遪|囜恁您拰脌|困坤堃堒壸壼婫崐崑悃捆昆晜梱涃潉焜熴猑琨瑻睏硱祵稇稛綑菎蜫裈裍裩褌貇醌錕锟閫閸阃騉髠髡髨鯤鲲鵾鶤鹍|囷夋宭峮帬歏箘羣群裙裠逡麇麕|囸日氜衵釰釼鈤馹驲|坠墜奞娷惴揣椎沝甀畷硾礈笍綴縋缀缒腏膇諈贅赘追醊錐錣鑆锥隊隹騅骓鵻|埽嫂慅懆扫掃掻搔梢氉溞瘙矂繅繰缫缲臊螦颾騒騷骚髞鰠鱢鳋|奀峎恩摁煾蒽|奏媰掫揍搊棷棸楱箃緅菆諏诹走赱邹郰鄒鄹陬騶驺鯐鯫鲰黀齱齺|女恧朒沑籹聏衂衄釹钕|奻暖渜湪煗餪|妁愬搠数數朔槊欶洬烁爍獡矟硕碩箾蒴說说銏鎙鑠铄|妞孧忸怓扭抝拗杻汼沑炄牛牜狃紐纽莥鈕钮靵|娆嬈扰擾桡橈穘繞绕荛蕘襓遶隢饒饶|娘嬢孃酿醸釀|娷帨挩捝水氵氺涗涚睡祱稅税脽裞說誰说谁閖|婩疟瘧硸虐|媆嫩嫰恁|嫋嬝嬲尿樢溺脲茑蔦袅裊褭鳥鸟|宽寛寬梡欵款歀窽窾臗鑧髋髖|巑撺攒攛攢櫕欑殩汆濽灒熶爨穳窜窽窾竄篡簒蹿躥酂酇鋑鑹镩|忑忒慝特犆脦蟘貸鋱铽|忒|怎撍譖谮|戝蠈賊贼鰂鱡鲗|扥扽|抓挝撾檛爪爫簻膼髽|拴栓槫涮絟腨閂闩|拽睉跩转|挼|搙槈檽獳羺耨鎒鐞|摋攦晒曬筛篩簁簛籭色諰酾|森椮槮襂|橍润潤瞤膶閏閠闰|欸誒诶|欻歘|給给|繆缪謬谬|能螚|誰谁|这|鞥'
  const namePinyin = 'zhou|yi|fu|han|duo|yao|xie|jie|tong|pian|si|jiu|meng|ling|song|hui|kuai|lang|huan|xian|che|gang|qu|li|chong|xu|ji|jue|man|yong|kao|huo|yu|tu|gan|huang|lou|lüe|di|zha|can|jiong|ran|zeng|zhuan|shi|ti|jun|qiong|ying|qi|zhuo|kui|wa|xiu|zhe|ting|xin|chu|gong|tang|po|yin|chun|teng|jiao|lie|jing|ju|pi|yan|ding|zheng|qiao|shang|xia|wan|mo|zhang|san|bu|fou|mian|gai|chou|qie|qiu|bing|ye|cong|dong|cheng|diu|liang|you|sang|gun|ge|ya|pan|zhong|feng|guan|kuang|chuan|chan|lin|zhu|ba|dan|wei|pie|nai|wu|tuo|me|ma|zhi|hu|fa|le|yue|lao|ping|pang|guai|sheng|hao|nie|mie|xi|xiang|shu|dou|nang|jia|mao|mai|luan|ru|xue|sha|na|qian|suo|gui|liao|er|yun|sui|gen|zhai|tou|wang|kang|hang|da|hai|heng|peng|mu|qin|qing|bo|lian|men|ren|shen|ze|jin|pu|reng|fo|lun|cang|zai|zi|ta|cha|hong|dai|chao|chang|sa|fan|miao|yang|ang|wo|jian|fen|bin|fang|pei|diao|dun|wen|ai|cui|chen|xun|chi|xuan|nu|bai|gu|ni|ban|ci|beng|ga|dian|tian|bi|zhao|shao|zuo|zhan|he|she|die|gou|ning|ka|bao|huai|ming|hen|quan|tiao|xing|kan|lai|kua|mi|an|lu|mou|cun|lü|zhen|ce|chai|nong|hou|tui|nan|xiao|bian|cu|e|guang|ku|zu|hun|su|lia|pai|biao|fei|bei|zong|dao|tan|chui|kong|juan|luo|leng|ben|cai|ruan|ruo|dang|duan|ou|zan|za|sou|yuan|rong|jiang|bang|shan|que|nuo|lei|zao|cao|ao|cou|chuang|piao|zun|deng|tie|seng|zhuang|min|sai|tai|lan|long|rang|xiong|dui|rui|ke|nei|liu|shou|gua|zui|kou|qia|mei|zhun|du|kai|hua|bie|pao|geng|shua|cuo|kei|la|pou|tuan|zuan|keng|gao|weng|tao|nao|zang|suan|nian|shuai|mang|rou|cen|shuang|a|tun|shun|ne|chuo|m|guo|qiang|pen|lo|wai|pin|ha|yo|o|hng|ng|n|ken|chuai|pa|se|re|sun|hei|dia|de|dei|kuo|ceng|ca|nin|kun|qun|ri|zhui|sao|en|zou|nü|nuan|shuo|niu|rao|niang|shui|nüe|nen|niao|kuan|cuan|te|tei|zen|zei|den|zhua|shuan|zhuai|rua|nou|shai|sen|run|ei|chua|gei|miu|neng|shei|zhei|eng'
  let soundMap
  function soundsAlike(a,b) {
    const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'')
      .replace(/[ぁ-ゖ]/gu,c=>String.fromCharCode(c.charCodeAt(0)+96))
      .replaceAll('ヅ','ズ').replaceAll('ヂ','ジ').replaceAll('ヲ','オ')
    const left=Array.from(normalize(a)), right=Array.from(normalize(b))
    if(left.length!==right.length)return false
    if(!soundMap){
      soundMap=new Map()
      nameSounds.split('|').forEach((chars,i)=>{
        for(const c of chars){
          if(!soundMap.has(c))soundMap.set(c,new Set())
          soundMap.get(c).add(i)
        }
      })
    }
    return left.every((c,i)=>c===right[i] ||
      (soundMap.has(c) && [...soundMap.get(c)].some(code=>soundMap.get(right[i])?.has(code))))
  }
  // Address matching alone may relax ONE initial or final. Keep ordinary
  // vocabulary, command parsing and binding collision checks strictly phonetic.
  const pinyinKeys=namePinyin.split('|')
  function initialKey(s){
    return s.replace(/^([zcs])h/,'$1').replace(/^[nl]/,'n').replace(/^[fh]/,'f')
  }
  function finalKey(s){return s.replace(/(an|en|in)g$/,'$1')}
  soundsAlike.nearAddress=(spoken,name)=>{
    const left=[...spoken],right=[...name]
    if(left.length!==right.length || left.length<4)return false
    let changes=0
    for(let i=0;i<left.length;i++){
      if(soundsAlike(left[i],right[i]))continue
      if(++changes>1)return false
      const a=soundMap.get(left[i]),b=soundMap.get(right[i])
      if(!a||!b)return false
      if(![...a].some(x=>[...b].some(y=>{
        const l=pinyinKeys[x],r=pinyinKeys[y]
        return initialKey(l)===initialKey(r)||finalKey(l)===finalKey(r)
      })))return false
    }
    return changes===1
  }
  let readings
  function homophones(text, words) {
    if (!words?.length || !/[\u3400-\u9fff]{2}/.test(text)) return []
    if (!readings) {
      readings = new Map()
      syllables.split('|').forEach((group,i) => {
        for (const char of group) readings.set(char, i)
      })
    }
    const sample = text.slice(-512)
    const spoken = Array.from(sample, c => readings.get(c))
    const matches = []
    for (const word of words) {
      if (!/^[\u3400-\u9fff]{2,8}$/.test(word) || sample.includes(word)) continue
      const codes = Array.from(word, c => readings.get(c))
      if (codes.includes(undefined)) continue
      for (let i = spoken.indexOf(codes[0]); i >= 0; i = spoken.indexOf(codes[0],i+1)) {
        if (!codes.every((code,j) => code === spoken[i+j])) continue
        matches.push(word)
        break
      }
      if (matches.length >= 16) break
    }
    return matches
  }

  function prioritize(slice) {
    if (!useContext || !slice.observed || slice.group?.terminal) return
    const text = (slice.text || '').slice(0,slice.length || 0)
    const promote = (hits, words, limit) => [...new Set([...hits,...words])].slice(0,limit)
    const hits = homophones(text,slice.observed)
    const words = promote([...(slice.custom || []),...hits], slice.frequency.keys(), topK)
    slice.ranked = words
    slice.terms = encodeList(words,1700)
    if (slice.polish && slice.visible) {
      const visible = homophones(text,slice.visible)
      slice.hints = visible.slice(0,topK)
      slice.publicTerms = encodeList(promote(visible,slice.visible,Math.min(topK,16)),1300)
    }
  }

  async function updateWords(slice) {
    if (!useContext || slice.scanning || slice.until) return
    slice.scanning = true
    if (!local && panelSession) {
      panelSession.ask('page','hints').then(words=>{
        if (active !== slice || !useContext || !Array.isArray(words)) return
        slice.custom = words
        prioritize(slice)
      }).catch(()=>{})
    }
    const at = slice.wordsAt = now()
    const config = [scope, topK, wordWeights].join()
    try {
      const excluded = !local && crypto.subtle ? await readExclusions(slice.key) : new Set()
      const allowed = ([word]) => !excluded.has(word.toLowerCase())
      slice.wordRound = null
      let terms = scope === 'site' && !factorAt(visibilityRow(),0) ? [] : pageWords().filter(allowed)
      const observed = terms.map(([word]) => word)
      let visible
      if (slice.polish && !local) {
        // Polish sees only visible uncommon words from this document. Never
        // send the accumulated same-origin cache or the manual vocabulary.
        const words = pageWords(true,true).filter(allowed).map(([word]) => word)
          .filter(w => /^\p{L}[\p{L}\p{M}]{1,23}$/u.test(w))
        visible = words
      }
      if (scope === 'site' && !local) {
        try { terms = await siteWords(slice, terms) } catch { /* use the current page alone */ }
      }
      if (active !== slice || !useContext || config !== [scope, topK, wordWeights].join() || slice.wordsAt !== at) return
      terms = terms.filter(allowed)
      void reportWords(slice,terms).catch(() => {})
      slice.observed = observed
      slice.visible = visible
      slice.frequency = new Map(terms)
      prioritize(slice)
      if (slice.wordRound && typeof window !== 'undefined') {
        slice.wordRound.allowed = allowed
        void collectWords(slice).catch(()=>{})
      }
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

  const STREAM = 'tab-dictation.stream.v1'
  function streamToast(text,spans=[],spoken=text) {
    if (!debug || (debug.stream === text && !spans.length)) return
    debug.stream = text
    clearTimeout(debug.dismiss)
    const toast = debug.toast
    const body=debug.toastBody
    debug.copy.hidden=!spoken
    debug.spoken=spoken
    body.replaceChildren()
    if (text) {
      body.append('🎙 ')
      let cursor = 0
      for (const [start,end] of spans) {
        if (start < cursor || end <= start || end > text.length) continue
        const mark = document.createElement('mark')
        mark.style.cssText = 'background:#ffe58f;color:#162e25;font-weight:700;border-radius:3px'
        mark.textContent = text.slice(start,end)
        body.append(text.slice(cursor,start),mark)
        cursor = end
      }
      body.append(text.slice(cursor))
    }
    toast.style.bottom = debug.lock.hidden ? '41px' : (debug.lock.offsetHeight+48)+'px'
    toast.style.opacity = text ? '1' : '0'
    if (text) body.scrollTop = body.scrollHeight
  }
  function previewSpeech(slice,text,refresh=false) {
    if (active !== slice || slice.until) return
    if (slice.pushed && slice.seen >= slice.pushed) {
      slice.pushed = 0
      refresh = true
    }
    if (!refresh && slice.preview === text) return
    slice.preview = text
    const visible = text.slice(-240).replace(/^[\uDC00-\uDFFF]/,'')
    const base = (slice.transcript?.length ?? text.length)-visible.length
    const spans = (slice.hotwordSpans || []).filter(pair => Array.isArray(pair) &&
      pair.length === 2 && pair.every(Number.isSafeInteger) && pair[1] > base)
      .map(([start,end]) => [Math.max(0,start-base),end-base])
    const hint=visible&&wakeMode&&slice.routeHint ? slice.routeHint+' › ' : ''
    if (!slice.pushed || slice.until)
      streamToast(hint+visible,hint?spans.map(([a,b])=>[a+hint.length,b+hint.length]):spans,visible)
    const l = slice.group.lock
    if (!l || l.focusOnly) return
    const version = l.preview = (l.preview || 0)+1
    if (!text) {
      if (GM_getValue(STREAM,null)?.nonce === l.nonce) GM_deleteValue(STREAM)
      return
    }
    keyFor(slice.key).then(key => seal(key,STREAM+l.nonce,{text:visible,spans})).then(box => {
      if (active === slice && version === l.preview && pinned(l.el))
        GM_setValue(STREAM,{nonce:l.nonce,box})
    }).catch(() => {})
  }
  let streamRead = 0
  async function remoteStream(item) {
    const seq = ++streamRead
    if (!remoteNonce) return
    if (item?.nonce !== remoteNonce) return streamToast('')
    try {
      const data = await openBox(await keyFor(session),STREAM+item.nonce,item.box)
      if (streamRead !== seq || remoteNonce !== item.nonce) return
      if (typeof data === 'string') streamToast(data)
      else if (typeof data?.text === 'string') streamToast(data.text,data.spans)
    } catch { /* expired session */ }
  }
  GM_addValueChangeListener(STREAM,(_name,_old,item) => void remoteStream(item))

  function wordToast(words) {
    const previous = debug.previous
    debug.previous = words
    if (debug.stream || !previous || !debug.pop.hidden) return
    const added = words.filter(w => !previous.includes(w))
    const removed = previous.filter(w => !words.includes(w))
    const summary = (prefix, list) => list.length
      ? prefix + list.slice(0, 4).join('、') + (list.length > 4 ? ' 等 ' + list.length + ' 个' : '') : ''
    const changes = [summary('＋',added), summary('－',removed)].filter(Boolean)
    if (!changes.length) return
    const toast = debug.toast
    const body=debug.toastBody
    body.textContent = '热词  ' + changes.join('  ')
    toast.style.bottom = debug.lock.hidden ? '41px' : (debug.lock.offsetHeight + 48) + 'px'
    toast.style.opacity = '.9'
    clearTimeout(debug.dismiss)
    debug.dismiss = setTimeout(() => { toast.style.opacity = '0'; body.textContent = '' }, 2300)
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
    const words = slice.ranked || [...(slice.frequency?.keys() || [])].slice(0,topK)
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

  // Selected prose can be read with no focused editor. This badge owns no
  // dictation interval and never scans or stores the selected text.
  function readableSelection() {
    if (local || !session || validUntil < now() || suspended || blocked || composing ||
        !document.hasFocus() || document.hidden || !frameVisible()) return false
    const selection = document.getSelection()
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return false
    const excluded = 'input,textarea,select,button,form,[contenteditable],[role="textbox"],[data-no-reading],.xterm'
    for (const node of [deepFocus(), selection.anchorNode, selection.focusNode]) {
      const el = node?.nodeType === 1 ? node : node?.parentElement
      if (!el || el.closest(excluded) || privateEditor(el)) return false
    }
    return true
  }

  // Only the active top-level page may display an unassigned draft. Never
  // copy the preview into an editor; the ASR timeline alone owns delivery.
  // Authenticated decisions are addressed to the original focus interval.
  // Keep their order even when GM notifications or decryption race.
  const NORMAL='tab-dictation.classified.v1', intervals=new Map()
  let decisions=Promise.resolve()
  function publishDecision(msg,index,suppress) {
    const key=session, {target,start,version,tab,page}=msg
    if (!ordinary || !wakeMode || !key || micOwner!==key || !crypto.subtle ||
        !/^[a-f0-9]{32}$/.test(target) || !inputAllowed()) return
    const flag=msg.voiceFlags?.[index]
    const blocked=flag==='block'
    const packet={target,start,version,tab,page,index,suppress,text:blocked?'':msg.sentences[index],at:now(),
      blocked,original:!suppress && flag==='dictate'?msg.voiceOriginal?.[index]:undefined,
      final:index+1===msg.finalized,voiceLength:msg.voiceLength}
    decisions=decisions.then(async()=>{
      const box=await seal(await keyFor(key),NORMAL,packet)
      if(key!==session || micOwner!==key || !ordinary || !wakeMode || !inputAllowed() || hot?.signal.aborted)return
      // The mic page owns both ends of its own test interval. Some managers
      // only notify other documents, so deliver it directly exactly once.
      if(intervals.has(target) && local)applyDecision(key,packet)
      else GM_setValue(NORMAL,box)
      if(!suppress && (GM_getValue(STATE,null)?.focusSend || sendMode==='cloud'))
        document.dispatchEvent(new CustomEvent('tab-dictation:ordinary-final',{detail:JSON.stringify(packet)}))
      setTimeout(()=>{if(GM_getValue(NORMAL,null)?.iv===box.iv)GM_deleteValue(NORMAL)},5000)
    }).catch(()=>{})
  }
  if (!local) GM_addValueChangeListener(NORMAL,(_name,_old,box)=>{
    const key=session
    if(!box || !key || !ordinary || !wakeMode || !intervals.size)return
    decisions=decisions.then(async()=>{
      applyDecision(key,await openBox(await keyFor(key),NORMAL,box))
    }).catch(()=>{})
  })
  function applyDecision(key,r){
      const slice=intervals.get(r.target)
      if(local && slice?.group.el!==document.getElementById('test'))return
      if(!slice || slice.key!==key || key!==session || !wakeMode || !ordinary ||
         r.tab!==tabId || r.page!==pageId || slice.start!==r.start || slice.group.dead ||
         hot?.signal.aborted || !inputAllowed() || !GM_getValue(STATE,null)?.ordinary ||
         Math.abs(now()-r.at)>10000 || r.index!==(slice.nextDecision||0))return
      slice.nextDecision=r.index+1
      if(r.blocked)slice.masked=true
      slice.classifying=!r.final
      slice.voiceLength=r.voiceLength
      slice.classifiedText=r.blocked?'':combine([slice.classifiedText||'',r.original||r.text])
      if(r.suppress){slice.filtered=true;return}
      const lock=slice.group.lock
      if(lock) (lock.indices??=[]).push(r.index)
      ;(slice.ordinaryIndices??=[]).push(r.index)
      slice.text=combine([slice.text,r.text])
      slice.seen??=slice.version
      slice.version=r.version
      if(slice.group.terminal)slice.finalVersion=slice.version
      render(slice.group)
  }
  const FLOAT='tab-dictation.floating.v1', VOICE=FLOAT+'.speech'
  let idleSince=0, pendingSpeech=null, published=0, received=0
  function floatingPage(){
    if(local||window!==window.top||!session||validUntil<now()||!foreground()||
       !samePage()||active||remoteNonce||blocked||composing||closePanel||currentLock())return false
    const el=deepFocus()
    return !!el && !el.matches('iframe,frame,object,embed,input,textarea,[role="textbox"]') &&
      !el.isContentEditable && !privateEditor(el) && !suppression(el)
  }
  function keepEditingBadge() {
    const el=debug?.held
    return !!el && el===deepFocus() && samePage() && inputAllowed() && !currentLock() &&
      eligible(el,false,false,true)
  }
  function selectionBadge() {
    if (debug?.held && !keepEditingBadge()) showBadge(false)
    const idle=floatingPage()
    if(!idle)idleSince=0
    else if(!idleSince)idleSince=now()
    const visible=idle||(!active&&!remoteNonce&&readableSelection())
    if(visible&&!badge)showBadge(true,true)
    else if(!visible&&debug?.selectionOnly)showBadge(false)
  }
  if(local){
    on(document,'tab-dictation:speech-window',event=>{
      if(!session||micOwner!==session||!inputAllowed()||hot?.signal.aborted)return
      const start=event.detail
      if(Number.isSafeInteger(start)&&start>0)
        GM_setValue(VOICE,{tag:session.slice(0,12),start,at:now()})
      else if(GM_getValue(VOICE,null)?.tag===session.slice(0,12))GM_deleteValue(VOICE)
    })
    on(document,'tab-dictation:prefix',event=>{
      if(!wakeMode||!session||micOwner!==session||!inputAllowed()||GM_getValue(STATE,null)?.voiceRouting)return
      let msg
      try{msg=JSON.parse(event.detail)}catch{return}
      const hint=syncWake?.preview?.(msg,true)
      if(hint)document.dispatchEvent(new CustomEvent('tab-dictation:prefix-result',{detail:hint}))
    })
    on(document,'tab-dictation:floating',async event=>{
      const token=session
      if(!token||token!==micOwner||!crypto.subtle||hot?.signal.aborted||!inputAllowed()||GM_getValue(STATE,null)?.voiceRouting)return
      try{
        const {text,start,target,draft,version,pending}=JSON.parse(event.detail)
        if(!Number.isFinite(start)||typeof text!=='string'||(!target&&!text))return
        const n=++published
        const box=await seal(await keyFor(token),FLOAT,{text:text.slice(-240),target,start,at:now(),draft,version,pending})
        if(token!==session||n!==published||hot?.signal.aborted||!inputAllowed()||GM_getValue(STATE,null)?.voiceRouting)return
        GM_setValue(FLOAT,box)
        setTimeout(()=>{if(GM_getValue(FLOAT,null)?.iv===box.iv)GM_deleteValue(FLOAT)},3200)
      }catch{}
    })
  }else{
    GM_addValueChangeListener(FLOAT,async (_key,_old,box)=>{
      if(!box||!crypto.subtle||!inputAllowed()||(!idleSince&&!(active&&!active.mode)))return
      const n=++received, token=session
      try{
        const {start,text,at,target,draft,version,pending}=await openBox(await keyFor(token),FLOAT,box)
        if(target){
          if(token===session&&n===received&&Math.abs(now()-at)<3000&&
             active?.id===target&&!active.mode&&inputAllowed()&&foreground()){
            if(wakeMode){
              if(pending)active.commandPending=text
              active.routeHint=text
              debug?.refreshCaption()
            }
            if(typeof draft==='string' && draft && Number.isSafeInteger(version) && !active.until &&
               version>Math.max(active.seen??-1,active.version??-1,active.pushed??-1)){
              active.pushed=version
              streamToast((wakeMode&&text?text+' › ':'')+draft.slice(-240),[],draft.slice(-240))
            }else if(wakeMode&&active.preview)previewSpeech(active,active.preview,true)
          }
          return
        }
        if(token!==session||n!==received||!idleSince||start<idleSince||Math.abs(now()-at)>3000||
           !floatingPage()||!debug?.selectionOnly||!inputAllowed())return
        streamToast(text,[],typeof draft==='string'?draft:text)
        clearTimeout(debug.dismiss)
        debug.dismiss=setTimeout(()=>{if(n===received&&debug?.selectionOnly)streamToast('')},3000)
      }catch{}
    })
    on(document,'focusin',event=>{
      const el=deepFocus(), at=now()
      if (event.isTrusted && session && foreground() && eligible(el)) resumeGate('focus')
      pendingSpeech=null
      if(!idleSince||!session||!samePage()||!focusTime||!inputAllowed()||wakeMode||
         !foreground()||!eligible(el)||active||remoteNonce||currentLock()||el.closest('.xterm'))return
      const voice=GM_getValue(VOICE,null)
      if(voice?.tag===session.slice(0,12)&&voice.start>=idleSince&&voice.start<=at&&
         at-voice.start<=800&&Math.abs(at-voice.at)<180)
        pendingSpeech={el,at,start:voice.start,key:session}
    },true)
  }

  /*__badge-panel__*/
  /*__badge-data__*/
  function recordDelivery(target,text) {
    if (text && session) syncReading?.remember?.(text)
    if (!text || !session || !panelSession) return
    if (local) {
      document.dispatchEvent(new CustomEvent('tab-dictation:cue',{detail:'write'}))
      return
    }
    const visible = active?.id === target && active.polish && useContext ? active.visible?.slice(0,32) : []
    const item = {target,text:text.slice(-4096),title:document.title.slice(0,160),time:now(),visible}
    void panelSession.ask('page','record',item).catch(()=>{})
  }
  function openBadgePanel() {
    if (local || !session || !panelSession || closePanel || !samePage()) return
    const original = active?.group?.el
    const el = original && !active.mode && !active.group.terminal && eligible(original) ? original : null
    const href = location.href, key = session, page = pageId
    const usable = () => href === location.href && key === session && page === pageId && !hot?.signal.aborted
    const canBind = !!el
    const close = () => { closePanel = null }
    const dispose = showPagePanel({canBind,close,async load(scope) {
      if (!usable()) throw new Error('页面已变化，请重新打开')
      const [saved,bindings] = await Promise.all([
        panelSession.ask(scope,'load'),
        scope === 'page' ? syncWake.manage('list').catch(()=>[]) : []
      ])
      return {...saved,bindings,canBind:canBind && el.isConnected,reading:syncReading?.monitoring?.() || false}
    },async save(scope,action,value) {
      if (!usable()) throw new Error('页面已变化，请重新打开')
      if (action==='bind' || action==='unbind') {
        if (scope !== 'page') throw new Error('请切换到当前页')
        await syncWake.manage(action,value,el)
        return action==='bind' ? '已绑定 '+value : '已解绑 '+value
      }
      if (action==='pick' || action==='reading') {
        const ok = action==='pick' ? syncReading?.pick?.() : syncReading?.setPaused?.(!value)
        if (!ok) throw new Error('请先在麦克风页开启网页朗读')
        return '已更新朗读设置'
      }
      await panelSession.ask(scope,action,value)
      return action==='clear' ? '已清空最近写入' : '已保存'
    }})
    closePanel = () => { dispose(); close() }
  }
  hot?.dispose(()=>closePanel?.())
  on(window,'pagehide',()=>closePanel?.())
  function aboveComposer(y,h,dy,r) {
    if(y+dy+h>r.top-12 && y+dy<r.bottom+12 && r.top-dy>=h+16)
      return r.top-dy-h-16
    return y
  }

  function installBadgePosition(host, tag, stack, menu, pop, updateMenu) {
    // Store only fractions of the travel range. The endpoints double as dock
    // positions, so no site, editor, display dimensions or text is persisted.
    const key = 'tab-dictation.badge-position.v1'
    const saved = GM_getValue(key, null)
    const fraction = n => Number.isFinite(n) && n >= 0 && n <= 1
    let position = fraction(saved?.x) && fraction(saved?.y) ? saved : null
    let drag, ignoreClick = false
    const viewport = window.visualViewport
    const lifetime = new AbortController()
    const label = tag.getAttribute('aria-label')
    const contents = document.createElement('span')
    contents.append(...tag.childNodes)
    const handle = document.createElement('span')
    tag.append(contents,handle)
    tag.id = 'td-pill'
    tag.style.cssText += ';touch-action:none;user-select:none;white-space:nowrap'
    const clamp = (value,max) => Math.min(max, Math.max(0,value))

    function place(point) {
      const dock = !point && (position?.x === 0 ? 'left' : position?.x === 1 ? 'right' : '')
      if (dock) tag.dataset.dock = dock
      else delete tag.dataset.dock
      contents.hidden = !!dock
      handle.hidden = !dock
      handle.textContent = dock === 'left' ? '›' : '‹'
      tag.style.padding = dock ? '8px 6px' : '6px 12px'
      tag.style.fontSize = dock ? '18px' : '12px'
      tag.style.borderRadius = !dock ? '20px' : dock === 'left' ? '0 14px 14px 0' : '14px 0 0 14px'
      tag.style.cursor = point ? 'grabbing' : 'grab'
      tag.setAttribute('aria-label',dock ? '展开随页听写' : label)
      tag.title = dock ? '点击展开或拖动' : '拖动调整位置，移到两侧收起'
      const width = viewport?.width || innerWidth, height = viewport?.height || innerHeight
      const dx = viewport?.offsetLeft || 0, dy = viewport?.offsetTop || 0
      const w = tag.offsetWidth, h = tag.offsetHeight
      const maxX = Math.max(0,width-w), maxY = Math.max(0,height-h)
      const x = clamp(point ? point.x-dx : position ? position.x*maxX : maxX-14,maxX)
      let y = clamp(point ? point.y-dy : position ? position.y*maxY : maxY-14,maxY)
      // A bottom composer may put Send under the floating OTOJI pill.
      // Move only the default position, never bypass the actual hit test.
      if(!point && !position && dotPage() && active?.group?.el)
        y=aboveComposer(y,h,dy,active.group.el.getBoundingClientRect())
      host.style.setProperty('left',x+dx+'px','important')
      host.style.setProperty('top',y+dy+'px','important')
      const left = x <= maxX/2, below = y < Math.min(150,maxY/2)
      stack.style.left = left ? '0' : 'auto'
      stack.style.right = left ? 'auto' : '0'
      stack.style.top = below ? '100%' : 'auto'
      stack.style.bottom = below ? 'auto' : '100%'
      stack.style.alignItems = left ? 'flex-start' : 'flex-end'
      stack.style.flexDirection = below ? 'column-reverse' : 'column'
      stack.style.width = Math.max(0,Math.min(450,(left ? width-x : x+w)-6))+'px'
      stack.style.maxHeight = Math.max(0,(below ? maxY-y : y)-6)+'px'
      menu.style.paddingBlock = below ? '6px 0' : '0 6px'
      updateMenu()
      return {x,y,maxX,maxY}
    }

    function save(next) {
      position = next
      GM_setValue(key,position)
      place()
    }
    tag.addEventListener('pointerdown', e => {
      if (!e.isTrusted || !e.isPrimary || e.button !== 0 || drag) return
      ignoreClick = false
      const rect = tag.getBoundingClientRect()
      drag = {id:e.pointerId,x:e.clientX,y:e.clientY,left:rect.left,top:rect.top}
      tag.setPointerCapture(e.pointerId)
    })
    tag.addEventListener('pointermove', e => {
      if (!e.isTrusted || drag?.id !== e.pointerId) return
      const dx = e.clientX-drag.x, dy = e.clientY-drag.y
      if (!drag.point && Math.hypot(dx,dy) < 5) return
      if (!drag.point) {
        ignoreClick = true
        tag.dataset.dragging = 'true'
        if (!pop.hidden) {
          pop.hidden = true
          stack.appendChild(menu)
          tag.setAttribute('aria-expanded','false')
        }
      }
      // On expansion keep the handle's grab point under the pointer.
      const shift = position?.x === 1 ? tag.offsetWidth : 0
      if (shift && !drag.point) {
        place({x:drag.left,y:drag.top})
        drag.left -= tag.offsetWidth-shift
      }
      drag.point = place({x:drag.left+dx,y:drag.top+dy})
    })
    function finish(e) {
      if (!e.isTrusted || drag?.id !== e.pointerId) return
      const point = drag.point
      drag = null
      delete tag.dataset.dragging
      if (!point) return
      if (e.type !== 'pointerup') return place()
      const {x,y,maxX,maxY} = point
      save({x:x <= 12 ? 0 : maxX-x <= 12 ? 1 : x/maxX, y:maxY ? y/maxY : .5})
    }
    for (const event of ['pointerup','pointercancel','lostpointercapture']) tag.addEventListener(event,finish)
    tag.addEventListener('click', e => {
      if (!e.isTrusted) return
      if (ignoreClick && e.detail) {
        ignoreClick = false
        e.stopImmediatePropagation()
      } else if (tag.dataset.dock) {
        e.stopImmediatePropagation()
        save({x:position.x === 0 ? .04 : .96, y:position.y})
      }
    },true)
    const resize = () => { if (!drag) place() }
    for (const target of [window,viewport]) target?.addEventListener('resize',resize,{signal:lifetime.signal})
    viewport?.addEventListener('scroll',resize,{signal:lifetime.signal})
    // Keep a right-aligned or dragged pill on screen as aliases change width.
    const size = typeof ResizeObserver==='function' && new ResizeObserver(resize)
    if (size) size.observe(tag)
    place()
    return () => { if (size) size.disconnect(); lifetime.abort() }
  }

  function showBadge(visible, selectionOnly = false, released = null) {
    if (!visible && released && debug?.held===released && keepEditingBadge()) {
      monitorWords(null)
      streamToast('')
      return
    }
    if (!visible) {
      monitorWords(null)
      clearTimeout(debug?.dismiss)
      clearTimeout(debug?.noticeTimer)
      debug?.stopPosition()
      badge?.remove()
      badge = debug = null
      return
    }
    if (debug?.selectionOnly && !selectionOnly) showBadge(false)
    if (badge?.isConnected && debug?.held && active && !active.mode) {
      debug.held=null
      monitorWords(active)
      debug.refreshCaption()
      refreshDebug(active)
    }
    if (badge?.isConnected || !document.documentElement) return
    const host = badge = document.createElement('div')
    host.style.cssText = 'all:initial!important;position:fixed!important;width:max-content!important;z-index:2147483646!important;display:block!important'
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
    const toast = add(root,'div','pointer-events:none!important;user-select:none;position:absolute;bottom:41px;right:0;box-sizing:border-box;width:max-content;max-width:min(350px,calc(100vw - 28px));overflow-wrap:anywhere;color:white;background:rgba(12,36,32,.72);backdrop-filter:blur(8px);max-height:min(30vh,7.6em);scrollbar-width:none;padding:7px 12px;border-radius:12px;box-shadow:0 4px 12px #0001;font:500 15px/1.5 system-ui,sans-serif;opacity:0;transition:opacity .08s')
    toast.style.display='flex'
    toast.style.alignItems='center'
    toast.style.gap='8px'
    const toastBody=add(toast,'span','min-width:0;overflow:auto;max-height:calc(min(30vh,7.6em) - 14px);scrollbar-width:none')
    toastBody.setAttribute('aria-hidden','true')
    const copy=add(toast,'button','pointer-events:auto;flex:none;cursor:pointer;color:white;background:#ffffff20;border:0;border-radius:8px;width:30px;height:30px;padding:6px;touch-action:manipulation')
    copy.id='td-copy-caption'
    copy.type='button'
    copy.hidden=true
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS(svg.namespaceURI,'path')
    path.setAttribute('stroke','currentColor')
    path.setAttribute('stroke-width','2')
    path.setAttribute('stroke-linejoin','round')
    path.setAttribute('fill','none')
    svg.append(path)
    copy.append(svg)
    function copied(state) {
      copy.title=state==='ok'?'已复制':state==='error'?'复制失败，请检查剪贴板权限':'复制当前字幕'
      copy.setAttribute('aria-label',copy.title)
      path.setAttribute('d',state==='ok'?'M4 12l5 5L20 6':state==='error'?'M6 6l12 12M18 6L6 18':
        'M9 9h12v12H9z M15 6V3H3v12h3')
    }
    copied()
    let feedback
    copy.addEventListener('click',async event=>{
      event.stopPropagation()
      if(!event.isTrusted || debug?.copy!==copy || !debug.spoken || copy.hidden)return
      const text=debug.spoken
      try {await navigator.clipboard.writeText(text);copied('ok')}
      catch {copied('error')}
      clearTimeout(feedback)
      feedback=setTimeout(()=>copied(),1200)
    })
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
    // A padded bridge touches the pill, so crossing the gap never dismisses
    // the action. The shadow root's pointerdown handler retains the range.
    const menu = add(root,'div','position:absolute;bottom:100%;right:0;z-index:1;padding-bottom:6px;width:max-content;max-width:calc(100vw - 28px);user-select:none')
    const bind = add(menu,'button','cursor:pointer;background:#fff;color:#154639;border:1px solid #b5d8c2;border-radius:12px;padding:9px 13px;font:600 13px/1.4 system-ui,sans-serif;box-shadow:0 3px 16px #10281f26','绑定选区朗读')
    bind.type = 'button'
    bind.id = 'td-bind-selection'
    const panel = add(menu,'button',bind.style.cssText,'记录与设置')
    panel.type = 'button'
    panel.id = 'td-panel'
    panel.style.marginInlineStart = '5px'
    panel.addEventListener('click', event => {
      if (event.isTrusted && badge === host) openBadgePanel()
    })
    const notice = add(menu,'div','margin-bottom:5px;max-width:240px;border-radius:10px;padding:7px 11px;background:#153731;color:#fff;font:13px/1.5 system-ui,sans-serif')
    notice.setAttribute('role','status')
    menu.prepend(notice)
    notice.hidden = menu.hidden = true
    let hovering = false, pinnedMenu = false
    function updateMenu() {
      bind.hidden = local || !!active?.group.terminal
      menu.hidden = !!tag.dataset.dock || !!tag.dataset.dragging ||
        !(hovering || pinnedMenu || !pop.hidden || !notice.hidden)
    }
    let hoverTimer
    tag.addEventListener('pointerenter', () => { clearTimeout(hoverTimer); hovering = true; updateMenu() })
    host.addEventListener('pointerleave', () => {
      clearTimeout(hoverTimer)
      hoverTimer=setTimeout(()=>{hovering=false;updateMenu()},260)
    })
    bind.addEventListener('click', event => {
      if (!event.isTrusted || badge !== host) return
      const ok = syncReading?.bindSelection?.()
      notice.textContent = ok ? '请选择区域并确认' : '请先开启麦克风和网页朗读'
      notice.hidden = false
      clearTimeout(debug.noticeTimer)
      debug.noticeTimer = setTimeout(() => { notice.hidden = true; updateMenu() }, 3200)
    })
    if (selectionOnly) {
      tag.textContent = 'OTOJI'
      tag.setAttribute('aria-label','OTOJI · 语音预览与页面设置')
    }
    // Use one stack so notices and streaming text follow the pill in either
    // direction without covering one another or intercepting page clicks.
    const stack = add(root,'div','position:absolute;display:flex;pointer-events:none')
    root.prepend(stack)
    for (const el of [lock,toast,paste,pop,menu]) {
      stack.appendChild(el)
      el.style.position = 'static'
      el.style.boxSizing = 'border-box'
      el.style.maxWidth = '100%'
      el.style.minHeight = '0'
      el.style.overflow = 'auto'
      if (el !== lock && el !== toast) el.style.pointerEvents = 'auto'
    }
    // Keep the original editor focused while opening and scrolling the panel.
    for (const name of ['pointerdown','mousedown']) root.addEventListener(name, e => e.preventDefault())
    tag.addEventListener('click', e => {
      if (!e.isTrusted) return
      resumeGate('click')
      if (selectionOnly) {
        pinnedMenu = !pinnedMenu
        tag.setAttribute('aria-expanded', String(pinnedMenu))
        updateMenu()
        return
      }
      pop.hidden = !pop.hidden
      if (pop.hidden) stack.appendChild(menu)
      else pop.prepend(menu)
      updateMenu()
      if (!debug.stream) toast.style.opacity = '0'
      tag.setAttribute('aria-expanded', String(!pop.hidden))
      arrow.textContent = pop.hidden ? '⌃' : '⌄'
      if (!pop.hidden && active) refreshDebug(active)
    })
    const listening=tag.firstChild.data.replace(/^●\s*/,'')
    const caption=document.createElement('span')
    caption.style.cssText='display:inline-block;vertical-align:bottom;max-width:min(22em,calc(100vw - 122px));overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
    const badgeLabel=tag.getAttribute('aria-label')
    const phases={
      on:['清醒','M7 12a5 5 0 1 1 10 0 5 5 0 1 1-10 0 M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2'],
      light:['浅眠','M20 15A9 9 0 0 1 9 3a9.5 9.5 0 1 0 11 12Z'],
      deep:['深眠','M17 17A9 9 0 0 1 7 6a8.5 8.5 0 1 0 10 11Z M14 3h7l-7 8h7'],
      loading:['正在唤醒','M12 2a10 10 0 1 1-10 10'],
      word:['等待唤醒口令','M4 10a8 8 0 1 1 14 5l-3 3a5 5 0 0 1-10 0 M8 10a4 4 0 1 1 7 3l-3 3'],
      disabled:['唤醒规则已关闭','M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0 M6 6l12 12'],
    }
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
    icon.id='td-wake-state'
    icon.setAttribute('role','img')
    icon.setAttribute('viewBox','0 0 24 24')
    icon.style.cssText='width:15px;height:15px;vertical-align:middle;margin-right:4px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round'
    const hint=document.createElementNS(icon.namespaceURI,'title')
    const mark=document.createElementNS(icon.namespaceURI,'path')
    icon.append(hint,mark)
    tag.firstChild.replaceWith(icon,caption)
    let sleeping=false
    function refreshCaption() {
      const route=GM_getValue(STATE,null)?.voiceRoute
      if(debug?.held && !sleeping && !route && !caption.dataset.routed)return
      let text=listening
      if (sleeping) text=selectionOnly?'OTOJI':hint.textContent
      else if (!selectionOnly && wakeMode && active && !active.mode && !active.until &&
               !active.group.dead && !remoteNonce && samePage()) {
        const name=syncWake?.focusName?.(active.group.el,active.routeHint)
        if (name) text='听写中 · 🎙 → '+name+(ordinary||active.routeHint?'':' · 需叫名')
      }
      if (!selectionOnly && wakeMode && active?.commandPending && foreground())text=active.commandPending
      if(route)text='OTOJI · '+route
      if(route && !caption.dataset.routed)caption.dataset.routed='1'
      else if(!route && caption.dataset.routed)delete caption.dataset.routed
      if (caption.textContent!==text) {
        caption.textContent=text
        caption.title=text
      }
    }
    let spin
    function showSleep(live) {
      sleeping=!!live?.sleeping
      const state=Object.hasOwn(phases,live?.wakePhase)?live.wakePhase:sleeping?'light':'on'
      if(icon.dataset.state!==state){
        const [label,d]=phases[state]
        icon.dataset.state=state
        hint.textContent=label
        tag.setAttribute('aria-label',badgeLabel+' · '+label)
        icon.setAttribute('aria-label',label)
        mark.setAttribute('d',d)
        spin?.cancel()
        if(state==='loading' && !matchMedia('(prefers-reduced-motion: reduce)').matches)
          spin=icon.animate([{transform:'rotate(0deg)'},{transform:'rotate(360deg)'}],{duration:850,iterations:Infinity})
      }
      refreshCaption()
    }
    showSleep(GM_getValue(STATE,null))
    document.documentElement.appendChild(host)
    const stopPosition = installBadgePosition(host, tag, stack, menu, pop, updateMenu)
    debug = {selectionOnly, showSleep, refreshCaption, stopPosition, paste, status, stats, title, source, words, echo:echoInfo, pop, toast, toastBody, copy, lock, latency:latencyDisplay(root, output)}
    monitorWords(active)
    if (active) refreshDebug(active)
  }

  const space = (a, b) => /[A-Za-z0-9.,!?:;%)\]]$/.test(a) && /^[A-Za-z0-9(\[]/.test(b) ? ' ' : ''
  function combine(parts) {
    return parts.reduce((s, t) => t ? s + space(s, t) + t : s, '')
  }
  function richInsert(group, text, caret) {
    const el = group.el
    if (slackEditor(el)) return slackInsert(el,text,caret)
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
    if (deepFocus() === el && document.hasFocus()) {
      sel.removeAllRanges()
      sel.addRange(range)
    }
    group.originalRange = document.createRange()
    group.originalRange.selectNodeContents(node)
    return true
  }

  // Group related intervals only within this exact document and SPA route.
  // Titles stay out of delivery headers and transcript requests.
  const tabId = hot?.data.tabId || id().slice(0,16)
  const PTT='tab-dictation.route-ptt.v1'
  if(local){
    const latest=new Map()
    GM_addValueChangeListener(PTT,async(_name,_old,box)=>{
      const key=session
      if(!box || !key || key!==micOwner || !crypto.subtle)return
      try {
        const {tab,held,code,at}=await openBox(await keyFor(key),PTT,box)
        const live=GM_getValue(STATE,null)
        if(session!==key || micOwner!==key || hot?.signal.aborted || live?.key!==key ||
            !live.voicePTT || live.voicePTT!==code || Math.abs(now()-live.at)>15000 ||
            !/^[a-f0-9]{16}$/.test(tab) || typeof held!=='boolean' ||
            !Number.isSafeInteger(at) || Math.abs(now()-at)>1000 || at<=(latest.get(tab)||0))return
        latest.set(tab,at)
        if(latest.size>256)latest.delete(latest.keys().next().value)
        document.dispatchEvent(new CustomEvent('tab-dictation:route-ptt',{detail:JSON.stringify({held,tab})}))
      }catch{ /* unverifiable or expired lease */ }
    })
  }else{
    let press,stamp=0
    async function publish({key,code},held){
      const at=stamp=Math.max(now(),stamp+1)
      try{
        const box=await seal(await keyFor(key),PTT,{tab:tabId,held,code,at})
        if(stamp!==at || key!==session || (held && hot?.signal.aborted))return
        GM_setValue(PTT,box)
        setTimeout(()=>{if(GM_getValue(PTT,null)?.iv===box.iv)GM_deleteValue(PTT)},1600)
      }catch{ /* dashboard expires missing heartbeats */ }
    }
    function up(){
      if(!press)return
      clearInterval(press.timer)
      void publish(press,false)
      press=null
    }
    function enabled(key,code){
      const live=GM_getValue(STATE,null)
      return key && key===session && live?.key===key && live.voicePTT===code &&
        Math.abs(now()-live.at)<15000 && !blocked && crypto.subtle && !document.hidden && document.hasFocus()
    }
    on(window,'keydown',e=>{
      if(!e.isTrusted || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing ||
         !['F8','F9','Space','KeyV'].includes(e.code) || !enabled(session,e.code) ||
         e.composedPath().some(el=>el.isContentEditable ||
           el.matches?.('input,textarea,select,button,[role="textbox"],[role="combobox"],[role="button"]')))return
      if(e.repeat && !press)return
      e.preventDefault()
      if(press)return
      press={key:session,code:e.code,timer:setInterval(()=>{
        if(!press || !enabled(press.key,press.code))return up()
        void publish(press,true)
      },400)}
      void publish(press,true)
    },true)
    on(window,'keyup',e=>{if(e.isTrusted && press?.code===e.code){e.preventDefault();up()}},true)
    on(window,'blur',up)
    on(window,'pagehide',up)
    on(document,'visibilitychange',up)
    hot?.dispose(up)
  }
  let previousUrl = location.href
  let pageId = hot?.data.pageId || id()
  function samePage() {
    return previousUrl === location.href
  }

  // Only eligible editor slices announce a title. The dashboard matches the
  // snapshot by random target, tab and page IDs, even if focus changes first.
  function showTitle(snapshot) {
    if (!session || session !== micOwner || hot?.signal.aborted) return
    document.dispatchEvent(new CustomEvent('tab-dictation:title',{detail:JSON.stringify(snapshot)}))
  }
  if (local) GM_addValueChangeListener(TITLE, async (_name,_old,box) => {
    const key = session
    if (!box || !key || key !== micOwner || !crypto.subtle) return
    try {
      const snapshot = await openBox(await keyFor(key),TITLE,box)
      if (session === key && Math.abs(now()-snapshot.at) < 30000) showTitle(snapshot)
    } catch { /* Other or expired microphone session. */ }
  })
  async function announceTitle(slice,changed=false) {
    if (slice.mode || !slice.field || slice.key !== session || !session) return
    const title = document.title?.trim().slice(0,180) || ''
    if (changed && title===slice.titleValue) return
    slice.titleValue=title
    const snapshot = {target:slice.id,tab:tabId,page:slice.page,title,at:now()}
    if (changed) snapshot.changed=true
    if (local) return showTitle(snapshot)
    if (!crypto.subtle) return
    try {
      const box = await seal(await keyFor(slice.key),TITLE,snapshot)
      if (session !== slice.key || hot?.signal.aborted) return
      GM_setValue(TITLE,box)
      setTimeout(() => {
        if (GM_getValue(TITLE,null)?.iv === box.iv) GM_deleteValue(TITLE)
      },30000)
    } catch { /* A title is optional. Delivery must not depend on it. */ }
  }

  function headersFor(slice, stamp) {
    const fields = {'X-TD-Target':slice.id, 'X-TD-Start':String(slice.start),
      'X-TD-At':String(stamp), 'X-TD-Version':String(slice.seen ?? slice.version)}
    if (slice.mode) return {...fields, 'X-TD-Mode':slice.mode}
    // Preserve the initial title in the journal. A live tab rename updates
    // only the hotword scope, never a released or masked interval.
    if (!slice.until && (!slice.titleAnnounced || stamp-slice.titleAt>=500)) {
      slice.titleAt=stamp
      void announceTitle(slice,!!slice.titleAnnounced)
      slice.titleAnnounced=true
    }
    fields['X-TD-Tab'] = tabId
    fields['X-TD-Page'] = slice.page
    fields['X-TD-Site'] = location.hostname
    if (/^https?:$/.test(location.protocol)) fields['X-TD-Origin'] = location.origin
    if (slice.polish && useContext && slice.hints?.length)
      fields['X-TD-Hints'] = encodeList(slice.hints,1300)
    fields['X-TD-Field'] = slice.field
    if (slice.written && !slice.filtered) {
      fields['X-TD-Written'] = String(slice.written)
      fields['X-TD-Length'] = String(slice.length)
    }
    if (slice.reason && !(slice.filtered && slice.reason==='written')) fields['X-TD-Reason'] = slice.reason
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
      if (length) prioritize(s)
      // Active intervals piggyback on their next heartbeat. Closed intervals
      // can be rendered later, after their polling loop has finished.
      if (s.until) {
        const headers = headersFor(s,s.until)
        if (s.polish && useContext && s.publicTerms) headers['X-TD-Context'] = s.publicTerms
        request('/release',s.key,headers,() => {})
      }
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

  // Focus beacons contain only a random document ID and an expiry. Losing
  // the foreground ends the audio interval, not the user's pinned destination.
  const FOREGROUND = 'tab-dictation.foreground.v1'
  const foreground = () => !suspended && !document.hidden && document.hasFocus()
  function reportsFocus() {
    if (window !== window.top || !session) return
    const last = GM_getValue(FOREGROUND,null)
    if (foreground()) {
      if (last?.tab !== tabId || last.tag !== session.slice(0,12) || now()-last.at >= 1500)
        GM_setValue(FOREGROUND,{tab:tabId,tag:session.slice(0,12),at:now()})
    } else if (last?.tab === tabId) GM_deleteValue(FOREGROUND)
  }
  function inScope() {
    if (level === 4 || foreground()) return true
    if (level !== 3) return false
    const focus = GM_getValue(FOREGROUND,null)
    return focus?.tag === session.slice(0,12) && Math.abs(now()-focus.at) < 4000
  }
  function pausePin(slice,l) {
    if (slice.paused) return
    if (l.clicked) return stopLock(l,'已尝试发送，请核对聊天记录')
    clearTimeout(l.delay)
    clearTimeout(slice.timer)
    previewSpeech(slice,'')
    ++slice.round
    slice.paused = true
    slice.reason = 'cancelled'
    request('/release',slice.key,headersFor(slice,now()),()=>{})
    l.busy = false
    l.preview = 0
    l.paused = true
    writeLease(l)
    displayLock()
  }
  function resumePin(slice,l) {
    if (active !== slice || !slice.paused || !inScope()) return
    const g = slice.group, el = l.el
    if (value(el) !== g.expected || (el.isContentEditable && g.expected && el.querySelector(':not(br)')))
      return stopLock(l,'请确认草稿后重新锁定')
    const next = {group:g,id:id(),page:pageId,field:slice.field,key:session,start:now(),version:0,text:'',round:0}
    // Never send a draft that predates this activation.
    g.prefix = g.expected
    g.suffix = ''
    g.slices = [next]
    if (el.isContentEditable) {
      g.originalRange = document.createRange()
      g.originalRange.selectNodeContents(el)
      g.originalRange.collapse(false)
    }
    const renewed = g.lock = {...l, target:next.id, index:0, nonce:id(), consumed:'', mode:sendMode,
      paused:false, busy:false, reading:false, waiting:0, ready:[], checkPreview:null, sealedTitle:null, clicked:false, preview:0,
      indices:undefined,draft:!!g.expected || (!autoSend && !l.phraseOnly) || !sendMode || !l.chat}
    active = next
    if(wakeMode && ordinary){next.classified=true;intervals.set(next.id,next)}
    beginLease(renewed)
    poll(next)
  }
  function pinScope() {
    const slice = active, l = slice?.group.lock
    if (!l || !session) return
    if (l.focusOnly) {
      if (!locked(slice,l)) release(true)
      return
    }
    if (!level || !samePage() || l.key !== session || currentLock()?.nonce !== l.nonce ||
        !l.el.isConnected || l.parent !== l.el.parentElement || privateEditor(l.el))
      return stopLock(l,'已解除锁定')
    if (!inScope()) pausePin(slice,l)
    else if (slice.paused) resumePin(slice,l)
    if (active?.group.lock === l && l.paused && l.until-now()<3200) writeLease(l)
  }
  function notifyFocus() {
    if (level === 3) reportsFocus()
    pinScope()
  }
  GM_addValueChangeListener(FOREGROUND,() => { if (level === 3) pinScope() })
  on(window,'focus',notifyFocus)
  on(window,'blur',notifyFocus)
  on(document,'visibilitychange',notifyFocus)
  let focusTimer
  function refreshFocus() {
    selectionBadge()
    clearTimeout(focusTimer)
    if (session && (level === 3 || active?.group.lock)) {
      notifyFocus()
      focusTimer = setTimeout(refreshFocus,1500)
    }
  }
  hot?.dispose(() => clearTimeout(focusTimer))

  let remoteNonce, remoteTitle, leaseExpiry
  function syncLock() {
    if (window !== window.top) return
    const target = currentLock()
    if (active?.group.lock?.focusOnly && target) release(true)
    const own = active?.group.lock
    if (own && !own.focusOnly && own.nonce !== target?.nonce) return stopLock(own,'聊天框锁定已解除')
    clearTimeout(leaseExpiry)
    if (!target) {
      if (remoteNonce) {
        remoteNonce = remoteTitle = ''
        if (!active) showBadge(false)
        queueMicrotask(reconcile)
      }
      return
    }
    leaseExpiry = setTimeout(syncLock,Math.max(1,target.until-now()+1))
    if (own) return
    if (active) release(true)
    if (remoteNonce !== target.nonce) {
      remoteNonce = target.nonce
      remoteTitle = ''
    }
    showBadge(true)
    displayLock()
    if (!debug.stream) void remoteStream(GM_getValue(STREAM,null))
    if (!target.title || remoteTitle) return
    keyFor(session).then(key => openBox(key,LOCK+target.nonce,target.title)).then(title => {
      if (remoteNonce === target.nonce && currentLock()?.nonce === target.nonce) {
        remoteTitle = title
        displayLock()
      }
    }).catch(() => {})
  }
  GM_addValueChangeListener(LOCK,() => queueMicrotask(syncLock))
  hot?.dispose(() => clearTimeout(leaseExpiry))

  let lockNotice = '', lockNoticeUntil = 0

  function displayLock() {
    if (!debug) return
    const l = active?.group.lock
    const target = currentLock()
    const message = l?.focusOnly ? (l.busy ? '发送预览 · Esc 取消' : l.phraseOnly ? '口令发送 · Esc 取消' : '聚焦自动发送 · Esc 取消') :
      target ? '语音 → ' + (l?.title || remoteTitle || '已锁定的聊天框') +
      (target.paused ? ' · 已暂停' : target.draft ? ' · 仅写入' : l?.busy ? ' · 预览中' : target.phraseOnly ? ' · 口令发送' : ' · 逐句发送') + ' · Esc 取消' :
      lockNoticeUntil > now() ? lockNotice : ''
    if (debug.lock.textContent === message) return
    debug.lock.textContent = message
    debug.lock.hidden = !message
    debug.refreshCaption()
    debug.lock.style.background = l ? '#863714' : '#254541'
  }

  function lockTip(text) {
    lockNotice = text
    lockNoticeUntil = now() + 3800
    displayLock()
  }

  function receipt(l,result) {
    if (!l || !session || l.key !== session) return
    GM_setValue(RECEIPT,{target:l.target,tag:session.slice(0,12),index:l.indices?.[l.index]??l.index,mode:l.mode,result,at:now()})
  }

  function writeLease(l) {
    l.until = now() + 6000
    GM_setValue(LOCK,{nonce:l.nonce,mode:l.mode,target:l.target,tab:tabId,page:pageId,
      tag:l.key.slice(0,12),until:l.until,title:l.sealedTitle,draft:l.draft,paused:!!l.paused,level,phraseOnly:!!l.phraseOnly,since:l.since||0})
  }

  function endLock(group,cause) {
    const l = group.lock
    if (!l) return
    group.lock = null
    if (GM_getValue(STREAM,null)?.nonce === l.nonce) GM_deleteValue(STREAM)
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

  // A correction never owns the send lock. Match a unique acknowledged span
  // and keep offsets relative to ASR so later partial results preserve edits.
  function displayed(slice) {
    let text = slice.text
    for (const [at,edit] of [...(slice.edits || [])].sort(([a],[b]) => b-a)) {
      if (text.startsWith(edit.raw,at)) text = text.slice(0,at) + edit.text + text.slice(at+edit.raw.length)
    }
    return text
  }

  function rewriteDraft(slice,reply) {
    const g = slice.group, el = g.el
    const {raw,text} = reply
    if (!inputAllowed() || active !== slice || slice.until || slice.done || g.dead || g.lock || g.terminal || g.slices.length !== 1 ||
        !eligible(el) || deepFocus() !== el || !samePage() || !document.hasFocus() ||
        document.hidden || suspended || blocked || composing || rendering || validUntil < now() ||
        slice.written !== slice.version || slice.length !== slice.text.length || g.expected !== value(el) ||
        !raw || !text || raw === text || raw.length > 480 || text.length > 480 || /[\r\n]/.test(text)) return false
    const points = selection(el)
    if (!points || !g.points || points.some((v,i) => v !== g.points[i])) return false
    const at = slice.text.indexOf(raw)
    if (at < 0 || at !== slice.text.lastIndexOf(raw)) return false
    slice.edits ??= new Map()
    for (const [pos,edit] of slice.edits)
      if (pos < at+raw.length && pos+edit.raw.length > at) return false
    slice.edits.set(at,{raw,text})
    const spoken = displayed(slice)
    const insert = space(g.prefix,spoken) + spoken
    const next = g.prefix + insert + space(spoken,g.suffix) + g.suffix
    if (el.maxLength >= 0 && next.length > el.maxLength) {
      slice.edits.delete(at)
      return false
    }
    const version=slice.version
    replaceDraft(g,next,text,g.prefix.length + insert.length,undefined,false,()=>
      active===slice && !g.lock && !slice.until && !slice.done && slice.version===version &&
      slice.key===session && slice.page===pageId && !currentLock() && foreground() && deepFocus()===el &&
      sendMode==='cloud' && GM_getValue(STATE,null)?.sendMode==='cloud')
    return !g.dead && value(el) === next
  }

  if (!local) GM_addValueChangeListener(REWRITE,async (_name,_old,packet) => {
    const slice = active
    if (!packet || !session || !slice?.id || slice.group.lock?.focusOnly || !crypto.subtle) return
    try {
      const reply = await openBox(await keyFor(slice.key),REWRITE,packet)
      if (hot?.signal.aborted || slice.key !== session || reply.target !== slice.id ||
          reply.tab !== tabId || reply.page !== pageId || reply.mode !== 'cloud' ||
          !Number.isSafeInteger(reply.at) || Math.abs(now()-reply.at) > 10000) return
      const state = GM_getValue(STATE,null)
      const applied = state?.key === session && state.sendMode === 'cloud' &&
        sendMode === 'cloud' && rewriteDraft(slice,reply)
      receipt({...reply,key:session},applied ? 'rewritten' : 'skipped')
    } catch { /* stale or unrelated ciphertext */ }
  })

  function locked(slice,l) {
    if (!l || active !== slice || slice.group.lock !== l || slice.group.dead || slice.until ||
        slice.id !== l.target || slice.page !== pageId || l.key !== session || l.mode !== sendMode ||
        !samePage() || !eligible(l.el) ||
        l.el.parentElement !== l.parent || l.el.form !== l.form || hot?.signal.aborted) return false
    const state = GM_getValue(STATE,null)
    if (!inputAllowed(state) || state.sendMode !== l.mode || !(Math.abs(now()-state.at) < 15000)) return false
    if (l.focusOnly) return state.focusSend === true && state.focusSince === l.since && (!state.wake || state.ordinary) &&
      !currentLock() && foreground() && !composing && !rendering && deepFocus() === l.el &&
      l.el.getAttribute('aria-label') === slice.group.label
    if (l.phraseOnly && !l.draft) return currentLock()?.nonce===l.nonce && state.phraseOnly===true &&
      state.focusSend===true && state.focusSince===l.since && l.phrase===state.sendPhrase && state.level===level
    return currentLock()?.nonce === l.nonce && (l.draft || (state.autoSend === true && autoSend && state.level === level))
  }

  function toggleLock(event) {
    if (!event.isTrusted || event.repeat || event.isComposing || composing) return
    if (event.key === 'Escape' && active?.group.lock?.focusOnly) {
      event.preventDefault()
      event.stopImmediatePropagation()
      cancelledFocus = active.group.el
      return stopLock(active.group.lock,'已取消本次聚焦的自动发送')
    }
    if (event.key === 'Escape' && currentLock()) {
      event.preventDefault()
      event.stopImmediatePropagation()
      GM_deleteValue(LOCK)
      syncLock()
      return
    }
    if (event.key === 'Enter' && active?.group.lock?.focusOnly && !(event.shiftKey && (event.ctrlKey || event.metaKey)))
      return stopLock(active.group.lock)
    if ((wakeMode && !ordinary) || local || window !== window.top || !inputAllowed() || !level) return
    if (event.type === 'dblclick' && (!active || active.mode) && editing && deepFocus() === editing &&
        event.composedPath().includes(editing) && value(editing) === '') {
      editing = null
      clearTimeout(editTimer)
      reconcile()
    }
    if (!active || active.mode) return
    const chord = event.key === 'Enter' && event.shiftKey && !event.altKey &&
      !!event.metaKey !== !!event.ctrlKey
    if (active.group.terminal) return
    const previous = active.group.lock?.focusOnly ? null : active.group.lock
    const el = deepFocus()
    const double = event.type === 'dblclick' && event.button === 0 && event.composedPath().includes(el) &&
      !previous && value(el) === '' && !el.querySelector('img,video,audio,iframe,object,[contenteditable="false"]')
    if (!chord && !double) return
    if (el !== active.group.el || !eligible(el)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (previous) return stopLock(previous,'已取消自动发送')
    if (!crypto.subtle || (!sendMode && !double))
      return lockTip('先在常驻页开启 DeepSeek 或允许本机整理')
    if (value(el) !== '' || (!double && el.tagName === 'INPUT' && el.type !== 'text') ||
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
    const state=GM_getValue(STATE,null)
    l.phrase=state?.sendPhrase
    l.phraseOnly=!!state?.phraseOnly
    l.since=state?.focusSince
    l.chat = !double || !!slackEditor(el) || !!slice.group.focusControl || !!sendControl(el,false,true)
    l.draft = (!autoSend && !l.phraseOnly) || !sendMode || !l.chat
    l.title = (document.title.trim() || location.hostname).slice(0,100)
    beginLease(l)
  }

  function beginLease(l) {
    const el = l.el
    writeLease(l)
    displayLock()
    refreshFocus()
    keyFor(l.key).then(key => seal(key,LOCK+l.nonce,l.title)).then(packet => {
      if (active?.group.lock !== l || !pinned(el)) return
      l.sealedTitle = packet
      writeLease(l)
    }).catch(() => {})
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
      const fresh = {expected:'',points:[0,0]}
      if (l.el.isContentEditable) {
        fresh.originalRange = document.createRange()
        fresh.originalRange.selectNodeContents(l.el)
      }
      g.expected = ''
      g.originalRange = fresh.originalRange
      g.points = fresh.points
      l.consumed = slice.text.slice(0,end)
      // A click alone is inconclusive. Sound once only after this same
      // editor has cleared, before advancing the per-sentence index.
      l.confirmReading?.()
      l.confirmReading = null
      receipt(l,'sent')
      l.index+=l.batch
      l.ready.splice(0,l.batch)
      if(l.marker){l.marker=false;l.ready.shift();l.index++}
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

  function delayMs(ms) {
    return Number.isInteger(ms) && ms >= 500 && ms <= 5000 ? ms : 1500
  }

  // A polished sentence is not enough while this target is still speaking,
  // refining, or waiting on the rest of its confirmed transcript.
  function withoutPhrase(text,l) {
    const phrase=l?.phrase
    if(l?.draft || typeof phrase!=='string' || !/^[\p{L}\p{N} ]{4,32}$/u.test(phrase) ||
        [...phrase.replaceAll(' ','')].length<4)return text
    const pattern=[...phrase.replaceAll(' ','')].join('\\s*').replace(/[发發]/g,'[发發]')
    const boundary=/^[a-z0-9]/i.test(phrase)?'(?<![a-z0-9])':''
    const match=new RegExp(boundary+pattern+'[\\s，。！？、,.!?]*$','iu').exec(text)
    return match ? text.slice(0,match.index).replace(/[\s，、,]+$/u,'') : text
  }
  function sendQuiet(slice) {
    const info = slice.info
    const source=slice.classifiedText??slice.text
    const length=slice.masked?slice.voiceLength:source.length
    if(slice.classifying || (slice.masked && (!source || !Number.isSafeInteger(length) ||
        slice.transcript?.length!==length || !slice.transcript.endsWith(source))))return false
    return !!info && !info.speech && !info.refining && !info.done && !info.closed &&
      info.version === slice.version && (slice.masked || slice.transcript === source) &&
      (info.finalLength === length ||
        (info.finalLength == null && info.speech === false && info.refining === false))
  }

  function preview(slice,l,reply) {
    const g = slice.group
    const skip = unsentOffset(slice.text,l.consumed)
    if(skip>=0 && !quietVoice(withoutPhrase(slice.text.slice(skip),l)))return stopLock(l,'已过滤重复短句，不发送')
    const explicit=withoutPhrase(reply.raw,l)!==reply.raw
    const marker=!reply.batch && l.ready?.[1]
    const separate=!!marker && withoutPhrase(marker.raw,l)===''
    if(explicit){
      const text=withoutPhrase(reply.text,l)
      if(!text || text===reply.text)return stopLock(l,'发送口令未能安全移除，请检查草稿')
      reply={...reply,text}
    }
    const cleaned=quietVoice(reply.text)
    if (!cleaned || !quietVoice(withoutPhrase(reply.raw,l))) return stopLock(l,'已过滤重复短句，不发送')
    if(cleaned!==reply.text)reply={...reply,text:cleaned}
    const matches = () => !slice.paused && inScope() && locked(slice,l) && g.expected === value(l.el) &&
      skip >= 0 && slice.text.startsWith(reply.raw,skip) && slice.text.startsWith(l.consumed)
    if (!matches() || (!l.el.isContentEditable && l.el.maxLength >= 0 && reply.text.length > l.el.maxLength))
      return stopLock(l,'润稿未通过检查，保留草稿')
    const button = sendControl(l.el)
    if (l.focusOnly && !l.button && l.phraseOnly && explicit) l.button=button
    if (!button || (l.focusOnly && l.button !== button) || typeof button.click !== 'function') return stopLock(l,'找不到唯一安全的发送按钮，请手动发送')
    l.busy = true
    displayLock()
    if (reply.text !== g.expected) replaceDraft(g,reply.text,reply.text,reply.text.length,undefined,false,
      l.mode==='cloud' ? ()=>!slice.paused && inScope() && locked(slice,l) : undefined)
    if (!matches() || g.expected !== reply.text) return stopLock(l,'内容已变化，已取消自动发送')
    receipt(l,'preview')
    const began = now(), delay = sendDelay, wait = explicit || separate ? 0 : delay, version = slice.version
    // A timer can only cancel. A click requires a new confirmation sampled
    // after the entire quiet period, not a stale poll returning late.
    l.delay = setTimeout(() => {
      if (active?.group.lock === l) stopLock(l,null,'interrupted')
    },wait + 1200)
    l.checkPreview = () => {
      if (!matches() || g.expected !== reply.text || sendControl(l.el) !== button)
        return stopLock(l,'发送条件已变化，已取消自动发送')
      if (version !== slice.version || delay !== sendDelay || !sendQuiet(slice) ||
          (l.indices ? l.indices.length>l.index+l.ready.length : GM_getValue(envelope(l.nonce,l.index+l.ready.length),null))) {
        clearTimeout(l.delay)
        l.checkPreview = null
        l.busy = false
        displayLock()
        render(g)
        return
      }
      if (slice.confirmedAt < began + wait) return
      const age = now() - slice.confirmedAt
      if (!(age >= 0 && age < 1200) || now() - began > wait + 1200 || Math.abs(now() - reply.at) > 30000)
        return stopLock(l,null,'interrupted')
      clearTimeout(l.delay)
      l.checkPreview = null
      // The click is a one-way boundary. Never retry it, including when the
      // site leaves the message in place or replaces the underlying editor.
      l.clicked = true
      l.clickedAt = now()
      l.confirmReading = typeof syncReading==='function' && syncReading.beforeSend?.(reply.text) || null
      ownedDrafts.delete(l.el)
      try { button.click() }
      catch { return stopLock(l,'无法确认已发送，请手动核对') }
      receipt(l,'clicked')
      let end=skip+reply.raw.length
      if(separate){
        if(slice.text[end]===' ')end++
        end+=marker.raw.length
        l.marker=true
      }
      l.batch=reply.batch || 1
      completeSend(slice,l,end)
    }
  }

  async function drain(slice) {
    const l = slice.group.lock
    if (!l || l.reading) return
    try {
      if (!locked(slice,l)) return stopLock(l,'已解除锁定')
      if (!l.focusOnly && l.until - now() < 3200) writeLease(l)
      if (l.draft || l.clicked) return
      if (l.busy) return l.checkPreview?.()
      if (!slice.text || l.consumed === slice.text || !sendQuiet(slice)) return
      if (l.mode==='cloud' && (slice.holdPolish || GM_getValue(STATE,null)?.holdPolish===true) &&
          (slice.refinedThrough||0)<slice.text.length){
        l.waiting ||= now()
        if(now()-l.waiting>35000)stopLock(l,'等待润稿超时，已取消发送')
        return
      }
      if (slice.written !== slice.version || slice.length !== slice.text.length)
        return stopLock(l,'输入框未能接收整句，保留草稿')
      if (!l.waiting) l.waiting = now()
      if (now() - l.waiting > 35000) return stopLock(l,'等待润稿超时，保留草稿')

      // Collect each encrypted result once, in order. All siblings must be
      // ready before starting a preview. The same queue survives a restart
      // of the quiet period and is consumed only after a confirmed send.
      l.ready ??= []
      let cursor = l.consumed.length
      if (!slice.text.startsWith(l.consumed)) return stopLock(l,'识别结果已变化，已停止自动发送')
      for (const item of l.ready) {
        if (cursor && slice.text[cursor] === ' ') cursor++
        if (!slice.text.startsWith(item.raw,cursor) || (!l.phraseOnly && Math.abs(now()-item.at) > 30000))
          return stopLock(l,'润稿已过期或内容已变化，保留草稿')
        cursor += item.raw.length
      }
      const offset = l.index + l.ready.length
      const index = l.indices ? l.indices[offset] : offset
      const name = envelope(l.nonce,index)
      const packet = index==null ? null : GM_getValue(name,null)
      if (cursor === slice.text.length) {
        if (packet || !l.ready.length) return
        if (!l.phraseOnly) return preview(slice,l,l.ready[0])
        // A phrase authorizes the complete verified draft, never a timed prefix.
        l.waiting=0
        const last=l.ready.at(-1)
        const raw=slice.text.slice(unsentOffset(slice.text,l.consumed))
        if (!l.phrase || withoutPhrase(last.raw,l)===last.raw || !withoutPhrase(raw,l)) return
        if (withoutPhrase(raw,l)===raw) return
        const text=l.ready.map(item=>item.text).join(' ')
        preview(slice,l,{...last,raw,text,batch:l.ready.length})
        return
      }
      if (!packet) return
      l.reading = true
      const reply = await openBox(await keyFor(l.key),name,packet)
      if (slice.paused || !locked(slice,l)) return stopLock(l,'已解除锁定')
      GM_deleteValue(name)
      if (!reply || reply.index !== index || reply.mode !== l.mode || reply.tab !== tabId ||
          reply.page !== pageId || reply.target !== l.target || !Number.isSafeInteger(reply.at) ||
          Math.abs(now() - reply.at) > 30000 || typeof reply.raw !== 'string' || !reply.raw ||
          typeof reply.text !== 'string' || !reply.text.trim() || reply.raw.length > 480 ||
          reply.text.length > 480 || /[\r\n]/.test(reply.text))
        return stopLock(l,'润稿无效，保留草稿')
      l.ready.push(reply)
    } catch { stopLock(l,'润稿校验中断，保留草稿') }
    finally { l.reading = false }
  }

  const ownedDrafts = hot?.data.ownedDrafts || new WeakMap()
  hot?.dispose(data=>{ if (!hot.production) data.ownedDrafts=ownedDrafts })
  var filterVoice
  function quietVoice(text) {
    if (!text || filterVoice===false) return text
    // GENERATED SHORT FILTER
    const filler=/^(?:yeah|yea|yep|uh|um|umm|hmm|mm|oh|ah|the|okay|ok|and|嗯+|唔+|呃+|啊+|哦+|えー|あの)$/u
    const affirmative=/^(?:yes|yeah|yep|yea)$/u
    const fragment=/^(?:maybe|no|[a-z]|[mh]+|我|你|他|她|它)$/u
    const protectedWord=/^(?:no|yes|stop|help|send|over|cancel|otoji|好|是|不|对|對|停|发送|發送|完毕|完畢)$/u
    function quietNotes(items){
      const window=[]
      let count=0,previous
      function omit(p){
        if(!p.omit){p.omit=true;count++}
      }
      const rows=items.map(item=>{
        if(previous && (previous.session!==item.session || item.start-previous.start>15000))window.length=0
        previous=item
        return item.text.split(/(?<=[。！？.!?\n])(?=[^。！？.!?\n])/u).map(text=>{
          const part={text}
          const key=text.trim().replace(/[。！？.!?]+$/u,'').trim().normalize('NFKC').toLowerCase()
          if(!key)return part
          if(key==='the' && /[。！？.!?]\s*$/u.test(text))omit(part)
          // Humming often arrives as one ASR token. Preserve short acknowledgements
          // and never strip these syllables out of ordinary words or quoted speech.
          const hum=/^\s*(?:[嗯唔][\s,，、…~～—-]*){3,}/u.exec(text)?.[0]
          if(hum && /[\s,，、…~～—-]$/u.test(hum) && /[\p{L}\p{N}]/u.test(text.slice(hum.length))){
            count++
            part.text=text.slice(hum.length)
            part.trimmed=true
            return part
          }
          if(hum && /^[\s。！？.!?]*$/u.test(text.slice(hum.length))){
            omit(part)
            return part
          }
          if(/^(?:yeah|uh|um|okay|the|嗯)(?:[\s,，]+(?:yeah|uh|um|okay|the|嗯)){3,}$/u.test(key)){
            omit(part)
            return part
          }
          part.key=key
          part.filler=filler.test(key)
          // A repeated affirmative interleaved with fillers is a common
          // hallucination. Only extend a confirmed run over adjacent fragments.
          part.short=part.filler || affirmative.test(key) || fragment.test(key)
          if(part.short){
            const run=[part]
            for(let i=window.length-1;i>=0 && run.length<6 && window[i].short;i--)run.unshift(window[i])
            if(run.filter(w=>affirmative.test(w.key)).length>=4 && run.some(w=>w.filler && !affirmative.test(w.key))){
              for(const w of run)omit(w)
              part.tail=8
            }else if(window.at(-1)?.tail){
              omit(part)
              part.tail=window.at(-1).tail-1
            }
          }
          window.push(part)
          if(window.length>10)window.shift()
          // Three fillers in a tight burst, or an alternating loop among
          // otherwise sparse speech. Do not blacklist an isolated answer.
          if(part.filler){
            let hits=0,repeats=0
            for(let i=window.length-1;i>=0;i--){
              const w=window[i]
              if(w.filler)hits++
              if(w.key===key)repeats++
              const span=window.length-i
              if((repeats>=3 && hits*2>span) || (hits>=4 && repeats>=2 && hits*3>=2*span)){
                for(let j=i;j<window.length;j++)if(window[j].filler)omit(window[j])
              }
            }
          }
          // Unknown short loops retain the first occurrence. Protect names,
          // numbers, confirmations and whole sentences from fuzzy deletion.
          if(!part.filler && !protectedWord.test(key) && /^(?:[a-z]{1,6}|[\p{Script=Han}]{1,2})$/u.test(key)){
            const same=window.filter(w=>w.key===key)
            if(same.length>=4 && window.indexOf(same.at(-4))>=window.length-7)
              for(const w of same.slice(-3))omit(w)
          }
          return part
        })
      })
      const texts=rows.map((parts,i)=>{
        if(!parts.some(p=>p.omit || p.trimmed))return items[i].text
        const kept=parts.filter(p=>!p.omit).map(p=>p.text).join('')
        return parts[0].omit ? kept.trimStart() : kept
      })
      return {texts,count}
    }
    // END SHORT FILTER
    const result=quietNotes([{text}])
    return result.count ? result.texts[0].trim() : text
  }
  function rememberOwned(el,before,next) {
    const old=ownedDrafts.get(el)
    if (!next || (before && (old?.key!==session || old.page!==pageId || old.text!==before))) {
      ownedDrafts.delete(el)
      return
    }
    ownedDrafts.set(el,{key:session,page:pageId,text:next,parent:el.parentElement,form:el.form})
  }
  // Match the original authenticated focus interval and exact raw prefix.
  // The ASR ledger always retains raw offsets even if output lengths differ.
  async function refineDraft(slice){
    if(slice.refiningDraft || active!==slice || slice.until || !slice.text ||
       sendMode!=='cloud' || slice.group.terminal || slice.group.dead || slice.group.lock?.busy)return
    const offset=slice.refinements?.length||0
    const index=slice.ordinaryIndices ? slice.ordinaryIndices[offset] : offset
    if(index==null)return
    const name=envelope('edit-'+slice.id,index),packet=GM_getValue(name,null)
    if(!packet)return
    slice.refiningDraft=true
    try{
      const reply=await openBox(await keyFor(slice.key),name,packet)
      const g=slice.group
      if(active!==slice || slice.until || hot?.signal.aborted || slice.key!==session || !inputAllowed() ||
         g.dead || g.lock?.busy || composing || rendering || !samePage() || sendMode!=='cloud' ||
         reply.mode!=='cloud' || reply.target!==slice.id || reply.tab!==tabId || reply.page!==pageId ||
         reply.index!==index || !Number.isSafeInteger(reply.at) || Math.abs(now()-reply.at)>30000 ||
         typeof reply.raw!=='string'||!reply.raw||typeof reply.text!=='string'||!reply.text ||
         reply.text.length>1024 || /[\r\n]/.test(reply.text))return
      let pos=slice.refinedThrough||0
      if(pos && slice.text[pos]===' ')pos++
      if(!slice.text.startsWith(reply.raw,pos))return
      if(g.expected!==value(g.el))return invalidate(g)
      ;(slice.refinements??=[]).push({pos,raw:reply.raw,text:reply.text})
      slice.refinedThrough=pos+reply.raw.length
      GM_deleteValue(name)
      render(g,true)
    }catch{ /* A missing or invalid result never licenses a write. */ }
    finally{slice.refiningDraft=false}
  }
  function render(group,revision=false) {
    const el = group.el
    const late = active?.group !== group
    if ((wakeMode && !ordinary) || group.dead || !samePage() || !inputAllowed()) return
    if (late ? !lateOwner(group) : (el !== deepFocus() && !pinned(el)) || !eligible(el)) return
    if (group.terminal) return terminalPaste(group)
    if (group.lock?.busy) return
    if (group.expected !== value(el)) return invalidate(group)
    const transcript = combine(group.slices.map(s => s.text))
    const skip = group.lock ? unsentOffset(transcript,group.lock.consumed) : 0
    if (skip < 0) return stopLock(group.lock,'识别结果已变化，已停止自动发送')
    let spoken = transcript.slice(skip)
    const original=spoken
    const slice=group.slices.at(-1)
    const refined=sendMode==='cloud' && group.slices.length===1 && slice===active && !late
    if(refined && GM_getValue(STATE,null)?.holdPolish===true)slice.holdPolish=true
    if(slice.holdPolish && (!refined || (slice.refinedThrough||0)<transcript.length))return
    if(refined && slice.refinements?.length){
      for(let i=slice.refinements.length-1;i>=0;i--){
        const {raw,text,pos}=slice.refinements[i]
        if(pos<skip)continue
        if(!transcript.startsWith(raw,pos))return invalidate(group)
        spoken=spoken.slice(0,pos-skip)+text+spoken.slice(pos-skip+raw.length)
      }
    }
    if(group.lock?.phrase)spoken=withoutPhrase(spoken,group.lock)
    const corrected = !group.lock && group.slices.some(s => s.edits?.size)
    if (corrected) spoken = combine(group.slices.map(displayed))
    if (!spoken) return
    const cleaned=quietVoice(spoken)
    // Never change a manual edit. Only replace the owned insertion between
    // the original prefix and suffix, retaining the raw ASR receipt offsets.
    if (!cleaned && !group.voiceWritten) return acknowledge(group,transcript.length)
    spoken=cleaned
    const adapted = spoken && !group.lock && transformDraft(el,spoken)
    if (adapted && adapted !== spoken) {
      if (value(el) !== group.expected || !eligible(el,late,late) || group.dead || !samePage()) return
      spoken = adapted
    }
    let insert = space(group.prefix, spoken) + spoken
    let tail = space(spoken, group.suffix)
    if (!el.isContentEditable && el.maxLength >= 0) {
      const budget = Math.max(0, el.maxLength - group.prefix.length - group.suffix.length)
      if (insert.length + tail.length > budget) {
        if (adapted) return
        if (corrected) {
          for (const s of group.slices) s.edits?.clear()
          return render(group)
        }
        insert = insert.slice(0, budget).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
        tail = ''
        if (!insert) return acknowledge(group, 0)
      }
    }
    const next = group.prefix + insert + tail + group.suffix
    const accepted = corrected || adapted || (original!==spoken && insert.endsWith(spoken)) ? transcript.length : skip + insert.length - space(group.prefix, spoken).length
    if (group.expected === next) return acknowledge(group, accepted)
    const cursor = group.prefix.length + insert.length
    const data = insert + tail
    const guard=revision && group.voiceWritten ? ()=>slice===active && samePage() && !slice.until &&
      sendMode==='cloud' && (!group.lock || locked(slice,group.lock)) : undefined
    replaceDraft(group,next,data,cursor,accepted,late,guard)
    if (!group.dead && group.expected===next) group.voiceWritten=!!spoken
  }

  function transformDraft(el,text) {
    if (!transform || transform.key !== session || transform.page !== pageId || !samePage()) return
    const detail = {text}
    try {
      document.dispatchEvent(new CustomEvent(transform.nonce+'-input',{detail}))
      const result = detail.text
      if (typeof result === 'string' && result.trim() && result !== text &&
          result.length <= 8192 && !/[\x00-\x08\x0b-\x1f\x7f]/.test(result) &&
          !(el.tagName === 'INPUT' && result.includes('\n'))) return result
    } catch { /* unsupported cross-world detail */ }
  }

  // Only the original, unchanged control may receive a late draft. This path
  // never grants a send lock, touches a terminal or restores document focus.
  function lateOwner(group) {
    const el = group.el
    return focusTime && !group.dead && !group.lock && !group.terminal && fields.get(el) === group &&
      group.slices.every(s=>s.until && s.focusTime && s.key === session && s.page === pageId) &&
      samePage() && group.owner === el.parentElement && group.form === el.form &&
      group.label === el.getAttribute?.('aria-label') && eligible(el,true,true)
  }

  // A selected Backspace edits the smallest changed range. Neither end may
  // split an extended grapheme, even for emoji sequences or combining marks.
  function polishSpan(before,after) {
    if (typeof Intl.Segmenter!=='function') return null
    const split=new Intl.Segmenter(undefined,{granularity:'grapheme'})
    const left=split.segment(before),right=split.segment(after)
    let from=0,to=before.length,end=after.length
    while(from<to && from<end && before[from]===after[from])from++
    from=Math.min(left.containing(from)?.index??from,right.containing(from)?.index??from)
    while(to>from && end>from && before[to-1]===after[end-1]){to--;end--}
    while(to<before.length && (left.containing(to).index!==to || right.containing(end).index!==end)){
      to++;end++
    }
    return {from,to,text:after.slice(from,end)}
  }

  function editPolish(group,next,cursor,late,guard) {
    const {el,expected:before}=group
    const focused=deepFocus()===el && document.hasFocus()
    const rich=el.isContentEditable
    if (rich ? !focused : el.selectionStart==null) return false
    const valid=expected=>!group.dead && !composing && !hot?.signal.aborted && samePage() &&
      inputAllowed() && validUntil>=now() && guard() && group.owner===el.parentElement &&
      group.form===el.form && group.label===el.getAttribute('aria-label') &&
      (late ? lateOwner(group) : eligible(el) && (focused ? deepFocus()===el && document.hasFocus() : pinned(el))) &&
      value(el)===expected
    const at=(a,b=a)=>{
      const pts=selection(el)
      return pts?.[0]===a && pts[1]===b
    }
    if (!valid(before) || (focused && group.points && !at(...group.points)))return false
    const span=polishSpan(before,next)
    if(!span || span.from<group.prefix.length || span.to>before.length-group.suffix.length)return false
    const {from,to,text}=span
    let richNode
    const select=(a,b=a)=>{
      if(!rich)el.setSelectionRange(a,b)
      else {
        // Only a plain text node in a single paragraph is safe to reselect.
        const block=el.childNodes.length===1 && el.firstChild.nodeName==='P'?el.firstChild:el
        const node=block.firstChild
        if(block.childNodes.length>1 || (node && node.nodeType!==3 && node.nodeName!=='BR') ||
            block.isContentEditable===false)return false
        const sel=el.getRootNode().getSelection?.() || window.getSelection()
        const target=node?.nodeType===3?node:block
        richNode=target
        sel.setBaseAndExtent(target,a,target,b)
      }
      return at(a,b)
    }
    let expected=before
    function inside(fn){
      rendering=true
      try{return fn()}finally{rendering=false}
    }
    function step(remove){
      const end=remove?to:from, insert=remove?'':text, caret=from+insert.length
      const result=expected.slice(0,from)+insert+expected.slice(end)
      const props={inputType:remove?'deleteContentBackward':'insertText',data:remove?null:text,bubbles:true,composed:true}
      if(!select(from,end) || !valid(expected))return false
      const allowed=inside(()=>el.dispatchEvent(new InputEvent('beforeinput',{...props,cancelable:true})))
      if(!valid(expected) || !at(from,end))return false
      if(!allowed){
        // A site may veto the insertion after accepting Backspace. Restore
        // only our own deletion, never undo another edit or a focus change.
        if(!remove && from!==to){
          inside(()=>{
            if(!rich)el.setRangeText(before.slice(from,to),from,from,'end')
            else if(el.contains(richNode) && richNode.nodeType===3 && richNode.data===expected)
              richNode.insertData(from,before.slice(from,to))
            else if(!expected && el.contains(richNode) && !richNode.textContent)
              richNode.textContent=before
            if(value(el)===before)el.dispatchEvent(new InputEvent('input',{...props,inputType:'historyUndo',data:null}))
          })
        }
        if(group.points && valid(before))select(...group.points)
        return false
      }
      // Native editing preserves the browser undo stack and emits input.
      // Never run a document command against another, focused editor.
      // Chromium turns adjacent spaces into NBSP when a rich edit briefly
      // joins words. Keep the original whitespace byte-for-byte in that case.
      const direct=rich && /\s/.test((before[from-1]||'')+(before[to]||'')+text)
      const native=focused && !direct && inside(()=>document.execCommand?.(remove?'delete':'insertText',false,insert))
      if(!native){
        if(!valid(expected) || !at(from,end))return false
        if(rich && (richNode?.nodeType!==3 || !el.contains(richNode) || richNode.data!==expected))return false
        inside(()=>{
          if(rich){
            richNode.replaceData(from,end-from,insert)
            select(caret)
          }else el.setRangeText(insert,from,end,'end')
          el.dispatchEvent(new InputEvent('input',props))
        })
      }
      expected=result
      return valid(expected) && at(caret)
    }
    if(from!==to && !step(true))return false
    if(text && !step(false))return false
    if(!select(cursor) || !valid(next))return false
    if(rich)group.originalRange=null
    return true
  }

  function replaceDraft(group,next,data,cursor,accepted,late=false,guard) {
    if (!inputAllowed() || group.dead) return
    const el = group.el
    if(guard){
      try{
        if(!editPolish(group,next,cursor,late,guard))return invalidate(group)
        rememberOwned(el,group.expected,next)
        group.expected=next
        group.points=selection(el)
        if(accepted!==undefined)acknowledge(group,accepted)
        recordDelivery(group.slices[0]?.id || id(),data)
      }catch{invalidate(group)}
      return
    }
    const props = {inputType:'insertReplacementText', data, bubbles:true, composed:true}
    rendering = true
    try {
      if (!el.dispatchEvent(new InputEvent('beforeinput', {...props, cancelable:true}))) return invalidate(group)
      if (group.dead || !inputAllowed() || value(el) !== group.expected || (late ? !lateOwner(group) :
          (el !== deepFocus() && !pinned(el)) || !eligible(el))) return invalidate(group)
      if (el.isContentEditable) {
        if (!richInsert(group, data, cursor - group.prefix.length)) return invalidate(group)
      } else {
        const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(el, next)
        if (el.selectionStart != null) el.setSelectionRange(cursor, cursor)
      }
      rememberOwned(el,group.expected,next)
      group.expected = next
      group.points = selection(el)
      el.dispatchEvent(new InputEvent('input', props))
      if (value(el) !== next) invalidate(group)
      else {
        if (accepted !== undefined) acknowledge(group, accepted)
        recordDelivery(group.slices[0]?.id || id(),data)
      }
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
    // A processed draft belongs to this focus interval. Replaying its raw
    // transcript on blur or refocus could expose held text or undo corrections.
    if (slice.group.terminal || slice.holdPolish || slice.refinements?.length) discard = true
    if (slice.group.lock) {
      if (cause === 'interrupted' && !slice.group.lock.clicked)
        lockTip('焦点确认中断，已取消自动发送。请检查草稿后重新锁定')
      endLock(slice.group,cause)
      discard = true
    }
    active = null
    showBadge(false,false,slice.group.el)
    clearTimeout(slice.timer)
    slice.until = now()
    if(slice.classified)setTimeout(()=>intervals.delete(slice.id),30000)
    if (discard) {
      slice.reason ||= 'cancelled'
      slice.group.dead = true
      fields.delete(slice.group.el)
    }
    if (slice.key === session && !slice.paused) poll(slice)
  }

  // A final pass may confirm exactly the same text without advancing the
  // recognizer revision. Keep the poll cursor separate from the editor receipt.
  function punctuationEnd(previous,text,confirmed) {
    if (!previous || !text || previous === text) return confirmed
    let shared = confirmed
    if (previous.slice(0,confirmed) !== text.slice(0,confirmed)) return confirmed
    while (shared < previous.length && previous[shared] === text[shared]) shared++
    for (let i=shared-1;i>=confirmed;i--) {
      if (!/[，。！？,!?．.]/u.test(text[i])) continue
      // An offline recognizer often puts a temporary period at the current
      // edge. Require some following speech and avoid numbers, URLs and initials.
      if (!text.slice(i+1).trim() || !previous.slice(i+1).trim()) continue
      if (/[.,，．]/.test(text[i]) && /\d/.test(text[i-1]) && /\d/.test(text[i+1])) continue
      if (text[i] === '.' && (/[a-z0-9.]/i.test(text[i+1]) ||
          /(?:^|\s)(?:[a-z]|mr|ms|dr|mrs|prof|e\.g|i\.e)$/i.test(text.slice(0,i)))) continue
      return i+1
    }
    return confirmed
  }

  function transcriptUpdate(slice,response) {
    const seen = slice.seen ?? slice.version
    if (response.version < seen) return
    slice.hotPending=!!(response.speech || response.refining)
    const previous = slice.transcript
    if (response.version > seen && typeof response.text === 'string') {
      slice.seen = response.version
      slice.transcript = response.text
      slice.hotwordSpans = Array.isArray(response.hotwordSpans) ? response.hotwordSpans : []
    }
    if (!slice.transcript || response.version !== slice.seen) return
    const text = slice.transcript
    const end = Number.isSafeInteger(response.finalLength) ? response.finalLength :
      response.done || (response.speech === false && response.refining === false) ? text.length : 0
    if (end < 0 || end > text.length) return
    slice.hotPending ||= end < text.length && !response.done && !response.closed
    const g = slice.group
    // Speculative punctuation may update only an ordinary owned draft.
    const boundary = !slice.until && !wakeMode && !g.lock && !g.terminal && response.version > seen
      ? punctuationEnd(previous,text,end) : end
    if (wakeMode) {
      // Polling supplies captions only. The owner classifies finalized sentences.
      previewSpeech(slice,GM_getValue(STATE,null)?.voiceRouting?'':text.slice(end).trimStart())
      return
    }
    const prefix = text.slice(0,boundary)
    previewSpeech(slice,text.slice(Math.max(boundary,slice.text.length)).trimStart())
    if (!prefix || (prefix === slice.text && slice.version === slice.seen)) return
    if (!prefix.startsWith(slice.text) && !response.done && !(slice.provisional && end >= slice.confirmed)) return
    if (slice.provisional && boundary === end && end === slice.confirmed && !response.done) return
    slice.provisional = boundary > end
    slice.confirmed = end
    slice.text = prefix
    slice.version = slice.seen
    if (slice.group.terminal) slice.finalVersion = slice.version
    render(slice.group)
  }

  function poll(slice) {
    const g = slice.group
    if (g.lock) {
      pinScope()
      if (slice !== active || slice.paused) return
    }
    if (!slice.until) {
      const focused = deepFocus()
      if (active !== slice || !samePage() || (focused !== g.el && !g.lock) || (slice.mode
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
    const context = slice.polish && useContext ? slice.publicTerms : null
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
      if (g.lock && !inScope()) return pinScope()
      transcriptUpdate(slice,response)
      if (g.dead) return
      slice.retries = 0
      if (unsent) slice.sentTerms = unsent
      if (context) slice.sentPublic = context
      if (!!response.polish !== !!slice.polish) {
        slice.polish = !!response.polish
        slice.visible = slice.hints = undefined
        slice.publicTerms = slice.sentPublic = undefined
        slice.wordsAt = 0
      }
      slice.rtt = now() - sent
      slice.info = response
      void refineDraft(slice)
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
      closePanel?.()
      release(true)
      fields = new WeakMap()
      previousUrl = location.href
      idleSince=0
      pendingSpeech=null
      pageId = id()
    }
    if (active?.group.lock) {
      pinScope()
      if (!active?.group.lock || active.paused) return
      const l = active.group.lock
      if (locked(active,l) && (value(l.el) === active.group.expected || (l.clicked && !value(l.el)))) return
      return stopLock(l,'聊天框已变化，已解除锁定')
    }
    if (currentLock()) {
      if (active) release(true)
      syncLock()
      return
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
    // Keep the ordinary no-target journal path while log-only is active.
    // Check eligibility first so password/paused intervals still mask audio.
    // A focused field may become private without firing another focus event.
    if (!inputAllowed()) {
      release(true)
      clearTimeout(restart)
      restart = setTimeout(reconcile, 140)
      return
    }
    if (!active?.mode && active?.group.el === el &&
        (active.group.expected === value(el) || (active.group.lock?.clicked && value(el) === ''))) return
    release()
    let group = fields.get(el)
    const holdPolish=sendMode==='cloud' && GM_getValue(STATE,null)?.holdPolish===true
    if (group && (holdPolish || group.dead || group.expected !== value(el))) {
      invalidate(group)
      group = null
    }
    // Reconcile any pending revisions before taking a new caret snapshot.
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
    const slice = active = {group, id:id(), page:pageId, field, key:session, holdPolish,
      start:pendingSpeech?.el===el && pendingSpeech.key===session && at-pendingSpeech.at<100
        ? pendingSpeech.start : at, focusTime, version:0, text:'', round:0}
    pendingSpeech=null
    group.slices.push(slice)
    if(wakeMode && ordinary && !slice.mode){slice.classified=true;intervals.set(slice.id,slice)}
    if (group.focusControl && group.slices.length === 1) {
      group.lock = {...group.focusControl,focusOnly:true,nonce:'focus-'+slice.id,
        target:slice.id,mode:sendMode,key:session,el,parent:el.parentElement,form:el.form,
        index:0,consumed:'',busy:false,clicked:false}
    }
    showBadge(true)
    poll(slice)
  }

  function manual(event) {
    if (rendering || !session) return
    for (const node of event?.composedPath?.() || []) ownedDrafts.delete(node)
    const el = deepFocus()
    if (!el || (event && !event.composedPath().includes(el))) return
    const group = fields.get(el)
    if (group?.lock?.clicked && event && !event.isTrusted && value(el) === '') return
    // Retire the editor receipt immediately, but keep the visual anchor
    // across the typing guard and IME composition in this same field.
    if (group && active?.group===group && !group.lock && debug && !debug.selectionOnly)
      debug.held=el
    if (event) {
      // Discard the audio tail of the utterance the user just edited. Hold
      // this field only, so switching to another input still works instantly.
      editing = el
      resumeAt = now() + 350
      clearTimeout(editTimer)
      editTimer = setTimeout(() => { editing = null; reconcile(); selectionBadge() }, 350)
    } else queueMicrotask(reconcile)
    if (group) invalidate(group)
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
  on(window, 'click', event => {
    const l = active?.group.lock
    if (event.isTrusted && l?.focusOnly && event.composedPath().includes(l.button)) stopLock(l)
  }, true)
  on(window, 'keydown', toggleLock, true)
  on(window, 'dblclick', toggleLock, true)
  on(window, 'pagehide', () => { suspended = true; release(true) })
  on(window, 'pageshow', () => { suspended = false; state(GM_getValue(STATE, null)); reconcile() })
  on(window, 'blur', event => {
    if (event.target === window && (!active?.group.lock || active.group.lock.focusOnly)) release()
  }, true)
  on(window, 'focus', () => queueMicrotask(reconcile), true)
  on(document, 'visibilitychange', reconcile, true)
  function checkReturn() {
    if (active || remoteNonce || !session || suspended || document.hidden || !document.hasFocus()) return
    clearTimeout(restart)
    restart = setTimeout(reconcile, 100)
  }
  on(window, 'scroll', checkReturn, {passive:true, capture:true})
  on(window, 'resize', checkReturn, {passive:true})
  on(document, 'focusin', () => queueMicrotask(reconcile), true)
  on(document, 'focusout', () => {
    cancelledFocus = null
    pendingSpeech=null
    queueMicrotask(selectionBadge)
    if (active?.group.lock?.focusOnly || (!rendering && !active?.group.lock)) release()
  }, true)
  on(document, 'input', manual, true)
  on(document, 'compositionstart', e => { composing = true; manual(e) }, true)
  on(document, 'compositionend', e => { composing = false; manual(e) }, true)
  on(document, 'selectionchange', caretMoved, true)
  on(document, 'selectionchange', selectionBadge, true)
  on(document, 'visibilitychange', selectionBadge)
  on(window, 'blur', selectionBadge)
  on(window, 'pagehide', selectionBadge)
  on(document, 'focusin', selectionBadge, true)
  on(window, 'focus', () => queueMicrotask(selectionBadge))
  hot?.guard?.(()=>!rendering && !composing && !active?.group.lock && !active?.hotPending &&
    ![...intervals.values()].some(slice=>!slice.done && slice.hotPending) &&
    !liveState()?.typed)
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
  // Only an explicit wake command can append to a bound, unfocused editor.
  // Use the native setter so controlled inputs see exactly one edit.
  function draftAction(el,send) {
    const draft=ownedDrafts.get(el)
    const valid=()=>draft && ownedDrafts.get(el)===draft && draft.key===session && draft.page===pageId &&
      draft.parent===el.parentElement && draft.form===el.form && samePage() && wakeMode && inputAllowed() &&
      eligible(el,true) && !terminalScreen(el) && !composing && value(el)===draft.text &&
      !el.querySelector('img,video,audio,object,iframe,[contenteditable="false"]')
    if(rendering || !valid())return false
    const button=send && sendControl(el,true)
    if(send && (!button || draft.text.length>480 || /[\r\n]/.test(draft.text) || sensitive.test(draft.text)))return false
    const group=fields.get(el)
    if(group?.lock?.clicked)return false
    if(!send && (!el.dispatchEvent(new InputEvent('beforeinput',{cancelable:true,bubbles:true,
        composed:true,inputType:'deleteContentBackward'})) || !valid()))return false
    if(group)invalidate(group)
    if(!valid() || (send && sendControl(el,true)!==button))return false
    ownedDrafts.delete(el)
    rendering=true
    try {
      if(send){
        const confirmed=syncReading?.beforeSend?.(draft.text)
        button.click()
        const deadline=now()+1000
        function check(){
          if(session!==draft.key || pageId!==draft.page || !el.isConnected)return
          if(!value(el)){confirmed?.();receipt({target:id(),index:0,key:draft.key,mode:'command'},'sent');return}
          if(value(el)===draft.text && now()<deadline)setTimeout(check,80)
        }
        check()
      }else{
        if(slackEditor(el)){
          if(!slackInsert(el,'',0))return false
        }else if(el.isContentEditable)el.replaceChildren()
        else{
          const proto=el.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
          Object.getOwnPropertyDescriptor(proto,'value').set.call(el,'')
        }
        el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'deleteContentBackward'}))
        if(value(el))return false
      }
      return true
    }finally{rendering=false;queueMicrotask(reconcile)}
  }
  // A text-only capability never starts the microphone or enables ordinary dictation.
  const TYPED='tab-dictation.typed.v1'
  let typedOwner='', typedTimer, expiryTimer
  const fresh=live=>live?.key && Math.abs(now()-live.at)<15000
  function liveState(){
    const live=GM_getValue(STATE,null)
    if(fresh(live))return live
    const typed=GM_getValue(TYPED,null)
    return fresh(typed) && (!local || typed.key===typedOwner) ? typed : null
  }
  function routeKey(){
    const live=liveState()
    if(!live?.wake)return ''
    if(live.typed)return live.key
    return wakeMode && inputAllowed(live) ? session : ''
  }
  const routeOwner=()=>liveState()?.typed ? typedOwner : micOwner
  const namedEligible=(el,routed,late,visual)=>eligible(el,routed,late,visual,true)
  function syncTyped(){
    clearTimeout(expiryTimer)
    const snapshot=GM_getValue(TYPED,null)
    if(fresh(snapshot))expiryTimer=setTimeout(syncTyped,Math.max(100,snapshot.at+15010-now()))
    syncWake?.()
  }
  function closeTyped(){
    clearTimeout(typedTimer)
    if(typedOwner && GM_getValue(TYPED,null)?.key===typedOwner)GM_deleteValue(TYPED)
    typedOwner=''
    // The wake client snapshots its live routes during its own disposal.
    // Closing this optional surface must not erase them first.
    if(!hot?.signal.aborted)syncWake?.()
  }
  if(local){
    const control=name=>document.getElementById(name)
    const opened=()=>control('connect-popup')?.matches(':popover-open') && control('capability-script')?.checked
    function renew(){
      clearTimeout(typedTimer)
      if(!opened())return closeTyped()
      const other=GM_getValue(TYPED,null)
      if(fresh(GM_getValue(STATE,null)) || (fresh(other) && other.key!==typedOwner))closeTyped()
      else {
        typedOwner ||= id()+id().slice(0,16)
        const named=control('named-input')?.checked
        GM_setValue(TYPED,{key:typedOwner,typed:true,at:now(),wake:true,autoNames:!!named,
          nameStyle:control('name-style')?.value || 'zh',
          wakeSend:!!(named && control('named-send')?.checked && control('wake-send')?.checked)})
        syncWake?.()
      }
      typedTimer=setTimeout(renew,4000)
    }
    on(document,'tab-dictation:typed-session',e=>e.detail==='open'?renew():closeTyped())
    on(window,'pagehide',closeTyped)
    let gesture=false
    function allow(e){
      if(e.isTrusted && (e.type==='click' ? e.target.closest?.('#typed-submit') :
          e.target===control('typed-command') && e.key==='Enter' && !e.isComposing)){
        gesture=control("typed-command")?.value.trim()
        setTimeout(()=>{gesture=false},0)
      }
    }
    on(document,'click',allow,true)
    on(document,'keydown',allow,true)
    on(document,'tab-dictation:typed-command',e=>{
      if(!gesture || !opened() || typeof e.detail!=='string' || e.detail!==gesture)return
      gesture=false
      renew()
      if(!routeKey() || routeKey()!==routeOwner()){
        document.dispatchEvent(new CustomEvent('tab-dictation:typed-status',{detail:'请在当前占用投送的常驻页测试。'}))
        return
      }
      void syncWake.typed(e.detail)
    })
  }
  GM_addValueChangeListener(TYPED,()=>{if(!hot?.signal.aborted)syncTyped()})
  hot?.dispose(()=>{closeTyped();clearTimeout(expiryTimer)})
  const previews=new WeakMap()
  // Appending root text outside Dot's editable paragraph creates a stray line.
  function chatParagraph(el) {
    if (!el.matches('[role="textbox"]') || el.childNodes.length!==1) return null
    const line=el.firstElementChild
    return line?.tagName==='P' && line.childNodes.length<=1 &&
      (!line.firstChild || line.firstChild.nodeType===3 || line.firstChild.nodeName==='BR') ? line : null
  }
  function routeDraft(el,text,sending=false){
    return previewDraft(el,id(),text,true,sending)
  }
  function previewDraft(el,token,text,final,sending=false){
    let pending=previews.get(el)
    if(pending && (pending.key!==routeKey() || pending.page!==pageId || pending.expected!==value(el))){
      previews.delete(el)
      if(pending.token===token)return false
      pending=null
    }
    if(pending && pending.token!==token)return false
    if(final)previews.delete(el)
    if(!pending && !text)return true
    const draft=pending || {token,key:routeKey(),base:value(el),expected:value(el),parent:el.parentElement,form:el.form,page:pageId}
    if(!pending && !draft.base && el.isContentEditable && dotPage()){
      draft.line=chatParagraph(el)
      if(!draft.line)return false
    }
    const valid=()=>draft.key && draft.key===routeKey() && samePage() && draft.page===pageId &&
      draft.parent===el.parentElement && draft.form===el.form && namedEligible(el,true,true) &&
      (!draft.line || draft.line===chatParagraph(el)) &&
      !terminalScreen(el) && value(el)===draft.expected && (!draft.node || draft.node.parentNode===el)
    if(rendering || !valid() || /[\r\n]/.test(text) || (sending && draft.base))return false
    const before=draft.base
    if(final && text && !sending)text=transformDraft(el,text) || text
    const addition=text ? space(before,text)+text : ''
    const next=before+addition
    if(!el.isContentEditable && el.maxLength>=0 && next.length>el.maxLength)return false
    const props={inputType:text?'insertText':'deleteContentBackward',data:addition,bubbles:true,composed:true}
    rendering=true
    try {
      if(next!==draft.expected){
        if(!el.dispatchEvent(new InputEvent('beforeinput',{...props,cancelable:true})) || !valid())return false
        if(slackEditor(el) || draft.line){
          if(draft.line && el.querySelector('[contenteditable="false"]'))return false
          if(!slackInsert(el,next,next.length))return false
        }else if(el.isContentEditable){
          if(el.querySelector('img,video,audio,object,iframe,[contenteditable="false"]'))return false
          if(!addition)draft.node?.remove()
          else if(draft.node)draft.node.data=addition
          else draft.node=el.appendChild(document.createTextNode(addition))
        }else{
          const proto=el.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
          Object.getOwnPropertyDescriptor(proto,'value').set.call(el,next)
        }
        draft.expected=next
        const group=active?.group.el===el ? active.group : null
        if(group)group.expected=next
        el.dispatchEvent(new InputEvent('input',props))
        if(!valid())return false
        // A native setter may move the focused cursor. Capture its owned
        // selection so the delayed selectionchange isn't mistaken for an
        // edit that cancels the still-streaming spoken command.
        if(group && active?.group===group)group.points=selection(el)
      }
      if(!final)previews.set(el,draft)
      else if(text){
        if(!sending && session===draft.key)rememberOwned(el,before,next)
        recordDelivery(id(),text)
      }
      return true
    }finally{rendering=false}
  }
  panelSession = pageData({local,on,hot,id,now,keyFor,seal,openBox,
    session:()=>session,owner:()=>micOwner,pageId:()=>pageId})
  /*__wake-client__*/
  // Only the microphone owner can dispatch a confirmed feedback command.
  // Send just its literal argument, with no browsing, routing or audio context.
  async function sendFeedback(text) {
    if(!local || !routeKey() || routeOwner()!==routeKey() || !text || text.length>1000)return false
    const url='https://otoji.org/feedback'
    const body=JSON.stringify({text})
    if(location.origin==='https://otoji.org'){
      const res=await fetch(url,{method:'POST',body,headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(9000),credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
      return res.status===200 && (await res.json()).ok===true
    }
    if(typeof GM_xmlhttpRequest!=='function')return false
    return new Promise((resolve,reject)=>{
      GM_xmlhttpRequest({method:'POST',url,anonymous:true,timeout:9000,redirect:'error',
        headers:{'Content-Type':'application/json','X-Otoji-Client':'userscript'},data:body,
        onload:r=>{try{resolve(r.status===200 && JSON.parse(r.responseText).ok===true)}catch{resolve(false)}},
        onerror:()=>resolve(false),onabort:()=>resolve(false),
        ontimeout:()=>reject(new DOMException('Feedback timed out','TimeoutError'))})
    })
  }
  // Only a trusted badge click creates a ticket. No editor data, URLs or
  // field names cross this channel, even when the microphone is off.
  const IDLE_NAMES='tab-dictation.idle-names.v1'
  const PROBE='tab-dictation.mic-probe.v1'
  const REPLY='tab-dictation.mic-reply.v1'
  const ACTIVATE='tab-dictation.mic-activate.v1'
  const idleNames=()=>GM_getValue(IDLE_NAMES,null) || {autoNames:true,nameStyle:'zh'}
  const idleEligible=el=>eligible(el,true,true,true,'idle')
  const recent=(msg,ms)=>msg && /^[a-f0-9]{32}$/.test(msg.ticket) && Math.abs(now()-msg.at)<ms
  const running=()=>fresh(GM_getValue(STATE,null))
  let probe
  function activateMic(){
    if(local || blocked || suspended || hot?.signal.aborted || running() || !idleNames().autoNames ||
       recent(probe,2000) || recent(GM_getValue(ACTIVATE,null),2500))return
    const request=probe={ticket:id(),at:now()}
    GM_setValue(PROBE,request)
    setTimeout(()=>{
      if(probe!==request || !recent(request,3000) || GM_getValue(PROBE,null)?.ticket!==request.ticket ||
         running() || !idleNames().autoNames || hot?.signal.aborted || blocked || suspended)return
      probe=null
      const launch={ticket:id(),at:now(),target:'new'}
      GM_setValue(ACTIVATE,launch)
      GM_openInTab(HUB+'/#otoji-mic-'+launch.ticket,{active:true})
    },750)
  }
  if(!local){
    GM_addValueChangeListener(IDLE_NAMES,()=>{if(!hot?.signal.aborted)syncWake?.()})
    GM_addValueChangeListener(REPLY,(_key,_old,msg)=>{
      if(!recent(probe,3000) || probe.ticket!==msg?.ticket || !/^[a-f0-9]{16}$/.test(msg.target) ||
         GM_getValue(PROBE,null)?.ticket!==probe.ticket || hot?.signal.aborted || suspended || blocked)return
      probe=null
      if(!running() && idleNames().autoNames)GM_setValue(ACTIVATE,{ticket:id(),at:now(),target:msg.target})
    })
  }else if(window===window.top){
    function consume(msg){
      if(!recent(msg,msg?.target==='new'?30000:3000) || !onMicPage() || hot?.signal.aborted ||
         GM_getValue(ACTIVATE,null)?.ticket!==msg.ticket)return
      if(msg.target==='new'){
        if(location.hash!=='#otoji-mic-'+msg.ticket)return
        history.replaceState(history.state,'',location.pathname+location.search)
      }else if(msg.target!==tabId)return
      GM_deleteValue(ACTIVATE)
      if(!running())document.dispatchEvent(new Event('tab-dictation:request-mic'))
    }
    on(document,'tab-dictation:idle-names',event=>{
      let prefs
      try{prefs=JSON.parse(event.detail)}catch{return}
      if(typeof prefs?.autoNames!=='boolean'||!['zh','en','kana'].includes(prefs.nameStyle))return
      const old=idleNames()
      if(prefs.autoNames!==old.autoNames || prefs.nameStyle!==old.nameStyle)
        GM_setValue(IDLE_NAMES,{autoNames:prefs.autoNames,nameStyle:prefs.nameStyle})
    })
    GM_addValueChangeListener(PROBE,(_key,_old,msg)=>{
      if(recent(msg,3000) && !hot?.signal.aborted && onMicPage() && document.documentElement.dataset.tabDictationHandoff==='1')
        GM_setValue(REPLY,{ticket:msg.ticket,target:tabId})
    })
    GM_addValueChangeListener(ACTIVATE,(_key,_old,msg)=>{
      if(msg?.target===tabId)consume(msg)
    })
    function dashboardReady(){
      document.dispatchEvent(new Event('tab-dictation:request-idle-names'))
      queueMicrotask(()=>consume(GM_getValue(ACTIVATE,null)))
    }
    on(document,'tab-dictation:ready',dashboardReady)
    if(document.documentElement?.dataset.tabDictationHandoff==='1')dashboardReady()
  }
  // Dot re-renders its editor during partial hypotheses. Use the existing
  // final-only capability there; never retry a preview rejected as stale.
  // Evaluate the route on each preview because SPA navigation keeps this script alive.
  syncWake = installWake({local,idleNames:()=>!running() && idleNames(),idleEligible,activateMic,liveState,previewDraft,finalOnly:dotPage,sendFeedback,on:onWake,hot,id,now,keyFor,seal,openBox,deepFocus,eligible:namedEligible,value,privateEditor,
    clearDraft:el=>draftAction(el,false), sendDraft:el=>draftAction(el,true),
    ownInput:el=>rendering && active?.group.el===el && active.group.expected===value(el),
    soundsAlike,commonWord,nameCatalog:()=>catalog.origins.values(),
    onPending:({target,start,end},pending)=>{
      document.dispatchEvent(new CustomEvent('tab-dictation:floating',{detail:JSON.stringify({
        target,start,text:pending?'待确认 · '+pending+' → '+end:'',pending:true
      })}))
    },
    quietVoice, onDecision:publishDecision, onNames:()=>debug?.refreshCaption(),
    session:routeKey,owner:routeOwner,tabId,pageId:()=>pageId,active:()=>active,insert:routeDraft,
    sendButton:el=>routeKey() ? sendControl(el,true,false,true) : null,
    enableTransform:nonce=>{transform={nonce,key:session,page:pageId}},
    beforeSend:text=>syncReading?.beforeSend?.(text),
    bindSelection:()=>syncReading?.bindSelection?.()})
  if(fresh(GM_getValue(TYPED,null)))syncTyped()
  else if(!local)syncWake()
  /*__reading-client__*/
  // Remember manually submitted chat text only for the current local reader.
  // Ignore arbitrary Enter presses and protected editors.
  function rememberSend(event) {
    if (!event.isTrusted || !syncReading?.monitoring?.()) return
    const el = deepFocus()
    if (!el || !eligible(el) || privateEditor(el)) return
    const send = sendControl(el)
    if (!send || (event.type === 'pointerdown' && !event.composedPath().includes(send))) return
    const text = value(el)
    if (text?.trim()) syncReading.remember(text)
  }
  on(document,'keydown',e=>{
    if (e.key==='Enter' && !e.shiftKey && !e.isComposing) rememberSend(e)
  },true)
  on(document,'pointerdown',e=>{if(e.button===0)rememberSend(e)},true)
  syncReading = installReading({local,on,hot,id,now,keyFor,seal,openBox,
    session:()=>session,owner:()=>micOwner})
  state(GM_getValue(STATE, null))
  }
})()
