// All endpoints and credentials live inside the page, never in the userscript.
(() => {
  const $=id=>document.getElementById(id)
  const browser=document.documentElement.dataset.browser==='true'
  const loopback=host=>host==='localhost'||host==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(host)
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
  let decorate
  function mount(signal,changed) {
    const on=(el,event,fn,options)=>el.addEventListener(event,fn,{...options,signal})
    const entries=new Map(), modal=$('provider-dialog')
    const info={
      wake:['唤醒检测','会将唤醒模式中每句定稿文字发给兼容 OpenAI 的 /chat/completions。模型仅判断是否放行原文，不能改写或生成指令。'],
      asr:['语音识别','会向转写接口发送已分配到普通输入框的语音片段。接口路径须以 /audio/transcriptions 结尾。无焦点、仅记录和唤醒模式不使用此接口。'],
      speaker:['声纹验证','会发送 6 秒登记录音和后续输入框的语音片段，包括可能属于他人的声音。接口需接受 WAV 并返回 embedding 数组。声纹属于敏感数据。']
    }
    let configuring
    function reset() {
      $('provider-url').value=$('provider-model').value=$('provider-key').value=''
      $('provider-consent').checked=false
      $('provider-error').textContent=''
      configuring=null
      if(modal.open)modal.close()
    }
    function configure(entry,auto) {
      reset()
      configuring={entry,auto}
      const [title,warning]=info[entry.stage]
      $('provider-title').textContent=title+' · 自带密钥'
      $('provider-warning').textContent=warning+(!browser?' 私网版仅允许 *.workers.dev。':'')
      modal.showModal()
    }
    on(modal,'cancel',reset)
    on($('provider-cancel'),'click',reset)
    on($('provider-apply'),'click',event=>{
      if(!event.isTrusted || !modal.open || !configuring)return
      const {entry,auto}=configuring
      const endpoint=$('provider-url').value.trim(),token=$('provider-key').value.trim(),model=$('provider-model').value.trim()
      let url
      try {url=new URL(endpoint)} catch {}
      if(!url || url.protocol!=='https:' || url.username || url.password || /[?#\\\s]/.test(endpoint) ||
        !/\.[a-z][a-z0-9-]+$/.test(url.hostname) || /\.(local|internal|test|localhost|ts\.net|invalid|example|nip\.io|sslip\.io)$/.test(url.hostname) ||
        (!browser && !url.hostname.endsWith('.workers.dev')) ||
        entry.stage==='wake' && !url.pathname.endsWith('/chat/completions') ||
        entry.stage==='asr' && !url.pathname.endsWith('/audio/transcriptions') ||
        !/^[!-~]{1,2048}$/.test(token) || !/^[!-~]{1,128}$/.test(model) || !$('provider-consent').checked){
        $('provider-error').textContent='请检查 HTTPS 地址、模型、密钥并确认发送范围。'
        return
      }
      entry.config={endpoint:url.href,token,model}
      entry.api.checked=true
      entry.select.value=auto?'auto':'byok'
      entry.consent.textContent='已授权 '+url.hostname+' · '+model
      reset()
      entry.select.dispatchEvent(new Event('change',{bubbles:true}))
    })
    const option=(select,value,text,disabled=false)=>{
      const o=new Option(text,value)
      o.disabled=disabled
      o.dataset.added='1'
      select.add(o)
    }
    function checkbox(row,id,text,checked=false,disabled=false) {
      const label=document.createElement('label'), input=document.createElement('input')
      input.type='checkbox'
      input.autocomplete='off'
      input.id=id
      input.checked=checked
      input.disabled=disabled
      label.append(input,text)
      row.append(label)
      return input
    }
    decorate=(select,stage)=>{
      if(!select?.options)return
      const local=stage==='wake'||browser && stage!=='polish'
      const device=stage==='speaker'?currentPlace:local || browser?'浏览器':location.hostname.split('.')[0]
      const available=stage!=='polish'||!browser
      const apiAvailable=browser || stage==='wake' || stage==='polish'
      const previous=select.value
      for(const o of [...select.options]){
        if(o.dataset.added){o.remove();continue}
        if(['auto','api','byok'].includes(o.value)||o.dataset.named)continue
        o.textContent=device+' · '+o.textContent
        o.dataset.named='1'
      }
      if(stage!=='polish')option(select,'byok','API · 自带密钥'+(apiAvailable?'':'（仅浏览器版）'),!apiAvailable)
      if(stage==='speaker'){
        for(const [place,name] of Object.entries(places)){
          if(place!==site)option(select,place,name+' · 打开听写页 ↗')
        }
      } else {
        if(!local)option(select,'browser',stage==='polish'?'浏览器 · 暂不支持':'浏览器 · 请用网页版',true)
        option(select,'app','本机 Otoji App · 即将推出',true)
        option(select,'remote','远端 Otoji Server · 即将推出',true)
      }
      select.value=previous
      if(entries.has(stage)){entries.get(stage).update();return}
      const row=document.createElement('div')
      row.className='location-options'
      row.id=stage+'-locations'
      row.setAttribute('role','group')
      row.setAttribute('aria-label','自动选择范围')
      const native=checkbox(row,stage+'-native',device,available,!available)
      if(stage!=='speaker' && !local && !browser)checkbox(row,stage+'-browser','浏览器',false,true)
      const api=checkbox(row,stage+'-api','API · BYOK',false,!apiAvailable)
      if(stage!=='speaker')for(const [key,name] of [['app','本机 App'],['server','远端服务']])
        checkbox(row,stage+'-'+key,name+'（即将推出）',false,true)
      const consent=document.createElement('small')
      consent.className='provider-status'
      const insert=stage==='speaker'?$('speaker-record'):select
      insert.after(row,consent)
      const entry={select,stage,native,api,consent,previous}
      entries.set(stage,entry)
      signal.addEventListener('abort',()=>{row.remove();consent.remove();entry.config=null},{once:true})
      const update=entry.update=()=>{
        row.hidden=select.value!=='auto'
        consent.hidden=!entry.config
        entry.previous=select.value
      }
      const forget=entry.forget=()=>{
        entry.config=null
        api.checked=false
        consent.textContent=''
        if(available)native.checked=true
      }
      on(native,'change',()=>{
        if(!native.checked && !api.checked)native.checked=true
        changed()
      })
      on(api,'change',event=>{
        if(!event.isTrusted || !api.checked){forget();changed();return}
        api.checked=false
        if(stage==='polish'){
          select.value='byok'
          select.dispatchEvent(new Event('change',{bubbles:true}))
        } else configure(entry,true)
      })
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
    const config=key=>entries.get(key)?.config
    const apiOnly=key=>{
      const item=entries.get(key)
      return !!item?.config && (item.select.value==='byok'||item.select.value==='auto'&&!item.native.checked)
    }
    const active=busy=>{
      for(const [name,item] of entries) {
        if(name==='polish')continue
        item.native.disabled=busy
        item.api.disabled=busy||(!browser && name!=='wake')
        if(name==='wake')item.select.disabled=busy
        if(name==='asr'){
          item.select.disabled=busy && !!item.config
          for(const o of item.select.options)if(o.value==='byok')o.disabled=busy||!browser
        }
        if(!busy){
          item.forget()
          if(item.select.value==='byok')item.select.value='auto'
          item.update()
        }
      }
      if(!busy)reset()
    }
    signal.addEventListener('abort',()=>{reset();entries.clear()},{once:true})
    return {config,apiOnly,active,refresh(){for(const e of entries.values())e.update()}}
  }
  window.TabDictationLocations={mount,decorate(...args){decorate?.(...args)}}
})()
