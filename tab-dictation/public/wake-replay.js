// Replay selected clips through a fresh copy of the capture gate. Never touch the
// running detector, voice router, model lease, recording archive or input targets.
import {turnGate} from './smart-turn.js'

const frameSize=320
const samplesPerMs=16
const noop=()=>{}

// The live worker consumes paced audio. Feed offline audio one acknowledgement at
// a time so playback speed cannot trigger its overload fallback.
async function classify(pcm,signal,cfg,asset,endpoint){
  const flags=new Uint8Array(Math.ceil(pcm.length/frameSize))
  const frames=new WeakMap()
  let next,failed,stopReason,detector=''
  const gate=cfg.sleepGate({
    read:()=>cfg,show:noop,notify:noop,pressure:()=>false,endpoint:()=>endpoint,
    release:cfg.deep?()=>true:null,reload:()=>true,
    stop:()=>{stopReason=cfg.mode==='privacy'?'样音已进入隐私休眠':'样音静音超时'},
    activity(stamp,loud){
      if(loud)flags[stamp/20]|=2
      next?.()
    },
    send(frame){
      // Exclude the capture protocol's idle polling packets. Silence needed for
      // the ASR endpoint is reconstructed below without copying background audio.
      const index=frames.get(frame)
      if(index!==undefined)flags[index]|=1
    },
    vad:{
      create:mode=>new Worker(asset('worker.js?mode='+(mode==='webrtc'?'vad-webrtc':'vad')),{type:'module'}),
      status(text){
        if(!text || text==='—')return
        detector=text
        if(cfg.vad!=='auto' && text.includes('不可用')){
          failed=Error((cfg.vad==='webrtc'?'WebRTC VAD':'Silero')+' 样音检测不可用')
          next?.()
        }
      }
    }
  })
  const abort=()=>next?.()
  signal?.addEventListener('abort',abort,{once:true})
  try{
    gate.reset()
    for(let i=0;i<flags.length && !stopReason;i++){
      signal?.throwIfAborted()
      if(failed)throw failed
      const stamp=i*20, offset=i*frameSize
      const frame=new ArrayBuffer(648)
      new DataView(frame).setFloat64(0,stamp,true)
      const chunk=new Int16Array(frame,8)
      chunk.set(pcm.subarray(offset,offset+frameSize))
      frames.set(frame,i)
      let sum=0
      for(const v of chunk)sum+=v*v
      let complete=false
      next=()=>{complete=true}
      gate.tick(frame,stamp,Math.sqrt(sum/frameSize)/32768)
      if(!complete){
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('语音检测超时')),i===0?8500:1500)
          next=()=>{clearTimeout(timer);resolve()}
        })
      }
      next=null
      signal?.throwIfAborted()
      if(failed)throw failed
    }
  }finally{
    signal?.removeEventListener('abort',abort)
    gate.dispose()
  }
  return {flags,detector,stopReason}
}

// Use a separate Smart Turn state machine, only when its local model is cached.
// The per-clip gate cannot reset or observe a live target.
async function semantic(signal,asset){
  const model='https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx'
  if(!(await globalThis.caches?.match(model,{cacheName:'otoji-smart-turn-v3'}))?.ok)return
  signal?.throwIfAborted()
  const worker=new Worker(asset('worker.js?mode=smart-turn'),{type:'module'})
  const gate=turnGate(worker,noop)
  let pending,id=0
  function wait(ms,post=noop){
    return new Promise((resolve,reject)=>{
      signal?.throwIfAborted()
      const abort=()=>pending(false)
      const timer=setTimeout(abort,ms)
      pending=ok=>{
        clearTimeout(timer)
        signal?.removeEventListener('abort',abort)
        pending=null
        if(ok)resolve()
        else reject(Error('语义断句不可用'))
      }
      signal?.addEventListener('abort',abort,{once:true})
      post()
    })
  }
  const receive=worker.onmessage
  worker.onmessage=event=>{
    receive(event)
    const data=event.data
    pending?.(id===0?data?.type==='ready':data?.id===id && Number.isFinite(data.prob) &&
      data.prob>=0 && data.prob<=1)
  }
  worker.onerror=worker.onmessageerror=()=>pending?.(false)
  try{await wait(8000)}catch(e){gate.close();throw e}
  return {
    close:gate.close,
    async extra(pcm,run,limit,threshold){
      const right=run.voiceEnd+640
      if(right>limit || right-run.start<3200)return 0
      const left=Math.max(run.start,right-128000)
      const samples=new Float32Array(right-left)
      for(let i=left;i<Math.min(run.end,right);i++)samples[i-left]=pcm[i]/32768
      const target={chunks:[samples],length:samples.length,silent:640}
      try{
        id++
        await wait(1500,()=>{if(!gate.hold(target,threshold))pending?.(false)})
        target.silent=threshold
        return gate.hold(target,threshold)?600*samplesPerMs:0
      }finally{samples.fill(0);gate.reset(target)}
    }
  }
}

