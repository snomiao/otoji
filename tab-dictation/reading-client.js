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
  // Keep a short-lived comparison set in this page only. Never relay a
  // composer's value to the hub to determine whether a message is ours.
  const own = new Map()
  let automatic = false, history, anchor, discovery, loaded
  function resetDiscovery() {
    discovery?.()
    history?.observer.disconnect()
    clearTimeout(history?.timer)
    loaded = anchor = history = null
  }
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'')
  function remember(text) {
    if (local || !enabled || (!watches.length && !automatic) || !token || token !== current() || !text || text.length > 4096 || sensitive.test(text)) return
    const key = normalize(text)
    if (!key) return
    own.delete(key)
    own.set(key,now()+90000)
    if (own.size > 32) own.delete(own.keys().next().value)
  }
  function removeEcho(text) {
    for (const [key,until] of own) if (until < now()) own.delete(key)
    if (!own.size) return text
    return text.split(/\n/).filter(line => {
      const key = normalize(line)
      if (own.has(key)) return false
      for (const item of own.keys()) {
        // A rendered chat bubble often prepends the sender and a timestamp.
        if (item.length >= 4 && key.length <= item.length + 48 && key.includes(item)) return false
      }
      return true
    }).join(' ')
  }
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
      if ((automatic && msg.id.startsWith('auto-')) || msg.id.startsWith('manual-') || rules.some(r => r.origin === msg.origin && r.id === msg.id))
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
  function snapshot(el, range, heading) {
    if (!safe(el)) return ''
    const stack = [el], parts = []
    let visited = 0, count = 0
    while (stack.length && visited++ < 900 && count < 12000) {
      const n = stack.pop()
      if (n===heading || (range && !range.intersectsNode(n))) continue
      if (n.nodeType === 3) {
        const start = n === range?.startContainer ? range.startOffset : 0
        const end = n === range?.endContainer ? range.endOffset : n.length
        const part = n.data.slice(start, Math.min(end, start + 12000 - count)).trim()
        if (part) { parts.push(part); count += part.length }
      } else if (n.nodeType === 1 && safe(n)) {
        if (parts.length && /^(?:p|article|li|br|div|section|tr|blockquote)$/.test(n.localName)) parts.push('\n')
        const max = Math.min(n.childNodes.length, 900 - stack.length)
        for (let i = max - 1; i >= 0; i--) stack.push(n.childNodes[i])
      }
    }
    return parts.join(' ').replace(/[^\S\n]+/g,' ').replace(/ *\n\s*/g,'\n').trim()
  }
  function say(rule, text) {
    text = removeEcho(text).trim().slice(-1200)
    if (/[\p{L}\p{N}]/u.test(text) && !paused && enabled && !sensitive.test(text) && !/\b(?:\d[ -]?){13,19}\b/.test(text))
      publish(out, {id:rule.id, text, origin})
  }
  // A voice command must not turn a broad document selection into a page
  // monitor. Recheck the bound on replacements as well as the first snapshot.
  function smallRegion(el, expanded = false) {
    if (!safe(el) || el.matches('html,body,main,[role="main"]')) return false
    const nodes = [el]
    let size = 0
    for (const node of nodes) {
      if (node.nodeType === 3) size += node.length
      if (size > (expanded ? 12000 : 2400)) return false
      if (node.nodeType !== 1) continue
      if (!safe(node)) { if (expanded && node !== el) continue; return false }
      if (nodes.length + node.childNodes.length > (expanded ? 900 : 120)) return false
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
      if (!el || (w.manual && !smallRegion(el,true))) continue
      const text = snapshot(el)
      if (!text) continue
      if (text === w.last) continue
      const old = w.last
      w.last = text
      if (old == null) { if (w.initial) say(w, text); continue }
      if (!old) { say(w,text); continue }
      // Rotating logs can remove old rows and append new ones in one tick.
      // Compare complete rows before comparing the suffix of a streaming row.
      if (!text.startsWith(old) && (old.includes('\n') || text.includes('\n'))) {
        const prior = new Set(old.split('\n'))
        const added = text.split('\n').filter(row=>!prior.has(row))
        const tail = old.split('\n').at(-1)
        if (added[0]?.startsWith(tail)) added[0] = added[0].slice(tail.length)
        say(w,added.join('\n'))
        continue
      }
      // For growing lines read only the suffix. For replacement lines omit
      // the unchanged prefix and suffix, including on a DOM remount.
      let a = 0, b = 0
      while (a < old.length && a < text.length && old[a] === text[a]) a++
      if (a === old.length) { say(w,text.slice(a)); continue }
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
    const options = {subtree:true, childList:true, characterData:true,
      attributes:true, attributeFilter:['id','class','hidden','aria-hidden','data-private','data-no-reading','data-no-dictation']}
    // For a single interactive pick observe the highlighted element itself.
    // Track ancestor child lists for replacement, without treating unrelated
    // animations elsewhere in the document as new speech.
    const one = watches.length === 1 && watches[0].manual
    let observed
    function observe() {
      if (!one) return observer.observe(document,options)
      const el = document.querySelector(watches[0].selector)
      if (el === observed && el) return
      observer.disconnect()
      observed = el
      if (!el) return observer.observe(document,{childList:true,subtree:true})
      observer.observe(el,options)
      for (let p=el.parentElement; p; p=p.parentElement) observer.observe(p,{childList:true})
    }
    observer = new MutationObserver(() => {
      if (timer && one) clearTimeout(timer)
      if (!timer || one) timer = setTimeout(()=>{ if (observer) { observe(); scan() } }, 450)
    })
    observe()
    scan()
  }
  function configure(msg) {
    enabled = msg?.enabled === true
    rules = enabled && Array.isArray(msg.rules) ? msg.rules.filter(validRule).slice(0,32) : []
    automatic = enabled && msg.auto === true
    if (!automatic || rules.some(r=>r.origin===origin)) resetDiscovery()
    if (!enabled) {
      generation++
      own.clear()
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
    resetDiscovery()
    automatic = false
    token = next
    rules = []
    watches = []
    seen.clear()
    own.clear()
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
        publish(config, {enabled, auto:automatic, rules:rules.map(({id,origin,selector,initial}) =>
          ({id,origin,selector,initial:initial === true,enabled:true}))})
      } catch { /* invalid local UI message */ }
    })
  } else {
    function ready() {
      if (token && token === current() && enabled) return true
      alert('请先在常驻麦克风页开启听写和网页朗读。')
      return false
    }
    sync.remember = remember
    const canDiscover = () => automatic && !paused && available() && !manual && !watches.length
    // Never persist a message, URL, actor or DOM reference. Index a small
    // encrypted rule cache by the exact URL (including the SPA route).
    const cacheName=config+'.automatic'
    const validCSS=css=>typeof css==='string' && css.length<=256 &&
      /^[a-z][a-z0-9-]*(?::nth-of-type\([1-9]\d*\))?(?:>[a-z][a-z0-9-]*(?::nth-of-type\([1-9]\d*\))?)*$/.test(css)
    function unique(css) {
      if(!validCSS(css))return null
      const hits=document.querySelectorAll(css)
      return hits.length===1 ? hits[0] : null
    }
    // Structural tags and sibling ordinals only: no dynamic IDs, user names
    // or text pulled from the page can become part of a saved selector.
    function selectorFor(feed) {
      const path=[]
      for(let el=feed;el && path.length<36;el=el.parentElement){
        const tag=el.localName
        if(typeof tag!=='string' || !/^[a-z][a-z0-9-]*$/.test(tag))return ''
        let ordinal=1
        for(let s=el.previousElementSibling;s;s=s.previousElementSibling)if(s.localName===tag)ordinal++
        const indexed=ordinal>1 || Array.from(el.parentElement?.children||[]).some(n=>n!==el && n.localName===tag)
        path.unshift(indexed ? tag+':nth-of-type('+ordinal+')' : tag)
        const css=path.join('>')
        if(css.length>256)return ''
        if(path.length>=3 || !el.parentElement)if(unique(css)===feed)return css
      }
      return ''
    }
    function loadRule() {
      if(loaded && loaded.href===location.href)return loaded
      const entry=loaded={href:location.href}
      if(!entry.href)return entry
      entry.ready=(async()=>{
        const boxes=GM_getValue(cacheName,null)
        entry.waitForSaved=!!boxes
        const seedName=cacheName+'.seed'
        if(!GM_getValue(seedName,null))GM_setValue(seedName,id())
        const seed=GM_getValue(seedName,null)
        if(!/^[a-f0-9]{32}$/.test(seed))return
        const material=seed+'\n'+entry.href
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(material))
        entry.slot=pack(digest).slice(0,24)
        entry.key=await keyFor(cacheName+'\n'+material)
        const box=boxes?.[entry.slot]
        if(!box || typeof box.data!=='string' || box.data.length>1024)return
        const rule=await openBox(entry.key,cacheName,box)
        if(validCSS(rule?.selector))entry.selector=rule.selector
      })().catch(()=>{}).finally(()=>{entry.waitForSaved=false})
      return entry
    }
    async function storeRule(entry,selector) {
      entry.selector=selector
      try {
        await entry.ready
        if(!entry.key || !entry.slot)return
        const box=selector ? await seal(entry.key,cacheName,{selector}) : null
        if(entry!==loaded || entry.href!==location.href || entry.selector!==selector || !canDiscover())return
        const records=Object.entries(GM_getValue(cacheName,null)||{}).filter(([slot])=>slot!==entry.slot).slice(-31)
        if(box)records.push([entry.slot,box])
        GM_setValue(cacheName,Object.fromEntries(records))
      } catch { /* Discovery can still work without persistent storage. */ }
    }
    const dot=()=>origin==='https://chatgpt.com' &&
      /^\/dots\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}~[a-f\d]{32}\/?$/i.test(location.pathname)
    const author='h4,[role="heading"][aria-level="4"]'
    const selfName=/^(?:你|您|you|あなた)$/i
    // Dot exposes an author heading for each message. Avoid matching the
    // identical text in a transient live announcement instead of our row.
    function ownRow(el) {
      if(!dot())return el
      for(let row=el,depth=0;row && depth<12;row=row.parentElement,depth++){
        if(row.matches('html,body,main,[role="main"],nav,aside,form'))break
        const heading=row.querySelector(author)
        if(heading)return selfName.test(heading.textContent.trim()) && !heading.contains(el) ? row : null
      }
      return null
    }
    function rowIn(feed,bubble) {
      let row=bubble
      while(row && row.parentElement!==feed)row=row.parentElement
      return row
    }
    function safeFeed(feed) {
      return safe(feed) && !feed.matches('html,body,main,[role="main"],nav,aside,form,dialog,[role="dialog"]') &&
        !feed.querySelector('textarea,input:not([type="hidden"]),[contenteditable]:not([contenteditable="false"]),[role="textbox"]')
    }
    function follow(feed,row,added,selector) {
      if(!canDiscover() || !safeFeed(feed) || row?.parentElement!==feed)return false
      anchor=null
      const url = location.href
      const rule = {id:'auto-'+id()}
      const prior = new Map()
      const seen = new Set()
      const active = history = {feed,url,selector,observer:new MutationObserver(()=>{
        if (active!==history || active.timer) return
        active.timer=setTimeout(()=>{
          active.timer=null
          if (active!==history) return
          if (!canDiscover() || url!==location.href || !safeFeed(feed) || row.parentElement!==feed ||
              selector && unique(selector)!==feed) return resetDiscovery()
          collect(true)
        },450)
      })}
      function collect(speak) {
        let item=row, steps=0
        while ((item=item.nextElementSibling) && ++steps<=100) {
          if (!smallRegion(item,true)) continue
          const heading=dot() && item.querySelector(author)
          if(dot() && (!heading?.textContent?.trim() || selfName.test(heading.textContent.trim()))) continue
          const text=snapshot(item,null,heading)
          if (!text) continue
          const last=prior.get(item)
          if (last===text) continue
          prior.set(item,text)
          const key=normalize(text)
          // A fast reply can appear before the send receipt arms this observer.
          // Only replay a row the send probe saw inserted, not existing history
          // or a whole re-rendered container that also contains our own bubble.
          const fresh = added?.has(item)
          if ((speak || fresh) && !seen.has(key) && !own.has(key)) {
            if (!last) say(rule,text)
            else if (text.startsWith(last)) say(rule,text.slice(last.length))
          }
          seen.add(key)
        }
        if (steps>100 || prior.size>160 || seen.size>512) resetDiscovery()
      }
      collect(false)
      if (history===active) active.observer.observe(feed,{subtree:true,childList:true,characterData:true})
      return history===active
    }
    function matchesBubble(el,key) {
      return el.childElementCount<=12 && smallRegion(el) &&
        normalize(el.textContent||'')===key && !!ownRow(el)
    }
    function matchBubble(el,added,key,entry) {
      const previous=anchor
      if(entry.selector){
        const feed=unique(entry.selector)
        const row=feed && rowIn(feed,el)
        if(row && (!dot() || row.contains(ownRow(el))) && follow(feed,row,added,entry.selector))return
        void storeRule(entry,'')
      }
      anchor={el,key,href:location.href,at:now()}
      if(!previous || previous.href!==location.href || now()-previous.at>300000 || previous.key===key ||
          !matchesBubble(previous.el,previous.key) || previous.el===el || previous.el.contains(el) || el.contains(previous.el))return
      // Expand from two *different*, confirmed outgoing messages to their
      // nearest common parent. Never promote an ancestor containing a composer.
      let feed=el.parentElement
      while(feed && !feed.contains(previous.el))feed=feed.parentElement
      if(!safeFeed(feed))return
      const first=rowIn(feed,previous.el),second=rowIn(feed,el)
      if(!first || !second || first===second)return
      // On Dot an author heading outside a row cannot identify its sender.
      if (dot() && (!first.contains(ownRow(previous.el)) || !second.contains(ownRow(el)))) return
      const selector=selectorFor(feed)
      if(follow(feed,second,added,selector) && selector)void storeRule(entry,selector)
    }
    sync.beforeSend = text => {
      remember(text)
      if (!canDiscover() || !text || text.length>4096 || sensitive.test(text)) return
      if (history && (!history.feed?.isConnected || history.url!==location.href ||
          history.selector && unique(history.selector)!==history.feed)) resetDiscovery()
      if (history) return
      const key=normalize(text)
      if (!key || !own.has(key)) return
      discovery?.()
      const href=location.href,entry=loadRule()
      let confirmed=false, bubble, expiry, retry, waiting=false
      const added=new Set()
      function inspect(nodes) {
        if(discovery!==cancel || href!==location.href || !canDiscover())return cancel()
        if(bubble)return
        let budget=200
        for(const first of nodes) {
          if(first?.nodeType!==1 || !safe(first))continue
          const stack=[first]
          while(stack.length && --budget>0) {
            const el=stack.pop()
            if(!safe(el))continue
            if(matchesBubble(el,key)) {
              bubble=el
              if(confirmed)finish()
              return
            }
            for(let c=el.lastElementChild;c && stack.length<160;c=c.previousElementSibling)stack.push(c)
          }
          if(budget<=0)return
        }
      }
      const probe=new MutationObserver(records=>{
        if (discovery!==cancel || href!==location.href || !canDiscover()) return cancel()
        for (const record of records) {
          for (const node of record.addedNodes || []) {
            if (added.size >= 160) break
            if (node.nodeType===1) added.add(node)
          }
          if (added.size >= 160) break
        }
        const rows=[]
        for(const record of records)for(const node of record.type==='characterData'?[record.target]:record.addedNodes){
          const first=node.nodeType===3?node.parentElement:node
          if(first?.nodeType===1 && rows.length<160)rows.push(first)
        }
        inspect(rows)
        // Newly inserted bubbles may still be fading in or lack their
        // heading. Recheck just these added nodes, never the existing feed.
        if(!bubble && !retry)retry=setTimeout(()=>{
          retry=null
          inspect(Array.from(added).reverse())
        },350)
      })
      function cancel(){
        clearTimeout(expiry)
        clearTimeout(retry)
        probe.disconnect()
        if (discovery===cancel) discovery=null
      }
      function finish(){
        if (discovery!==cancel || !bubble || waiting) return
        // A synchronous send/DOM update may beat asynchronous decryption.
        // Keep collecting inserted rows (including fast replies) until the
        // saved lookup settles or this bounded probe is cancelled.
        if(entry.waitForSaved){
          waiting=true
          entry.ready.then(()=>{waiting=false;finish()})
          return
        }
        if(!matchesBubble(bubble,key)){
          bubble=null
          return
        }
        cancel()
        if (canDiscover() && location.href===href) matchBubble(bubble,added,key,entry)
      }
      discovery=cancel
      probe.observe(document,{subtree:true,childList:true,characterData:true})
      expiry=setTimeout(cancel,10000)
      return ()=>{confirmed=true;finish()}
    }
    function bindRegion(target) {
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
      resetDiscovery()
      manual = {id:'manual-' + id(), selector, initial:false, origin, manual:true}
      publish(out, {picked:true, origin, selector})
      rebind({selector,last:snapshot(target)})
      return true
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
    sync.monitoring = () => available() && !paused && (!!history || watches.length > 0)
    sync.paused = () => paused
    sync.setPaused = next => {
      if (!available() || typeof next !== 'boolean') return false
      if (paused !== next) {
        if (next) resetDiscovery()
        paused = next
        generation++
        rebind()
      }
      return true
    }
    // Expand selection endpoints to their neighboring siblings, falling back
    // to parents at the edge, as in snomiao's Selection Expander. The observed
    // element is the nearest common owner of both expanded boundaries.
    function outer(a,b) {
      if (a === b) return a?.nodeType === 1 ? a : a?.parentElement
      for (let n = a?.nodeType === 1 ? a : a?.parentElement; n; n = n.parentElement)
        if (n === b || n.contains(b)) return n
      return null
    }
    function expand({a,b,el}) {
      for (let i=0; i<64; i++) {
        const left = a.previousSibling || a.parentNode
        const right = b.nextSibling || b.parentNode
        if (!left || !right) return null
        a = left.contains(right) ? left : right.contains(left) ? right : left
        b = left.contains(right) ? left : right
        const next = outer(a,b)
        if (next !== el) return smallRegion(next,true) ? {a,b,el:next} : null
      }
      return null
    }
    sync.bindSelection = () => {
      if (!available() || document.hidden || !document.hasFocus()) return false
      return sync.pick()
    }
    sync.pick = () => {
      if (!available()) return false
      picker?.abort()
      const control = picker = new AbortController()
      const options = {capture:true, signal:control.signal}
      const host = document.createElement('div')
      host.setAttribute('data-no-reading','')
      host.setAttribute('data-no-dictation','')
      host.setAttribute('data-otoji-reading-picker','')
      host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important'
      const root = host.attachShadow({mode:'closed'})
      function add(tag,style,text) {
        const el = document.createElement(tag)
        el.style.cssText = style
        if (text) el.textContent = text
        root.appendChild(el)
        return el
      }
      const mark = add('div','position:fixed;pointer-events:none;box-sizing:border-box;border:2px solid #009677;background:#04ce941f;border-radius:6px')
      const bar = add('div','position:fixed;bottom:14px;left:50%;transform:translateX(-50%);background:#153731;color:white;border-radius:14px;padding:10px;box-shadow:0 4px 30px #0004;font:13px/1.5 system-ui,sans-serif;width:max-content;max-width:90vw;pointer-events:auto;text-align:center')
      const hint = document.createElement('div')
      hint.setAttribute('role','status')
      bar.appendChild(hint)
      let chain = [], frozen = false
      const cancel = () => { control.abort(); if (picker === control) picker=null }
      function action(label,fn) {
        const button = document.createElement('button')
        button.type='button'
        button.textContent=label
        button.style.cssText='font:inherit;border:none;border-radius:8px;padding:5px 9px;margin:5px 3px 0;background:#dcf8e7;color:#123a2c;cursor:pointer'
        button.addEventListener('mousedown',e=>e.preventDefault())
        button.addEventListener('click',e=>{if(e.isTrusted){e.stopPropagation();fn()}})
        bar.appendChild(button)
        return button
      }
      const less = action('缩小',()=>resize(-1))
      const more = action('扩大',()=>resize(1))
      const accept = action('确认',()=>{
        const target=chain.at(-1)?.el
        if (!available() || !smallRegion(target,true) || !bindRegion(target)) {
          hint.textContent='此区域无法监听，请重新选择'
          return
        }
        cancel()
      })
      accept.id='td-confirm-reading'
      action('取消',cancel)
      function draw() {
        const el = chain.at(-1)?.el
        const box = el?.getBoundingClientRect()
        accept.disabled = mark.hidden = !(box?.height && box.width)
        less.disabled = chain.length < 2
        more.disabled = !el || !expand(chain.at(-1))
        for (const button of [accept,less,more]) button.style.opacity=button.disabled ? '.45':'1'
        if (mark.hidden) {hint.textContent='选择一段正文或点击区域 · Esc 取消'; return}
        for (const key of ['left','top','width','height']) mark.style[key]=box[key]+'px'
        bar.style.top = box.bottom > window.innerHeight - 105 && box.top > 105 ? '12px':'auto'
        bar.style.bottom = bar.style.top === '12px' ? 'auto':'14px'
        hint.textContent='将监听高亮范围 · 确认后只读新内容'
      }
      function resize(step) {
        if (!chain.length) return
        if (step > 0) {
          const next = expand(chain.at(-1))
          if (next) chain.push(next)
        } else if (chain.length>1) chain.pop()
        frozen=true
        draw()
      }
      function preview(a,b=a) {
        const el = outer(a,b)
        chain = smallRegion(el,true) ? [{a,b,el}] : []
        draw()
      }
      function select() {
        const sel = document.getSelection()
        if (sel?.rangeCount === 1 && !sel.isCollapsed) {
          const r=sel.getRangeAt(0)
          if (r.startContainer.getRootNode() !== document || r.endContainer.getRootNode() !== document) return
          frozen=true
          preview(r.startContainer,r.endContainer)
        }
      }
      document.documentElement.appendChild(host)
      control.signal.addEventListener('abort',()=>host.remove())
      document.addEventListener('keydown',e=>{
        if (e.key==='Escape') {e.preventDefault(); cancel()}
        else if (e.shiftKey && e.altKey && ['ArrowRight','ArrowLeft'].includes(e.key)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          resize(e.key==='ArrowRight'?1:-1)
        }
      },options)
      document.addEventListener('selectionchange',select,options)
      document.addEventListener('pointermove',e=>{
        if (!frozen && !e.buttons && e.target!==host && chain[0]?.el!==e.target) preview(e.target)
      },options)
      document.addEventListener('click',e=>{
        if (!e.isTrusted || e.target===host) return
        e.preventDefault()
        e.stopImmediatePropagation()
        frozen=true
        const sel = document.getSelection()
        if (sel?.rangeCount && !sel.isCollapsed) select()
        else preview(e.target)
      },options)
      window.addEventListener('resize',draw,options)
      window.addEventListener('scroll',draw,options)
      draw()
      select()
      return true
    }
    GM_registerMenuCommand('选择区域并朗读更新', () => ready() && sync.pick())
    GM_registerMenuCommand('停止本页朗读监控', () => {
      paused = true
      resetDiscovery()
      generation++
      own.clear()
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
