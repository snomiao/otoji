// Keep the microphone and log visible while navigating the settings.
(() => {
  let dispose
  function connect(key) {
    const entries=document.getElementById('capability-list')
    if (!entries) return
    const entry=[...entries.querySelectorAll('[data-connect]')].find(node=>node.dataset.connect===key)
    const dialog=document.getElementById('connector-guide')
    if (!entry || !dialog) return
    if (entries.contains(document.activeElement)) document.getElementById('capability-trigger').focus({preventScroll:true})
    if (dialog.open) dialog.close()
    if (key==='script') {
      document.getElementById('connection-status').click()
      return
    }
    if (!entries.hidden) document.getElementById('capability-trigger').click()
    document.getElementById('connector-title').textContent=entry.getAttribute('aria-label')
    for (const section of dialog.querySelectorAll('[data-guide]')) section.hidden=section.dataset.guide!==key
    dialog.showModal()
    dialog.scrollTop=0
  }
  function mount({signal}) {
    dispose?.()
    const body = document.body
    const main = body.querySelector('main')
    const mic = main?.querySelector('.panel')
    const log = main?.querySelector('.log-panel')
    if (!mic || !log || signal.aborted) return
    const lifetime = new AbortController()
    const on = (node,type,fn) => node?.addEventListener(type,fn,{signal:lifetime.signal})
    const guide=document.getElementById('connector-guide')
    for (const button of main.querySelectorAll('#capability-list [data-connect]')) {
      on(button,'click',()=>connect(button.dataset.connect))
    }
    on(document.getElementById('connector-close'),'click',()=>guide.close())
    on(document.getElementById('connector-script'),'click',()=>connect('script'))
    on(guide,'click',event=>{
      if (event.target!==guide) return
      const rect=guide.getBoundingClientRect()
      if (event.clientX<rect.left || event.clientX>rect.right ||
          event.clientY<rect.top || event.clientY>rect.bottom) guide.close()
    })
    const localURL=document.getElementById('connector-url')
    const error=document.getElementById('connector-error')
    on(localURL,'input',()=>{error.textContent=''})
    on(document.getElementById('connector-local'),'submit',event=>{
      event.preventDefault()
      let url
      try { url=new URL(localURL.value) } catch {}
      if (!url || !['http:','https:'].includes(url.protocol) ||
          !['localhost','127.0.0.1','[::1]'].includes(url.hostname) ||
          url.username || url.password || url.search || url.hash) {
        error.textContent='请输入本机 HTTP 或 HTTPS 地址，仅支持 localhost、127.0.0.1 和 [::1]，不含凭据、查询参数或片段。'
        localURL.focus()
        return
      }
      window.open(url.href,'_blank','noopener,noreferrer')
    })
    const restore = [mic,log].map(card => {
      const marker = document.createComment('dashboard')
      card.before(marker)
      main.before(card)
      return () => marker.replaceWith(card)
    })
    // Keep each native select as the source of truth for existing settings,
    // form restoration and hot updates. Model menus have separate multi-select logic.
    function singleChoice(id) {
      const select=document.getElementById(id)
      if(!select?.showPopover || select.hidden)return
      const button=document.createElement('button'), menu=document.createElement('div')
      const label=select.labels?.[0]
      const title=select.getAttribute('aria-label') || label?.textContent.trim() || id
      button.type='button'
      button.className='model-trigger single-trigger'
      button.id=id+'-trigger'
      button.setAttribute('aria-haspopup','listbox')
      button.setAttribute('aria-expanded','false')
      menu.id=id+'-menu'
      menu.className='model-menu single-menu'
      menu.popover='auto'
      menu.setAttribute('role','listbox')
      menu.setAttribute('aria-label',title)
      menu.setAttribute('data-no-dictation','')
      menu.setAttribute('data-no-reading','')
      button.setAttribute('aria-controls',menu.id)
      button.popoverTargetElement=menu
      select.hidden=true
      select.after(button,menu)
      const open=()=>menu.matches(':popover-open')
      function position(){
        if(!open())return
        const r=button.getBoundingClientRect()
        const top=r.top-10,bottom=innerHeight-r.bottom-10
        const above=bottom<menu.scrollHeight && top>bottom
        menu.style.maxHeight=Math.max(96,above?top:bottom)+'px'
        menu.style.top=Math.max(5,above?r.top-menu.offsetHeight-4:r.bottom+4)+'px'
        menu.style.left=Math.max(6,Math.min(innerWidth-menu.offsetWidth-6,r.left))+'px'
      }
      function sync(){
        const value=select.selectedOptions[0]?.textContent || ''
        button.textContent=value
        button.title=value
        button.disabled=select.disabled
        button.setAttribute('aria-label',title+' · '+value)
        for(const item of menu.children){
          const option=select.options[item.dataset.index]
          item.setAttribute('aria-selected',String(option.selected))
          item.disabled=option.disabled
          item.textContent=option.textContent
        }
      }
      for(const option of select.options){
        const item=document.createElement('button')
        item.type='button'
        item.dataset.index=option.index
        item.setAttribute('role','option')
        item.tabIndex=-1
        on(item,'click',()=>{
          if (select.disabled || option.disabled)return
          menu.hidePopover()
          if(!option.selected){
            select.value=option.value
            select.dispatchEvent(new Event('input',{bubbles:true}))
            select.dispatchEvent(new Event('change',{bubbles:true}))
          }
          sync()
          button.focus({preventScroll:true})
        })
        menu.append(item)
      }
      const selected=()=>menu.querySelector('[aria-selected=true]:enabled') || menu.querySelector(':enabled')
      on(menu,'toggle',()=>{
        button.setAttribute('aria-expanded',String(open()))
        if(open()){sync();position();selected()?.focus({preventScroll:true})}
      })
      on(button,'keydown',event=>{
        if(!['ArrowDown','ArrowUp'].includes(event.key))return
        event.preventDefault()
        if(!open())menu.showPopover()
      })
      on(menu,'keydown',event=>{
        const key=event.key
        if(key==='Tab'){menu.hidePopover();button.focus();return}
        if(!['ArrowDown','ArrowUp','Home','End'].includes(key))return
        event.preventDefault()
        const choices=[...menu.querySelectorAll('button:enabled')]
        const index=choices.indexOf(document.activeElement)
        choices[key==='Home'?0:key==='End'?choices.length-1:(index+(key==='ArrowDown'?1:-1)+choices.length)%choices.length]?.focus()
      })
      const watch=new MutationObserver(sync)
      watch.observe(select,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','selected']})
      on(document,'change',()=>queueMicrotask(sync))
      on(window,'resize',position)
      document.addEventListener('scroll',position,{capture:true,signal:lifetime.signal})
      restore.push(()=>{watch.disconnect();button.remove();menu.remove();select.hidden=false})
      sync()
    }
    for(const id of ['polish-range','words-rule','sleep-mode','name-style','reply-mode','reply-priority'])singleChoice(id)
    // Relocate the live settings only for the lifetime of the modal. The
    // userscript and microphone page retain their original nodes and listeners.
    function bindDialog(id,settings=id) {
      const config = main.querySelector('#' + id + '-config')
      const panel = main.querySelector('#' + settings + '-settings')
      const dialog = body.querySelector('#' + id + '-dialog')
      if (!config || !panel || !dialog) return
      let anchor
      function restorePanel() {
        if (dialog.open || !anchor) return
        anchor.replaceWith(panel)
        anchor = null
        config.setAttribute('aria-expanded','false')
      }
      function closePanel() {
        if (dialog.open) dialog.close()
        restorePanel()
      }
      on(config,'click',() => {
        if (dialog.open) return
        restorePanel()
        anchor = document.createComment(id + '-settings')
        panel.before(anchor)
        dialog.appendChild(panel)
        try {
          dialog.showModal()
          dialog.scrollTop = 0
          config.setAttribute('aria-expanded','true')
        } catch {
          restorePanel()
          panel.scrollIntoView({block:'start'})
        }
      })
      on(dialog.querySelector('#' + id + '-close'),'click',closePanel)
      on(dialog,'close',restorePanel)
      on(dialog,'click',event => {
        if (event.target !== dialog) return
        const rect = dialog.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) closePanel()
      })
      restore.push(closePanel)
    }
    bindDialog('reply','reading')
    bindDialog('words')
    bindDialog('wake')
    bindDialog('adapter')
    const nav = document.createElement('nav')
    nav.id = 'screen-nav'
    nav.setAttribute('aria-label','听写设置导航')
    main.before(nav)
    body.classList.add('td-screen')
    const items = [
      ['模型','.intro'], ['连接','.guide'], ['热词','#words-config'],
      ['润稿','#polish-settings'], ['发送','.send-settings'],
      ['朗读','#reply-mode'], ['唤醒','#wake-settings'], ['指令','#adapter-settings'], ['试写','#test']
    ].map(([label,selector]) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      nav.appendChild(btn)
      const item = {btn,selector}
      on(btn,'click',() => {
        if (selector==='#adapter-settings') return main.querySelector('#adapter-config')?.click()
        if (selector==='#reply-mode') return main.querySelector('#reply-config')?.click()
        if (selector==='#words-config') return main.querySelector('#words-config')?.click()
        const panel = item.panel
        if (!panel || panel.hidden) return
        if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1
        panel.focus({preventScroll:true})
        main.scrollTop += panel.getBoundingClientRect().top - main.getBoundingClientRect().top
        btn.scrollIntoView({block:'nearest',inline:'nearest'})
      })
      return item
    })
    function highlight() {
      const top = main.getBoundingClientRect().top
      let active
      for (const item of items) {
        if (item.btn.hidden) continue
        if (!active || item.panel.getBoundingClientRect().top <= top + 16) active = item
      }
      for (const item of items) {
        if (item === active) item.btn.setAttribute('aria-current','location')
        else item.btn.removeAttribute('aria-current')
      }
    }
    function refresh() {
      for (const item of items) {
        const node = main.querySelector(item.selector)
        item.panel = item.selector === '#test' ? node?.closest('section') : node
        item.btn.hidden = !item.panel || item.panel.hidden
      }
      highlight()
    }
    const observer = new MutationObserver(refresh)
    // User scripts may insert or remove #td-catalog after dashboard setup.
    observer.observe(main,{childList:true})
    for (const node of main.children) observer.observe(node,{attributes:true,attributeFilter:['hidden']})
    const viewport = window.visualViewport
    function fit() {
      const height = Math.floor(viewport?.height || window.innerHeight)
      body.style.setProperty('--screen-height',height + 'px')
      body.classList.toggle('td-short',height < 600)
      body.classList.toggle('td-keyboard',height < 390)
      if (main.contains(document.activeElement)) document.activeElement.scrollIntoView({block:'nearest'})
    }
    on(viewport,'resize',fit)
    on(window,'resize',fit)
    on(main,'scroll',highlight)
    fit()
    refresh()
    dispose = () => {
      lifetime.abort()
      if (guide?.open) guide.close()
      observer.disconnect()
      nav.remove()
      for (const reset of restore) reset()
      body.style.removeProperty('--screen-height')
      body.classList.remove('td-screen','td-short','td-keyboard')
      dispose = null
    }
    on(signal,'abort',dispose)
  }
  window.TabDictationScreen = {mount,connect}
})()

