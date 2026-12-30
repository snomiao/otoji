// The userscript routes only explicitly selected text or opted-in regions.
// Persist settings, never queue contents, selected passages or speech history.
(() => {
  function mount({root, signal}) {
    const key = 'otoji.reading.v1:' + location.pathname
    const synth = window.speechSynthesis
    const supported = !!(synth && window.SpeechSynthesisUtterance)
    let prefs
    try { prefs = JSON.parse(localStorage.getItem(key)) } catch {}
    let running = false, voices = [], current = null
    let speaking = false, pausedByUs = false
    const maxWaiting = 10
    const queue = []
    function exact(value) {
      try {
        const url = new URL(value)
        return url.origin === value && (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
      } catch { return false }
    }
    function valid(value) {
      if (typeof value !== 'string' || !value.trim() || value.length > 256 || /:has\s*\(|:visited|::|[{},]/i.test(value)) return false
      try { document.createDocumentFragment().querySelector(value); return true } catch { return false }
    }
    const rules = []
    for (const r of Array.isArray(prefs?.rules) ? prefs.rules.slice(0,32) : []) {
      if (!exact(r?.origin) || !valid(r.selector) || !/^rule-[a-f0-9-]{36}$/.test(r.id) ||
          rules.some(x => x.id === r.id)) continue
      rules.push({id:r.id, origin:r.origin, selector:r.selector,
        initial:r.initial === true, enabled:r.enabled === true})
    }
    function add(parent, tag, text = '', id = '') {
      const node = document.createElement(tag)
      if (id) node.id = 'reading-' + id
      node.textContent = text
      return parent.appendChild(node)
    }
    function check(parent, title, id, value) {
      const label = add(parent,'label')
      const input = add(label,'input','',id)
      input.type = 'checkbox'
      input.checked = value
      add(label,'span',title)
      return input
    }
    function button(parent, title, id, act) {
      const el = add(parent,'button',title,id)
      el.type = 'button'
      el.onclick = act
      return el
    }
    root.replaceChildren()
    root.hidden = false
    root.setAttribute('data-no-dictation','')
    root.classList.add('try')
    const head = add(root,'div','','head')
    add(head,'h2','网页朗读')
    const toggle = check(head,'开启麦克风时朗读','enabled',supported && prefs?.enabled !== false)
    toggle.disabled = !supported
    const quick = document.getElementById?.('reply-reading')
    const priority = document.getElementById?.('reply-priority')
    if (priority) {
      priority.value = ['insert','interrupt'].includes(prefs?.priority) ? prefs.priority : 'queue'
      priority.addEventListener('change',persist,{signal})
    }
    const mode = document.getElementById?.('reply-mode')
    if (mode) {
      mode.value = prefs?.mode === 'rules' ? 'rules' : 'auto'
      mode.addEventListener('change',save,{signal})
    }
    if (quick) {
      quick.checked=toggle.checked
      quick.disabled=toggle.disabled
      quick.addEventListener('change',()=>{
        if (toggle.disabled) return
        toggle.checked=quick.checked
        save()
      },{signal})
      toggle.addEventListener('change',()=>{quick.checked=toggle.checked},{signal})
    }
    const controls = add(root,'div','','controls')
    const voice = add(controls,'select','','voice')
    voice.setAttribute('aria-label','本机声音')
    const skip = button(controls,'跳过','skip',() => cancel(false))
    const clear = button(controls,'清空队列','clear',() => cancel(true))
    const status = add(root,'p','','status')
    status.setAttribute('role','status')
    add(root,'p','仅使用本机声音。你说话时自动暂停，停下后继续。可用脚本菜单选择区域，或开启语音指令后选中文字，说「Otoji Otoji 绑定选区朗读 over」或「小音小音绑定选区朗读立即执行」。每个网站最多同时监听 8 条规则，每条取首个匹配区域。规则和设置保存在此浏览器中。为避免回声误投，朗读期间和停止后的 0.2 秒不会把收音送去识别。轻声可能无法打断外放；如需投送，请等朗读暂停后再说完整口令。建议佩戴耳机。')
    const list = add(root,'div','','rules')
    const form = add(root,'form','','form')
    const site = add(add(form,'label','网站来源'),'input','','origin')
    site.placeholder = 'https://example.com'
    const selector = add(add(form,'label','CSS 选择器'),'input','','selector')
    selector.placeholder = '#messages .reply'
    selector.maxLength = 256
    for (const input of [site,selector]) { input.autocomplete = 'off'; input.required = true }
    const initial = check(form,'同时朗读已有内容','initial',false)
    const submit = add(form,'button','保存规则','save')
    submit.type = 'submit'
    const note = add(root,'p','','note')
    note.setAttribute('role','status')
    const on = (node,type,fn) => node.addEventListener(type,fn,{signal})
    let choice = typeof prefs?.voice === 'string' ? prefs.voice : ''
    function enabled() { return running && toggle.checked && voices.length > 0 && !signal.aborted }
    function publish() {
      document.dispatchEvent(new CustomEvent('tab-dictation:reading-config',
        {detail:JSON.stringify({enabled:enabled(),auto:mode?.value==='auto',rules:enabled() ? rules : []})}))
    }
    function display() {
      skip.disabled = !current
      clear.disabled = !current && !queue.length
      status.textContent = !supported ? '此浏览器不支持语音朗读。' :
        !voices.length ? '未找到本机声音，请在系统中安装语音包。' :
        !toggle.checked ? '朗读已关闭' : !running ? '开启麦克风后开始监听' :
        speaking && (current || queue.length) ? '检测到说话，已暂停朗读 · 等待 ' + queue.length + ' 条' :
        current ? '正在朗读 · ' + current.origin + ' · 等待 ' + queue.length + ' 条' : '等待朗读'
    }
    // Keep the current utterance in the native queue. Re-enqueuing would
    // repeat its spoken prefix, and pause/resume affect the entire synthesizer.
    function pause() {
      if (!current || synth.paused) return
      try {
        pausedByUs = true
        synth.pause()
      } catch {
        pausedByUs = false
        note.textContent = '此浏览器无法暂停当前朗读。'
      }
    }
    function resume() {
      if (!pausedByUs) return
      pausedByUs = false
      try { synth.resume() }
      catch { note.textContent = '无法继续朗读，请检查系统声音和播放权限。' }
    }
    // Expose no text or voice identity. Pending, cancelled and paused
    // utterances must not engage the microphone's speaker-echo guard.
    function playing() {
      // A pause request may fail. Keep guarding until the browser reports
      // silence rather than assuming the request stopped the speaker.
      return !!current?.started && synth.speaking!==false && !synth.paused
    }
    function activity(voice) {
      if (!running || signal.aborted || speaking === voice) return
      speaking = voice
      if (!enabled() && !current?.confirmation && !queue[0]?.confirmation) return
      if (speaking) pause()
      else resume()
      next()
    }
    function next() {
      if (speaking || current || !queue.length || !running || !voices.length || signal.aborted) return display()
      if (queue[0].confirmation && !document.getElementById?.('command-speak')?.checked) {
        queue.shift()
        return next()
      }
      if (!enabled() && !queue[0].confirmation) return display()
      const item = queue.shift()
      // Native pause affects the entire synthesizer. Use short resumable
      // phrases in insert mode for voices that never report word boundaries.
      let chunk=item.text
      if (!item.confirmation && priority?.value==='insert') {
        const first=Array.from(item.text).slice(0,42).join('')
        const punctuation=first.match(/^.*?[。！？!?；;，,\n]|\S.*?\.(?=\s)/u)
        const cut=first.lastIndexOf(' ')
        chunk=punctuation?.[0] || (first.length<item.text.length && cut>14 ? first.slice(0,cut) : first)
      }
      const tail=item.text.slice(chunk.length).trimStart()
      const u = new SpeechSynthesisUtterance(chunk)
      const lang = /[ぁ-ヿ]/.test(item.text) ? 'ja' : /[一-鿿]/.test(item.text) ? 'zh' : 'en'
      u.voice = voices.find(v=>v.voiceURI === choice) || voices.find(v=>v.lang.startsWith(lang)) || voices[0]
      u.lang = u.voice.lang
      current = {origin:item.origin, utterance:u, confirmation:item.confirmation,item,offset:0}
      u.onboundary = event => {
        if (current?.utterance===u && Number.isInteger(event.charIndex) && event.charIndex<chunk.length)
          current.offset=Math.max(current.offset,event.charIndex)
      }
      // A speech edge may arrive between speak() and native playback.
      u.onstart = () => {
        if (current?.utterance !== u) return
        current.started = true
        if (speaking && synth.paused === false) pause()
      }
      u.onend = u.onerror = event => {
        if (current?.utterance !== u) return
        if (event?.type === 'error') note.textContent = '朗读失败，请检查系统声音和播放权限。'
        if (tail && event?.type!=='error') queue.unshift({...item,text:tail})
        current = null
        next()
      }
      display()
      try { synth.speak(u) } catch { u.onerror({type:'error'}) }
    }
    function cancel(all) {
      if (all) queue.length = 0
      if (current) {
        current = null
        synth.cancel()
      }
      // Some engines keep their global paused flag even after cancellation.
      if (synth?.paused === false) pausedByUs = false
      else resume()
      next()
    }
    function updateVoices() {
      voices = supported ? synth.getVoices().filter(v=>v.localService === true) : []
      voice.replaceChildren()
      add(voice,'option','自动选择本机声音').value = ''
      for (const v of voices) add(voice,'option',v.name + ' · ' + v.lang).value = v.voiceURI
      voice.value = voices.some(v => v.voiceURI === choice) ? choice : ''
      voice.disabled = !voices.length
      if (!voices.length) cancel(true)
      display()
      publish()
    }
    function persist() {
      note.textContent = ''
      try { localStorage.setItem(key, JSON.stringify({enabled:toggle.checked,priority:priority?.value,mode:mode?.value,voice:choice,rules})) }
      catch { note.textContent = '无法保存设置，本次页面内仍可使用。' }
    }
    function save() {
      persist()
      cancel(true)
      publish()
    }
    function atLimit(origin, rule) {
      if (rules.filter(r => r !== rule && r.enabled && r.origin === origin).length < 8) return false
      note.textContent = '该网站已有 8 条启用的规则，请先停用一条。'
      return true
    }
    function draw() {
      list.replaceChildren()
      for (const rule of rules) {
        const row = add(list,'div')
        const input = check(row,rule.origin + ' · ' + rule.selector +
          (rule.initial ? ' · 含已有内容' : ' · 仅新增'),'',rule.enabled)
        input.onchange = () => {
          if (input.checked && atLimit(rule.origin,rule)) { input.checked = false; return }
          rule.enabled = input.checked
          save()
        }
        button(row,'删除','',() => { rules.splice(rules.indexOf(rule),1); draw(); save() })
      }
    }
    on(form,'submit',event => {
      event.preventDefault()
      const origin = site.value.trim().replace(/\/$/,'')
      const css = selector.value.trim()
      if (!exact(origin)) { note.textContent = '请输入完整 HTTPS 来源，不含路径或参数。'; return }
      if (!valid(css)) { note.textContent = '请使用单个 CSS 选择器，不含逗号、花括号、:has()、:visited 或伪元素。'; return }
      let rule = rules.find(r=>r.origin === origin && r.selector === css)
      if (atLimit(origin,rule)) return
      if (!rule) {
        if (rules.length >= 32) { note.textContent = '最多保存 32 条规则。'; return }
        rule = {id:'rule-' + crypto.randomUUID(),origin,selector:css}
        rules.push(rule)
      }
      rule.initial = initial.checked
      rule.enabled = true
      draw()
      save()
      site.value = selector.value = ''
      initial.checked = false
    })
    function parse(event) {
      try { return JSON.parse(event.detail) } catch { return null }
    }
    on(document,'tab-dictation:reading-picked',event => {
      const msg = parse(event)
      if (!running || !exact(msg?.origin) || !valid(msg.selector)) return
      site.value = msg.origin
      selector.value = msg.selector
      initial.checked = false
      note.textContent = '已选取区域，保存规则后可在下次自动监听。'
    })
    on(document,'tab-dictation:read',event => {
      if (!enabled()) return
      const msg = parse(event)
      if (!exact(msg?.origin) || typeof msg.id !== 'string' || typeof msg.text !== 'string' ||
          !msg.text.trim() || msg.text.length > 4096) return
      if (!(mode?.value==='auto' && /^auto-[\w-]{1,72}$/.test(msg.id)) && !/^manual-[\w-]{1,72}$/.test(msg.id) &&
          !rules.some(r=>r.enabled && r.origin === msg.origin && r.id === msg.id)) return
      // A paused interruption must reserve a slot for the suspended utterance.
      const reserve=priority?.value==='insert' && (speaking || queue[0]?.confirmation) && current && !current.confirmation ? 1 : 0
      if (priority?.value!=='interrupt' && queue.length+reserve>=maxWaiting) return
      const item={origin:msg.origin,text:msg.text}
      if (priority?.value==='queue' || !priority) {
        queue.push(item)
        return next()
      }
      if (priority.value==='interrupt') {
        for(let i=queue.length-1;i>=0;i--) if (!queue[i].confirmation) queue.splice(i,1)
      } else if (current && !current.confirmation) {
        const rest=current.item.text.slice(current.offset).trimStart()
        if (rest) queue.unshift({...current.item,text:rest})
      }
      if (queue.length>=maxWaiting && (speaking || current?.confirmation || queue[0]?.confirmation)) return
      const index=queue.findIndex(entry=>!entry.confirmation)
      queue.splice(index<0?queue.length:index,0,item)
      if (current && !current.confirmation) cancel(false)
      else next()
    })
    on(toggle,'change',save)
    on(voice,'change',() => { choice = voice.value; save() })
    if (supported) on(synth,'voiceschanged',updateVoices)
    on(document,'tab-dictation:reading-ready',publish)
    const speakCheck=document.getElementById?.('command-speak')
    if (speakCheck) on(speakCheck,'change',()=>{
      if (speakCheck.checked) return
      for (let i=queue.length-1;i>=0;i--) if (queue[i].confirmation) queue.splice(i,1)
      if (current?.confirmation) cancel(false)
    })
    function confirm() {
      if (!running || !speakCheck?.checked || !voices.length || signal.aborted || queue.length>=maxWaiting) return
      queue.unshift({text:'指令已处理',origin:'语音指令',confirmation:true})
      next()
    }
    function stop() { running = speaking = false; cancel(true); publish() }
    signal.addEventListener('abort',stop,{once:true})
    draw()
    updateVoices()
    return { start() { running = true; updateVoices() }, playing, activity, confirm, stop }
  }
  window.TabDictationReading = {mount}
})()
