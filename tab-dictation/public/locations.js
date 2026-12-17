// All endpoints and credentials live inside the page, never in the userscript.
(() => {
  const statuses={
    idle:['待机','M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0 M8 12h8'],
    disabled:['已关闭','M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0 M6 6l12 12'],
    pending:['等待检查','M6 3h12v3l-5 6 5 6v3H6v-3l5-6-5-6z'],
    download:['未下载','M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5'],
    downloading:['正在下载','M7 3l5 5 5-5 M7 10l5 5 5-5 M3 20h10 M18 20h2'],
    saved:['已下载 · 未加载','M4 3h12l5 5v13H3V3z M7 3v6h9V3 M7 21v-8h10v8'],
    loading:['正在载入内存','M12 2v10 M8 8l4 4 4-4 M3 15h18v5H3z M7 20v2 M12 20v2 M17 20v2'],
    ready:['已加载','M5 5h14v14H5z M9 9h6v6H9z M9 2v3 M15 2v3 M9 19v3 M15 19v3 M2 9h3 M2 15h3 M19 9h3 M19 15h3'],
    cloud:['远端服务已就绪','M6 19a5 5 0 0 1-1-10 7 7 0 0 1 14 1 4.5 4.5 0 0 1-1 9z M9 12l2 2 4-4'],
    disconnected:['未连接','M3 3l18 18 M8 8l-4 4 8 8 4-4 M14 6l4-4 M18 10l4-4 M12 4l8 8 M8 16l-6 6'],
    running:['运行中','M12 2a10 10 0 1 1-10 10'],
    error:['不可用','M12 3v11 M12 19v1'],
    awake:['清醒','M7 12a5 5 0 1 1 10 0 5 5 0 1 1-10 0 M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2'],
    light:['浅眠','M20 15A9 9 0 0 1 9 3a9.5 9.5 0 1 0 11 12Z'],
    deep:['深眠','M17 17A9 9 0 0 1 7 6a8.5 8.5 0 1 0 10 11Z M14 3h7l-7 8h7'],
    word:['等待唤醒口令','M4 10a8 8 0 1 1 14 5l-3 3a5 5 0 0 1-10 0 M8 10a4 4 0 1 1 7 3l-3 3'],
    clock:['休眠规则','M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0 M12 6v6l4 2'],
    edit:['编辑','M3 21l1-5L17 3l4 4L8 20z M14 6l4 4'],
    context:['上下文','M4 3h16v18H4z M8 8h8 M8 12h8 M8 16h4'],
    tag:['名称','M3 3h9l10 10-9 9L3 12z M8 8h.1'],
    speaker:['朗读','M3 9h4l5-5v16l-5-5H3z M16 9q3 3 0 6 M19 5q6 7 0 14']
  }
  function statusIcon(slot,state,title){
    if(!Object.hasOwn(statuses,state))state='idle'
    const [caption,d]=statuses[state]
    const label=title||caption
    slot.classList?.add('model-icon')
    if(slot.dataset.state===state && slot.title===label && slot.firstChild)return
    slot.dataset.state=state
    slot.title=label
    slot.setAttribute('role','img')
    slot.setAttribute('aria-label',label)
    slot.removeAttribute('aria-hidden')
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS(svg.namespaceURI,'path')
    path.setAttribute('d',d)
    svg.append(path)
    slot.replaceChildren(svg)
  }
  const $=id=>document.getElementById(id)
  const browser=document.documentElement.dataset.browser==='true'
  const loopback=host=>host==='localhost'||host==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(host)
  const nativeModels=[
    {id:'browser-native',model:'Whisper Small',port:17866,key:'otoji.native.metal.v1',row:'native'},
    {id:'browser-native-qwen',model:'Qwen3-ASR 0.6B',port:17869,key:'otoji.native.metal.qwen.v1',row:'qwen',precision:'BF16'},
    {id:'browser-native-qwen-q4',model:'Qwen3-ASR 0.6B Q4',port:17870,key:'otoji.native.metal.qwen.q4.v1',row:'qwen',precision:'Q4'},
    {id:'browser-native-qwen-17-q4',model:'Qwen3-ASR 1.7B Q4',port:17871,key:'otoji.native.metal.qwen17.q4.v1',row:'qwen17',precision:'Q4'}
  ]
  const site=browser?'browser':loopback(location.hostname)?'app':'remote'
  const places={browser:'浏览器',app:'本机 Otoji App（本机服务）',remote:'远端 Otoji Server'}
  const currentPlace=site==='remote'?'远端 '+location.hostname.split('.')[0].toUpperCase():places[site]
  // These are links to distinct microphone pages. Neither credentials nor the
  // enrolled speaker vector can be reused by a different execution location.
  function openSpeakerSite(place) {
    const configured=document.documentElement.dataset[place+'MicUrl']
    const target=place==='browser'?'https://otoji.org/dictation/':
      window.prompt('输入'+places[place]+'的听写页地址。仅打开你信任的兼容服务。',configured ||
        (place==='app'?'http://127.0.0.1:17860/':''))
    if(!target)return
    let url
    try {url=new URL(target)} catch {}
    if(!url || !/^https?:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(target) || /[\\\s]/.test(target) ||
       url.username || url.password || (place==='app')!==loopback(url.hostname) ||
       (place!=='app' && url.protocol!=='https:') || url.href===location.href) {
      window.alert('地址无效。请使用本机回环地址或远端 HTTPS 听写页，不要包含凭据、参数或片段。')
      return
    }
    if(window.confirm('在新标签页打开'+places[place]+'的听写页？\n'+url.href+
      '\n请在目标页确认 CAM++ 可用并重新登记。不会自动开麦、传送录音或声纹。'))
      window.open(url.href,'_blank','noopener,noreferrer')
  }
  function paintSpeed(slot,report){
    const valid=p=>Number.isFinite(p?.rate) && p.rate>0 && Number.isFinite(p.at)
    const sample=valid(report)?report:null
    const points=sample?.points?.slice(-30).filter(valid)||[]
    const key=JSON.stringify([sample?.rate,sample?.source,sample?.at,sample?.stale,points])
    if(slot.speedKey===key)return
    slot.speedKey=key
    const format=rate=>rate<0.01?'<0.01×':rate<1 && rate>=0.995?'<1×':
      rate.toFixed(rate<1?2:1)+'×'
    const describe=p=>{
      const source={test:'模型测试',usage:'实际听写',probe:'自动探测'}[p.source]||'测量'
      return source+' · '+new Date(p.at).toLocaleString()+' · '+format(p.rate)
    }
    const stale=!!sample?.stale, slow=!!sample && sample.rate<1
    slot.dataset.slow=String(slow)
    slot.dataset.stale=String(stale)
    slot.textContent=sample?(stale?'历史 ':'')+(slow?'慢 ':'')+format(sample.rate):'未测'
    const detail=sample?(stale?'历史数据 · ':'')+describe(sample)+(slow?' · 低于实时速度':''):
      '尚无识别速度数据'
    let trend='',history=''
    if(points.some(p=>p.rate!==points[0].rate)){
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
      svg.setAttribute('viewBox','0 0 72 18')
      svg.setAttribute('aria-hidden','true')
      const min=Math.min(...points.map(p=>p.rate)),max=Math.max(...points.map(p=>p.rate))
      const lo=Math.min(1,min),hi=Math.max(1,max)
      const y=rate=>Math.round(16-14*(rate-lo)/(hi-lo))
      const start=points[0].at,duration=points.at(-1).at-start
      const x=(p,i)=>1+Math.round(70*(duration>0?(p.at-start)/duration:i/(points.length-1)))
      const line=d=>{
        const path=document.createElementNS(svg.namespaceURI,'path')
        path.setAttribute('d',d)
        svg.append(path)
      }
      line('M0 '+y(1)+'H72')
      line(points.map((p,i)=>(i?'L':'M')+x(p,i)+' '+y(p.rate)).join(' '))
      slot.append(svg)
      trend='最近 '+points.length+' 次，最低 '+format(min)+'，最高 '+format(max)+'。虚线为 1× 实时速度。'
      history='\n'+points.map(describe).join('\n')
    }
    slot.title=detail+(trend?'\n'+trend+history:'')
    slot.setAttribute('aria-label',detail+' '+trend)
  }
  // The select remains the runtime's single/auto mode control. Only checked
  // candidates participate in automatic selection, never the entire inventory.
  function mountMenu(entry,signal,configure,forget) {
    const {select,stage}=entry
    if (!select.showPopover) return
    const gate=$({wake:'wake-filter',asr:'asr-enabled',speaker:'speaker-filter',polish:'polish-enabled'}[stage])
    const make=(tag,cls,text)=>{
      const node=document.createElement(tag)
      node.className=cls
      if(text)node.textContent=text
      return node
    }
    const button=make('button','model-trigger'), panel=make('div','model-menu')
    const title=make('strong','',select.getAttribute('aria-label'))
    const hint=make('span','model-help','多选自动 · 不选即关闭')
    if(stage==='asr')hint.textContent='1× 为实时速度 · 低于 1× 会积压'
    if(stage==='polish')hint.textContent='Qwen 可多选 · API 需单独授权'
    const guide=make('div','model-guide','左侧勾选多项，点名称只选一项')
    const list=make('div','model-list')
    button.type='button'
    button.id=select.id+'-trigger'
    panel.id=select.id+'-menu'
    panel.popover='auto'
    panel.setAttribute('role','group')
    panel.setAttribute('aria-label',title.textContent)
    panel.setAttribute('data-no-dictation','')
    panel.setAttribute('data-no-reading','')
    button.setAttribute('aria-controls',panel.id)
    button.setAttribute('aria-expanded','false')
    button.popoverTargetElement=panel
    panel.append(title,hint,guide,list)
    const home=stage==='asr' && $('second-home')
    const second=home && home.querySelector?.('#second-pass')
    const secondModel=second && $('second-model')
    const secondEnable=second && $('second-enable')
    if(second){
      panel.insertBefore(second,list)
      signal.addEventListener('abort',()=>home.append(second),{once:true})
    }
    if(stage==='asr' && window.OtojiBenchmark){
      const test=make('button','model-connect','测试已启用模型 · 智能路由')
      test.type='button'
      test.id='asr-test'
      test.addEventListener('click',event=>{
        if(!event.isTrusted)return
        panel.hidePopover()
        document.querySelector('#latency > button')?.click()
      })
      guide.append(test)
    }
    select.hidden=true
    select.after(button,panel)
    let picked, applying=false
    const options=()=>[...select.options].filter(o=>o.value!=='auto'&&!o.hidden)
    const link=value=>stage==='speaker'&&Object.hasOwn(places,value)
    const cloud=value=>value==='byok'||value==='api'
    const defaults=()=>options().filter(o=>!o.disabled&&!cloud(o.value)&&!link(o.value)&&
      (stage!=='asr'||!o.value.startsWith('browser-')) && (stage!=='polish'||o.value!=='browser')).map(o=>o.value)
    // The native select represents every multi-pick as "auto". Keep the subset
    // separately, with distinct local and server IDs and no cloud authorizations.
    const prefKey='otoji.matrix.v1.'+site+'.'+stage
    const localChoices=values=>[...select.options].filter(o=>!o.disabled && !cloud(o.value) &&
      !link(o.value) && values.includes(o.value)).map(o=>o.value)
    let preferred=[]
    try {
      const saved=JSON.parse(localStorage.getItem(prefKey))
      if(Array.isArray(saved))preferred=saved.filter(v=>typeof v==='string')
    } catch {}
    function restorePicks(){
      const choices=localChoices(preferred)
      if(choices.length && select.value==='auto'){
        if(stage==='wake' && choices.length===1)select.value=choices[0]
        else picked=choices
      }
    }
    restorePicks()
    function storePicks(values){
      if(!['asr','wake','polish'].includes(stage))return
      preferred=localChoices(values)
      try {localStorage.setItem(prefKey,JSON.stringify(preferred))}catch{}
    }
    const selected=()=>select.value==='auto'?picked||defaults():[select.value]
    const enabled=()=>gate.checked
    const open=()=>panel.matches(':popover-open')
    const on=(el,type,fn)=>el.addEventListener(type,fn,{signal})
    function position(){
      if(!open())return
      window.TabDictationScreen?.positionMenu?.(button,panel)
    }
    const indicator=make('span','model-icon')
    const slots=new Map()
    const autoStatus=make('span','model-auto-status')
    if(stage==='polish'||stage==='asr')guide.append(autoStatus)
    let live=null
    let previous=''
    function liveCaption(){
      const status=enabled() && window.TabDictationLocations.liveStage?.(stage)
      const key=JSON.stringify(status)
      if(previous===key)return
      previous=key
      paint()
    }
    if(window.TabDictationLocations.liveStage && typeof setInterval==='function'){
      const ticker=setInterval(liveCaption,250)
      signal.addEventListener('abort',()=>clearInterval(ticker),{once:true})
    }
    on(select,'otoji-model-activity',liveCaption)
    if(second){
      const sync=()=>queueMicrotask(()=>{if(!signal.aborted)paint()})
      on(secondModel,'change',sync)
      on(secondEnable,'change',sync)
      const observer=new MutationObserver(sync)
      observer.observe(secondModel,{attributes:true,attributeFilter:['data-phase','data-active'],childList:true,subtree:true})
      signal.addEventListener('abort',()=>observer.disconnect(),{once:true})
    }
    function modelName(id){
      const provider=cloud(id) && (stage==='polish'?window.TabDictationLocations.polishProvider?.(id):entry.config)
      if(provider?.model)return 'API · '+provider.model
      return [...select.options].find(o=>o.value===id)?.textContent||id
    }
    function paint(){
      const values=enabled()?selected():[]
      const names=values.map(modelName)
      live=enabled() && window.TabDictationLocations.liveStage?.(stage)
      previous=JSON.stringify(live)
      const active=live && (live.label || (live.id!=='auto' && modelName(live.id)))
      const reviewing=second && secondEnable.checked && ['running','loading'].includes(secondModel.dataset.phase)
      const caption=reviewing?'精听 · '+(secondModel.dataset.active||secondModel.selectedOptions[0].textContent):active || (names.length>1?'自动 · '+names.length+' 项':names[0]||(enabled()?'自动':'关闭'))
      if(button.textContent!==caption)button.textContent=caption
      const id=live?.id || (values.length===1?values[0]:null)
      const base=id && [...slots.values()].find(item=>item.id===id)
      const state=reviewing?secondModel.dataset.phase:displayState(live,base) || (!enabled()?'disabled':base?.state==='running'?'idle':base?.state||'idle')
      const label=state===base?.state?base.label:statuses[state][0]
      if(indicator.parentElement!==button)button.prepend(indicator)
      icon(indicator,state,label)
      button.title=[caption,indicator.title,names.length>1?names.join('、'):''].filter(Boolean).join(' · ')
      for(const [slot,base] of slots)paintSlot(slot,base)
      const autoRunning=live?.id==='auto' && ['downloading','loading','running'].includes(live.state)
      if(autoRunning && !autoStatus.firstChild)autoStatus.append(make('span','model-icon'),make('span',''))
      if(autoRunning){
        icon(autoStatus.firstChild,state,label)
        autoStatus.lastChild.textContent=caption
      }else if(autoStatus.firstChild)autoStatus.replaceChildren()
      button.setAttribute('aria-label',title.textContent+' · '+caption)
      button.disabled=stage!=='speaker' && (select.disabled||gate.disabled)
      if(button.disabled&&open())panel.hidePopover()
      for(const input of list.querySelectorAll('input')){
        input.checked=values.includes(input.value)
        input.disabled=select.disabled || !!options().find(o=>o.value===input.value)?.disabled
      }
    }
    function apply(values,event){
      const toggle=()=>stage==='polish' ? entry.togglePolish?.(event) : gate.click()
      if(!values.length){
        if(gate.checked)toggle()
        if(entry.config)forget()
        picked=undefined
      }else picked=values
      storePicks(values)
      const mode=values.length===1?values[0]:'auto'
      if(!values.includes('byok')&&entry.config)forget()
      applying=true
      try{
        select.value=mode
        select.dispatchEvent(new Event('change',{bubbles:true}))
        if(values.length&&!enabled()&&!(stage==='polish'&&cloud(mode)))toggle()
      }finally{applying=false}
      if(open() && stage==='asr' && !entry.config && list.querySelector('td[data-place=api]'))render()
      else paint()
    }
    const inventory = new Map()
    const speeds = new Map()
    const probes=new WeakMap()
    let revision = 0, timer, poll
    // One fixed slot. Only a positive probe on this exact configuration earns a checkmark.
    function displayState(live,base){
      if(!live || !Object.hasOwn(statuses,live.state))return null
      if(live.state==='loading' && base?.state==='downloading')return 'downloading'
      if(live.state==='ready' && (cloud(live.id) || (site==='remote' && !live.id?.startsWith('browser'))))return 'cloud'
      return live.state
    }
    function icon(slot,state,label) {
      const base=slots.get(slot)
      if(base){
        base.state=state
        base.label=label
        return paintSlot(slot,base)
      }
      drawIcon(slot,state,label)
    }
    function paintSlot(slot,base){
      const state=live?.id===base.id && displayState(live,base)
      if(state){
        drawIcon(slot,state,(live.label||modelName(base.id))+' · '+statuses[state][0])
      }else if(base.state)drawIcon(slot,base.state,base.label)
      else if(slot.dataset.state){
        delete slot.dataset.state
        slot.removeAttribute('title')
        slot.removeAttribute('aria-label')
        slot.setAttribute('aria-hidden','true')
        slot.parentElement?.removeAttribute('aria-description')
        slot.replaceChildren()
      }
    }
    function drawIcon(slot,state,label) {
      statusIcon(slot,state,label)
      slot.parentElement?.setAttribute('aria-description',slot.title)
    }
    function activity(){
      for(const [id,c] of inventory){
        const m=c.model
        if(!m)continue
        const running=m.loaded && (m.running || window.TabDictationLocations.running?.(id))
        if(running)icon(c.spinner,'running')
        else if(m.downloading)icon(c.spinner,'downloading')
        else if(m.loading)icon(c.spinner,'loading')
        else if(m.shared && site==='remote')icon(c.spinner,'cloud',m.loaded?'远端已加载':c.status)
        else if(m.loaded)icon(c.spinner,'ready','已加载')
        else if(m.downloaded)icon(c.spinner,'saved','已下载 · 未加载')
        else icon(c.spinner,'download',c.status)
      }
    }
    function apiRow(id,bar,info,slot){
      const action=make('button','api-check')
      action.type='button'
      bar.append(action)
      const config=()=>stage==='polish'?window.TabDictationLocations.polishProvider?.(id):entry.config
      function sync(){
        const provider=config()
        const check=provider && probes.get(provider)
        const state=provider && check && Date.now()-check.at<60000 ? check.state : ''
        const pending=state==='running'
        action.disabled=pending
        action.textContent=!provider?'配置':pending?'测试中':state?'重测':'测试'
        action.title=provider?'仅检查服务 /health，不发送密钥、语音或文字':'打开 API 配置'
        info.textContent=!provider?'未配置':pending?'检查中':state==='ready'?'服务正常':state==='error'?'未通过':'未测试'
        icon(slot,!provider?'disconnected':state==='ready'?'cloud':state==='error'?'error':'pending',info.textContent)
      }
      sync()
      action.addEventListener('click',async event=>{
        if(!event.isTrusted)return
        const provider=config()
        if(!provider){
          panel.hidePopover()
          if(stage==='polish')window.TabDictationLocations.configurePolish?.(id)
          else configure(entry,false,()=>apply([id]))
          return
        }
        const check={at:Date.now(),state:'running'}
        probes.set(provider,check)
        sync()
        try {
          const url=new URL('/health',provider.endpoint)
          const response=await fetch(url,{method:'GET',credentials:'omit',redirect:'error',
            referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(4000)])})
          if(!response.ok || response.redirected)throw new Error()
          const data=await response.json()
          check.state=data?.ok===true || ['ok','healthy','up'].includes(data?.status)?'ready':'error'
        }catch{check.state='error'}
        check.at=Date.now()
        if(!signal.aborted && open())render()
      })
    }
    async function refreshModels(){
      if (signal.aborted || !open()) return
      for(const [id,slot] of speeds)paintSpeed(slot,window.TabDictationLocations.speed?.(id))
      if (!inventory.size) return
      const generation=++revision
      const status=await window.TabDictationLocations.inventory?.().catch(()=>null)
      if(signal.aborted || generation!==revision || !open())return
      for(const [id,controls] of inventory){
        const model=status?.[id]
        if(!model)continue
        const {info,action,size,spinner}=controls
        const disk=model.downloaded===true?'已下载':model.partial?'部分下载':model.downloaded===false?'未下载':'缓存未知'
        size.textContent=model.mb+' MB'
        size.title='预计下载大小'
        controls.model=model
        controls.status=model.shared?'服务端共享 · 当前会话未加载':disk+' · 未加载'
        info.textContent=!model.loaded && model.shared && model.limited?'服务器内存偏低 · 自动模式优先轻量模型':''
        action.hidden=!!model.shared || (!model.loaded && !model.downloaded && !model.partial)
        if(info.parentElement)info.parentElement.hidden=action.hidden && !info.textContent
        action.disabled=!!(model.loading||model.downloading)
        action.textContent=model.loaded?'释放':'删除'
        action.title=model.loaded?'释放内存，保留下载和勾选。下次需要时自动加载。':
          '删除此模型的浏览器缓存，保留勾选。下次需要时自动重新下载。'
        action.setAttribute('aria-description',action.title)
      }
      activity()
      paint()
      position()
    }
    function inventoryRow(row,o,size,spinner){
      if (o.disabled)return icon(spinner,'disabled','不可用')
      const id=o.value
      const bar=make('div','model-resources')
      const info=make('span','','')
      bar.append(info)
      if(cloud(id)) apiRow(id,bar,info,spinner)
      else if(nativeModels.some(m=>m.id===id)){
        info.textContent='127.0.0.1'
        if(entry.nativeReady?.has(id))icon(spinner,'idle','本机 App 已连接')
        else icon(spinner,'disconnected')
      }
      else if(stage==='wake') {
        info.textContent='复用语音识别'
        size.textContent='0 MB'
      }
      else if(stage==='polish') {
        if(id==='browser'){
          info.textContent='英、日、西、德、法语'
          icon(spinner,'ready','浏览器模型可用')
        }else{
          info.textContent='服务端管理'
          icon(spinner,site==='remote'?'cloud':'saved',site==='remote'?'服务端已安装':'已安装')
        }
      }
      else if(['qwen','lite','campp','browser-lite','browser-qwen','browser-whisper-tiny','browser-whisper-base','browser-whisper-tiny-gpu'].includes(id)){
        const action=make('button','model-action')
        action.type='button'
        action.hidden=true
        const hint=make('span','model-action-hint')
        const reveal=()=>row.classList.add('show-action')
        size.addEventListener('pointerenter',reveal)
        row.addEventListener('pointerleave',()=>row.classList.remove('show-action'))
        size.addEventListener('click',e=>{
          if(action.hidden)return
          e.stopPropagation()
          action.focus()
        })
        for(const type of ['pointerenter','focus']) action.addEventListener(type,()=>{hint.textContent=action.title;position()})
        for(const type of ['pointerleave','blur']) action.addEventListener(type,()=>{hint.textContent=''})
        let busy=false
        action.addEventListener('click',async e=>{
          if(!e.isTrusted || action.disabled || action.hidden || busy)return
          const remove=!inventory.get(id)?.model?.loaded
          if(remove && !window.confirm('删除 '+o.textContent+' 的浏览器缓存？勾选保持不变，下次使用将重新下载。'))return
          busy=true
          try {
            const model=(await window.TabDictationLocations.inventory())[id]
            if(!model || model.shared || model.loading || !!model.loaded===remove){
              hint.textContent='模型状态已变化，请重试。'
              return
            }
            if(remove){
              if(!await window.TabDictationBrowser.deleteModel(id.replace(/^browser-/,''))){
                hint.textContent='模型正在使用或缓存不可访问。'
                return
              }
            }else if(!await window.TabDictationLocations.unload(id)){
              hint.textContent='请在静音 3 秒后重试。使用声纹时请先关麦。'
              return
            }
            hint.textContent=remove?'缓存已删除，勾选不变。':'内存已释放，勾选不变。'
          } catch { hint.textContent='操作失败，请稍后重试。' }
          finally { await refreshModels(); busy=false }
        })
        bar.append(action,hint)
        inventory.set(id,{info,action,size,spinner})
      }else return
      row.append(bar)
    }
    // API presets are shortcuts to explicit consent, never local candidates.
    function asrPresets(api){
      connectRow('在线识别模型','查看预设','asr-online',entry.openPresets,api.disabled)
    }
    if(stage==='asr')entry.openPresets=second=>{
      const api=options().find(o=>o.value==='byok')
      if(!api || api.disabled || select.disabled || document.querySelector('dialog.asr-online[open]'))return
      const dialog=make('dialog','asr-online')
      dialog.id='asr-online'
      dialog.setAttribute('aria-label','在线识别模型')
      dialog.setAttribute('data-no-dictation','')
      const close=make('button','','关闭')
      close.type='button'
      close.onclick=()=>dialog.close()
      dialog.append(close,make('h2','','在线识别模型'))
      const remove=()=>dialog.remove()
      const cleanup=()=>{signal.removeEventListener('abort',remove);dialog.remove()}
      signal.addEventListener('abort',remove,{once:true})
      dialog.onclose=cleanup
      document.body.append(dialog)
      fillPresets(dialog,api,typeof second==='function'?second:null)
      dialog.showModal()
    }
    function configurePreset(model,endpoint,second){
      configure(entry,false,()=>apply(['byok']),second)
      $('provider-url').value=endpoint||''
      $('provider-model').value=model
      $('provider-warning').textContent+=model==='whisper-1'
        ? ' OpenAI 将于 2027-02-26 停用 whisper-1，可改用 GPT Transcribe。'
        : ' 请按服务商要求核对模型 ID。'
    }
    function fillPresets(dialog,api,second){
      const group=make('div','asr-presets')
      group.append(make('div','model-guide','其他模型 · 需自备兼容转写 API'))
      const groq='https://api.groq.com/openai/v1/audio/transcriptions'
      const openai='https://api.openai.com/v1/audio/transcriptions'
      for(const [name,model,endpoint] of [
        ['Groq · Whisper Large V3','whisper-large-v3',groq],
        ['Groq · Whisper Large V3 Turbo','whisper-large-v3-turbo',groq],
        ['OpenAI · GPT Transcribe','gpt-transcribe',openai],
        ['OpenAI · Whisper 1（即将停用）','whisper-1',openai],
        ['Qwen3-ASR 0.6B','Qwen/Qwen3-ASR-0.6B'],
        ['Qwen3-ASR 1.7B','Qwen/Qwen3-ASR-1.7B'],
        ['Fun-ASR-Nano 2512','FunAudioLLM/Fun-ASR-Nano-2512'],
        ['SenseVoice Large','']
      ]){
        const row=make('button','asr-preset')
        row.type='button'
        row.value=model||'sensevoice-large'
        row.disabled=!model || api.disabled || select.disabled
        row.append(make('span','',name),make('small','',!model?'暂无公开权重':'配置 API'))
        row.addEventListener('click',e=>{
          if(!e.isTrusted || !model || api.disabled || select.disabled || button.disabled)return
          dialog.close()
          configurePreset(model,endpoint,second)
        })
        group.append(row)
      }
      dialog.append(group)
    }
    // One selectable cell per real execution path. A remote dashboard's
    // native engine is never the user's localhost app.
    const providerFor=id=>stage==='polish' ? window.TabDictationLocations.polishProvider?.(id) : entry.config
    function modelMatrix(){
      const items=options()
      const polish=stage==='polish'
      const peers=window.OtojiRadio?.peers?.() || []
      const columns=new Map()
      const rows=new Map()
      const cells=new Map()
      function add(id,place,key,title){
        if(!rows.has(key))rows.set(key,{title,modes:new Map()})
        // A single local model can have several independently selectable weight formats.
        const modes=rows.get(key).modes
        if(!modes.has(place))modes.set(place,[])
        modes.get(place).push(id)
      }
      const nano=items.some(o=>o.value==='browser' && !o.disabled)
      if(!polish || nano)columns.set('browser','浏览器')
      if(!polish)for(const [id,text] of [['qwen','Qwen3-ASR 0.6B'],['lite','SenseVoice Small']]){
        add(id,site,id,text)
        if(site!=='browser')add('browser-'+id,'browser',id,text)
        if(id==='qwen')rows.set('qwen17',{title:'Qwen3-ASR 1.7B',modes:new Map()})
      }
      if(!polish)for(const id of ['Tiny','Base']){
        const key='whisper-'+id.toLowerCase()
        add('browser-'+key,'browser',key,'Whisper '+id)
      }
      if(!polish)add('browser-whisper-tiny-gpu','browser','whisper-tiny-gpu','Whisper Tiny GPU')
      if(!polish)for(const m of nativeModels)if(items.some(o=>o.value===m.id)){
        columns.set('native','本机 App')
        add(m.id,'native',m.row,m.model)
      }
      if(nano)add('browser','browser','browser','Gemini Nano')
      if(site!=='browser' && (!polish || items.some(o=>/^qwen/i.test(o.value)&&!o.disabled))){
        columns.set(site,site==='app'?'本机 localhost':currentPlace)
        if(polish)for(const o of items)if(/^qwen/i.test(o.value)&&!o.disabled)
          add(o.value,site,o.value,o.value)
      }
      for(const o of items)if(cloud(o.value)){
        const provider=providerFor(o.value)
        if(!provider)continue
        columns.set('api','API')
        const qwen=!polish && /^(?:Qwen\/)?Qwen3-ASR[- ](0\.6|1\.7)B$/i.exec(provider.model)
        const key=qwen ? (qwen[1]==='0.6'?'qwen':'qwen17') : o.value
        add(o.value,'api',key,provider.model||'自定义')
      }
      for(const p of peers)columns.set('peer:'+p.id,p.name)
      panel.style.setProperty('--matrix-width',Math.max(350,Math.min(910,140+(columns.size-peers.length)*210+peers.length*100))+'px')
      if(columns.size){
        const scroll=make('div','asr-grid')
        scroll.tabIndex=0
        scroll.setAttribute('role','region')
        scroll.setAttribute('aria-label','模型与处理位置')
        const table=make('table','model-matrix '+stage+'-matrix')
        table.style.minWidth=(100+(columns.size-peers.length)*172+peers.length*92)+'px'
        const head=table.createTHead().insertRow()
        for(const [key,text] of [['title','模型'],...columns]){
          const th=make('th','',text)
          th.scope='col'
          th.dataset.place=key.split(':')[0]
          if(key==='remote')th.title=location.hostname
          if(key.startsWith('peer:')){
            th.title=text+' · WebRTC 电台仅支持文字投送'
            th.append(make('small','','WebRTC'))
          }
          head.append(th)
        }
        const body=table.createTBody()
        if(!rows.size)rows.set('empty',{title:'暂无模型',modes:new Map()})
        for(const [key,{title,modes}] of rows){
          const row=body.insertRow()
          const th=make('th','',title)
          th.scope='row'
          if(key==='qwen17' && !modes.has('api')){
            const setup=make('button','model-connect','配置 API')
            setup.type='button'
            setup.disabled=select.disabled || !items.some(o=>o.value==='byok' && !o.disabled)
            setup.title='配置自备兼容的转写 API'
            setup.setAttribute('aria-label','配置 Qwen3-ASR 1.7B API')
            setup.addEventListener('click',event=>{
              if(!event.isTrusted || setup.disabled || button.disabled || select.disabled)return
              panel.hidePopover()
              configurePreset('Qwen/Qwen3-ASR-1.7B')
            })
            th.append(setup)
          }
          row.append(th)
          for(const [place] of columns){
            const cell=row.insertCell()
            cell.dataset.place=place.split(':')[0]
            if(modes.has(place))for(const id of modes.get(place))cells.set(id,cell)
            else if(place.startsWith('peer:')){
              cell.textContent='仅文字'
              cell.title='此电台未提供模型推理，不会发送音频或上下文。'
            }else{
              cell.textContent='—'
              if(key==='qwen17')cell.title='该位置未提供 Qwen3-ASR 1.7B'
            }
          }
        }
        scroll.append(table)
        list.append(scroll)
      }
      if(polish&&!nano)list.append(make('p','model-guide','浏览器 · Gemini Nano 未安装或当前浏览器不支持。'))
      if(polish&&site!=='browser'&&!columns.has(site))list.append(make('p','model-guide','服务端未发现可用的 Qwen 模型。'))
      return cells
    }
    function connectRow(label,action,target,onclick,disabled=false){
      const row=make('div','model-app-row')
      const connect=make('button','model-connect',action)
      connect.type='button'
      connect.dataset.destination=target
      connect.disabled=disabled
      connect.addEventListener('click',e=>{
        if(!e.isTrusted||select.disabled||button.disabled)return
        panel.hidePopover()
        onclick()
      })
      const caption=make('span','',label)
      const status=make('span','model-icon')
      caption.prepend(status)
      const connected=target==='peer' && !!window.OtojiRadio?.peers?.()?.length
      statusIcon(status,disabled?'disabled':connected?'idle':'disconnected',disabled?'不可用':connected?'电台已连接':'尚未连接')
      row.append(caption,connect)
      list.append(row)
    }
    function render(){
      inventory.clear()
      speeds.clear()
      slots.clear()
      const active=document.activeElement
      const focused=list.contains(active)?active:null
      list.replaceChildren()
      const matrix=['asr','polish'].includes(stage) ? modelMatrix() : null
      for(const o of options()){
        if(o.value==='app'){
          if(stage==='asr' && nativeModels.some(m=>matrix?.has(m.id)))
            connectRow('本机 App · Metal','检查连接','app',()=>window.TabDictationScreen?.connect('app'))
          else if(stage==='asr'||!matrix||site!=='app')connectRow('本机 Otoji App','连接','app',()=>window.TabDictationScreen?.connect('app'))
          continue
        }
        if(matrix && !matrix.has(o.value)){
          if(cloud(o.value)){
            const api=o.value==='api'
            connectRow(api?'DeepSeek V4.1 Flash · Worker':'自带密钥 · 兼容 API','配置',o.value,()=>{
              if(stage==='polish')window.TabDictationLocations.configurePolish?.(o.value)
              else configure(entry,false,()=>apply(['byok']))
            },o.disabled)
            if(stage==='asr')asrPresets(o)
          }
          continue
        }
        if(link(o.value)){
          const go=make('button','model-link',o.textContent)
          go.type='button'
          go.addEventListener('click',e=>{
            if(e.isTrusted&&!select.disabled){panel.hidePopover();openSpeakerSite(o.value)}
          })
          list.append(go)
          continue
        }
        const row=make('div','model-option')
        const label=make('label','model-check')
        const only=make('button','model-only')
        const spinner=make('span','model-icon')
        slots.set(spinner,{id:o.value})
        icon(spinner,'idle')
        const mb=stage==='polish' && o.textContent.match(/ · (\d+ MB)$/)
        const detail=cloud(o.value) ? o.value==='api'?'Worker':'自带密钥' :
          stage==='polish' ? o.value==='browser'?'内置模型':'Ollama' :
          o.dataset.export || (site==='browser'?'WebGPU':'服务端')
        const name=make('span','model-name',matrix ? detail : o.textContent)
        const description=o.dataset.export ? o.textContent+' · '+o.dataset.export : o.textContent
        if(!matrix && o.dataset.export)name.append(make('span','model-export',o.dataset.export))
        const size=make('span','model-size',mb?mb[1]:'')
        only.append(spinner,name,size)
        only.type='button'
        only.value=o.value
        only.disabled=o.disabled || select.disabled
        only.title=description+' · 只选此项'
        only.setAttribute('aria-label','只选 '+description)
        const input=document.createElement('input')
        input.type='checkbox'
        input.value=o.value
        input.autocomplete='off'
        input.setAttribute('aria-label','多选 '+description)
        label.append(input)
        row.append(label,only)
        if(stage==='asr' && matrix){
          const slot=make('span','model-speed')
          slot.id='asr-speed-'+o.value
          slot.setAttribute('role','img')
          for(const control of [input,only])control.setAttribute('aria-describedby',slot.id)
          speeds.set(o.value,slot)
          only.append(slot)
        }
        inventoryRow(row,o,size,spinner)
        const host=matrix?.get(o.value)||list
        host.append(row)
        if(stage==='asr' && o.value==='byok')asrPresets(o)
        only.addEventListener('click',e=>choose(e,true))
        input.addEventListener('change',e=>choose(e,false))
        function choose(e,exclusive){
          if(!e.isTrusted||o.disabled||select.disabled||button.disabled)return paint()
          if(exclusive)panel.hidePopover()
          const values=new Set(!exclusive&&enabled()?selected():[])
          if(exclusive||input.checked){
            if(stage==='polish'&&cloud(o.value)){
              // Each cloud provider requires its own explicit consent.
              panel.hidePopover()
              apply([o.value])
              return
            }
            if(o.value==='byok'&&!entry.config){
              panel.hidePopover()
              configure(entry,values.size>0,()=>apply([...values,'byok']))
              paint()
              return
            }
            if(stage==='polish')for(const v of values)
              if(cloud(v)||v==='browser'||o.value==='browser')values.delete(v)
            values.add(o.value)
          }else values.delete(o.value)
          apply([...values],e)
        }
      }
      if(matrix)connectRow('WebRTC · Otoji 电台（仅文字）',window.OtojiRadio?.peers?.()?.length?'管理':'连接电台','peer',()=>$('radio-open')?.click())
      const official=make('div','model-app-row')
      const login=make('button','model-connect','查看权限 ↗')
      login.type='button'
      login.addEventListener('click',event=>{
        if(event.isTrusted)window.open('https://otoji.org/auth/#'+stage,'_blank','noopener,noreferrer')
      })
      const service=make('span','','OTOJI.org · 官网服务（筹备中）')
      const unavailable=make('span','model-icon')
      statusIcon(unavailable,'disabled','筹备中')
      service.prepend(unavailable)
      official.append(service,login)
      list.append(official)
      paint()
      position()
      void refreshModels()
      const target=focused&&[...list.querySelectorAll('input:enabled,button:enabled')].find(el=>
        el.tagName===focused.tagName&&el.value===focused.value)
      target?.focus({preventScroll:true})
    }
    if(stage==='asr'){
      entry.portable=()=>selected()
      entry.importModels=values=>{
        if(select.disabled || entry.config || !values.length || localChoices(values).length!==values.length)return false
        applying=true
        try{
          picked=values
          storePicks(values)
          select.value=values.length===1?values[0]:'auto'
          select.dispatchEvent(new Event('change',{bubbles:true}))
        }finally{applying=false}
        paint()
        return true
      }
    }
    entry.allowed=()=>select.value==='auto'?picked:undefined
    entry.sync=()=>{if(!picked && !applying && preferred.length)restorePicks();paint()}
    entry.resetMenu=()=>{picked=undefined;paint()}
    on(select,'change',e=>{
      if(!applying){
        picked=undefined
        if(e.isTrusted)storePicks(select.value==='auto'?[]:[select.value])
      }
      paint()
    })
    on(document,'change',e=>{
      if(e.target===gate||e.target===select)queueMicrotask(paint)
    })
    signal.addEventListener('abort',()=>{clearInterval(timer);clearInterval(poll)},{once:true})
    on(panel,'toggle',()=>{
      clearInterval(timer)
      clearInterval(poll)
      if(open() && ['asr','speaker'].includes(stage))poll=setInterval(activity,200)
      if(open() && ['asr','speaker'].includes(stage)) timer=setInterval(refreshModels,1800)
      button.setAttribute('aria-expanded',String(open()))
      if(open()){
        render()
        if(stage==='polish')select.dispatchEvent(new Event('focus'))
      }
    })
    on(button,'keydown',e=>{
      if(e.key!=='ArrowDown')return
      e.preventDefault()
      if(!open())panel.showPopover()
      render()
      list.querySelector('input:enabled')?.focus()
    })
    on(panel,'keydown',e=>{
      if(!['ArrowDown','ArrowUp'].includes(e.key))return
      e.preventDefault()
      const fields=[...list.querySelectorAll('input:enabled,button:enabled')]
      const index=fields.indexOf(document.activeElement)
      fields[(index+(e.key==='ArrowDown'?1:-1)+fields.length)%fields.length]?.focus()
    })
    on(window,'resize',position)
    if(['asr','polish'].includes(stage))on(document,'tab-dictation:radio-peers',()=>{if(open())render()})
    document.addEventListener('scroll',e=>{
      if(open()&&!panel.contains(e.target))position()
    },{capture:true,signal})
    const observer=new MutationObserver(()=>open()?render():paint())
    observer.observe(select,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled']})
    observer.observe(gate,{attributes:true,attributeFilter:['disabled']})
    signal.addEventListener('abort',()=>{observer.disconnect();button.remove();panel.remove();select.hidden=false},{once:true})
    paint()
  }
  let decorate
  function mount(signal,changed) {
    const on=(el,event,fn,options)=>el.addEventListener(event,fn,{...options,signal})
    const entries=new Map(), modal=$('provider-dialog')
    const nativeKnown=new Set(),nativeStale=new Set()
    for(const m of nativeModels)try{
      const saved=localStorage.getItem(m.key)
      if(saved==='1')nativeKnown.add(m.id)
      else if(saved==='0')nativeStale.add(m.id)
    }catch{}
    const info={
      wake:['唤醒检测','会将唤醒模式中每句定稿文字发给兼容 OpenAI 的 /chat/completions。模型仅判断是否放行原文，不能改写或生成指令。'],
      asr:['语音识别','会向转写接口发送已分配到普通输入框的语音片段。接口路径须以 /audio/transcriptions 结尾。无焦点、仅记录和唤醒模式不使用此接口。'],
      speaker:['声纹验证','会发送 6 秒登记录音和后续输入框的语音片段（需搭配浏览器识别或转写 API），包括可能属于他人的声音。接口需接受 WAV 并返回 embedding 数组。声纹属于敏感数据。']
    }
    let configuring
    function reset() {
      $('provider-url').value=$('provider-model').value=$('provider-key').value=''
      $('provider-consent').checked=false
      $('provider-error').textContent=''
      configuring=null
      if(modal.open)modal.close()
    }
    function configure(entry,auto,accept,second) {
      reset()
      configuring={entry,auto,accept,second}
      const [title,warning]=info[entry.stage]
      $('provider-title').textContent=(second?'二次精听':title)+' · 自带密钥'
      $('provider-warning').textContent=second?'仅精听触发的音频片段直接发给服务商，每段最长 15 秒，可能收费。密钥仅本页内存保存，关麦清除。不会更改首遍模型。':warning
      modal.showModal()
    }
    // Editing the ASR destination also requires fresh credentials and consent.
    on($('provider-url'),'input',()=>{
      if(configuring?.entry.stage!=='asr')return
      $('provider-key').value=''
      $('provider-consent').checked=false
    })
    on(modal,'cancel',reset)
    on($('provider-cancel'),'click',reset)
    on($('provider-apply'),'click',event=>{
      if(!event.isTrusted || !modal.open || !configuring)return
      const {entry,auto,accept,second}=configuring
      const endpoint=$('provider-url').value.trim(),token=$('provider-key').value.trim(),model=$('provider-model').value.trim()
      let url
      try {url=new URL(endpoint)} catch {}
      if(!url || url.protocol!=='https:' || url.username || url.password || /[?#\\\s]/.test(endpoint) ||
        !/\.[a-z][a-z0-9-]+$/.test(url.hostname) || /\.(local|internal|test|localhost|ts\.net|invalid|example|nip\.io|sslip\.io)$/.test(url.hostname) ||
        entry.stage==='wake' && !url.pathname.endsWith('/chat/completions') ||
        entry.stage==='asr' && !url.pathname.endsWith('/audio/transcriptions') ||
        !/^[!-~]{1,2048}$/.test(token) || !/^[!-~]{1,128}$/.test(model) || !$('provider-consent').checked){
        $('provider-error').textContent='请检查 HTTPS 地址、模型、密钥并确认发送范围。'
        return
      }
      if(second){reset();second({endpoint:url.href,token,model});return}
      entry.config={endpoint:url.href,token,model}
      entry.select.value=auto?'auto':'byok'
      entry.consent.textContent='已授权 '+url.hostname+' · '+model
      reset()
      if(accept)return accept()
      entry.select.dispatchEvent(new Event('change',{bubbles:true}))
    })
    const option=(select,value,text,disabled=false)=>{
      const o=new Option(text,value)
      o.disabled=disabled
      o.dataset.added='1'
      select.add(o)
    }
    function syncNative(select){
      for(const {id,model,precision} of nativeModels){
        const second=$('second-model')?.querySelector?.('option[value="'+id+'"]')
        if(second)second.disabled=second.hidden=!nativeKnown.has(id)
        if(!nativeKnown.has(id) && !nativeStale.has(id))continue
        let item=[...select.options].find(o=>o.value===id)
        if(!item){
          option(select,id,'本机 App · '+model)
          item=select.options[select.options.length-1]
          item.dataset.export=precision?'Metal · '+precision:'Metal'
        }
        // Preserve an offline selection without offering it as a new route.
        item.hidden=!nativeKnown.has(id)
        item.textContent='本机 App · '+model+(precision==='BF16'?' BF16':'')+(item.hidden?' · 离线':'')
      }
    }
    decorate=(select,stage,togglePolish)=>{
      if(!select?.options)return
      const local=stage==='wake'||browser && stage!=='polish'
      const device=stage==='speaker'?currentPlace:local || browser?'浏览器':location.hostname.split('.')[0]
      const previous=select.value
      for(const o of [...select.options]){
        if(o.dataset.added){o.remove();continue}
        if(['auto','api','byok','browser'].includes(o.value)||o.dataset.named)continue
        o.textContent=(stage==='asr'?currentPlace:device)+' · '+o.textContent
        o.dataset.named='1'
      }
      if(stage!=='polish')option(select,'byok','API · 自带密钥',false)
      if(stage==='speaker'){
        for(const [place,name] of Object.entries(places)){
          if(place!==site)option(select,place,name+' · 打开听写页 ↗')
        }
      } else {
        if(!local && stage==='asr'){
          option(select,'browser-qwen','浏览器 · Qwen3-ASR 0.6B')
          select.options[select.options.length-1].dataset.export=navigator.gpu && typeof Float16Array!=='undefined' ? 'WebGPU · INT4' : '需要 WebGPU FP16'
          option(select,'browser-lite','浏览器 · SenseVoice Small')
          select.options[select.options.length-1].dataset.export='sherpa-onnx · INT8'
        }
        if(stage==='asr')for(const id of ['Tiny','Base']){
          option(select,'browser-whisper-'+id.toLowerCase(),'浏览器 · Whisper '+id)
          select.options[select.options.length-1].dataset.export='WASM · INT8'
        }
        if(stage==='asr'){
          syncNative(select)
          option(select,'browser-whisper-tiny-gpu','浏览器 · Whisper Tiny GPU')
          select.options[select.options.length-1].dataset.export=navigator.gpu && typeof Float16Array!=='undefined' ? 'WebGPU · FP16' : '需要 WebGPU FP16'
        }
        option(select,'app','本机 Otoji App · 即将推出',true)
        option(select,'remote','远端 Otoji Server · 即将推出',true)
      }
      select.value=previous
      if(entries.has(stage)){entries.get(stage).update();return}
      const consent=document.createElement('small')
      consent.className='provider-status'
      const insert=stage==='speaker'?$('speaker-record'):select
      insert.after(consent)
      const entry={select,stage,consent,previous,togglePolish}
      entries.set(stage,entry)
      signal.addEventListener('abort',()=>{consent.remove();entry.config=null},{once:true})
      const update=entry.update=()=>{
        entry.sync?.()
        consent.hidden=!entry.config
        entry.previous=select.value
      }
      const forget=entry.forget=()=>{
        entry.config=null
        consent.textContent=''
        consent.hidden=true
      }
      mountMenu(entry,signal,configure,forget)
      on(select,'change',event=>{
        if(stage==='speaker' && Object.hasOwn(places,select.value)){
          const target=select.value
          select.value=entry.previous
          event.stopImmediatePropagation()
          if(event.isTrusted && !select.disabled && target!==site)openSpeakerSite(target)
          return
        }
        if(stage!=='polish' && select.value==='byok' && !entry.config){
          select.value=entry.previous
          event.stopImmediatePropagation()
          if(event.isTrusted)configure(entry,false)
          return
        }
        if(stage!=='polish' && select.value!=='auto' && select.value!=='byok')forget()
        update()
      },{capture:true,signal})
      // Consent must run before the application reads the selection.
      update()
    }
    for(const key of ['asr','speaker','wake'])decorate($(key+'-model'),key)
    const connect=$('native-connect'),status=$('native-status')
    if(connect && status && entries.has('asr')){
      status.textContent=nativeKnown.size?'上次已连接，将在使用时重新检查。':''
      connect.disabled=false
      on(connect,'click',async event=>{
        if(!event.isTrusted || connect.disabled)return
        connect.disabled=true
        status.textContent='正在检查本机 App…'
        const entry=entries.get('asr')
        const checks=await Promise.allSettled(nativeModels.map(async m=>{
          const res=await fetch('http://127.0.0.1:'+m.port+'/health',{
            credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
            signal:AbortSignal.any([signal,AbortSignal.timeout(4000)])
          })
          if(!res.ok)throw Error()
          const data=await res.json()
          if(data.ok!==true || data.service!=='otoji-native' || data.model!==m.model || data.gpu!=='Metal')throw Error()
        }))
        if(signal.aborted)return
        connect.disabled=false
        const labels=[]
        for(const [i,m] of nativeModels.entries()){
          if(checks[i].status==='fulfilled'){
            labels.push(m.model+(m.precision==='BF16'?' BF16':''))
            nativeKnown.add(m.id)
            nativeStale.delete(m.id)
          }else if(nativeKnown.delete(m.id))nativeStale.add(m.id)
          else continue
          try {localStorage.setItem(m.key,nativeKnown.has(m.id)?'1':'0')}catch{}
        }
        entry.nativeReady=nativeKnown
        syncNative(entry.select)
        changed?.()
        status.textContent=labels.length ? '已连接 · '+labels.join('、')+' · Metal。可在语音识别矩阵中选择。'
          : '无法连接。请启动本机 Otoji Native，允许浏览器访问本地网络后重试。'
      })
    }
    const config=key=>entries.get(key)?.config
    const apiOnly=key=>{
      const item=entries.get(key)
      return !!item?.config && (item.select.value==='byok'||item.select.value==='auto'&&item.allowed?.()?.every(v=>v==='byok'))
    }
    const active=busy=>{
      for(const [name,item] of entries) {
        if(name==='polish')continue
        if(name==='wake')item.select.disabled=busy
        if(name==='asr'){
          item.select.disabled=busy && !!item.config
          for(const o of item.select.options)if(o.value==='byok')o.disabled=busy
        }
        if(!busy){
          if(item.config)item.resetMenu?.()
          item.forget()
          if(item.select.value==='byok')item.select.value='auto'
          item.update()
        }
      }
      if(!busy)reset()
    }
    signal.addEventListener('abort',()=>{reset();entries.clear()},{once:true})
    return {config,apiOnly,active,portable:()=>entries.get('asr')?.portable?.(),importModels:v=>entries.get('asr')?.importModels?.(v),secondPresets:cb=>entries.get('asr')?.openPresets?.(cb),get nativeKnown(){return nativeKnown},openPresets:()=>entries.get('asr')?.openPresets?.(),allowed:key=>entries.get(key)?.allowed?.(),refresh(){for(const e of entries.values())e.update()}}
  }
  window.TabDictationLocations={statusIcon,mount,decorate(...args){decorate?.(...args)}}
})()
