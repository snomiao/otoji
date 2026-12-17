// Opt-in adapter. Never connect to a provider directly from the browser.
// The relay pins the provider, region, workspace, authorization header and origin.
;(()=>{
  const streaming='qwen-audio-3.1-asr-flash-streaming'
  const message='qwen-audio-3.1-asr-flash-message'
  const live35='qwen3.5-livetranslate-flash-realtime'
  const live38='qwen3.8-livetranslate-flash-realtime'
  const supported=new Set(['zh','en','ja','ko','fr','de','ru','es','pt','ar'])
  const relay='ws://127.0.0.1:17873/stream'
  const limit=10*60*16000
  const failed=()=>new Error('实时语音连接失败，请检查本机中继、服务配置和网络。')
  const aborted=()=>new DOMException('已取消实时语音','AbortError')
  function field(value,max=65536){
    if(typeof value!=='string'||value.length>max)throw failed()
    return value
  }
  function sessionConfig(model,source,target){
    const translation={language:target}
    if(model===live38)return {
      input_modalities:['audio'],output_modalities:['text'],translation,
      audio:{input:{format:{type:'pcm',sample_rate:16000},turn_detection:{type:'server_vad'}}}
    }
    const input_audio_transcription={model:'qwen3-asr-flash-realtime'}
    if(source!=='auto')input_audio_transcription.language=source
    return {modalities:['text'],sample_rate:16000,input_audio_format:'pcm',
      turn_detection:{type:'server_vad'},translation,input_audio_transcription}
  }

  // A partial replaces the current version of its item. Never promote an
  // unfinished preview to a result when the transport times out or closes.
  function track(notify){
    const items=new Map()
    let length=0
    const read=final=>{
      let out=''
      for(const item of items.values()){
        if(final&&!item.final)break
        out+=item.text
      }
      return out
    }
    function update(id,text,final,delta=false){
      const old=items.get(id)
      if(old?.final)return
      if(delta)text=(old?.text||'')+text
      if(old?.text===text && !final)return
      length+=text.length-(old?.text.length||0)
      if(length>65536 || (!old && items.size>=2048))throw failed()
      items.set(id,{text,final})
      notify(read(final),final)
    }
    return {update,done:()=>read(true),clear:()=>items.clear()}
  }
  async function open({model,region,workspace,token,consent,source,target,signal,
    onPartial,onFinal,onTranslation,onError}={}){
    const live=model===live35 || model===live38
    if(signal?.aborted)throw aborted()
    if(consent!==true)throw Error('请先确认使用自带密钥并发送本次音频。')
    if(!live && source===undefined)source='auto'
    if(![streaming,message,live35,live38].includes(model) ||
       !['cn-beijing','ap-southeast-1'].includes(region) ||
       typeof workspace!=='string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspace) ||
       typeof token!=='string' || !/^[\x21-\x7e]{1,4096}$/.test(token) ||
       (source!=='auto' && !supported.has(source)) ||
       (live && !supported.has(target)) || (model===live38 && source!=='auto'))
      throw Error('请检查模型、地域、工作空间、密钥和语言设置。')

    const id=crypto.randomUUID()
    const header=action=>({action,task_id:id,streaming:'duplex'})
    const original=track((text,final)=>(final?onFinal:onPartial)?.(text))
    const translation=track((text,final)=>onTranslation?.(text,{final}))
    const buffer=new DataView(new ArrayBuffer(3200)) // mono PCM16 LE, 100 ms
    let phase='opening',size=0,total=0,timer,error
    let start,rejectStart,complete,rejectEnd,ending,result
    const opening=new Promise((yes,no)=>{start=yes;rejectStart=no})
    let socket
    try{socket=new WebSocket(relay)}catch{throw failed()}
    const cancel=()=>stop(aborted())
    function stop(reason){
      if(phase==='closed')return
      const started=phase==='active'||phase==='finishing'
      phase='closed'
      token=''
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      socket.onopen=socket.onmessage=socket.onclose=socket.onerror=null
      try{socket.close()}catch{}
      new Uint8Array(buffer.buffer).fill(0)
      if(!reason)result={text:original.done(),translation:translation.done()}
      original.clear()
      translation.clear()
      if(!reason){complete(result);return}
      error=reason
      if(!started)rejectStart(reason)
      else{
        rejectEnd?.(reason)
        if(reason.name!=='AbortError')onError?.(reason)
      }
    }
    function arm(ms){
      clearTimeout(timer)
      timer=setTimeout(()=>stop(Error('实时语音超时，已停止发送。')),ms)
    }
    function send(value){
      if(socket.bufferedAmount>1024*1024)throw failed()
      socket.send(typeof value==='string'||value instanceof ArrayBuffer?value:JSON.stringify(value))
    }
    function flush(){
      if(!size)return
      const frame=buffer.buffer.slice(0,size)
      if(live)send({type:'input_audio_buffer.append',audio:btoa(String.fromCharCode(...new Uint8Array(frame)))})
      else send(frame)
      new Uint8Array(buffer.buffer).fill(0,0,size)
      size=0
    }
    function push(pcm){
      if(phase!=='active')return false
      if(!(pcm instanceof Int16Array)||pcm.length>limit-total){stop(failed());return false}
      if(!pcm.length)return true
      total+=pcm.length
      try{
        for(let i=0;i<pcm.length;i++){
          buffer.setInt16(size,pcm[i],true)
          size+=2
          if(size===buffer.byteLength)flush()
        }
        arm(30000)
        return true
      }catch{stop(failed());return false}
    }
    function finish(){
      if(ending)return ending
      if(error)return Promise.reject(error)
      phase='finishing'
      ending=new Promise((yes,no)=>{complete=yes;rejectEnd=no})
      arm(30000)
      try{
        flush()
        send(live?{type:'session.finish'}:{header:header('finish-task'),payload:{input:{}}})
      }catch{stop(failed())}
      return ending
    }
    function ready(){
      phase='active'
      arm(30000)
      start({push,finish,cancel})
    }
    function finished(){
      if(phase!=='finishing')throw failed()
      stop()
    }
    const events=new Set()
    function receiveLive(msg){
      if(phase==='created'&&msg.type==='session.created'){
        phase='configured'
        send({type:'session.update',session:sessionConfig(model,source,target)})
        return
      }
      if(phase==='configured'&&msg.type==='session.updated')return ready()
      if(phase!=='active' && phase!=='finishing')throw failed()
      if(msg.type==='session.finished')return finished()
      if(msg.type==='conversation.item.input_audio_transcription.failed' ||
         (msg.type==='response.done' && msg.response?.status && msg.response.status!=='completed'))throw failed()
      const src='conversation.item.input_audio_transcription.'
      const dst='response.text.'
      const input=msg.type.startsWith(src)
      if(!input && !msg.type.startsWith(dst))return
      const name=msg.type.slice(input?src.length:dst.length)
      const lane=input?original:translation
      const key=field(msg.item_id,256)
      if(!key)throw failed()
      if(name==='delta'){
        if(msg.event_id){
          if(events.has(field(msg.event_id,256)))return
          events.add(msg.event_id)
          if(events.size>1024)events.delete(events.values().next().value)
        }
        lane.update(key,field(msg.delta),false,true)
      }else if(name==='text')lane.update(key,field(msg.text)+field(msg.stash??''),false)
      else if(name===(input?'completed':'done'))lane.update(key,field(input?msg.transcript:msg.text),true)
    }
    function receiveASR(msg){
      if(msg.header?.task_id!==id)throw failed()
      const name=msg.header.event
      if(name==='task-failed')throw failed()
      if(phase==='started'&&name==='task-started')return ready()
      if(phase!=='active' && phase!=='finishing')throw failed()
      if(name==='task-finished')return finished()
      if(name!=='result-generated')return
      const sentence=msg.payload?.output?.sentence
      if(sentence?.heartbeat===true)return
      if(!Number.isSafeInteger(sentence?.sentence_id)||sentence.sentence_id<1)throw failed()
      original.update(sentence.sentence_id,field(sentence.text),sentence.sentence_end===true)
    }
    signal?.addEventListener('abort',cancel,{once:true})
    arm(15000)
    socket.onopen=()=>{
      try{
        phase='relay'
        send({type:'connect',model,region,workspace,token})
      }catch{stop(failed())}finally{token=''}
    }
    socket.onmessage=({data})=>{
      if(phase==='closed')return
      try{
        const msg=JSON.parse(field(data,256*1024))
        if(msg.type==='error')throw failed()
        if(phase==='relay'){
          if(msg.type!=='connected')throw failed()
          if(live){phase='created';return}
          phase='started'
          const parameters={format:'pcm',sample_rate:16000}
          if(model===message)parameters.intermediate_result_enabled=true
          if(source!=='auto')parameters.language_hints=[source]
          send({header:header('run-task'),payload:{task_group:'audio',task:'asr',function:'recognition',model,parameters,input:{}}})
        }else if(live)receiveLive(msg)
        else receiveASR(msg)
      }catch{stop(failed())}
    }
    socket.onclose=socket.onerror=()=>stop(failed())
    return opening
  }
  window.OtojiQwenLive=Object.freeze({open})
})()
