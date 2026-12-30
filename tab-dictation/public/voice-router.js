// Routing is applied once per finalized sentence, before wake, radio, polish or editor delivery.
;(()=>{
  const modes={all:'全部接收',exclude:'排除其他助手',prefix:'仅指定前缀',session:'前缀唤醒会话',ptt:'按住说话'}
  const actions={ignore:'忽略',private:'隐私暂停',dictate:'听写',resume:'恢复听写'}
  const defaults=()=>window.OtojiVoiceRules.defaults.map(r=>({...r}))
  const key='otoji.voiceRoutes.v1',pausedKey='otoji.voicePause.v1'
  function mount({signal,engine,changed,running,ready}){
    const $=id=>document.getElementById('routing-'+id)
    if(!$('mode'))return
    const on=(el,type,fn)=>el.addEventListener(type,fn,{signal})
    const router=window.OtojiVoiceRules.create({phonetic:window.otojiSoundsAlike})
    const seen=new Map(),remote=new Map()
    let config={mode:'all',rules:defaults(),sessionSeconds:30,code:'F8',keepNotes:false,phonetic:false}
    let privateState,privateMessage='',pressed=false,pointer=false,active=false,heldUntil=0
    try{
      const v=JSON.parse(localStorage.getItem(key))
      if(v && Object.hasOwn(modes,v.mode) && Array.isArray(v.rules)){
        config.mode=v.mode
        config.keepNotes=v.keepNotes===true
        config.phonetic=v.phonetic===true
        config.sessionSeconds=Math.max(1,Math.min(3600,Number(v.sessionSeconds)||30))
        if(['F8','F9','Space','KeyV'].includes(v.code))config.code=v.code
        config.rules=v.rules.filter(r=>r && typeof r.prefix==='string' && r.prefix.length<=80 && Object.hasOwn(actions,r.action))
          .map(r=>({...r,seconds:Math.max(0,Math.min(3600,Number(r.seconds)||0))}))
      }
    }catch{}
    try{
      const pause=JSON.parse(sessionStorage.getItem(pausedKey))
      if(pause && (!pause.until||pause.until>Date.now()))privateState=pause
    }catch{}
    const held=()=>pointer||pressed||[...remote.values()].some(t=>t>Date.now())
    const enabled=()=>config.mode!=='all'||!!privateState
    const ptt=()=>config.mode==='ptt'?config.code:''
    const detector=window.OtojiPrivateVoice.create({signal,engine,
      onText(text){
        if(!privateState)return
        const decision=window.OtojiVoiceRules.create().decide(text,{...config,mode:'exclude',
          rules:config.rules.filter(r=>r.action==='resume')})
        if(decision.action==='resume')resume()
      },
      onStatus(text){privateMessage=text;paint()},
      onPTT(down){pressed=down;paint()}
    })
    const badge=()=>{
      if(privateState)return '隐私暂停'
      const state=router.status()
      if(state)return (state.action==='ignore'?'忽略 · ':'听写 · ')+state.prefix
      if(ptt())return held()?'按键听写中':'按住 '+ptt()+' 说话'
      return enabled()?modes[config.mode]:''
    }
    let previous=''
    function paint(){
      if(signal.aborted)return
      const state=privateState||router.status()
      const label=badge(),delay=state?.until?Math.max(0,Math.ceil((state.until-Date.now())/1000)):0
      $('live').hidden=!enabled()
      $('resume').hidden=!state
      $('hold').hidden=!ptt()||!!privateState
      $('hold').setAttribute('aria-pressed',String(held()))
      $('pause').textContent=privateState?'恢复听写':'隐私暂停'
      const message=privateState?privateMessage:enabled() && !ready()?'跨页路由需要用户脚本 v1.19.64 或更新版本。':''
      $('message').textContent=message
      const text=[label,delay?delay+'s':'',message].filter(Boolean).join(' · ')
      if($('current').textContent!==text)$('current').textContent=text
      if(previous!==label){previous=label;changed()}
    }
    function pause(prefix='手动',until=0){
      privateState={prefix,until}
      try{sessionStorage.setItem(pausedKey,JSON.stringify(privateState))}catch{}
      if(running())void detector.start()
      paint()
    }
    function resume(){
      privateState=null
      privateMessage=''
      try{sessionStorage.removeItem(pausedKey)}catch{}
      detector.stop()
      router.reset()
      paint()
    }
    function configure(save=true){
      $('key-label').hidden=!ptt()
      $('duration').hidden=config.mode!=='session'
      $('extras').hidden=!enabled()||!!ptt()
      $('hint').textContent={
        all:'接收普通听写。选择“排除其他助手”来启用前缀规则。',
        exclude:'例如说 Hey Siri 或小爱同学后暂停投送。说“小音听写”加正文可直接听写。',
        prefix:'每句需说“小音听写”或“Otoji dictate”等前缀，只写入正文。',
        session:'说“小音听写”后，在会话时间内连续听写。',
        ptt:'仅按住快捷键或“按住说话”期间接收麦克风音频。编辑文字时快捷键不生效。'
      }[config.mode]
      $('count').textContent='前缀规则 · '+config.rules.filter(r=>!r.disabled).length+' / '+config.rules.length
      detector.ptt(!!ptt(),config.code)
      if(!save)return
      if(!privateState)router.reset()
      remote.clear()
      pointer=false
      try{localStorage.setItem(key,JSON.stringify(config))}catch{$('message').textContent='无法保存规则，仅本页有效。'}
      paint()
      changed()
    }
    function render(){
      const root=$('rows'),search=$('search').value.trim().toLowerCase()
      root.replaceChildren()
      for(const r of config.rules){
        if(search && !r.prefix.toLowerCase().includes(search))continue
        const row=document.createElement('div')
        row.className='route-rule'
        const node=(tag,name)=>{
          const el=document.createElement(tag)
          el.setAttribute('aria-label',name)
          el.title=name
          row.append(el)
          return el
        }
        const use=node('input','启用 '+r.prefix)
        use.type='checkbox'
        use.checked=!r.disabled
        const word=node('input','前缀')
        word.value=r.prefix
        word.maxLength=80
        const action=node('select','动作')
        for(const [id,label] of Object.entries(actions))action.add(new Option(label,id))
        action.value=r.action
        const time=node('input','秒 · 0 使用默认行为')
        Object.assign(time,{type:'number',min:0,max:3600,value:r.seconds,disabled:r.action==='resume'})
        const del=node('button','删除 '+r.prefix)
        del.type='button'
        del.textContent='×'
        del.onclick=()=>{config.rules.splice(config.rules.indexOf(r),1);configure();render()}
        row.onchange=()=>{
          r.prefix=word.value.trim()
          r.action=action.value
          r.disabled=!use.checked||!r.prefix
          use.checked=!r.disabled
          time.disabled=r.action==='resume'
          time.value=r.seconds=Math.max(0,Math.min(3600,Number(time.value)||0))
          configure()
        }
        root.append(row)
      }
    }
    for(const [name,prop] of Object.entries({mode:'mode',notes:'keepNotes',phonetic:'phonetic',seconds:'sessionSeconds',key:'code'})){
      const el=$(name),field=el.type==='checkbox'?'checked':'value'
      el[field]=config[prop]
      on(el,'change',()=>{
        config[prop]=prop==='sessionSeconds'?Math.min(3600,Math.max(1,+el.value||30)):el[field]
        el[field]=config[prop]
        configure()
      })
    }
    on($('catalog'),'toggle',()=>{if($('catalog').open)render()})
    on($('search'),'input',render)
    on($('add'),'click',()=>{
      $('search').value=''
      config.rules.unshift({prefix:'',action:'ignore',seconds:15})
      render()
      $('rows').querySelector('input:not([type=checkbox])')?.focus()
    })
    on($('default'),'click',()=>{
      if(!confirm('恢复内置前缀并移除自定义规则？'))return
      config.rules=defaults()
      $('search').value=''
      configure()
      render()
    })
    on($('pause'),'click',()=>privateState?resume():pause())
    on($('resume'),'click',resume)
    on($('hold'),'pointerdown',e=>{
      if(!e.isTrusted||e.button!==0)return
      $('hold').setPointerCapture(e.pointerId)
      pointer=true
      paint()
    })
    for(const type of ['pointerup','pointercancel','lostpointercapture'])on($('hold'),type,()=>{pointer=false;paint()})
    on(window,'blur',()=>{pointer=false;paint()})
    on(document,'tab-dictation:route-ptt',event=>{
      if(!ptt() || privateState || !running())return
      try{
        const {held,tab}=JSON.parse(event.detail)
        if(typeof tab!=='string'||!/^[a-f0-9]{16}$/.test(tab))return
        if(held===true)remote.set(tab,Date.now()+1500)
        else remote.delete(tab)
        paint()
      }catch{}
    })
    configure(false)
    queueMicrotask(()=>{if(!signal.aborted){paint();if(privateState&&running())void detector.start()}})
    const timer=setInterval(()=>{
      if(!enabled()&&!previous)return
      for(const [tab,expires] of remote)if(expires<Date.now())remote.delete(tab)
      if(privateState?.until && privateState.until<=Date.now())resume()
      else paint()
    },500)
    signal.addEventListener('abort',()=>{clearInterval(timer);seen.clear();$('rows').replaceChildren()},{once:true})
    function consume(frame,stamp){
      if(privateState){
        if(!active){active=true;void detector.start()}
        const pcm=new Int16Array(frame,8)
        let sum=0
        for(const n of pcm)sum+=n*n
        detector.frame(frame,stamp,Math.sqrt(sum/pcm.length)/32768)
        pcm.fill(0)
        return true
      }
      active=false
      if(ptt()){
        if(!held())return true
        heldUntil=Date.now()+15000
      }
      return false
    }
    function route(msg){
      if(!enabled())return msg
      if(privateState)return null
      if(['paused','edited','sensitive','cancelled'].includes(msg.reason))return msg
      if(!Array.isArray(msg.sentences)||!Number.isSafeInteger(msg.finalized)||msg.finalized<0||msg.finalized>msg.sentences.length)return null
      const token=msg.target+'/'+msg.start
      let list=seen.get(token)
      if(!list){
        seen.set(token,list=[])
        if(seen.size>512)seen.delete(seen.keys().next().value)
      }
      const parts=[],flags=[],original=[],raw=[]
      for(let i=0;i<msg.finalized;i++){
        const text=msg.sentences[i]
        if(typeof text!=='string')return null
        let d=list[i]
        if(!d){
          d=list[i]=router.decide(text,{...config,ptt:!!ptt()&&(held()||Date.now()<heldUntil)})
          if(d.action==='private'){pause(d.prefix,d.until);return null}
          if(d.action==='resume')resume()
          if(d.action!=='ordinary')paint()
        }
        raw.push(text)
        flags.push(d.allow?d.action==='dictate'?'dictate':'':'block')
        parts.push(d.allow?d.text:config.keepNotes&&d.action==='ignore'?text:'')
        original.push(d.allow&&text!==d.text?text:'')
      }
      // No partial caption may run an adapter, peer, command or polish request.
      const text=parts.filter(Boolean).join(' ')
      const length=msg.finalized===msg.sentences.length?msg.text?.length:raw.join(' ').length
      return {...msg,sentences:parts,text,delivered:msg.reason==='written'?text:'',
        voiceFlags:flags,voiceOriginal:original,voiceLength:length}
    }
    return {enabled,ptt,badge,consume,route,settings:()=>structuredClone(config),paused:()=>!!privateState,
      stop(){active=pointer=pressed=false;heldUntil=0;remote.clear();seen.clear();detector.stop();router.reset()}}
  }
  window.OtojiVoiceRouter={mount}
})()
