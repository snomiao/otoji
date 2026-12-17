// One optional preview session per dashboard. No direct media, draft or command access.
;(()=>{
  const models=[
    ['qwen-audio-3.1-asr-flash-streaming','Qwen Audio 3.1 Flash · Streaming'],
    ['qwen-audio-3.1-asr-flash-message','Qwen Audio 3.1 Flash · Message'],
    ['qwen3.8-livetranslate-flash-realtime','LiveTranslate 3.8 · 自动识别语种'],
    ['qwen3.5-livetranslate-flash-realtime','LiveTranslate 3.5 · 可指定语种']
  ]
  const languages=[['zh','中文'],['en','英语'],['ja','日语'],['ko','韩语'],['fr','法语'],
    ['de','德语'],['ru','俄语'],['es','西班牙语'],['pt','葡萄牙语'],['ar','阿拉伯语']]

  window.otojiMountLive=({signal,canStart})=>{
    const opener=document.getElementById('live-open')
    if(!opener || signal.aborted)return
    function add(parent,tag,id,text,style){
      const node=document.createElement(tag)
      if(id)node.id='live-'+id
      if(text)node.textContent=text
      if(style)node.className=style
      parent.append(node)
      return node
    }
    function button(parent,id,text){
      const b=add(parent,'button',id,text)
      b.type='button'
      return b
    }
    const dialog=add(document.body,'dialog','dialog','','polish-config')
    dialog.setAttribute('aria-labelledby','live-title')
    dialog.setAttribute('data-no-dictation','')
    dialog.setAttribute('data-no-reading','')
    const header=add(dialog,'div','','','line')
    add(header,'h2','title','实时字幕 · 自带密钥')
    const close=button(header,'close','关闭')
    add(dialog,'p','','只在这里预览，可复制已定稿内容。不会改写笔记、执行指令或向输入框投送。','polish-info')
    const settings=add(dialog,'details','settings')
    const caption=add(settings,'summary','','连接设置','polish-info')
    const fields=add(settings,'div','','','polish-fields')
    function field(id,label,pairs){
      const node=add(add(fields,'label','',label),pairs?'select':'input',id)
      node.autocomplete='off'
      if(pairs)for(const [value,name] of pairs)add(node,'option','',name).value=value
      else node.spellcheck=false
      return node
    }
    const model=field('model','模型',models)
    const region=field('region','阿里云地域',[['cn-beijing','北京'],['ap-southeast-1','新加坡']])
    const source=field('source','源语言',[['auto','自动'],...languages])
    const target=field('target','目标语言 · 仅翻译',languages)
    const workspace=field('workspace','工作空间 ID')
    workspace.maxLength=63
    const token=field('token','临时 API 密钥')
    token.type='password'
    token.maxLength=4096
    token.autocomplete='new-password'
    const info=add(settings,'details')
    add(info,'summary','','如何连接本机中继','polish-info')
    add(info,'p','','请在这台电脑上运行可信中继，仅允许当前页面来源。连接到本机 127.0.0.1:17873 后才会使用云端字幕。','polish-info')
    add(info,'code','command','otoji-live-relay '+location.origin,'model-status')
    add(settings,'p','','本机中继将本次密钥和新语音发送至所选地域的阿里云百炼，不经 otoji.org 转发。服务商可能留存音频并向你的账户计费。关闭即停止并清空字幕。','polish-info')
    const notice=add(settings,'label','','','switch')
    const consent=add(notice,'input','consent')
    consent.type='checkbox'
    consent.autocomplete='off'
    add(notice,'span','','我同意为本次字幕发送新语音，并承担可能产生的费用。')
    const actions=add(settings,'div','','','polish-fields')
    const start=button(actions,'start','开始字幕')
    const finish=button(add(dialog,'div','','','polish-fields'),'finish','停止并定稿')
    const status=add(dialog,'p','status','','model-status')
    status.setAttribute('role','status')

    let current,approved=false
    function lane(id,name){
      const section=add(dialog,'section',id)
      const row=add(section,'div','','','line')
      const label=add(row,'strong','',name)
      const copy=button(row,'copy-'+id,'复制定稿')
      copy.setAttribute('aria-label','复制'+name+'定稿')
      copy.disabled=true
      const value=add(section,'p',id+'-text','','log-text')
      let confirmed=''
      copy.addEventListener('click',async event=>{
        if(!event.isTrusted || !dialog.open || !confirmed)return
        const captured=confirmed
        let ok=false
        try{await navigator.clipboard.writeText(captured);ok=true}catch{}
        if(dialog.open && confirmed===captured)copy.textContent=ok?'已复制':'复制失败'
      })
      return {section,show(text,final){
        value.textContent=text
        label.textContent=name+(text&&!final?' · 识别中':'')
        if(final){
          confirmed=text
          copy.disabled=!confirmed
          copy.textContent='复制定稿'
        }
      }}
    }
    const original=lane('original','原文'),translation=lane('translation','译文')
    const translating=()=>model.value===models[2][0] || model.value===models[3][0]
    function resetText(){
      original.show('',true)
      translation.show('',true)
    }
    function revoke(){
      consent.checked=false
      approved=false
    }
    function update(){
      const active=!!current
      const auto=model.value===models[2][0]
      if(auto)source.value='auto'
      for(const node of [model,region,workspace,token,consent])node.disabled=active
      source.disabled=active || auto
      target.disabled=active || !translating()
      translation.section.hidden=!translating()
      start.disabled=active || !approved || !consent.checked || !token.value || !workspace.value.trim()
      finish.hidden=!active
      finish.disabled=!current?.session || current.finishing
      start.hidden=active
    }
    function available(){
      return dialog.open && !signal.aborted && canStart()===true
    }
    function end(message){
      const job=current
      current=null
      job?.abort.abort()
      job?.session?.cancel()
      revoke()
      token.value=''
      status.textContent=message
      update()
    }
    function stop(){
      end('')
      workspace.value=''
      resetText()
      if(dialog.open)dialog.close()
    }
    function setup(){
      if(dialog.open)return
      model.value=models[0][0]
      region.value='cn-beijing'
      source.value='auto'
      target.value='en'
      info.open=false
      settings.open=true
      caption.textContent='连接设置'
      resetText()
      workspace.value=token.value=''
      revoke()
      update()
      dialog.showModal()
      status.textContent=available()?'等待确认。':'请先开启浏览器或本机 App 识别，再使用实时字幕。'
    }
    function problem(job){
      if(job===current){
        settings.open=true
        caption.textContent='连接设置'
        end('实时字幕已停止。请检查本机中继、密钥、地域和网络。')
      }
    }
    async function begin(event){
      if(!event.isTrusted || current || !approved || !consent.checked || start.disabled)return
      if(!available()){
        end('请先开启浏览器或本机 App 识别。')
        return
      }
      resetText()
      const job=current={abort:new AbortController(),session:null,finishing:false}
      status.textContent='正在连接…'
      caption.textContent=models.find(([id])=>id===model.value)?.[1]+' · '+(region.value==='cn-beijing'?'北京':'新加坡')
      settings.open=false
      dialog.scrollTop=0
      update()
      const show=(lane,text,final)=>{
        if(job===current && dialog.open && !signal.aborted)lane.show(text,final)
      }
      try{
        const pending=window.OtojiQwenLive.open({
          model:model.value,region:region.value,source:source.value,
          target:translating()?target.value:undefined,
          workspace:workspace.value.trim(),token:token.value,consent:true,signal:job.abort.signal,
          onPartial:text=>show(original,text,false),onFinal:text=>show(original,text,true),
          onTranslation:(text,{final})=>show(translation,text,final),onError:()=>problem(job)
        })
        token.value=''
        const session=await pending
        if(current!==job){session.cancel();return}
        job.session=session
        if(!available()){stop();return}
        // Never upload pre-roll, overlapping replays or audio captured while opening.
        job.next=Date.now()*16
        status.textContent='实时字幕已连接 · 仅发送新语音'
        update()
      }catch{problem(job)}
    }
    async function drain(event){
      const job=current
      if(!event.isTrusted || !job?.session || job.finishing)return
      if(!available()){stop();return}
      job.finishing=true
      status.textContent='已停止送音，正在等待定稿…'
      update()
      try{
        const result=await job.session.finish()
        if(job!==current)return
        original.show(result.text,true)
        translation.show(result.translation,true)
        caption.textContent='重新配置并开始字幕'
        end(result.text||result.translation?'字幕已定稿。':'本次没有定稿内容。')
      }catch{problem(job)}
    }
    function feed(samples,left){
      const job=current
      if(!job?.session || job.finishing)return
      if(!available()){stop();return}
      if(!(samples instanceof Float32Array) || !Number.isSafeInteger(left) || samples.length>32000)return
      const now=Date.now()*16
      if(left>now+320)return
      const skip=Math.max(0,job.next-left,now-32000-left)
      if(skip>=samples.length)return
      const pcm=new Int16Array(samples.length-skip)
      for(let i=0;i<pcm.length;i++){
        const v=samples[i+skip]
        if(Number.isFinite(v))pcm[i]=Math.max(-32768,Math.min(32767,Math.round(v*32768)))
      }
      job.next=left+samples.length
      try{if(!job.session.push(pcm))problem(job)}catch{problem(job)}finally{pcm.fill(0)}
    }
    for(const node of [model,region,source,target,workspace,token]){
      node.addEventListener(node===workspace||node===token?'input':'change',()=>{
        if(current)return
        revoke()
        update()
      })
    }
    consent.addEventListener('change',event=>{
      approved=event.isTrusted && consent.checked
      update()
    })
    opener.addEventListener('click',event=>{if(event.isTrusted)setup()},{signal})
    start.addEventListener('click',begin)
    finish.addEventListener('click',drain)
    close.addEventListener('click',stop)
    dialog.addEventListener('cancel',stop)
    dialog.addEventListener('close',()=>{if(!dialog.open)stop()})
    window.addEventListener?.('pagehide',stop,{signal})
    signal.addEventListener('abort',()=>{stop();dialog.remove()},{once:true})
    return {stop,feed}
  }
})()
