// Keep the microphone and log visible while navigating the settings.
(() => {
  let dispose
  // Use one left anchor for single, multiple and connector menus.
  function positionMenu(button,menu){
    const r=button.getBoundingClientRect()
    const edge=6, gap=4, width=document.documentElement.clientWidth
    const rowRight=button.closest('.step')?.getBoundingClientRect().right ?? r.right
    menu.style.width=Math.min(width-edge*2,Math.max(316,rowRight-r.left))+'px'
    const roomAbove=r.top-edge-gap, roomBelow=innerHeight-r.bottom-edge-gap
    const above=roomBelow<Math.min(menu.scrollHeight+2,330) && roomAbove>roomBelow
    menu.style.maxHeight=Math.max(60,above?roomAbove:roomBelow)+'px'
    menu.style.left=Math.max(edge,Math.min(r.left,width-menu.offsetWidth-edge))+'px'
    menu.style.top=Math.max(edge,above?r.top-menu.offsetHeight-gap:r.bottom+gap)+'px'
  }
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
  // The management session outlives settings remounts and never enters the dictation relay.
  function mountAccess() {
    const data=document.documentElement.dataset
    const el=id=>document.getElementById('access-'+id)
    const open=el('open'), panel=el('panel')
    if (!open || !panel || open.dataset.bound ||
      (data.browser==='true' && ['otoji.org','www.otoji.org'].includes(location.hostname))) return
    const host=new URL('./',location.href)
    const endpoint=new URL('admin',host)
    endpoint.protocol=host.protocol==='https:'?'wss:':'ws:'
    const message=el('message'), body=el('body'), login=el('login'), add=el('add')
    const resources={page:'页面访问',download:'模型下载',compute:'服务端计算'}
    const audiences={private:'仅管理员',lan:data.ingress==='private'?'私网代理及局域网':'局域网直连',users:'指定用户',public:'公开'}
    const errors={invalid_credentials:'用户名或密码错误。',rate_limited:'尝试过多，请稍后再试。',
      forbidden:'无权操作，请重新登录。',invalid_request:'请检查用户名、密码长度和开放范围。',unknown_user:'用户已变更，请重新连接。'}
    let busy=false, users=[]
    open.dataset.bound='1'
    open.hidden=false
    const kind=data.offlineJr==='true'?'离线副本':data.browser==='true'?'静态站点':
      data.ingress==='private'?'私网代理':data.ingress==='proxy'?'反向代理':'自部署服务'
    open.title=kind+' · '+host.href+(data.managed==='true'?' · 已启用访问管理':' · 未启用访问管理')
    el('host').textContent=host.href+' · 模型下载提供浏览器版 SenseVoice。'
    if(data.ingress==='proxy')el('host').textContent+=' 普通反向代理不视为局域网。建议选择指定用户。'
    function request(payload) {
      return new Promise((resolve,reject)=>{
        const socket=new WebSocket(endpoint)
        const timer=setTimeout(()=>{socket.close(); reject()},12000)
        socket.onopen=()=>socket.send(JSON.stringify(payload))
        socket.onmessage=e=>{
          try { resolve(JSON.parse(e.data)) } catch { reject() }
          socket.close()
        }
        socket.onclose=()=>{clearTimeout(timer); reject()}
        socket.onerror=()=>reject()
      })
    }
    async function session(value) {
      const response=await fetch(new URL('access-session',host),{credentials:'same-origin',mode:'same-origin',
        redirect:'error',cache:'no-store',headers:{'X-OTOJI-Session':value},signal:AbortSignal.timeout(10000)})
      if (!response.ok || !(await response.json()).ok) throw Error()
    }
    function node(tag,text) {
      const n=document.createElement(tag)
      n.textContent=text
      return n
    }
    function policy(resource,rule) {
      const form=document.createElement('form'), select=document.createElement('select')
      select.setAttribute('aria-label',resources[resource]+'开放范围')
      for (const [value,title] of Object.entries(audiences)) select.add(new Option(title,value))
      select.value=rule.audience
      const list=node('div',users.length?'':'请先添加用户。')
      for (const name of users) {
        const label=node('label',name), input=document.createElement('input')
        input.type='checkbox'
        input.value=name
        input.checked=rule.users.includes(name)
        label.prepend(input)
        list.append(label)
      }
      select.onchange=()=>{list.hidden=select.value!=='users'}
      select.onchange()
      form.append(node('span',resources[resource]),select,node('button','保存'),list)
      form.onsubmit=e=>{
        e.preventDefault()
        if (select.value==='public' && !confirm('所有能连接此服务的人都将获得「'+resources[resource]+'」权限，确认公开？')) return
        run({action:'set_policy',resource,audience:select.value,users:Array.from(list.querySelectorAll(':checked'),i=>i.value)})
      }
      return form
    }
    const download=el('download')
    download.onclick=()=>{
      if(download.disabled)return
      download.disabled=true
      const worker=new Worker(new URL('offline-model.js?v=mirror',host))
      const finish=ok=>{
        worker.terminate()
        download.disabled=false
        download.textContent=ok?'已缓存 SenseVoice · 228 MB':'下载失败，请检查共享文件与权限后重试'
      }
      worker.onmessage=({data})=>{
        if(data.done||data.failed)finish(data.done)
        else download.textContent='缓存中 · '+data.percent+'%'
      }
      worker.onerror=()=>finish(false)
    }
    function render(state) {
      download.hidden=!state.allowed.download
      users=state.users||[]
      el('identity').textContent=state.username ? state.username+(state.admin?' · 管理员':'') : '访客'
      el('rights').textContent=Object.entries(resources).map(([k,title])=>title+(state.allowed[k]?' ✓':' ×')).join('　')
      login.hidden=!!state.username
      el('logout').hidden=!state.username
      el('admin').hidden=!state.admin
      el('policies').replaceChildren()
      el('accounts').replaceChildren()
      body.hidden=false
      if (!state.admin) return
      for (const key of Object.keys(resources)) el('policies').append(policy(key,state.policies[key]))
      for (const username of users) {
        const row=document.createElement('div'), remove=node('button','删除')
        row.className='line'
        remove.onclick=()=>{
          if (confirm('确认删除账号「'+username+'」及其访问权限？')) run({action:'delete_user',username})
        }
        row.append(node('span',username),remove)
        el('accounts').append(row)
      }
    }
    async function run(payload) {
      if (busy) return
      busy=body.disabled=true
      el('retry').hidden=true
      message.textContent='正在连接…'
      const action=payload.action
      try {
        let result=await request(payload)
        if (action==='logout') { await session('logout') }
        if (!result.ok) {
          if (result.error==='forbidden') {body.hidden=true; el('retry').hidden=false}
          message.textContent=errors[result.error]||'操作失败，请重新连接。'
          return
        }
        if (action==='login') {
          if (!result.token) throw Error()
          await session(result.token)
          const verified=await request({action:'status'})
          if (!verified.ok || !verified.username || verified.username!==result.username) throw Error()
          result=verified
        }
        render(result)
        message.textContent=action==='status'?'':action==='login'?'已登录。':action==='logout'?'已退出。':'已保存。'
      } catch {
        body.hidden=true
        el('retry').hidden=false
        message.textContent='无法确认操作结果，请检查服务和站点 Cookie 后重新连接。'
      } finally { busy=body.disabled=false }
    }
    for (const form of [login,add]) form.onsubmit=e=>{
      e.preventDefault()
      const [name,password]=form.querySelectorAll('input')
      const username=name.value.trim()
      if (form===add && users.includes(username) && !confirm('重置「'+username+'」的密码并注销其所有会话？')) return
      run({action:form===login?'login':'set_user',username,password:password.value})
      password.value=''
    }
    el('logout').onclick=()=>run({action:'logout'})
    el('retry').onclick=()=>run({action:'status'})
    panel.onclose=()=>{login.reset(); add.reset()}
    open.onclick=()=>{
      panel.showModal()
      if (data.browser==='true' || data.offlineJr==='true') {
        el('host').textContent=kind+' · '+host.href
        message.textContent='当前页面没有连接管理服务。静态站点可在反向代理中设置访问权限。'
        return
      }
      if (data.managed!=='true') {
        message.textContent='未启用访问管理。请在服务端设置 OTOJI_ADMIN_USERNAME 和 OTOJI_ADMIN_PASSWORD 后启动服务。'
        return
      }
      body.hidden=true
      run({action:'status'})
    }
  }
  mountAccess()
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
        positionMenu(button,menu)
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
      ['朗读','#reply-mode'], ['唤醒','#wake-settings'], ['指令','#adapter-settings']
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
        item.panel = node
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
  window.TabDictationScreen = {mount,connect,positionMenu}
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

// GENERATED NOTES BUNDLE · run bun run build:notes to regenerate
/*
The MIT License (MIT)

Copyright (c) 2023
  - Kevin Jahns <kevin.jahns@protonmail.com>.
  - Chair of Computer Science 5 (Databases & Information Systems), RWTH Aachen University, Germany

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

The MIT License (MIT)

Copyright (c) 2019 Kevin Jahns <kevin.jahns@protonmail.com>.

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
;(()=>{var{defineProperty:Ze,getOwnPropertyNames:ci,getOwnPropertyDescriptor:li}=Object,ai=Object.prototype.hasOwnProperty;function hi(t){return this[t]}var di=(t)=>{var e=(rr??=new WeakMap).get(t),n;if(e)return e;if(e=Ze({},"__esModule",{value:!0}),t&&typeof t==="object"||typeof t==="function"){for(var r of ci(t))if(!ai.call(e,r))Ze(e,r,{get:hi.bind(t,r),enumerable:!(n=li(t,r))||n.enumerable})}return rr.set(t,e),e},rr;var ui=(t)=>t;function fi(t,e){this[t]=ui.bind(null,e)}var pi=(t,e)=>{for(var n in e)Ze(t,n,{get:e[n],enumerable:!0,configurable:!0,set:fi.bind(e,n)})};var oc={};pi(oc,{mount:()=>oi,notebook:()=>ii,quietNotes:()=>Qn});var O=()=>new Map,se=(t)=>{let e=O();return t.forEach((n,r)=>{e.set(r,n)}),e},et=(t,e,n)=>{let r=t.get(e);if(r===void 0)t.set(e,r=n());return r},sr=(t,e)=>{let n=[];for(let[r,s]of t)n.push(e(s,r));return n},ir=(t,e)=>{for(let[n,r]of t)if(e(r,n))return!0;return!1};var W=()=>new Set;var ie=(t)=>t[t.length-1];var or=(t,e)=>{for(let n=0;n<e.length;n++)t.push(e[n])},nt=Array.from,oe=(t,e)=>{for(let n=0;n<t.length;n++)if(!e(t[n],n,t))return!1;return!0},Nt=(t,e)=>{for(let n=0;n<t.length;n++)if(e(t[n],n,t))return!0;return!1};var cr=(t,e)=>{let n=Array(t);for(let r=0;r<t;r++)n[r]=e(r,n);return n};var Z=Array.isArray;class ce{constructor(){this._observers=O()}on(t,e){return et(this._observers,t,W).add(e),e}once(t,e){let n=(...r)=>{this.off(t,n),e(...r)};this.on(t,n)}off(t,e){let n=this._observers.get(t);if(n!==void 0){if(n.delete(e),n.size===0)this._observers.delete(t)}}emit(t,e){return nt((this._observers.get(t)||O()).values()).forEach((n)=>n(...e))}destroy(){this._observers=O()}}var V=Math.floor;var at=Math.abs;var le=(t,e)=>t<e?t:e,rt=(t,e)=>t>e?t:e;var lr=(t)=>t!==0?t<0:1/t<0;var Qe=1,Ye=2,he=4,de=8;var ar=32,ue=64,ft=128;var hr=31,tn=63,pt=127;var dr=2147483647;var{MAX_SAFE_INTEGER:en,MIN_SAFE_INTEGER:nn}=Number;var fr=Number.isInteger||((t)=>typeof t==="number"&&isFinite(t)&&V(t)===t);var{fromCharCode:sn,fromCodePoint:gi}=String,ac=sn(65535),mi=(t)=>t.toLowerCase(),wi=/^\s*/g,xi=(t)=>t.replace(wi,""),yi=/([A-Z])/g,on=(t,e)=>xi(t.replace(yi,(n)=>`${e}${mi(n)}`));var bi=(t)=>{let e=unescape(encodeURIComponent(t)),n=e.length,r=new Uint8Array(n);for(let s=0;s<n;s++)r[s]=e.codePointAt(s);return r},gt=typeof TextEncoder<"u"?new TextEncoder:null,ki=(t)=>gt.encode(t),gr=gt?ki:bi;var rn=typeof TextDecoder>"u"?null:new TextDecoder("utf-8",{fatal:!0,ignoreBOM:!0});if(rn&&rn.decode(new Uint8Array).length===1)rn=null;var mr=(t,e)=>cr(e,()=>t).join("");class wt{constructor(){this.cpos=0,this.cbuf=new Uint8Array(100),this.bufs=[]}}var fe=()=>new wt;var _i=(t)=>{let e=t.cpos;for(let n=0;n<t.bufs.length;n++)e+=t.bufs[n].length;return e};var z=(t)=>{let e=new Uint8Array(_i(t)),n=0;for(let r=0;r<t.bufs.length;r++){let s=t.bufs[r];e.set(s,n),n+=s.length}return e.set(new Uint8Array(t.cbuf.buffer,0,t.cpos),n),e},Si=(t,e)=>{let n=t.cbuf.length;if(n-t.cpos<e)t.bufs.push(new Uint8Array(t.cbuf.buffer,0,t.cpos)),t.cbuf=new Uint8Array(rt(n,e)*2),t.cpos=0},U=(t,e)=>{let n=t.cbuf.length;if(t.cpos===n)t.bufs.push(t.cbuf),t.cbuf=new Uint8Array(n*2),t.cpos=0;t.cbuf[t.cpos++]=e};var pe=U;var x=(t,e)=>{while(e>pt)U(t,ft|pt&e),e=V(e/128);U(t,pt&e)},ge=(t,e)=>{let n=lr(e);if(n)e=-e;U(t,(e>tn?ft:0)|(n?ue:0)|tn&e),e=V(e/64);while(e>0)U(t,(e>pt?ft:0)|pt&e),e=V(e/128)},ln=new Uint8Array(30000),Ei=ln.length/3,Ii=(t,e)=>{if(e.length<Ei){let n=gt.encodeInto(e,ln).written||0;x(t,n);for(let r=0;r<n;r++)U(t,ln[r])}else N(t,gr(e))},Ti=(t,e)=>{let n=unescape(encodeURIComponent(e)),r=n.length;x(t,r);for(let s=0;s<r;s++)U(t,n.codePointAt(s))},ht=gt&&gt.encodeInto?Ii:Ti;var me=(t,e)=>{let n=t.cbuf.length,r=t.cpos,s=le(n-r,e.length),i=e.length-s;if(t.cbuf.set(e.subarray(0,s),r),t.cpos+=s,i>0)t.bufs.push(t.cbuf),t.cbuf=new Uint8Array(rt(n*2,i)),t.cbuf.set(e.subarray(s)),t.cpos=i},N=(t,e)=>{x(t,e.byteLength),me(t,e)},an=(t,e)=>{Si(t,e);let n=new DataView(t.cbuf.buffer,t.cpos,e);return t.cpos+=e,n},Ui=(t,e)=>an(t,4).setFloat32(0,e,!1),Ci=(t,e)=>an(t,8).setFloat64(0,e,!1),Ai=(t,e)=>an(t,8).setBigInt64(0,e,!1);var wr=new DataView(new ArrayBuffer(4)),Di=(t)=>(wr.setFloat32(0,t),wr.getFloat32(0)===t),mt=(t,e)=>{switch(typeof e){case"string":U(t,119),ht(t,e);break;case"number":if(fr(e)&&at(e)<=dr)U(t,125),ge(t,e);else if(Di(e))U(t,124),Ui(t,e);else U(t,123),Ci(t,e);break;case"bigint":U(t,122),Ai(t,e);break;case"object":if(e===null)U(t,126);else if(Z(e)){U(t,117),x(t,e.length);for(let n=0;n<e.length;n++)mt(t,e[n])}else if(e instanceof Uint8Array)U(t,116),N(t,e);else{U(t,118);let n=Object.keys(e);x(t,n.length);for(let r=0;r<n.length;r++){let s=n[r];ht(t,s),mt(t,e[s])}}break;case"boolean":U(t,e?120:121);break;default:U(t,127)}};class we extends wt{constructor(t){super();this.w=t,this.s=null,this.count=0}write(t){if(this.s===t)this.count++;else{if(this.count>0)x(this,this.count-1);this.count=1,this.w(this,t),this.s=t}}}var xr=(t)=>{if(t.count>0){if(ge(t.encoder,t.count===1?t.s:-t.s),t.count>1)x(t.encoder,t.count-2)}};class xt{constructor(){this.encoder=new wt,this.s=0,this.count=0}write(t){if(this.s===t)this.count++;else xr(this),this.count=1,this.s=t}toUint8Array(){return xr(this),z(this.encoder)}}var yr=(t)=>{if(t.count>0){let e=t.diff*2+(t.count===1?0:1);if(ge(t.encoder,e),t.count>1)x(t.encoder,t.count-2)}};class Mt{constructor(){this.encoder=new wt,this.s=0,this.count=0,this.diff=0}write(t){if(this.diff===t-this.s)this.s=t,this.count++;else yr(this),this.count=1,this.diff=t-this.s,this.s=t}toUint8Array(){return yr(this),z(this.encoder)}}class hn{constructor(){this.sarr=[],this.s="",this.lensE=new xt}write(t){if(this.s+=t,this.s.length>19)this.sarr.push(this.s),this.s="";this.lensE.write(t.length)}toUint8Array(){let t=new wt;return this.sarr.push(this.s),this.s="",ht(t,this.sarr.join("")),me(t,this.lensE.toUint8Array()),z(t)}}var H=(t)=>Error(t),j=()=>{throw H("Method unimplemented")},F=()=>{throw H("Unexpected case")};var dc=crypto.subtle,kr=crypto.getRandomValues.bind(crypto);var dn=()=>kr(new Uint32Array(1))[0];var vi=[1e7]+-1000+-4000+-8000+-100000000000,_r=()=>vi.replace(/[018]/g,(t)=>(t^dn()&15>>t/4).toString(16));var xe=Date.now;var un=(t)=>new Promise(t);var pc=Promise.all.bind(Promise);var fn=(t)=>t===void 0?null:t;class Er{constructor(){this.map=new Map}setItem(t,e){this.map.set(t,e)}getItem(t){return this.map.get(t)}}var Ir=new Er,Mi=!0;try{if(typeof window<"u"&&typeof localStorage<"u"&&localStorage)Ir=localStorage,Mi=!1}catch(t){}var Tr=Ir;var dt=Symbol("Equality"),ye=(t,e)=>t===e||!!t?.[dt]?.(e)||!1;var Ur=(t)=>typeof t==="object",{assign:Cr,keys:Vi}=Object;var Ar=(t,e)=>{for(let n in t)e(t[n],n)};var Rt=(t)=>Vi(t).length;var Dr=(t)=>{for(let e in t)return!1;return!0},yt=(t,e)=>{for(let n in t)if(!e(t[n],n))return!1;return!0},Vt=(t,e)=>Object.prototype.hasOwnProperty.call(t,e),gn=(t,e)=>t===e||Rt(t)===Rt(e)&&yt(t,(n,r)=>(n!==void 0||Vt(e,r))&&ye(e[r],n)),$i=Object.freeze,mn=(t)=>{for(let e in t){let n=t[e];if(typeof n==="object"||typeof n==="function")mn(t[e])}return $i(t)};var jt=(t,e,n=0)=>{try{for(;n<t.length;n++)t[n](...e)}finally{if(n<t.length)jt(t,e,n+1)}};var $t=(t,e)=>{if(t===e)return!0;if(t==null||e==null||t.constructor!==e.constructor&&(t.constructor||Object)!==(e.constructor||Object))return!1;if(t[dt]!=null)return t[dt](e);switch(t.constructor){case ArrayBuffer:t=new Uint8Array(t),e=new Uint8Array(e);case Uint8Array:{if(t.byteLength!==e.byteLength)return!1;for(let n=0;n<t.length;n++)if(t[n]!==e[n])return!1;break}case Set:{if(t.size!==e.size)return!1;for(let n of t)if(!e.has(n))return!1;break}case Map:{if(t.size!==e.size)return!1;for(let n of t.keys())if(!e.has(n)||!$t(t.get(n),e.get(n)))return!1;break}case void 0:case Object:if(Rt(t)!==Rt(e))return!1;for(let n in t)if(!Vt(t,n)||!$t(t[n],e[n]))return!1;break;case Array:if(t.length!==e.length)return!1;for(let n=0;n<t.length;n++)if(!$t(t[n],e[n]))return!1;break;default:return!1}return!0},Br=(t,e)=>e.includes(t);var Ft=typeof process<"u"&&process.release&&/node|io\.js/.test(process.release.name)&&Object.prototype.toString.call(typeof process<"u"?process:0)==="[object process]";var gc=typeof navigator<"u"?/Mac/.test(navigator.platform):!1,G,ji=[],Fi=()=>{if(G===void 0)if(Ft){G=O();let t=process.argv,e=null;for(let n=0;n<t.length;n++){let r=t[n];if(r[0]==="-"){if(e!==null)G.set(e,"");e=r}else if(e!==null)G.set(e,r),e=null;else ji.push(r)}if(e!==null)G.set(e,"")}else if(typeof location==="object")G=O(),(location.search||"?").slice(1).split("&").forEach((t)=>{if(t.length!==0){let[e,n]=t.split("=");G.set(`--${on(e,"-")}`,n),G.set(`-${on(e,"-")}`,n)}});else G=O();return G},yn=(t)=>Fi().has(t);var qt=(t)=>Ft?fn(process.env[t.toUpperCase().replaceAll("-","_")]):fn(Tr.getItem(t));var vr=(t)=>yn("--"+t)||qt(t)!==null,Or=vr("production"),qi=Ft&&Br(process.env.FORCE_COLOR,["true","1","2"]),Nr=qi||!yn("--no-colors")&&!vr("no-color")&&(!Ft||process.stdout.isTTY)&&(!Ft||yn("--color")||qt("COLORTERM")!==null||(qt("TERM")||"").includes("color"));class Lr{constructor(t,e){this.left=t,this.right=e}}var J=(t,e)=>new Lr(t,e);var kn=(t)=>t.next()>=0.5,be=(t,e,n)=>V(t.next()*(n+1-e)+e);var _n=(t,e,n)=>V(t.next()*(n+1-e)+e);var Sn=(t,e,n)=>_n(t,e,n);var Hi=(t)=>sn(Sn(t,97,122)),Mr=(t,e=0,n=20)=>{let r=Sn(t,e,n),s="";for(let i=0;i<r;i++)s+=Hi(t);return s};var ke=(t,e)=>e[Sn(t,0,e.length-1)];var Ji=Symbol("0schema");class Vr{constructor(){this._rerrs=[]}extend(t,e,n,r=null){this._rerrs.push({path:t,expected:e,has:n,message:r})}toString(){let t=[];for(let e=this._rerrs.length-1;e>0;e--){let n=this._rerrs[e];t.push(mr(" ",(this._rerrs.length-e)*2)+`${n.path!=null?`[${n.path}] `:""}${n.has} doesn't match ${n.expected}. ${n.message}`)}return t.join(`
`)}}var En=(t,e)=>{if(t===e)return!0;if(t==null||e==null||t.constructor!==e.constructor)return!1;if(t[dt])return ye(t,e);if(Z(t))return oe(t,(n)=>Nt(e,(r)=>En(n,r)));else if(Ur(t))return yt(t,(n,r)=>En(n,e[r]));return!1};class A{static _dilutes=!1;extends(t){let[e,n]=[this.shape,t.shape];if(this.constructor._dilutes)[n,e]=[e,n];return En(e,n)}equals(t){return this.constructor===t.constructor&&$t(this.shape,t.shape)}[Ji](){return!0}[dt](t){return this.equals(t)}validate(t){return this.check(t)}check(t,e){j()}get nullable(){return St(this,De)}get optional(){return new In(this)}cast(t){return Rr(t,this),t}expect(t){return Rr(t,this),t}}class Ee extends A{constructor(t,e){super();this.shape=t,this._c=e}check(t,e=void 0){let n=t?.constructor===this.shape&&(this._c==null||this._c(t));return!n&&e?.extend(null,this.shape.name,t?.constructor.name,t?.constructor!==this.shape?"Constructor match failed":"Check failed"),n}}var S=(t,e=null)=>new Ee(t,e),wc=S(Ee);class Ie extends A{constructor(t){super();this.shape=t}check(t,e){let n=this.shape(t);return!n&&e?.extend(null,"custom prop",t?.constructor.name,"failed to check custom prop"),n}}var I=(t)=>new Ie(t),xc=S(Ie);class Ht extends A{constructor(t){super();this.shape=t}check(t,e){let n=this.shape.some((r)=>r===t);return!n&&e?.extend(null,this.shape.join(" | "),t.toString()),n}}var Te=(...t)=>new Ht(t),$r=S(Ht),Ki=RegExp.escape||((t)=>t.replace(/[().|&,$^[\]]/g,(e)=>"\\"+e)),jr=(t)=>{if(_t.check(t))return[Ki(t)];if($r.check(t))return t.shape.map((e)=>e+"");if(Pr.check(t))return["[+-]?\\d+.?\\d*"];if(Wr.check(t))return[".*"];if(_e.check(t))return t.shape.map(jr).flat(1);F()};class Fr extends A{constructor(t){super();this.shape=t,this._r=new RegExp("^"+t.map(jr).map((e)=>`(${e.join("|")})`).join("")+"$")}check(t,e){let n=this._r.exec(t)!=null;return!n&&e?.extend(null,this._r.toString(),t.toString(),"String doesn't match string template."),n}}var yc=S(Fr),Pi=Symbol("optional");class In extends A{constructor(t){super();this.shape=t}check(t,e){let n=t===void 0||this.shape.check(t);return!n&&e?.extend(null,"undefined (optional)","()"),n}get[Pi](){return!0}}var Wi=S(In);class Tn extends A{check(t,e){return e?.extend(null,"never",typeof t),!1}}var bc=new Tn,kc=S(Tn);class Ue extends A{constructor(t,e=!1){super();this.shape=t,this._isPartial=e}static _dilutes=!0;get partial(){return new Ue(this.shape,!0)}check(t,e){if(t==null)return e?.extend(null,"object","null"),!1;return yt(this.shape,(n,r)=>{let s=this._isPartial&&!Vt(t,r)||n.check(t[r],e);return!s&&e?.extend(r.toString(),n.toString(),typeof t[r],"Object property does not match"),s})}}var Zi=(t)=>new Ue(t),Xi=S(Ue),Qi=I((t)=>t!=null&&(t.constructor===Object||t.constructor==null));class Un extends A{constructor(t,e){super();this.shape={keys:t,values:e}}check(t,e){return t!=null&&yt(t,(n,r)=>{let s=this.shape.keys.check(r,e);return!s&&e?.extend(r+"","Record",typeof t,s?"Key doesn't match schema":"Value doesn't match value"),s&&this.shape.values.check(n,e)})}}var qr=(t,e)=>new Un(t,e),Yi=S(Un);class Cn extends A{constructor(t){super();this.shape=t}check(t,e){return t!=null&&yt(this.shape,(n,r)=>{let s=n.check(t[r],e);return!s&&e?.extend(r.toString(),"Tuple",typeof n),s})}}var to=(...t)=>new Cn(t),_c=S(Cn);class An extends A{constructor(t){super();this.shape=t.length===1?t[0]:new Ce(t)}check(t,e){let n=Z(t)&&oe(t,(r)=>this.shape.check(r));return!n&&e?.extend(null,"Array",""),n}}var zr=(...t)=>new An(t),eo=S(An),no=I((t)=>Z(t));class Dn extends A{constructor(t,e){super();this.shape=t,this._c=e}check(t,e){let n=t instanceof this.shape&&(this._c==null||this._c(t));return!n&&e?.extend(null,this.shape.name,t?.constructor.name),n}}var ro=(t,e=null)=>new Dn(t,e),Sc=S(Dn),so=ro(A);class Hr extends A{constructor(t){super();this.len=t.length-1,this.args=to(...t.slice(-1)),this.res=t[this.len]}check(t,e){let n=t.constructor===Function&&t.length<=this.len;return!n&&e?.extend(null,"function",typeof t),n}}var io=S(Hr),oo=I((t)=>typeof t==="function");class Gr extends A{constructor(t){super();this.shape=t}check(t,e){let n=oe(this.shape,(r)=>r.check(t,e));return!n&&e?.extend(null,"Intersectinon",typeof t),n}}var Ec=S(Gr,(t)=>t.shape.length>0);class Ce extends A{static _dilutes=!0;constructor(t){super();this.shape=t}check(t,e){let n=Nt(this.shape,(r)=>r.check(t,e));return e?.extend(null,"Union",typeof t),n}}var St=(...t)=>t.findIndex((e)=>_e.check(e))>=0?St(...t.map((e)=>zt(e)).map((e)=>_e.check(e)?e.shape:[e]).flat(1)):t.length===1?t[0]:new Ce(t),_e=S(Ce),Jr=()=>!0,Se=I(Jr),co=S(Ie,(t)=>t.shape===Jr),Bn=I((t)=>typeof t==="bigint"),lo=I((t)=>t===Bn),Kr=I((t)=>typeof t==="symbol"),Ic=I((t)=>t===Kr),kt=I((t)=>typeof t==="number"),Pr=I((t)=>t===kt),_t=I((t)=>typeof t==="string"),Wr=I((t)=>t===_t),Ae=I((t)=>typeof t==="boolean"),ao=I((t)=>t===Ae),Zr=Te(void 0),Tc=S(Ht,(t)=>t.shape.length===1&&t.shape[0]===void 0),Uc=Te(void 0);var De=Te(null),ho=S(Ht,(t)=>t.shape.length===1&&t.shape[0]===null),Cc=S(Uint8Array),Ac=S(Ee,(t)=>t.shape===Uint8Array),uo=St(kt,_t,De,Zr,Bn,Ae,Kr),Dc=(()=>{let t=zr(Se),e=qr(_t,Se),n=St(kt,_t,De,Ae,t,e);return t.shape=n,e.shape.values=n,n})(),zt=(t)=>{if(so.check(t))return t;else if(Qi.check(t)){let e={};for(let n in t)e[n]=zt(t[n]);return Zi(e)}else if(no.check(t))return St(...t.map(zt));else if(uo.check(t))return Te(t);else if(oo.check(t))return S(t);F()},Rr=Or?()=>{}:(t,e)=>{let n=new Vr;if(!e.check(t,n))throw H(`Expected value to be of type ${e.constructor.name}.
${n.toString()}`)};class Xr{constructor(t){this.patterns=[],this.$state=t}if(t,e){return this.patterns.push({if:zt(t),h:e}),this}else(t){return this.if(Se,t)}done(){return(t,e)=>{for(let n=0;n<this.patterns.length;n++){let r=this.patterns[n];if(r.if.check(t))return r.h(t,e)}throw H("Unhandled pattern")}}}var fo=(t)=>new Xr(t),Qr=fo(Se).if(Pr,(t,e)=>be(e,nn,en)).if(Wr,(t,e)=>Mr(e)).if(ao,(t,e)=>kn(e)).if(lo,(t,e)=>BigInt(be(e,nn,en))).if(_e,(t,e)=>bt(e,ke(e,t.shape))).if(Xi,(t,e)=>{let n={};for(let r in t.shape){let s=t.shape[r];if(Wi.check(s)){if(kn(e))continue;s=s.shape}n[r]=Qr(s,e)}return n}).if(eo,(t,e)=>{let n=[],r=_n(e,0,42);for(let s=0;s<r;s++)n.push(bt(e,t.shape));return n}).if($r,(t,e)=>ke(e,t.shape)).if(ho,(t,e)=>null).if(io,(t,e)=>{let n=bt(e,t.res);return()=>n}).if(co,(t,e)=>bt(e,ke(e,[kt,_t,De,Zr,Bn,Ae,zr(kt),qr(St("a","b","c"),kt)]))).if(Yi,(t,e)=>{let n={},r=be(e,0,3);for(let s=0;s<r;s++){let i=bt(e,t.shape.keys),o=bt(e,t.shape.values);n[i]=o}return n}).done(),bt=(t,e)=>Qr(zt(e),t);var ut=typeof document<"u"?document:{};var Bc=I((t)=>t.nodeType===xo);var vc=typeof DOMParser<"u"?new DOMParser:null;var Oc=I((t)=>t.nodeType===go);var Nc=I((t)=>t.nodeType===mo);var Yr=(t)=>sr(t,(e,n)=>`${n}:${e};`).join("");var{ELEMENT_NODE:go,TEXT_NODE:mo,CDATA_SECTION_NODE:Lc,COMMENT_NODE:Mc,DOCUMENT_NODE:wo,DOCUMENT_TYPE_NODE:Rc,DOCUMENT_FRAGMENT_NODE:xo}=ut,Vc=I((t)=>t.nodeType===wo);var K=Symbol;var Gt=K(),Jt=K(),vn=K(),On=K(),Nn=K(),Kt=K(),Ln=K(),Et=K(),Mn=K(),ts=(t)=>{if(t.length===1&&t[0]?.constructor===Function)t=t[0]();let e=[],n=[],r=0;for(;r<t.length;r++){let s=t[r];if(s===void 0)break;else if(s.constructor===String||s.constructor===Number)e.push(s);else if(s.constructor===Object)break}if(r>0)n.push(e.join(""));for(;r<t.length;r++){let s=t[r];if(!(s instanceof Symbol))n.push(s)}return n};var $c=xe();var _o={[Gt]:J("font-weight","bold"),[Jt]:J("font-weight","normal"),[vn]:J("color","blue"),[Nn]:J("color","green"),[On]:J("color","grey"),[Kt]:J("color","red"),[Ln]:J("color","purple"),[Et]:J("color","orange"),[Mn]:J("color","black")},So=(t)=>{if(t.length===1&&t[0]?.constructor===Function)t=t[0]();let e=[],n=[],r=O(),s=[],i=0;for(;i<t.length;i++){let o=t[i],c=_o[o];if(c!==void 0)r.set(c.left,c.right);else{if(o===void 0)break;if(o.constructor===String||o.constructor===Number){let a=Yr(r);if(i>0||a.length>0)e.push("%c"+o),n.push(a);else e.push(o)}else break}}if(i>0)s=n,s.unshift(e.join(""));for(;i<t.length;i++){let o=t[i];if(!(o instanceof Symbol))s.push(o)}return s},es=Nr?So:ts,ns=(...t)=>{console.log(...es(t)),rs.forEach((e)=>e.print(t))},Rn=(...t)=>{console.warn(...es(t)),t.unshift(Et),rs.forEach((e)=>e.print(t))};var rs=W();var ss=(t)=>({[Symbol.iterator](){return this},next:t}),is=(t,e)=>ss(()=>{let n;do n=t.next();while(!n.done&&!e(n.value));return n}),Be=(t,e)=>ss(()=>{let{done:n,value:r}=t.next();return{done:n,value:n?void 0:e(r)}});class Fn{constructor(t,e){this.clock=t,this.len=e}}class Yt{constructor(){this.clients=new Map}}var Tt=(t,e,n)=>e.clients.forEach((r,s)=>{let i=t.doc.store.clients.get(s);if(i!=null){let o=i[i.length-1],c=o.id.clock+o.length;for(let a=0,d=r[a];a<r.length&&d.clock<c;d=r[++a])Ds(t,i,d.clock,d.len,n)}}),To=(t,e)=>{let n=0,r=t.length-1;while(n<=r){let s=V((n+r)/2),i=t[s],o=i.clock;if(o<=e){if(e<o+i.len)return s;n=s+1}else r=s-1}return null},te=(t,e)=>{let n=t.clients.get(e.client);return n!==void 0&&To(n,e.clock)!==null},qn=(t)=>{t.clients.forEach((e)=>{e.sort((s,i)=>s.clock-i.clock);let n,r;for(n=1,r=1;n<e.length;n++){let s=e[r-1],i=e[n];if(s.clock+s.len>=i.clock)e[r-1]=new Fn(s.clock,rt(s.len,i.clock+i.len-s.clock));else{if(r<n)e[r]=i;r++}}e.length=r})},os=(t)=>{let e=new Yt;for(let n=0;n<t.length;n++)t[n].clients.forEach((r,s)=>{if(!e.clients.has(s)){let i=r.slice();for(let o=n+1;o<t.length;o++)or(i,t[o].clients.get(s)||[]);e.clients.set(s,i)}});return qn(e),e},zn=(t,e,n,r)=>{et(t.clients,e,()=>[]).push(new Fn(n,r))},Uo=()=>new Yt;var Co=(t,e)=>{x(t.restEncoder,e.clients.size),nt(e.clients.entries()).sort((n,r)=>r[0]-n[0]).forEach(([n,r])=>{t.resetDsCurVal(),x(t.restEncoder,n);let s=r.length;x(t.restEncoder,s);for(let i=0;i<s;i++){let o=r[i];t.writeDsClock(o.clock),t.writeDsLen(o.len)}})};var bs=dn;class it extends ce{constructor({guid:t=_r(),collectionid:e=null,gc:n=!0,gcFilter:r=()=>!0,meta:s=null,autoLoad:i=!1,shouldLoad:o=!0}={}){super();this.gc=n,this.gcFilter=r,this.clientID=bs(),this.guid=t,this.collectionid=e,this.share=new Map,this.store=new Cs,this._transaction=null,this._transactionCleanups=[],this.subdocs=new Set,this._item=null,this.shouldLoad=o,this.autoLoad=i,this.meta=s,this.isLoaded=!1,this.isSynced=!1,this.isDestroyed=!1,this.whenLoaded=un((a)=>{this.on("load",()=>{this.isLoaded=!0,a(this)})});let c=()=>un((a)=>{let d=(l)=>{if(l===void 0||l===!0)this.off("sync",d),a()};this.on("sync",d)});this.on("sync",(a)=>{if(a===!1&&this.isSynced)this.whenSynced=c();if(this.isSynced=a===void 0||a===!0,this.isSynced&&!this.isLoaded)this.emit("load",[this])}),this.whenSynced=c()}load(){let t=this._item;if(t!==null&&!this.shouldLoad)b(t.parent.doc,(e)=>{e.subdocsLoaded.add(this)},null,!0);this.shouldLoad=!0}getSubdocs(){return this.subdocs}getSubdocGuids(){return new Set(nt(this.subdocs).map((t)=>t.guid))}transact(t,e=null){return b(this,t,e)}get(t,e=T){let n=et(this.share,t,()=>{let s=new e;return s._integrate(this,null),s}),r=n.constructor;if(e!==T&&r!==e)if(r===T){let s=new e;s._map=n._map,n._map.forEach((i)=>{for(;i!==null;i=i.left)i.parent=s}),s._start=n._start;for(let i=s._start;i!==null;i=i.right)i.parent=s;return s._length=n._length,this.share.set(t,s),s._integrate(this,null),s}else throw Error(`Type with the name ${t} has already been defined with a different constructor`);return n}getArray(t=""){return this.get(t,Wt)}getText(t=""){return this.get(t,ze)}getMap(t=""){return this.get(t,Fe)}getXmlElement(t=""){return this.get(t,Qt)}getXmlFragment(t=""){return this.get(t,Ut)}toJSON(){let t={};return this.share.forEach((e,n)=>{t[n]=e.toJSON()}),t}destroy(){this.isDestroyed=!0,nt(this.subdocs).forEach((e)=>e.destroy());let t=this._item;if(t!==null){this._item=null;let e=t.content;e.doc=new it({guid:this.guid,...e.opts,shouldLoad:!1}),e.doc._item=t,b(t.parent.doc,(n)=>{let r=e.doc;if(!t.deleted)n.subdocsAdded.add(r);n.subdocsRemoved.add(this)},null,!0)}this.emit("destroyed",[!0]),this.emit("destroy",[this]),super.destroy()}}class ks{constructor(){this.restEncoder=fe()}toUint8Array(){return z(this.restEncoder)}resetDsCurVal(){}writeDsClock(t){x(this.restEncoder,t)}writeDsLen(t){x(this.restEncoder,t)}}class _s extends ks{writeLeftID(t){x(this.restEncoder,t.client),x(this.restEncoder,t.clock)}writeRightID(t){x(this.restEncoder,t.client),x(this.restEncoder,t.clock)}writeClient(t){x(this.restEncoder,t)}writeInfo(t){pe(this.restEncoder,t)}writeString(t){ht(this.restEncoder,t)}writeParentInfo(t){x(this.restEncoder,t?1:0)}writeTypeRef(t){x(this.restEncoder,t)}writeLen(t){x(this.restEncoder,t)}writeAny(t){mt(this.restEncoder,t)}writeBuf(t){N(this.restEncoder,t)}writeJSON(t){ht(this.restEncoder,JSON.stringify(t))}writeKey(t){ht(this.restEncoder,t)}}class Ss{constructor(){this.restEncoder=fe(),this.dsCurrVal=0}toUint8Array(){return z(this.restEncoder)}resetDsCurVal(){this.dsCurrVal=0}writeDsClock(t){let e=t-this.dsCurrVal;this.dsCurrVal=t,x(this.restEncoder,e)}writeDsLen(t){if(t===0)F();x(this.restEncoder,t-1),this.dsCurrVal+=t}}class Es extends Ss{constructor(){super();this.keyMap=new Map,this.keyClock=0,this.keyClockEncoder=new Mt,this.clientEncoder=new xt,this.leftClockEncoder=new Mt,this.rightClockEncoder=new Mt,this.infoEncoder=new we(pe),this.stringEncoder=new hn,this.parentInfoEncoder=new we(pe),this.typeRefEncoder=new xt,this.lenEncoder=new xt}toUint8Array(){let t=fe();return x(t,0),N(t,this.keyClockEncoder.toUint8Array()),N(t,this.clientEncoder.toUint8Array()),N(t,this.leftClockEncoder.toUint8Array()),N(t,this.rightClockEncoder.toUint8Array()),N(t,z(this.infoEncoder)),N(t,this.stringEncoder.toUint8Array()),N(t,z(this.parentInfoEncoder)),N(t,this.typeRefEncoder.toUint8Array()),N(t,this.lenEncoder.toUint8Array()),me(t,z(this.restEncoder)),z(t)}writeLeftID(t){this.clientEncoder.write(t.client),this.leftClockEncoder.write(t.clock)}writeRightID(t){this.clientEncoder.write(t.client),this.rightClockEncoder.write(t.clock)}writeClient(t){this.clientEncoder.write(t)}writeInfo(t){this.infoEncoder.write(t)}writeString(t){this.stringEncoder.write(t)}writeParentInfo(t){this.parentInfoEncoder.write(t?1:0)}writeTypeRef(t){this.typeRefEncoder.write(t)}writeLen(t){this.lenEncoder.write(t)}writeAny(t){mt(this.restEncoder,t)}writeBuf(t){N(this.restEncoder,t)}writeJSON(t){mt(this.restEncoder,t)}writeKey(t){let e=this.keyMap.get(t);if(e===void 0)this.keyClockEncoder.write(this.keyClock++),this.stringEncoder.write(t);else this.keyClockEncoder.write(e)}}var Ao=(t,e,n,r)=>{r=rt(r,e[0].id.clock);let s=Q(e,r);x(t.restEncoder,e.length-s),t.writeClient(n),x(t.restEncoder,r);let i=e[s];i.write(t,r-i.id.clock);for(let o=s+1;o<e.length;o++)e[o].write(t,0)},Do=(t,e,n)=>{let r=new Map;n.forEach((s,i)=>{if(v(e,i)>s)r.set(i,s)}),Hn(e).forEach((s,i)=>{if(!n.has(i))r.set(i,0)}),x(t.restEncoder,r.size),nt(r.entries()).sort((s,i)=>i[0]-s[0]).forEach(([s,i])=>{Ao(t,e.clients.get(s),s,i)})};var Bo=(t,e)=>Do(t,e.doc.store,e.beforeState);class Is{constructor(){this.l=[]}}var cs=()=>new Is,ls=(t,e)=>t.l.push(e),as=(t,e)=>{let n=t.l,r=n.length;if(t.l=n.filter((s)=>e!==s),r===t.l.length)console.error("[yjs] Tried to remove event handler that doesn't exist.")},Ts=(t,e,n)=>jt(t.l,[e,n]);class Pt{constructor(t,e){this.client=t,this.clock=e}}var ve=(t,e)=>t===e||t!==null&&e!==null&&t.client===e.client&&t.clock===e.clock,k=(t,e)=>new Pt(t,e);var vo=(t)=>{for(let[e,n]of t.doc.share.entries())if(n===t)return e;throw F()},Ve=(t,e)=>{while(e!==null){if(e.parent===t)return!0;e=e.parent._item}return!1};class Us{constructor(t,e){this.ds=t,this.sv=e}}var Oo=(t,e)=>new Us(t,e),Xc=Oo(Uo(),new Map);var It=(t,e)=>e===void 0?!t.deleted:e.sv.has(t.id.client)&&(e.sv.get(t.id.client)||0)>t.id.clock&&!te(e.ds,t.id),$n=(t,e)=>{let n=et(t.meta,$n,W),r=t.doc.store;if(!n.has(e))e.sv.forEach((s,i)=>{if(s<v(r,i))L(t,k(i,s))}),Tt(t,e.ds,(s)=>{}),n.add(e)};class Cs{constructor(){this.clients=new Map,this.pendingStructs=null,this.pendingDs=null}}var Hn=(t)=>{let e=new Map;return t.clients.forEach((n,r)=>{let s=n[n.length-1];e.set(r,s.id.clock+s.length)}),e},v=(t,e)=>{let n=t.clients.get(e);if(n===void 0)return 0;let r=n[n.length-1];return r.id.clock+r.length},As=(t,e)=>{let n=t.clients.get(e.id.client);if(n===void 0)n=[],t.clients.set(e.id.client,n);else{let r=n[n.length-1];if(r.id.clock+r.length!==e.id.clock)throw F()}n.push(e)},Q=(t,e)=>{let n=0,r=t.length-1,s=t[r],i=s.id.clock;if(i===e)return r;let o=V(e/(i+s.length-1)*r);while(n<=r){if(s=t[o],i=s.id.clock,i<=e){if(e<i+s.length)return o;n=o+1}else r=o-1;o=V((n+r)/2)}throw F()},No=(t,e)=>{let n=t.clients.get(e.client);return n[Q(n,e.clock)]},Le=No,jn=(t,e,n)=>{let r=Q(e,n),s=e[r];if(s.id.clock<n&&s instanceof _)return e.splice(r+1,0,ti(t,s,n-s.id.clock)),r+1;return r},L=(t,e)=>{let n=t.doc.store.clients.get(e.client);return n[jn(t,n,e.clock)]},hs=(t,e,n)=>{let r=e.clients.get(n.client),s=Q(r,n.clock),i=r[s];if(n.clock!==i.id.clock+i.length-1&&i.constructor!==X)r.splice(s+1,0,ti(t,i,n.clock-i.id.clock+1));return i},Lo=(t,e,n)=>{let r=t.clients.get(e.id.client);r[Q(r,e.id.clock)]=n},Ds=(t,e,n,r,s)=>{if(r===0)return;let i=n+r,o=jn(t,e,n),c;do{if(c=e[o++],i<c.id.clock+c.length)jn(t,e,i);s(c)}while(o<e.length&&e[o].id.clock<i)};class Bs{constructor(t,e,n){this.doc=t,this.deleteSet=new Yt,this.beforeState=Hn(t.store),this.afterState=new Map,this.changed=new Map,this.changedParentTypes=new Map,this._mergeStructs=[],this.origin=e,this.meta=new Map,this.local=n,this.subdocsAdded=new Set,this.subdocsRemoved=new Set,this.subdocsLoaded=new Set,this._needFormattingCleanup=!1}}var ds=(t,e)=>{if(e.deleteSet.clients.size===0&&!ir(e.afterState,(n,r)=>e.beforeState.get(r)!==n))return!1;return qn(e.deleteSet),Bo(t,e),Co(t,e.deleteSet),!0},us=(t,e,n)=>{let r=e._item;if(r===null||r.id.clock<(t.beforeState.get(r.id.client)||0)&&!r.deleted)et(t.changed,e,W).add(n)},Me=(t,e)=>{let n=t[e],r=t[e-1],s=e;for(;s>0;n=r,r=t[--s-1]){if(r.deleted===n.deleted&&r.constructor===n.constructor){if(r.mergeWith(n)){if(n instanceof _&&n.parentSub!==null&&n.parent._map.get(n.parentSub)===n)n.parent._map.set(n.parentSub,r);continue}}break}let i=e-s;if(i)t.splice(e+1-i,i);return i},Mo=(t,e,n)=>{for(let[r,s]of t.clients.entries()){let i=e.clients.get(r);for(let o=s.length-1;o>=0;o--){let c=s[o],a=c.clock+c.len;for(let d=Q(i,c.clock),l=i[d];d<i.length&&l.id.clock<a;l=i[++d]){let h=i[d];if(c.clock+c.len<=h.id.clock)break;if(h instanceof _&&h.deleted&&!h.keep&&n(h))h.gc(e,!1)}}}},Ro=(t,e)=>{t.clients.forEach((n,r)=>{let s=e.clients.get(r);for(let i=n.length-1;i>=0;i--){let o=n[i],c=le(s.length-1,1+Q(s,o.clock+o.len-1));for(let a=c,d=s[a];a>0&&d.id.clock>=o.clock;d=s[a])a-=1+Me(s,a)}})};var vs=(t,e)=>{if(e<t.length){let n=t[e],r=n.doc,s=r.store,{deleteSet:i,_mergeStructs:o}=n;try{qn(i),n.afterState=Hn(n.doc.store),r.emit("beforeObserverCalls",[n,r]);let c=[];n.changed.forEach((a,d)=>c.push(()=>{if(d._item===null||!d._item.deleted)d._callObserver(n,a)})),c.push(()=>{n.changedParentTypes.forEach((a,d)=>{if(d._dEH.l.length>0&&(d._item===null||!d._item.deleted))c.push(()=>{a=a.filter((l)=>l.target._item===null||!l.target._item.deleted),a.forEach((l)=>{l.currentTarget=d,l._path=null}),a.sort((l,h)=>l.path.length-h.path.length),Ts(d._dEH,a,n)})}),c.push(()=>r.emit("afterTransaction",[n,r])),c.push(()=>{if(n._needFormattingCleanup)Jo(n)})}),jt(c,[])}finally{if(r.gc)Mo(i,s,r.gcFilter);Ro(i,s),n.afterState.forEach((l,h)=>{let u=n.beforeState.get(h)||0;if(u!==l){let f=s.clients.get(h),p=rt(Q(f,u),1);for(let g=f.length-1;g>=p;)g-=1+Me(f,g)}});for(let l=o.length-1;l>=0;l--){let{client:h,clock:u}=o[l].id,f=s.clients.get(h),p=Q(f,u);if(p+1<f.length){if(Me(f,p+1)>1)continue}if(p>0)Me(f,p)}if(!n.local&&n.afterState.get(r.clientID)!==n.beforeState.get(r.clientID))ns(Et,Gt,"[yjs] ",Jt,Kt,"Changed the client-id because another client seems to be using it."),r.clientID=bs();if(r.emit("afterTransactionCleanup",[n,r]),r._observers.has("update")){let l=new _s;if(ds(l,n))r.emit("update",[l.toUint8Array(),n.origin,r,n])}if(r._observers.has("updateV2")){let l=new Es;if(ds(l,n))r.emit("updateV2",[l.toUint8Array(),n.origin,r,n])}let{subdocsAdded:c,subdocsLoaded:a,subdocsRemoved:d}=n;if(c.size>0||d.size>0||a.size>0)c.forEach((l)=>{if(l.clientID=r.clientID,l.collectionid==null)l.collectionid=r.collectionid;r.subdocs.add(l)}),d.forEach((l)=>r.subdocs.delete(l)),r.emit("subdocs",[{loaded:a,added:c,removed:d},r,n]),d.forEach((l)=>l.destroy());if(t.length<=e+1)r._transactionCleanups=[],r.emit("afterAllTransactions",[r,t]);else vs(t,e+1)}}},b=(t,e,n=null,r=!0)=>{let s=t._transactionCleanups,i=!1,o=null;if(t._transaction===null){if(i=!0,t._transaction=new Bs(t,n,r),s.push(t._transaction),s.length===1)t.emit("beforeAllTransactions",[t]);t.emit("beforeTransaction",[t._transaction,t])}try{o=e(t._transaction)}finally{if(i){let c=t._transaction===s[0];if(t._transaction=null,c)vs(s,0)}}return o};class Os{constructor(t,e){this.insertions=e,this.deletions=t,this.meta=new Map}}var fs=(t,e,n)=>{Tt(t,n.deletions,(r)=>{if(r instanceof _&&e.scope.some((s)=>s===t.doc||Ve(s,r)))Zn(r,!1)})},ps=(t,e,n)=>{let r=null,{doc:s,scope:i}=t;b(s,(c)=>{while(e.length>0&&t.currStackItem===null){let a=s.store,d=e.pop(),l=new Set,h=[],u=!1;Tt(c,d.insertions,(f)=>{if(f instanceof _){if(f.redone!==null){let{item:p,diff:g}=ec(a,f.id);if(g>0)p=L(c,k(p.id.client,p.id.clock+g));f=p}if(!f.deleted&&i.some((p)=>p===c.doc||Ve(p,f)))h.push(f)}}),Tt(c,d.deletions,(f)=>{if(f instanceof _&&i.some((p)=>p===c.doc||Ve(p,f))&&!te(d.insertions,f.id))l.add(f)}),l.forEach((f)=>{u=ei(c,f,l,d.insertions,t.ignoreRemoteMapChanges,t)!==null||u});for(let f=h.length-1;f>=0;f--){let p=h[f];if(t.deleteFilter(p))p.delete(c),u=!0}t.currStackItem=u?d:null}c.changed.forEach((a,d)=>{if(a.has(null)&&d._searchMarker)d._searchMarker.length=0}),r=c},t);let o=t.currStackItem;if(o!=null){let c=r.changedParentTypes;t.emit("stack-item-popped",[{stackItem:o,type:n,changedParentTypes:c,origin:t},t]),t.currStackItem=null}return o};class Gn extends ce{constructor(t,{captureTimeout:e=500,captureTransaction:n=(c)=>!0,deleteFilter:r=()=>!0,trackedOrigins:s=new Set([null]),ignoreRemoteMapChanges:i=!1,doc:o=Z(t)?t[0].doc:t instanceof it?t:t.doc}={}){super();this.scope=[],this.doc=o,this.addToScope(t),this.deleteFilter=r,s.add(this),this.trackedOrigins=s,this.captureTransaction=n,this.undoStack=[],this.redoStack=[],this.undoing=!1,this.redoing=!1,this.currStackItem=null,this.lastChange=0,this.ignoreRemoteMapChanges=i,this.captureTimeout=e,this.afterTransactionHandler=(c)=>{if(!this.captureTransaction(c)||!this.scope.some((g)=>c.changedParentTypes.has(g)||g===this.doc)||!this.trackedOrigins.has(c.origin)&&(!c.origin||!this.trackedOrigins.has(c.origin.constructor)))return;let a=this.undoing,d=this.redoing,l=a?this.redoStack:this.undoStack;if(a)this.stopCapturing();else if(!d)this.clear(!1,!0);let h=new Yt;c.afterState.forEach((g,y)=>{let m=c.beforeState.get(y)||0,B=g-m;if(B>0)zn(h,y,m,B)});let u=xe(),f=!1;if(this.lastChange>0&&u-this.lastChange<this.captureTimeout&&l.length>0&&!a&&!d){let g=l[l.length-1];g.deletions=os([g.deletions,c.deleteSet]),g.insertions=os([g.insertions,h])}else l.push(new Os(c.deleteSet,h)),f=!0;if(!a&&!d)this.lastChange=u;Tt(c,c.deleteSet,(g)=>{if(g instanceof _&&this.scope.some((y)=>y===c.doc||Ve(y,g)))Zn(g,!0)});let p=[{stackItem:l[l.length-1],origin:c.origin,type:a?"redo":"undo",changedParentTypes:c.changedParentTypes},this];if(f)this.emit("stack-item-added",p);else this.emit("stack-item-updated",p)},this.destroy=this.destroy.bind(this),this.doc.on("afterTransaction",this.afterTransactionHandler),this.doc.on("destroy",this.destroy)}addToScope(t){let e=new Set(this.scope);t=Z(t)?t:[t],t.forEach((n)=>{if(!e.has(n)){if(e.add(n),n instanceof T?n.doc!==this.doc:n!==this.doc)Rn("[yjs#509] Not same Y.Doc");this.scope.push(n)}})}addTrackedOrigin(t){this.trackedOrigins.add(t)}removeTrackedOrigin(t){this.trackedOrigins.delete(t)}clear(t=!0,e=!0){if(t&&this.canUndo()||e&&this.canRedo())this.doc.transact((n)=>{if(t)this.undoStack.forEach((r)=>fs(n,this,r)),this.undoStack=[];if(e)this.redoStack.forEach((r)=>fs(n,this,r)),this.redoStack=[];this.emit("stack-cleared",[{undoStackCleared:t,redoStackCleared:e}])})}stopCapturing(){this.lastChange=0}undo(){this.undoing=!0;let t;try{t=ps(this,this.undoStack,"undo")}finally{this.undoing=!1}return t}redo(){this.redoing=!0;let t;try{t=ps(this,this.redoStack,"redo")}finally{this.redoing=!1}return t}canUndo(){return this.undoStack.length>0}canRedo(){return this.redoStack.length>0}destroy(){this.trackedOrigins.delete(this),this.doc.off("afterTransaction",this.afterTransactionHandler),this.doc.off("destroy",this.destroy),super.destroy()}}var gs="You must not compute changes after the event-handler fired.";class ee{constructor(t,e){this.target=t,this.currentTarget=t,this.transaction=e,this._changes=null,this._keys=null,this._delta=null,this._path=null}get path(){return this._path||(this._path=Vo(this.currentTarget,this.target))}deletes(t){return te(this.transaction.deleteSet,t.id)}get keys(){if(this._keys===null){if(this.transaction.doc._transactionCleanups.length===0)throw H(gs);let t=new Map,e=this.target;this.transaction.changed.get(e).forEach((r)=>{if(r!==null){let s=e._map.get(r),i,o;if(this.adds(s)){let c=s.left;while(c!==null&&this.adds(c))c=c.left;if(this.deletes(s))if(c!==null&&this.deletes(c))i="delete",o=ie(c.content.getContent());else return;else if(c!==null&&this.deletes(c))i="update",o=ie(c.content.getContent());else i="add",o=void 0}else if(this.deletes(s))i="delete",o=ie(s.content.getContent());else return;t.set(r,{action:i,oldValue:o})}}),this._keys=t}return this._keys}get delta(){return this.changes.delta}adds(t){return t.id.clock>=(this.transaction.beforeState.get(t.id.client)||0)}get changes(){let t=this._changes;if(t===null){if(this.transaction.doc._transactionCleanups.length===0)throw H(gs);let e=this.target,n=W(),r=W(),s=[];if(t={added:n,deleted:r,delta:s,keys:this.keys},this.transaction.changed.get(e).has(null)){let o=null,c=()=>{if(o)s.push(o)};for(let a=e._start;a!==null;a=a.right)if(a.deleted){if(this.deletes(a)&&!this.adds(a)){if(o===null||o.delete===void 0)c(),o={delete:0};o.delete+=a.length,r.add(a)}}else if(this.adds(a)){if(o===null||o.insert===void 0)c(),o={insert:[]};o.insert=o.insert.concat(a.content.getContent()),n.add(a)}else{if(o===null||o.retain===void 0)c(),o={retain:0};o.retain+=a.length}if(o!==null&&o.retain===void 0)c()}this._changes=t}return t}}var Vo=(t,e)=>{let n=[];while(e._item!==null&&e!==t){if(e._item.parentSub!==null)n.unshift(e._item.parentSub);else{let r=0,s=e._item.parent._start;while(s!==e._item&&s!==null){if(!s.deleted&&s.countable)r+=s.length;s=s.right}n.unshift(r)}e=e._item.parent}return n},D=()=>{Rn("Invalid access: Add Yjs type to a document before reading data.")},Ns=80,Jn=0;class Ls{constructor(t,e){t.marker=!0,this.p=t,this.index=e,this.timestamp=Jn++}}var $o=(t)=>{t.timestamp=Jn++},Ms=(t,e,n)=>{t.p.marker=!1,t.p=e,e.marker=!0,t.index=n,t.timestamp=Jn++},jo=(t,e,n)=>{if(t.length>=Ns){let r=t.reduce((s,i)=>s.timestamp<i.timestamp?s:i);return Ms(r,e,n),r}else{let r=new Ls(e,n);return t.push(r),r}},Ge=(t,e)=>{if(t._start===null||e===0||t._searchMarker===null)return null;let n=t._searchMarker.length===0?null:t._searchMarker.reduce((i,o)=>at(e-i.index)<at(e-o.index)?i:o),r=t._start,s=0;if(n!==null)r=n.p,s=n.index,$o(n);while(r.right!==null&&s<e){if(!r.deleted&&r.countable){if(e<s+r.length)break;s+=r.length}r=r.right}while(r.left!==null&&s>e)if(r=r.left,!r.deleted&&r.countable)s-=r.length;while(r.left!==null&&r.left.id.client===r.id.client&&r.left.id.clock+r.left.length===r.id.clock)if(r=r.left,!r.deleted&&r.countable)s-=r.length;if(n!==null&&at(n.index-s)<r.parent.length/Ns)return Ms(n,r,s),n;else return jo(t._searchMarker,r,s)},Zt=(t,e,n)=>{for(let r=t.length-1;r>=0;r--){let s=t[r];if(n>0){let i=s.p;i.marker=!1;while(i&&(i.deleted||!i.countable))if(i=i.left,i&&!i.deleted&&i.countable)s.index-=i.length;if(i===null||i.marker===!0){t.splice(r,1);continue}s.p=i,i.marker=!0}if(e<s.index||n>0&&e===s.index)s.index=rt(e,s.index+n)}};var Je=(t,e,n)=>{let r=t,s=e.changedParentTypes;while(!0){if(et(s,t,()=>[]).push(n),t._item===null)break;t=t._item.parent}Ts(r._eH,n,e)};class T{constructor(){this._item=null,this._map=new Map,this._start=null,this.doc=null,this._length=0,this._eH=cs(),this._dEH=cs(),this._searchMarker=null}get parent(){return this._item?this._item.parent:null}_integrate(t,e){this.doc=t,this._item=e}_copy(){throw j()}clone(){throw j()}_write(t){}get _first(){let t=this._start;while(t!==null&&t.deleted)t=t.right;return t}_callObserver(t,e){if(!t.local&&this._searchMarker)this._searchMarker.length=0}observe(t){ls(this._eH,t)}observeDeep(t){ls(this._dEH,t)}unobserve(t){as(this._eH,t)}unobserveDeep(t){as(this._dEH,t)}toJSON(){}}var Rs=(t,e,n)=>{if(t.doc??D(),e<0)e=t._length+e;if(n<0)n=t._length+n;let r=n-e,s=[],i=t._start;while(i!==null&&r>0){if(i.countable&&!i.deleted){let o=i.content.getContent();if(o.length<=e)e-=o.length;else{for(let c=e;c<o.length&&r>0;c++)s.push(o[c]),r--;e=0}}i=i.right}return s},Vs=(t)=>{t.doc??D();let e=[],n=t._start;while(n!==null){if(n.countable&&!n.deleted){let r=n.content.getContent();for(let s=0;s<r.length;s++)e.push(r[s])}n=n.right}return e};var Xt=(t,e)=>{let n=0,r=t._start;t.doc??D();while(r!==null){if(r.countable&&!r.deleted){let s=r.content.getContent();for(let i=0;i<s.length;i++)e(s[i],n++,t)}r=r.right}},$s=(t,e)=>{let n=[];return Xt(t,(r,s)=>{n.push(e(r,s,t))}),n},Fo=(t)=>{let e=t._start,n=null,r=0;return{[Symbol.iterator](){return this},next:()=>{if(n===null){while(e!==null&&e.deleted)e=e.right;if(e===null)return{done:!0,value:void 0};n=e.content.getContent(),r=0,e=e.right}let s=n[r++];if(n.length<=r)n=null;return{done:!1,value:s}}}},js=(t,e)=>{t.doc??D();let n=Ge(t,e),r=t._start;if(n!==null)r=n.p,e-=n.index;for(;r!==null;r=r.right)if(!r.deleted&&r.countable){if(e<r.length)return r.content.getContent()[e];e-=r.length}},$e=(t,e,n,r)=>{let s=n,i=t.doc,{clientID:o,store:c}=i,a=n===null?e._start:n.right,d=[],l=()=>{if(d.length>0)s=new _(k(o,v(c,o)),s,s&&s.lastId,a,a&&a.id,e,null,new Ct(d)),s.integrate(t,0),d=[]};r.forEach((h)=>{if(h===null)d.push(h);else switch(h.constructor){case Number:case Object:case Boolean:case Array:case String:d.push(h);break;default:switch(l(),h.constructor){case Uint8Array:case ArrayBuffer:s=new _(k(o,v(c,o)),s,s&&s.lastId,a,a&&a.id,e,null,new Ke(new Uint8Array(h))),s.integrate(t,0);break;case it:s=new _(k(o,v(c,o)),s,s&&s.lastId,a,a&&a.id,e,null,new Pe(h)),s.integrate(t,0);break;default:if(h instanceof T)s=new _(k(o,v(c,o)),s,s&&s.lastId,a,a&&a.id,e,null,new ot(h)),s.integrate(t,0);else throw Error("Unexpected content type in insert operation")}}}),l()},Fs=()=>H("Length exceeded!"),qs=(t,e,n,r)=>{if(n>e._length)throw Fs();if(n===0){if(e._searchMarker)Zt(e._searchMarker,n,r.length);return $e(t,e,null,r)}let s=n,i=Ge(e,n),o=e._start;if(i!==null){if(o=i.p,n-=i.index,n===0)o=o.prev,n+=o&&o.countable&&!o.deleted?o.length:0}for(;o!==null;o=o.right)if(!o.deleted&&o.countable){if(n<=o.length){if(n<o.length)L(t,k(o.id.client,o.id.clock+n));break}n-=o.length}if(e._searchMarker)Zt(e._searchMarker,s,r.length);return $e(t,e,o,r)},qo=(t,e,n)=>{let s=(e._searchMarker||[]).reduce((i,o)=>o.index>i.index?o:i,{index:0,p:e._start}).p;if(s)while(s.right)s=s.right;return $e(t,e,s,n)},zs=(t,e,n,r)=>{if(r===0)return;let s=n,i=r,o=Ge(e,n),c=e._start;if(o!==null)c=o.p,n-=o.index;for(;c!==null&&n>0;c=c.right)if(!c.deleted&&c.countable){if(n<c.length)L(t,k(c.id.client,c.id.clock+n));n-=c.length}while(r>0&&c!==null){if(!c.deleted){if(r<c.length)L(t,k(c.id.client,c.id.clock+r));c.delete(t),r-=c.length}c=c.right}if(r>0)throw Fs();if(e._searchMarker)Zt(e._searchMarker,s,-i+r)},je=(t,e,n)=>{let r=e._map.get(n);if(r!==void 0)r.delete(t)},Kn=(t,e,n,r)=>{let s=e._map.get(n)||null,i=t.doc,o=i.clientID,c;if(r==null)c=new Ct([r]);else switch(r.constructor){case Number:case Object:case Boolean:case Array:case String:case Date:case BigInt:c=new Ct([r]);break;case Uint8Array:c=new Ke(r);break;case it:c=new Pe(r);break;default:if(r instanceof T)c=new ot(r);else throw Error("Unexpected content type")}new _(k(o,v(i.store,o)),s,s&&s.lastId,null,null,e,n,c).integrate(t,0)},Pn=(t,e)=>{t.doc??D();let n=t._map.get(e);return n!==void 0&&!n.deleted?n.content.getContent()[n.length-1]:void 0},Hs=(t)=>{let e={};return t.doc??D(),t._map.forEach((n,r)=>{if(!n.deleted)e[r]=n.content.getContent()[n.length-1]}),e},Gs=(t,e)=>{t.doc??D();let n=t._map.get(e);return n!==void 0&&!n.deleted};var zo=(t,e)=>{let n={};return t._map.forEach((r,s)=>{let i=r;while(i!==null&&(!e.sv.has(i.id.client)||i.id.clock>=(e.sv.get(i.id.client)||0)))i=i.left;if(i!==null&&It(i,e))n[s]=i.content.getContent()[i.length-1]}),n},Oe=(t)=>(t.doc??D(),is(t._map.entries(),(e)=>!e[1].deleted));class Js extends ee{}class Wt extends T{constructor(){super();this._prelimContent=[],this._searchMarker=[]}static from(t){let e=new Wt;return e.push(t),e}_integrate(t,e){super._integrate(t,e),this.insert(0,this._prelimContent),this._prelimContent=null}_copy(){return new Wt}clone(){let t=new Wt;return t.insert(0,this.toArray().map((e)=>e instanceof T?e.clone():e)),t}get length(){return this.doc??D(),this._length}_callObserver(t,e){super._callObserver(t,e),Je(this,t,new Js(this,t))}insert(t,e){if(this.doc!==null)b(this.doc,(n)=>{qs(n,this,t,e)});else this._prelimContent.splice(t,0,...e)}push(t){if(this.doc!==null)b(this.doc,(e)=>{qo(e,this,t)});else this._prelimContent.push(...t)}unshift(t){this.insert(0,t)}delete(t,e=1){if(this.doc!==null)b(this.doc,(n)=>{zs(n,this,t,e)});else this._prelimContent.splice(t,e)}get(t){return js(this,t)}toArray(){return Vs(this)}slice(t=0,e=this.length){return Rs(this,t,e)}toJSON(){return this.map((t)=>t instanceof T?t.toJSON():t)}map(t){return $s(this,t)}forEach(t){Xt(this,t)}[Symbol.iterator](){return Fo(this)}_write(t){t.writeTypeRef(Zo)}}class Ks extends ee{constructor(t,e,n){super(t,e);this.keysChanged=n}}class Fe extends T{constructor(t){super();if(this._prelimContent=null,t===void 0)this._prelimContent=new Map;else this._prelimContent=new Map(t)}_integrate(t,e){super._integrate(t,e),this._prelimContent.forEach((n,r)=>{this.set(r,n)}),this._prelimContent=null}_copy(){return new Fe}clone(){let t=new Fe;return this.forEach((e,n)=>{t.set(n,e instanceof T?e.clone():e)}),t}_callObserver(t,e){Je(this,t,new Ks(this,t,e))}toJSON(){this.doc??D();let t={};return this._map.forEach((e,n)=>{if(!e.deleted){let r=e.content.getContent()[e.length-1];t[n]=r instanceof T?r.toJSON():r}}),t}get size(){return[...Oe(this)].length}keys(){return Be(Oe(this),(t)=>t[0])}values(){return Be(Oe(this),(t)=>t[1].content.getContent()[t[1].length-1])}entries(){return Be(Oe(this),(t)=>[t[0],t[1].content.getContent()[t[1].length-1]])}forEach(t){this.doc??D(),this._map.forEach((e,n)=>{if(!e.deleted)t(e.content.getContent()[e.length-1],n,this)})}[Symbol.iterator](){return this.entries()}delete(t){if(this.doc!==null)b(this.doc,(e)=>{je(e,this,t)});else this._prelimContent.delete(t)}set(t,e){if(this.doc!==null)b(this.doc,(n)=>{Kn(n,this,t,e)});else this._prelimContent.set(t,e);return e}get(t){return Pn(this,t)}has(t){return Gs(this,t)}clear(){if(this.doc!==null)b(this.doc,(t)=>{this.forEach(function(e,n,r){je(t,r,n)})});else this._prelimContent.clear()}_write(t){t.writeTypeRef(Xo)}}var st=(t,e)=>t===e||typeof t==="object"&&typeof e==="object"&&t&&e&&gn(t,e);class qe{constructor(t,e,n,r){this.left=t,this.right=e,this.index=n,this.currentAttributes=r}forward(){if(this.right===null)F();switch(this.right.content.constructor){case C:if(!this.right.deleted)At(this.currentAttributes,this.right.content);break;default:if(!this.right.deleted)this.index+=this.right.length;break}this.left=this.right,this.right=this.right.right}}var ms=(t,e,n)=>{while(e.right!==null&&n>0){switch(e.right.content.constructor){case C:if(!e.right.deleted)At(e.currentAttributes,e.right.content);break;default:if(!e.right.deleted){if(n<e.right.length)L(t,k(e.right.id.client,e.right.id.clock+n));e.index+=e.right.length,n-=e.right.length}break}e.left=e.right,e.right=e.right.right}return e},Ne=(t,e,n,r)=>{let s=new Map,i=r?Ge(e,n):null;if(i){let o=new qe(i.p.left,i.p,i.index,s);return ms(t,o,n-i.index)}else{let o=new qe(null,e._start,0,s);return ms(t,o,n)}},Ps=(t,e,n,r)=>{while(n.right!==null&&(n.right.deleted===!0||n.right.content.constructor===C&&st(r.get(n.right.content.key),n.right.content.value))){if(!n.right.deleted)r.delete(n.right.content.key);n.forward()}let s=t.doc,i=s.clientID;r.forEach((o,c)=>{let{left:a,right:d}=n,l=new _(k(i,v(s.store,i)),a,a&&a.lastId,d,d&&d.id,e,null,new C(c,o));l.integrate(t,0),n.right=l,n.forward()})},At=(t,e)=>{let{key:n,value:r}=e;if(r===null)t.delete(n);else t.set(n,r)},Ws=(t,e)=>{while(!0){if(t.right===null)break;else if(t.right.deleted||t.right.content.constructor===C&&st(e[t.right.content.key]??null,t.right.content.value));else break;t.forward()}},Zs=(t,e,n,r)=>{let s=t.doc,i=s.clientID,o=new Map;for(let c in r){let a=r[c],d=n.currentAttributes.get(c)??null;if(!st(d,a)){o.set(c,d);let{left:l,right:h}=n;n.right=new _(k(i,v(s.store,i)),l,l&&l.lastId,h,h&&h.id,e,null,new C(c,a)),n.right.integrate(t,0),n.forward()}}return o},Vn=(t,e,n,r,s)=>{n.currentAttributes.forEach((u,f)=>{if(s[f]===void 0)s[f]=null});let i=t.doc,o=i.clientID;Ws(n,s);let c=Zs(t,e,n,s),a=r.constructor===String?new Y(r):r instanceof T?new ot(r):new Dt(r),{left:d,right:l,index:h}=n;if(e._searchMarker)Zt(e._searchMarker,n.index,a.getLength());l=new _(k(o,v(i.store,o)),d,d&&d.lastId,l,l&&l.id,e,null,a),l.integrate(t,0),n.right=l,n.index=h,n.forward(),Ps(t,e,n,c)},ws=(t,e,n,r,s)=>{let i=t.doc,o=i.clientID;Ws(n,s);let c=Zs(t,e,n,s);t:while(n.right!==null&&(r>0||c.size>0&&(n.right.deleted||n.right.content.constructor===C))){if(!n.right.deleted)switch(n.right.content.constructor){case C:{let{key:a,value:d}=n.right.content,l=s[a];if(l!==void 0){if(st(l,d))c.delete(a);else{if(r===0)break t;c.set(a,d)}n.right.delete(t)}else n.currentAttributes.set(a,d);break}default:if(r<n.right.length)L(t,k(n.right.id.client,n.right.id.clock+r));r-=n.right.length;break}n.forward()}if(r>0){let a="";for(;r>0;r--)a+=`
`;n.right=new _(k(o,v(i.store,o)),n.left,n.left&&n.left.lastId,n.right,n.right&&n.right.id,e,null,new Y(a)),n.right.integrate(t,0),n.forward()}Ps(t,e,n,c)},Xs=(t,e,n,r,s)=>{let i=e,o=O();while(i&&(!i.countable||i.deleted)){if(!i.deleted&&i.content.constructor===C){let d=i.content;o.set(d.key,d)}i=i.right}let c=0,a=!1;while(e!==i){if(n===e)a=!0;if(!e.deleted){let d=e.content;switch(d.constructor){case C:{let{key:l,value:h}=d,u=r.get(l)??null;if(o.get(l)!==d||u===h){if(e.delete(t),c++,!a&&(s.get(l)??null)===h&&u!==h)if(u===null)s.delete(l);else s.set(l,u)}if(!a&&!e.deleted)At(s,d);break}}}e=e.right}return c},Ho=(t,e)=>{while(e&&e.right&&(e.right.deleted||!e.right.countable))e=e.right;let n=new Set;while(e&&(e.deleted||!e.countable)){if(!e.deleted&&e.content.constructor===C){let r=e.content.key;if(n.has(r))e.delete(t);else n.add(r)}e=e.left}},Go=(t)=>{let e=0;return b(t.doc,(n)=>{let{_start:r,_start:s}=t,i=O(),o=se(i);while(s){if(s.deleted===!1)switch(s.content.constructor){case C:At(o,s.content);break;default:e+=Xs(n,r,s,i,o),i=se(o),r=s;break}s=s.right}}),e},Jo=(t)=>{let e=new Set,n=t.doc;for(let[r,s]of t.afterState.entries()){let i=t.beforeState.get(r)||0;if(s===i)continue;Ds(t,n.store.clients.get(r),i,s,(o)=>{if(!o.deleted&&o.content.constructor===C&&o.constructor!==X)e.add(o.parent)})}b(n,(r)=>{Tt(t,t.deleteSet,(s)=>{if(s instanceof X||!s.parent._hasFormatting||e.has(s.parent))return;let i=s.parent;if(s.content.constructor===C)e.add(i);else Ho(r,s)});for(let s of e)Go(s)})},xs=(t,e,n)=>{let r=n,s=se(e.currentAttributes),i=e.right;while(n>0&&e.right!==null){if(e.right.deleted===!1)switch(e.right.content.constructor){case ot:case Dt:case Y:if(n<e.right.length)L(t,k(e.right.id.client,e.right.id.clock+n));n-=e.right.length,e.right.delete(t);break}e.forward()}if(i)Xs(t,i,e.right,s,e.currentAttributes);let o=(e.left||e.right).parent;if(o._searchMarker)Zt(o._searchMarker,e.index,-r+n);return e};class Qs extends ee{constructor(t,e,n){super(t,e);this.childListChanged=!1,this.keysChanged=new Set,n.forEach((r)=>{if(r===null)this.childListChanged=!0;else this.keysChanged.add(r)})}get changes(){if(this._changes===null){let t={keys:this.keys,delta:this.delta,added:new Set,deleted:new Set};this._changes=t}return this._changes}get delta(){if(this._delta===null){let t=this.target.doc,e=[];b(t,(n)=>{let r=new Map,s=new Map,i=this.target._start,o=null,c={},a="",d=0,l=0,h=()=>{if(o!==null){let u=null;switch(o){case"delete":if(l>0)u={delete:l};l=0;break;case"insert":if(typeof a==="object"||a.length>0){if(u={insert:a},r.size>0)u.attributes={},r.forEach((f,p)=>{if(f!==null)u.attributes[p]=f})}a="";break;case"retain":if(d>0){if(u={retain:d},!Dr(c))u.attributes=Cr({},c)}d=0;break}if(u)e.push(u);o=null}};while(i!==null){switch(i.content.constructor){case ot:case Dt:if(this.adds(i)){if(!this.deletes(i))h(),o="insert",a=i.content.getContent()[0],h()}else if(this.deletes(i)){if(o!=="delete")h(),o="delete";l+=1}else if(!i.deleted){if(o!=="retain")h(),o="retain";d+=1}break;case Y:if(this.adds(i)){if(!this.deletes(i)){if(o!=="insert")h(),o="insert";a+=i.content.str}}else if(this.deletes(i)){if(o!=="delete")h(),o="delete";l+=i.length}else if(!i.deleted){if(o!=="retain")h(),o="retain";d+=i.length}break;case C:{let{key:u,value:f}=i.content;if(this.adds(i)){if(!this.deletes(i)){let p=r.get(u)??null;if(!st(p,f)){if(o==="retain")h();if(st(f,s.get(u)??null))delete c[u];else c[u]=f}else if(f!==null)i.delete(n)}}else if(this.deletes(i)){s.set(u,f);let p=r.get(u)??null;if(!st(p,f)){if(o==="retain")h();c[u]=p}}else if(!i.deleted){s.set(u,f);let p=c[u];if(p!==void 0){if(!st(p,f)){if(o==="retain")h();if(f===null)delete c[u];else c[u]=f}else if(p!==null)i.delete(n)}}if(!i.deleted){if(o==="insert")h();At(r,i.content)}break}}i=i.right}h();while(e.length>0){let u=e[e.length-1];if(u.retain!==void 0&&u.attributes===void 0)e.pop();else break}}),this._delta=e}return this._delta}}class ze extends T{constructor(t){super();this._pending=t!==void 0?[()=>this.insert(0,t)]:[],this._searchMarker=[],this._hasFormatting=!1}get length(){return this.doc??D(),this._length}_integrate(t,e){super._integrate(t,e);try{this._pending.forEach((n)=>n())}catch(n){console.error(n)}this._pending=null}_copy(){return new ze}clone(){let t=new ze;return t.applyDelta(this.toDelta()),t}_callObserver(t,e){super._callObserver(t,e);let n=new Qs(this,t,e);if(Je(this,t,n),!t.local&&this._hasFormatting)t._needFormattingCleanup=!0}toString(){this.doc??D();let t="",e=this._start;while(e!==null){if(!e.deleted&&e.countable&&e.content.constructor===Y)t+=e.content.str;e=e.right}return t}toJSON(){return this.toString()}applyDelta(t,{sanitize:e=!0}={}){if(this.doc!==null)b(this.doc,(n)=>{let r=new qe(null,this._start,0,new Map);for(let s=0;s<t.length;s++){let i=t[s];if(i.insert!==void 0){let o=!e&&typeof i.insert==="string"&&s===t.length-1&&r.right===null&&i.insert.slice(-1)===`
`?i.insert.slice(0,-1):i.insert;if(typeof o!=="string"||o.length>0)Vn(n,this,r,o,i.attributes||{})}else if(i.retain!==void 0)ws(n,this,r,i.retain,i.attributes||{});else if(i.delete!==void 0)xs(n,r,i.delete)}});else this._pending.push(()=>this.applyDelta(t))}toDelta(t,e,n){this.doc??D();let r=[],s=new Map,i=this.doc,o="",c=this._start;function a(){if(o.length>0){let l={},h=!1;s.forEach((f,p)=>{h=!0,l[p]=f});let u={insert:o};if(h)u.attributes=l;r.push(u),o=""}}let d=()=>{while(c!==null){if(It(c,t)||e!==void 0&&It(c,e))switch(c.content.constructor){case Y:{let l=s.get("ychange");if(t!==void 0&&!It(c,t)){if(l===void 0||l.user!==c.id.client||l.type!=="removed")a(),s.set("ychange",n?n("removed",c.id):{type:"removed"})}else if(e!==void 0&&!It(c,e)){if(l===void 0||l.user!==c.id.client||l.type!=="added")a(),s.set("ychange",n?n("added",c.id):{type:"added"})}else if(l!==void 0)a(),s.delete("ychange");o+=c.content.str;break}case ot:case Dt:{a();let l={insert:c.content.getContent()[0]};if(s.size>0){let h={};l.attributes=h,s.forEach((u,f)=>{h[f]=u})}r.push(l);break}case C:if(It(c,t))a(),At(s,c.content);break}c=c.right}a()};if(t||e)b(i,(l)=>{if(t)$n(l,t);if(e)$n(l,e);d()},"cleanup");else d();return r}insert(t,e,n){if(e.length<=0)return;let r=this.doc;if(r!==null)b(r,(s)=>{let i=Ne(s,this,t,!n);if(!n)n={},i.currentAttributes.forEach((o,c)=>{n[c]=o});Vn(s,this,i,e,n)});else this._pending.push(()=>this.insert(t,e,n))}insertEmbed(t,e,n){let r=this.doc;if(r!==null)b(r,(s)=>{let i=Ne(s,this,t,!n);Vn(s,this,i,e,n||{})});else this._pending.push(()=>this.insertEmbed(t,e,n||{}))}delete(t,e){if(e===0)return;let n=this.doc;if(n!==null)b(n,(r)=>{xs(r,Ne(r,this,t,!0),e)});else this._pending.push(()=>this.delete(t,e))}format(t,e,n){if(e===0)return;let r=this.doc;if(r!==null)b(r,(s)=>{let i=Ne(s,this,t,!1);if(i.right===null)return;ws(s,this,i,e,n)});else this._pending.push(()=>this.format(t,e,n))}removeAttribute(t){if(this.doc!==null)b(this.doc,(e)=>{je(e,this,t)});else this._pending.push(()=>this.removeAttribute(t))}setAttribute(t,e){if(this.doc!==null)b(this.doc,(n)=>{Kn(n,this,t,e)});else this._pending.push(()=>this.setAttribute(t,e))}getAttribute(t){return Pn(this,t)}getAttributes(){return Hs(this)}_write(t){t.writeTypeRef(Qo)}}class Re{constructor(t,e=()=>!0){this._filter=e,this._root=t,this._currentNode=t._start,this._firstCall=!0,t.doc??D()}[Symbol.iterator](){return this}next(){let t=this._currentNode,e=t&&t.content&&t.content.type;if(t!==null&&(!this._firstCall||t.deleted||!this._filter(e)))do if(e=t.content.type,!t.deleted&&(e.constructor===Qt||e.constructor===Ut)&&e._start!==null)t=e._start;else while(t!==null){let n=t.next;if(n!==null){t=n;break}else if(t.parent===this._root)t=null;else t=t.parent._item}while(t!==null&&(t.deleted||!this._filter(t.content.type)));if(this._firstCall=!1,t===null)return{value:void 0,done:!0};return this._currentNode=t,{value:t.content.type,done:!1}}}class Ut extends T{constructor(){super();this._prelimContent=[]}get firstChild(){let t=this._first;return t?t.content.getContent()[0]:null}_integrate(t,e){super._integrate(t,e),this.insert(0,this._prelimContent),this._prelimContent=null}_copy(){return new Ut}clone(){let t=new Ut;return t.insert(0,this.toArray().map((e)=>e instanceof T?e.clone():e)),t}get length(){return this.doc??D(),this._prelimContent===null?this._length:this._prelimContent.length}createTreeWalker(t){return new Re(this,t)}querySelector(t){t=t.toUpperCase();let n=new Re(this,(r)=>r.nodeName&&r.nodeName.toUpperCase()===t).next();if(n.done)return null;else return n.value}querySelectorAll(t){return t=t.toUpperCase(),nt(new Re(this,(e)=>e.nodeName&&e.nodeName.toUpperCase()===t))}_callObserver(t,e){Je(this,t,new Ys(this,e,t))}toString(){return $s(this,(t)=>t.toString()).join("")}toJSON(){return this.toString()}toDOM(t=document,e={},n){let r=t.createDocumentFragment();if(n!==void 0)n._createAssociation(r,this);return Xt(this,(s)=>{r.insertBefore(s.toDOM(t,e,n),null)}),r}insert(t,e){if(this.doc!==null)b(this.doc,(n)=>{qs(n,this,t,e)});else this._prelimContent.splice(t,0,...e)}insertAfter(t,e){if(this.doc!==null)b(this.doc,(n)=>{let r=t&&t instanceof T?t._item:t;$e(n,this,r,e)});else{let n=this._prelimContent,r=t===null?0:n.findIndex((s)=>s===t)+1;if(r===0&&t!==null)throw H("Reference item not found");n.splice(r,0,...e)}}delete(t,e=1){if(this.doc!==null)b(this.doc,(n)=>{zs(n,this,t,e)});else this._prelimContent.splice(t,e)}toArray(){return Vs(this)}push(t){this.insert(this.length,t)}unshift(t){this.insert(0,t)}get(t){return js(this,t)}slice(t=0,e=this.length){return Rs(this,t,e)}forEach(t){Xt(this,t)}_write(t){t.writeTypeRef(tc)}}class Qt extends Ut{constructor(t="UNDEFINED"){super();this.nodeName=t,this._prelimAttrs=new Map}get nextSibling(){let t=this._item?this._item.next:null;return t?t.content.type:null}get prevSibling(){let t=this._item?this._item.prev:null;return t?t.content.type:null}_integrate(t,e){super._integrate(t,e),this._prelimAttrs.forEach((n,r)=>{this.setAttribute(r,n)}),this._prelimAttrs=null}_copy(){return new Qt(this.nodeName)}clone(){let t=new Qt(this.nodeName),e=this.getAttributes();return Ar(e,(n,r)=>{t.setAttribute(r,n)}),t.insert(0,this.toArray().map((n)=>n instanceof T?n.clone():n)),t}toString(){let t=this.getAttributes(),e=[],n=[];for(let o in t)n.push(o);n.sort();let r=n.length;for(let o=0;o<r;o++){let c=n[o];e.push(c+'="'+t[c]+'"')}let s=this.nodeName.toLocaleLowerCase(),i=e.length>0?" "+e.join(" "):"";return`<${s}${i}>${super.toString()}</${s}>`}removeAttribute(t){if(this.doc!==null)b(this.doc,(e)=>{je(e,this,t)});else this._prelimAttrs.delete(t)}setAttribute(t,e){if(this.doc!==null)b(this.doc,(n)=>{Kn(n,this,t,e)});else this._prelimAttrs.set(t,e)}getAttribute(t){return Pn(this,t)}hasAttribute(t){return Gs(this,t)}getAttributes(t){return t?zo(this,t):Hs(this)}toDOM(t=document,e={},n){let r=t.createElement(this.nodeName),s=this.getAttributes();for(let i in s){let o=s[i];if(typeof o==="string")r.setAttribute(i,o)}if(Xt(this,(i)=>{r.appendChild(i.toDOM(t,e,n))}),n!==void 0)n._createAssociation(r,this);return r}_write(t){t.writeTypeRef(Yo),t.writeKey(this.nodeName)}}class Ys extends ee{constructor(t,e,n){super(t,n);this.childListChanged=!1,this.attributesChanged=new Set,e.forEach((r)=>{if(r===null)this.childListChanged=!0;else this.attributesChanged.add(r)})}}class Wn{constructor(t,e){this.id=t,this.length=e}get deleted(){throw j()}mergeWith(t){return!1}write(t,e,n){throw j()}integrate(t,e){throw j()}}var Ko=0;class X extends Wn{get deleted(){return!0}delete(){}mergeWith(t){if(this.constructor!==t.constructor)return!1;return this.length+=t.length,!0}integrate(t,e){if(e>0)this.id.clock+=e,this.length-=e;As(t.doc.store,this)}write(t,e){t.writeInfo(Ko),t.writeLen(this.length-e)}getMissing(t,e){return null}}class Ke{constructor(t){this.content=t}getLength(){return 1}getContent(){return[this.content]}isCountable(){return!0}copy(){return new Ke(this.content)}splice(t){throw j()}mergeWith(t){return!1}integrate(t,e){}delete(t){}gc(t){}write(t,e){t.writeBuf(this.content)}getRef(){return 3}}class He{constructor(t){this.len=t}getLength(){return this.len}getContent(){return[]}isCountable(){return!1}copy(){return new He(this.len)}splice(t){let e=new He(this.len-t);return this.len=t,e}mergeWith(t){return this.len+=t.len,!0}integrate(t,e){zn(t.deleteSet,e.id.client,e.id.clock,this.len),e.markDeleted()}delete(t){}gc(t){}write(t,e){t.writeLen(this.len-e)}getRef(){return 1}}var Po=(t,e)=>new it({guid:t,...e,shouldLoad:e.shouldLoad||e.autoLoad||!1});class Pe{constructor(t){if(t._item)console.error("This document was already integrated as a sub-document. You should create a second instance instead with the same guid.");this.doc=t;let e={};if(this.opts=e,!t.gc)e.gc=!1;if(t.autoLoad)e.autoLoad=!0;if(t.meta!==null)e.meta=t.meta}getLength(){return 1}getContent(){return[this.doc]}isCountable(){return!0}copy(){return new Pe(Po(this.doc.guid,this.opts))}splice(t){throw j()}mergeWith(t){return!1}integrate(t,e){if(this.doc._item=e,t.subdocsAdded.add(this.doc),this.doc.shouldLoad)t.subdocsLoaded.add(this.doc)}delete(t){if(t.subdocsAdded.has(this.doc))t.subdocsAdded.delete(this.doc);else t.subdocsRemoved.add(this.doc)}gc(t){}write(t,e){t.writeString(this.doc.guid),t.writeAny(this.opts)}getRef(){return 9}}class Dt{constructor(t){this.embed=t}getLength(){return 1}getContent(){return[this.embed]}isCountable(){return!0}copy(){return new Dt(this.embed)}splice(t){throw j()}mergeWith(t){return!1}integrate(t,e){}delete(t){}gc(t){}write(t,e){t.writeJSON(this.embed)}getRef(){return 5}}class C{constructor(t,e){this.key=t,this.value=e}getLength(){return 1}getContent(){return[]}isCountable(){return!1}copy(){return new C(this.key,this.value)}splice(t){throw j()}mergeWith(t){return!1}integrate(t,e){let n=e.parent;n._searchMarker=null,n._hasFormatting=!0}delete(t){}gc(t){}write(t,e){t.writeKey(this.key),t.writeJSON(this.value)}getRef(){return 6}}var Wo=qt("node_env")==="development";class Ct{constructor(t){this.arr=t,Wo&&mn(t)}getLength(){return this.arr.length}getContent(){return this.arr}isCountable(){return!0}copy(){return new Ct(this.arr)}splice(t){let e=new Ct(this.arr.slice(t));return this.arr=this.arr.slice(0,t),e}mergeWith(t){return this.arr=this.arr.concat(t.arr),!0}integrate(t,e){}delete(t){}gc(t){}write(t,e){let n=this.arr.length;t.writeLen(n-e);for(let r=e;r<n;r++){let s=this.arr[r];t.writeAny(s)}}getRef(){return 8}}class Y{constructor(t){this.str=t}getLength(){return this.str.length}getContent(){return this.str.split("")}isCountable(){return!0}copy(){return new Y(this.str)}splice(t){let e=new Y(this.str.slice(t));this.str=this.str.slice(0,t);let n=this.str.charCodeAt(t-1);if(n>=55296&&n<=56319)this.str=this.str.slice(0,t-1)+"�",e.str="�"+e.str.slice(1);return e}mergeWith(t){return this.str+=t.str,!0}integrate(t,e){}delete(t){}gc(t){}write(t,e){t.writeString(e===0?this.str:this.str.slice(e))}getRef(){return 4}}var Zo=0,Xo=1,Qo=2,Yo=3,tc=4;class ot{constructor(t){this.type=t}getLength(){return 1}getContent(){return[this.type]}isCountable(){return!0}copy(){return new ot(this.type._copy())}splice(t){throw j()}mergeWith(t){return!1}integrate(t,e){this.type._integrate(t.doc,e)}delete(t){let e=this.type._start;while(e!==null){if(!e.deleted)e.delete(t);else if(e.id.clock<(t.beforeState.get(e.id.client)||0))t._mergeStructs.push(e);e=e.right}this.type._map.forEach((n)=>{if(!n.deleted)n.delete(t);else if(n.id.clock<(t.beforeState.get(n.id.client)||0))t._mergeStructs.push(n)}),t.changed.delete(this.type)}gc(t){let e=this.type._start;while(e!==null)e.gc(t,!0),e=e.right;this.type._start=null,this.type._map.forEach((n)=>{while(n!==null)n.gc(t,!0),n=n.left}),this.type._map=new Map}write(t,e){this.type._write(t)}getRef(){return 7}}var ec=(t,e)=>{let n=e,r=0,s;do{if(r>0)n=k(n.client,n.clock+r);s=Le(t,n),r=n.clock-s.id.clock,n=s.redone}while(n!==null&&s instanceof _);return{item:s,diff:r}},Zn=(t,e)=>{while(t!==null&&t.keep!==e)t.keep=e,t=t.parent._item},ti=(t,e,n)=>{let{client:r,clock:s}=e.id,i=new _(k(r,s+n),e,k(r,s+n-1),e.right,e.rightOrigin,e.parent,e.parentSub,e.content.splice(n));if(e.deleted)i.markDeleted();if(e.keep)i.keep=!0;if(e.redone!==null)i.redone=k(e.redone.client,e.redone.clock+n);if(e.right=i,i.right!==null)i.right.left=i;if(t._mergeStructs.push(i),i.parentSub!==null&&i.right===null)i.parent._map.set(i.parentSub,i);return e.length=n,i},ys=(t,e)=>Nt(t,(n)=>te(n.deletions,e)),ei=(t,e,n,r,s,i)=>{let o=t.doc,{store:c,clientID:a}=o,d=e.redone;if(d!==null)return L(t,d);let l=e.parent._item,h=null,u;if(l!==null&&l.deleted===!0){if(l.redone===null&&(!n.has(l)||ei(t,l,n,r,s,i)===null))return null;while(l.redone!==null)l=L(t,l.redone)}let f=l===null?e.parent:l.content.type;if(e.parentSub===null){h=e.left,u=e;while(h!==null){let m=h;while(m!==null&&m.parent._item!==l)m=m.redone===null?null:L(t,m.redone);if(m!==null&&m.parent._item===l){h=m;break}h=h.left}while(u!==null){let m=u;while(m!==null&&m.parent._item!==l)m=m.redone===null?null:L(t,m.redone);if(m!==null&&m.parent._item===l){u=m;break}u=u.right}}else{if(u=null,e.right&&!s){h=e;while(h!==null&&h.right!==null&&(h.right.redone||te(r,h.right.id)||ys(i.undoStack,h.right.id)||ys(i.redoStack,h.right.id))){h=h.right;while(h.redone)h=L(t,h.redone)}if(h&&h.right!==null)return null}else h=f._map.get(e.parentSub)||null;if(h!==null&&h.parent._item!==l)h=f._map.get(e.parentSub)||null}let p=v(c,a),g=k(a,p),y=new _(g,h,h&&h.lastId,u,u&&u.id,f,e.parentSub,e.content.copy());return e.redone=g,Zn(y,!0),y.integrate(t,0),y};class _ extends Wn{constructor(t,e,n,r,s,i,o,c){super(t,c.getLength());this.origin=n,this.left=e,this.right=r,this.rightOrigin=s,this.parent=i,this.parentSub=o,this.redone=null,this.content=c,this.info=this.content.isCountable()?Ye:0}set marker(t){if((this.info&de)>0!==t)this.info^=de}get marker(){return(this.info&de)>0}get keep(){return(this.info&Qe)>0}set keep(t){if(this.keep!==t)this.info^=Qe}get countable(){return(this.info&Ye)>0}get deleted(){return(this.info&he)>0}set deleted(t){if(this.deleted!==t)this.info^=he}markDeleted(){this.info|=he}getMissing(t,e){if(this.origin&&this.origin.client!==this.id.client&&this.origin.clock>=v(e,this.origin.client))return this.origin.client;if(this.rightOrigin&&this.rightOrigin.client!==this.id.client&&this.rightOrigin.clock>=v(e,this.rightOrigin.client))return this.rightOrigin.client;if(this.parent&&this.parent.constructor===Pt&&this.id.client!==this.parent.client&&this.parent.clock>=v(e,this.parent.client))return this.parent.client;if(this.origin)this.left=hs(t,e,this.origin),this.origin=this.left.lastId;if(this.rightOrigin)this.right=L(t,this.rightOrigin),this.rightOrigin=this.right.id;if(this.left&&this.left.constructor===X||this.right&&this.right.constructor===X)this.parent=null;else if(!this.parent){if(this.left&&this.left.constructor===_)this.parent=this.left.parent,this.parentSub=this.left.parentSub;else if(this.right&&this.right.constructor===_)this.parent=this.right.parent,this.parentSub=this.right.parentSub}else if(this.parent.constructor===Pt){let n=Le(e,this.parent);if(n.constructor===X)this.parent=null;else this.parent=n.content.type}return null}integrate(t,e){if(e>0)this.id.clock+=e,this.left=hs(t,t.doc.store,k(this.id.client,this.id.clock-1)),this.origin=this.left.lastId,this.content=this.content.splice(e),this.length-=e;if(this.parent){if(!this.left&&(!this.right||this.right.left!==null)||this.left&&this.left.right!==this.right){let n=this.left,r;if(n!==null)r=n.right;else if(this.parentSub!==null){r=this.parent._map.get(this.parentSub)||null;while(r!==null&&r.left!==null)r=r.left}else r=this.parent._start;let s=new Set,i=new Set;while(r!==null&&r!==this.right){if(i.add(r),s.add(r),ve(this.origin,r.origin)){if(r.id.client<this.id.client)n=r,s.clear();else if(ve(this.rightOrigin,r.rightOrigin))break}else if(r.origin!==null&&i.has(Le(t.doc.store,r.origin))){if(!s.has(Le(t.doc.store,r.origin)))n=r,s.clear()}else break;r=r.right}this.left=n}if(this.left!==null){let n=this.left.right;this.right=n,this.left.right=this}else{let n;if(this.parentSub!==null){n=this.parent._map.get(this.parentSub)||null;while(n!==null&&n.left!==null)n=n.left}else n=this.parent._start,this.parent._start=this;this.right=n}if(this.right!==null)this.right.left=this;else if(this.parentSub!==null){if(this.parent._map.set(this.parentSub,this),this.left!==null)this.left.delete(t)}if(this.parentSub===null&&this.countable&&!this.deleted)this.parent._length+=this.length;if(As(t.doc.store,this),this.content.integrate(t,this),us(t,this.parent,this.parentSub),this.parent._item!==null&&this.parent._item.deleted||this.parentSub!==null&&this.right!==null)this.delete(t)}else new X(this.id,this.length).integrate(t,0)}get next(){let t=this.right;while(t!==null&&t.deleted)t=t.right;return t}get prev(){let t=this.left;while(t!==null&&t.deleted)t=t.left;return t}get lastId(){return this.length===1?this.id:k(this.id.client,this.id.clock+this.length-1)}mergeWith(t){if(this.constructor===t.constructor&&ve(t.origin,this.lastId)&&this.right===t&&ve(this.rightOrigin,t.rightOrigin)&&this.id.client===t.id.client&&this.id.clock+this.length===t.id.clock&&this.deleted===t.deleted&&this.redone===null&&t.redone===null&&this.content.constructor===t.content.constructor&&this.content.mergeWith(t.content)){let e=this.parent._searchMarker;if(e)e.forEach((n)=>{if(n.p===t){if(n.p=this,!this.deleted&&this.countable)n.index-=this.length}});if(t.keep)this.keep=!0;if(this.right=t.right,this.right!==null)this.right.left=this;return this.length+=t.length,!0}return!1}delete(t){if(!this.deleted){let e=this.parent;if(this.countable&&this.parentSub===null)e._length-=this.length;this.markDeleted(),zn(t.deleteSet,this.id.client,this.id.clock,this.length),us(t,e,this.parentSub),this.content.delete(t)}}gc(t,e){if(!this.deleted)throw F();if(this.content.gc(t),e)Lo(t,this,new X(this.id,this.length));else this.content=new He(this.length)}write(t,e){let n=e>0?k(this.id.client,this.id.clock+e-1):this.origin,r=this.rightOrigin,s=this.parentSub,i=this.content.getRef()&hr|(n===null?0:ft)|(r===null?0:ue)|(s===null?0:ar);if(t.writeInfo(i),n!==null)t.writeLeftID(n);if(r!==null)t.writeRightID(r);if(n===null&&r===null){let o=this.parent;if(o._item!==void 0){let c=o._item;if(c===null){let a=vo(o);t.writeParentInfo(!0),t.writeString(a)}else t.writeParentInfo(!1),t.writeLeftID(c.id)}else if(o.constructor===String)t.writeParentInfo(!0),t.writeString(o);else if(o.constructor===Pt)t.writeParentInfo(!1),t.writeLeftID(o);else F();if(s!==null)t.writeString(s)}this.content.write(t,e)}}var ni=typeof globalThis<"u"?globalThis:typeof window<"u"?window:typeof global<"u"?global:{},ri="__ $YJS$ __";if(ni[ri]===!0)console.error("Yjs was already imported. This breaks constructor checks and will lead to issues! - https://github.com/yjs/yjs/issues/438");ni[ri]=!0;function ii(t=new it){let e=t.getText("notes"),n=t.getMap("edited"),r={},s=new Gn(e,{trackedOrigins:new Set([r])});function i(){let l=0;return e.toDelta().map(({insert:h,attributes:u})=>{let f=l;return l+=h.length,{id:u?.source,from:f,to:l,text:h}})}function o(l,h,u){let f=i();t.transact(()=>{for(let p of f)if(p.id&&p.from<h&&p.to>l)n.set(p.id,!0);if(h>l)e.delete(l,h-l);if(u)e.insert(l,u,{source:null})},r)}let c=new Map;function a(l){if(c.size>l.length){let u=new Set(l.map((f)=>f.id));for(let f of c.keys())if(!u.has(f)&&!n.has(f)){let p=i().find((g)=>g.id===f);if(p)e.delete(p.from,p.to-p.from);c.delete(f)}}let h=l.filter((u)=>c.get(u.id)!==u.text&&!n.has(u.id));if(!h.length)return;t.transact(()=>{let u=i(),f=new Map(u.map((y)=>[y.id,y])),p=new Set(h),g=e.length;for(let y=l.length-1;y>=0;y--){let m=l[y],B=f.get(m.id);if(B)g=B.from;if(!p.has(m))continue;if(B)e.delete(B.from,B.to-B.from);if(m.text)e.insert(g,m.text,{source:m.id});c.set(m.id,m.text)}},"speech")}function d(){t.transact(()=>{e.delete(0,e.length),n.clear()},"clear"),c.clear(),s.clear()}return{body:e,runs:i,change:o,revise:a,reset:d,undo:s}}function si(t,e,n=e.length){let r=0,s=t.length,i=e.length;while(r<s&&r<i&&r<n&&t[r]===e[r])r++;while(s>r&&i>r&&t[s-1]===e[i-1])s--,i--;if(r&&/[\uD800-\uDBFF]/.test(t[r-1]))r--;if(s<t.length&&/[\uDC00-\uDFFF]/.test(t[s]))s++,i++;return[r,s,e.slice(r,i)]}var rc=/^(?:yeah|yea|yep|uh|um|umm|hmm|mm|oh|ah|the|okay|ok|and|嗯+|唔+|呃+|啊+|哦+|えー|あの)$/u,Xn=/^(?:yes|yeah|yep|yea)$/u,sc=/^(?:maybe|no|[a-z]|[mh]+|我|你|他|她|它)$/u,ic=/^(?:no|yes|stop|help|send|over|cancel|otoji|好|是|不|对|對|停|发送|發送|完毕|完畢)$/u;function Qn(t){let e=[],n=0,r;function s(c){if(!c.omit)c.omit=!0,n++}return{texts:t.map((c)=>{if(r&&(r.session!==c.session||c.start-r.start>15000))e.length=0;return r=c,c.text.split(/(?<=[。！？.!?\n])(?=[^。！？.!?\n])/u).map((a)=>{let d={text:a},l=a.trim().replace(/[。！？.!?]+$/u,"").trim().normalize("NFKC").toLowerCase();if(!l)return d;if(/^(?:yeah|uh|um|okay|the|嗯)(?:[\s,，]+(?:yeah|uh|um|okay|the|嗯)){3,}$/u.test(l))return s(d),d;if(d.key=l,d.filler=rc.test(l),d.short=d.filler||Xn.test(l)||sc.test(l),d.short){let h=[d];for(let u=e.length-1;u>=0&&h.length<6&&e[u].short;u--)h.unshift(e[u]);if(h.filter((u)=>Xn.test(u.key)).length>=4&&h.some((u)=>u.filler&&!Xn.test(u.key))){for(let u of h)s(u);d.tail=8}else if(e.at(-1)?.tail)s(d),d.tail=e.at(-1).tail-1}if(e.push(d),e.length>10)e.shift();if(d.filler){let h=0,u=0;for(let f=e.length-1;f>=0;f--){let p=e[f];if(p.filler)h++;if(p.key===l)u++;let g=e.length-f;if(u>=3&&h*2>g||h>=4&&u>=2&&h*3>=2*g){for(let y=f;y<e.length;y++)if(e[y].filler)s(e[y])}}}if(!d.filler&&!ic.test(l)&&/^(?:[a-z]{1,6}|[\p{Script=Han}]{1,2})$/u.test(l)){let h=e.filter((u)=>u.key===l);if(h.length>=4&&e.indexOf(h.at(-4))>=e.length-7)for(let u of h.slice(-3))s(u)}return d})}).map((c,a)=>{if(!c.some((l)=>l.omit))return t[a].text;let d=c.filter((l)=>!l.omit).map((l)=>l.text).join("");return c[0].omit?d.trimStart():d}),count:n}}function oi(t,e,n){let r=document.getElementById("notes");if(!r)return;let s="otoji.notes.v1",i=!t.notebook,o=t.notebook??=ii(),c=document.getElementById("notes-storage"),a;function d(){if(c)c.textContent="本机保存失败，请复制笔记后再刷新。"}try{if(a=localStorage.getItem(s)||"",i&&a)o.body.insert(0,a),t.notePrefix=a}catch{d()}function l(w){if(a===w)return;try{if(w)localStorage.setItem(s,w);else localStorage.removeItem(s);if(a=w,c)c.textContent="笔记自动保存到此浏览器，清空时删除。"}catch{d()}}let h=document.getElementById("notes-mirror"),u=document.getElementById("notes-mode"),f=r.closest(".log-panel"),p=document.getElementById("notes-filter"),g=document.getElementById("notes-auto"),y=document.getElementById("notes-clean"),m=t.notePrefix||"",B=Qn([{text:m}]),Yn=[];g.checked=t.quietNotes!==!1,e(g,"change",()=>{t.quietNotes=g.checked,re(Yn)}),e(y,"click",()=>{if(!B.count||ct||!o.body.toString().startsWith(m))return;o.undo.stopCapturing(),o.change(0,m.length,B.texts[0]),o.undo.stopCapturing(),document.getElementById("notes-options").hidePopover(),r.focus(),vt()});let tr=document.getElementById("notes-copy"),ne=new Map,ct=!1,We=!0,Bt;function vt(){if(ct)return;let w=o.body.toString();if(r.value!==w){let[M,lt,E]=si(r.value,w),R=r.scrollHeight-r.clientHeight-r.scrollTop<20&&document.activeElement!==r,q=r.scrollTop;r.setRangeText(E,M,lt,"preserve"),r.scrollTop=R?r.scrollHeight:q}We=!0,y.disabled=!B.count||!w.startsWith(m),y.textContent=y.disabled?"旧笔记无待清理项":"清理旧笔记 · "+B.count+" 处",tr.disabled=!w,l(w)}function er(){if(ct)return;let w=o.body.toString();if(w!==r.value)o.change(...si(w,r.value,r.selectionStart));vt()}e(r,"compositionstart",()=>{ct=!0}),e(r,"compositionend",()=>{if(ct=!1,er(),Bt)re(Bt)}),e(r,"input",er),e(r,"keydown",(w)=>{if(ct||!(w.ctrlKey||w.metaKey)||w.altKey||w.key.toLowerCase()!=="z")return;if(w.preventDefault(),w.shiftKey)o.undo.redo();else o.undo.undo();vt()}),e(u,"click",()=>{t.notesDetail=!t.notesDetail,nr()});function nr(){f.classList.toggle("details",!!t.notesDetail),u.textContent=t.notesDetail?"笔记":"详情",u.setAttribute("aria-pressed",String(!!t.notesDetail))}e(tr,"click",async(w)=>{if(!w.isTrusted||!r.value)return;let M="已复制笔记。";try{await navigator.clipboard.writeText(r.value)}catch{M="无法复制，请手动选择文字。"}if(!n.aborted)document.getElementById("log-notice").textContent=M}),e(r,"pointermove",(w)=>{if(w.pointerType==="touch")return;if(We||h.offsetWidth!==r.clientWidth){h.style.width=r.clientWidth+"px",h.replaceChildren();for(let P of o.runs()){let tt=document.createElement("span");tt.textContent=P.text,tt.dataset.tip=ne.get(P.id)||"",h.append(tt)}We=!1}let M=r.getBoundingClientRect(),lt=h.getBoundingClientRect(),E=lt.left+w.clientX-M.left,R=lt.top+w.clientY-M.top+r.scrollTop,q="";for(let P of h.children)if([...P.getClientRects()].some((tt)=>E>=tt.left&&E<tt.right&&R>=tt.top&&R<tt.bottom)){q=P.dataset.tip;break}if(r.title!==q)r.title=q});function re(w){if(ct){Bt=w;return}Bt=null,Yn=w;let M=[],lt=t.notePrefix||"";ne.clear();for(let E of w)for(let R=0;R<E.sentences.length;R++){let q=E.key+"/"+R,P=E.sentences[R];ne.set(q,E.tip),M.push({id:q,text:P,start:E.start,session:E.session})}if(g.checked){let{texts:E,count:R}=Qn(M);p.textContent=R?"已过滤 "+R+" 处 · 仅笔记":"重复短句 · 仅笔记",M.forEach((q,P)=>{q.text=E[P]})}else p.textContent="已关闭 · 仅笔记";for(let E of M){if(!E.text)continue;if(/[A-Za-z0-9.,!?:;%)\]]$/.test(lt)&&/^[A-Za-z0-9(\[]/.test(E.text))E.text=" "+E.text;lt=E.text}o.revise(M),vt()}return nr(),vt(),{sync:re,clear(){Bt=null,t.notePrefix=m="",B={count:0},o.reset(),ne.clear(),h.replaceChildren(),re([])}}}if(typeof window<"u")window.otojiNotes={mount:oi};})();