window.otojiWakeReplay=async({pcm,signal,settings,asset})=>{
  signal?.throwIfAborted()
  if(!(pcm instanceof Int16Array))throw TypeError('需要单声道 16 kHz PCM16 样音')
  const start=performance.now()
  const cfg={...settings}
  const endpoint=Math.max(100,Math.min(1500,Math.round(Number(cfg.endpointMs)/20)*20||200))
  let endpointMs=endpoint
  const result=(pcm,detail)=>({pcm,detail,elapsedMs:performance.now()-start,endpointMs:pcm.length?endpointMs:0})
  if(!pcm.length)return result(new Int16Array(),'无样音')
  if(!cfg.enabled || cfg.mode==='always')return pcm.some(v=>v!==0)?
    result(pcm.slice(),'持续识别'):result(new Int16Array(),'未检测到语音')
  if(typeof cfg.sleepGate!=='function')throw Error('唤醒规则未就绪')
  const {flags,detector,stopReason}=await classify(pcm,signal,cfg,asset,endpoint)
  signal?.throwIfAborted()
  const runs=[]
  for(let i=0;i<flags.length;){
    if(!(flags[i]&1)){i++;continue}
    const start=i*frameSize
    let voiceEnd
    while(flags[i]&1){
      if(flags[i]&2)voiceEnd=Math.min(pcm.length,(i+1)*frameSize)
      i++
    }
    if(voiceEnd!==undefined)runs.push({start,voiceEnd,end:Math.min(i*frameSize,pcm.length)})
  }
  if(!runs.length)return result(new Int16Array(),detector+' · '+(stopReason||'未检测到语音'))
  const out=new Int16Array(pcm.length)
  const threshold=endpoint*samplesPerMs
  let n=0,turn,extended=0
  try{
    if(cfg.smartTurn){
      try{turn=await semantic(signal,asset)}catch{signal?.throwIfAborted()}
    }
    for(const [i,run] of runs.entries()){
      const limit=runs[i+1]?.start??pcm.length
      let extra=0
      if(turn){
        try{extra=await turn.extra(pcm,run,limit,threshold)}
        catch{signal?.throwIfAborted();turn.close();turn=null}
      }
      if(extra)extended++
      // End-to-final latency depends on the last pause, not earlier sentences.
      endpointMs=endpoint+extra/samplesPerMs
      out.set(pcm.subarray(run.start,run.end),n)
      // Keep selected post-roll. Beyond it, add only the bounded endpoint
      // silence available before the next accepted pre-roll or the clip end.
      n+=Math.max(run.end,Math.min(limit,run.voiceEnd+threshold+extra))-run.start
    }
    signal?.throwIfAborted()
    const info=cfg.smartTurn?(turn?' · 语义延长 '+extended+' 次':' · 语义不可用，沿用静音'):''
    return result(out.slice(0,n),detector+' · '+runs.length+' 段 · 断句 '+endpoint+' ms'+info)
  }finally{turn?.close();out.fill(0)}
}