// Own only the controls. The audio session decides when each transition is safe.
window.mountSleep = function mountSleep(document,onChange) {
  const field = id => document.getElementById('sleep-'+id)
  const dialog = field('dialog')
  if (!dialog) return
  const controller = new AbortController()
  const listen = (id,type,fn) => field(id).addEventListener(type,fn,{signal:controller.signal})
  const defaults = {enabled:true,mode:'auto',light:15,deep:300,off:0,vad:'auto',threshold:.5,
    pre:500,post:200,voice:true,focus:true,click:true,words:'小音小音,Otoji Otoji',tones:true,memory:true}
  const key = 'otoji.sleep.v1'
  let values = {...defaults}
  const browser=document.documentElement.dataset.browser==='true'
  const get = () => ({...values,
    off:values.mode==='privacy'?0:values.off,
    deep:browser?values.deep:0,
    memory:browser && values.memory
  })
  function validate(id,raw) {
    const input = field(id)
    const fallback = defaults[id]
    if (input.type==='checkbox') return typeof raw==='boolean' ? raw : fallback
    if (input.options) return [...input.options].some(o=>o.value===raw) ? raw : fallback
    if (id==='words') return raw.split(/[,，、]/).map(w=>w.trim()).filter(Boolean).join(',') || fallback
    if (raw==='' || !Number.isFinite(Number(raw))) return fallback
    const step=Number(input.step)
    const rounded=Math.round(Number(raw)/step)*step
    return Math.max(Number(input.min),Math.min(Number(input.max),Number(rounded.toFixed(2))))
  }
  try {
    const stored=JSON.parse(localStorage.getItem(key))
    if (stored) for (const id of Object.keys(defaults)) {
      if (id!=='words') values[id]=validate(id,stored[id])
    }
  } catch { /* Session settings remain available when storage is blocked. */ }
  function render() {
    const {mode,enabled}=values
    const privacy=mode==='privacy', wake=mode==='wake', always=mode==='always'
    const inactive=!enabled || always
    for (const [id,value] of Object.entries(values)) {
      if (typeof value==='boolean') field(id).checked=value
      else field(id).value=value
    }
    field('level').textContent=values.threshold.toFixed(2)
    field('timers').hidden=inactive
    field('light-label').textContent=privacy?'关麦':wake?'等待唤醒词':'浅眠'
    const deep=browser && !privacy && !wake
    field('deep-row').hidden=!deep
    field('off-row').hidden=privacy
    field('timer-hint').hidden=privacy
    field('timer-hint').textContent='从最后一次说话起算。'+(deep?'深眠和关麦':'关麦')+'填 0 可停用，关麦后需手动开麦。'
    field('detector').hidden=inactive
    field('triggers').hidden=inactive||privacy
    field('voice-row').hidden=field('focus-row').hidden=wake
    field('words-row').hidden=field('words-hint').hidden=!wake
    field('memory-row').hidden=inactive||!deep
    const info={
      auto:'浅眠时麦克风保持开启，暂停发送音频。'+(deep?'深眠时尝试释放浏览器模型。':''),
      eco:'缩短静音等待时间。'+(deep?'深眠后需要重新加载模型。':''),
      always:'开麦期间持续识别，不自动休眠。',
      privacy:'静音达到设定时长后关闭麦克风。需手动重新开麦。',
      wake:'请单独说出唤醒词，等唤醒后再说正文。休眠时仍会向所选 ASR 发送音频，按定稿文字匹配，不释放模型。'
    }
    field('policy').textContent=enabled?info[mode]:'休眠规则已关闭。勾选主面板的休眠规则后生效。'
  }
  function apply() {
    render()
    // Never persist the user's private wake phrases.
    const {words,...settings}=values
    try {
      localStorage.setItem(key,JSON.stringify(settings))
      field('save').textContent='更改立即生效'
    } catch {
      field('save').textContent='浏览器存储不可用，设置仅在本页生效'
    }
    onChange(get())
  }
  for (const id of Object.keys(defaults)) {
    listen(id,'change',event=>{
      const input=event.target
      values[id]=validate(id,input.type==='checkbox'?input.checked:input.value)
      if (id==='mode' && (values.mode==='auto'||values.mode==='eco')) {
        values.light=values.mode==='eco'?5:defaults.light
        values.deep=values.mode==='eco'?60:defaults.deep
      }
      apply()
    })
  }
  listen('threshold','input',()=>{field('level').textContent=Number(field('threshold').value).toFixed(2)})
  listen('config','click',()=>{
    if (dialog.open) return
    dialog.showModal()
    dialog.scrollTop=0
    field('config').setAttribute('aria-expanded','true')
  })
  listen('close','click',()=>dialog.close())
  listen('dialog','close',()=>field('config').setAttribute('aria-expanded','false'))
  listen('dialog','click',e=>{
    if (e.target!==dialog) return
    const r=dialog.getBoundingClientRect()
    if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close()
  })
  listen('wake','click',()=>onChange(get(),'wake'))
  listen('reset','click',()=>{
    values={...defaults}
    field('mode').value=values.mode
    field('mode').dispatchEvent(new Event('change',{bubbles:true}))
  })
  function status(label) {
    field('status').textContent=label||''
    field('state').textContent=label||'未休眠'
    field('wake').hidden=!label
  }
  render()
  status('')
  return {get,status,destroy(){
    controller.abort()
    if (dialog.open) dialog.close()
    field('config').setAttribute('aria-expanded','false')
  }}
}
