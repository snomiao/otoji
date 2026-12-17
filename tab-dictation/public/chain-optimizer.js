// One benchmark invocation owns its input copies. No transcripts enter the route cache.
const fold=value=>String(value).toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'')
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length
const now=()=>performance.now()
export function monitor(){
  const lanes=new Map()
  let last=-Infinity
  return {clear(){lanes.clear()},sample(lane,value,time=Date.now()){
    if(!Number.isFinite(value)||time-last<300000)return false
    const bad=lane==='confidence'?value<.65:lane==='rate'?value<.95:value>2000
    const recent=(lanes.get(lane)||[]).filter(x=>time-x<120000)
    if(!bad){lanes.delete(lane);return false}
    recent.push(time)
    lanes.set(lane,recent)
    if(recent.length<3)return false
    lanes.clear()
    last=time
    return true
  }}
}
export function detectors(cfg){
  return cfg.enabled && cfg.mode!=='always' && cfg.vad==='auto'?['silero','webrtc','adaptive']:[cfg.vad||'auto']
}
const names={auto:'自动',silero:'Silero',webrtc:'WebRTC',adaptive:'自适应音量',energy:'固定音量'}
export function rank(rows,active,automatic){
  const usable=rows.filter(r=>r.quality>=.55 && r.wake!==0 && r.speech!==0 && Number.isFinite(r.cost))
  const score=r=>.78*r.quality+.14/(1+r.cost/1000)+.08*Math.min(1,r.rate)
  usable.sort((a,b)=>score(b)-score(a))
  const top=usable[0],old=usable.find(r=>r.mode===active)
  if(automatic && old && score(top)-score(old)<.035)return old
  return top
}
export async function compare({clips,paths,polishes,settings,replay,recognize,polish,route,quality,signal,progress,check}){
  const rows=[],words=(settings.words||'').split(/[,，、\n]/).map(fold).filter(Boolean)
  const wordMode=settings.enabled&&settings.mode==='wake'
  if(wordMode && !clips.some(c=>c.kind==='wake'))throw Error('wake')
  const models=polishes.length?polishes:[null]
  for(const vad of detectors(settings)){
    const gated=[]
    try{
      for(const clip of clips){
        check()
        const result=await replay(clip.pcm,{...settings,vad},signal)
        gated.push(result)
      }
      for(const path of paths){
        check()
        const raw=[]
        try{
          for(const [i,clip] of clips.entries()){
            check()
            progress(vad,path,i+1)
            const gate=gated[i],pcm=gate.pcm.slice()
            const start=now()
            let result
            try{
              if(pcm.length)result=await recognize(path,pcm,signal)
              if(gate.pcm.length && typeof result?.text!=='string')throw Error()
            }finally{if(pcm.byteLength)pcm.fill(0)}
            check()
            const elapsed=now()-start
            const asr=Math.max(elapsed,Number(result?.elapsedMs)||0)
            const text=result?.text||''
            const wake=clip.kind==='wake'
            const match=fold(text)===fold(clip.reference)&&(!wordMode||words.includes(fold(text)))
            raw.push({clip,wake,text:wake?text:route(text),match,asr,gate:gate.elapsedMs||0,
              wait:gate.endpointMs??settings.endpointMs??0})
          }
        }catch{check();continue}
        for(const model of models){
          try{
            const scores=[]
            for(const r of raw){
              check()
              const start=now()
              const output=!r.wake&&r.text&&model?await polish(model.id,r.text,signal):r.text
              check()
              if(typeof output!=='string')throw Error()
              const polishMs=now()-start
              scores.push({...r,output,polishMs,quality:r.wake?Number(r.match):quality(output,{...r.clip,label:'录音'}),
                audio:r.clip.pcm.length/16,ms:r.gate+r.asr+polishMs})
            }
            const subset=w=>scores.filter(s=>s.wake===w).map(s=>s.quality)
            const ws=subset(true),ss=subset(false)
            const wake=ws.length?mean(ws):null,speech=ss.length?mean(ss):null
            const avg=k=>mean(scores.map(s=>s[k]))
            rows.push({vad,mode:path.mode,model:model?.id??null,quality:wake===null?speech:speech===null?wake:.3*wake+.7*speech,
              wake,speech,cost:avg('ms')+avg('wait'),rate:avg('audio')/Math.max(1,avg('ms')),
              gateMs:avg('gate'),asrMs:avg('asr'),polishMs:avg('polishMs'),wait:avg('wait'),
              details:scores.map(s=>[s.clip.reference,s.text,s.output])})
          }catch{check()}
        }
      }
    }catch{check()}
    finally{for(const g of gated)if(g.pcm.byteLength)g.pcm.fill(0)}
  }
  signal.throwIfAborted()
  return rows
}
export function mountOptimizer({box,signal,enabled,refresh,eligible,remote,env,current,benchmark,quality,idle,canProbe,canBenchmark,record,context,apply}){
  const add=(parent,tag,text='')=>{
    const n=document.createElement(tag)
    n.textContent=text;parent.append(n)
    if(tag==='button')n.type='button'
    return n
  }
  let job,automatic=false,other=false,ready=false,selected,signature='',approved='',timer,pending=false,waiting,stamp=0
  const health=monitor(),seen=new Map()
  const root=add(box,'div')
  root.id='personal-samples'
  const manager=window.otojiPersonalSamples({root,signal,record,changed:()=>{if(ready)refresh()}})
  const consent=add(box,'label'),allow=add(consent,'input'),notice=add(consent,'span')
  allow.type='checkbox';allow.autocomplete='off'
  const actions=add(box,'div')
  actions.className='sample-row'
  const start=add(actions,'button','立即优化'),cancel=add(actions,'button','取消优化')
  start.id='smart-optimize'
  const status=add(box,'small'),results=add(box,'div')
  status.setAttribute('role','status')
  let noiseBand
  const config=()=>{
    const c=context(),e=env()
    const paths=eligible(),polishes=c.polishes||[]
    // Use a stable noise band. Normal fluctuations during a trial should
    // neither invalidate its result nor switch active models.
    if(Number.isFinite(e.noise)){
      const db=Math.log2(e.noise+.0005)
      if(noiseBand===undefined||Math.abs(db-noiseBand)>=2)noiseBand=Math.round(db)
    }
    const key=JSON.stringify([manager.ids(),paths.map(p=>[p.mode,p.label.split(' → ')[0],p.remote,p.trialEndpoint]),polishes,c.settings,c.rules,
      e.mic,e.workload,noiseBand,navigator.connection?.effectiveType])
    return {...c,key,paths,polishes}
  }
  function reset(){
    allow.checked=false;approved=''
  }
  const cacheKey=async key=>{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))
    return 'otoji.chain.v1.'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
  }
  function restore(key){
    const request=++stamp
    cacheKey(key).then(k=>{
      if(signal.aborted||stamp!==request||signature!==key||!enabled()||job)return
      const value=JSON.parse(localStorage.getItem(k))
      if(!value || Date.now()-value.at>=3600000 || Date.now()<value.at)return
      const cfg=config()
      if(cfg.blocked||cfg.key!==key)return
      const path=cfg.paths[value.path],model=cfg.polishes[value.polish]
      if(!path||!detectors(cfg.settings).includes(value.vad)||(cfg.polishes.length&&!model))return
      selected={mode:path.mode,vad:value.vad,model:model?.id??null,at:value.at}
      status.textContent='沿用本机一小时内的优化结果 · '+label(selected,cfg)
      apply(selected,false)
      refresh()
    }).catch(()=>{})
  }
  const label=(r,c)=>[c.settings.enabled&&c.settings.mode!=='always'?names[r.vad]:'直通',
    c.paths.find(p=>p.mode===r.mode)?.label.split(' → ')[0],c.polishes.find(p=>p.id===r.model)?.label].filter(Boolean).join(' → ')
  function sync(busy=false){
    other=busy
    const c=config()
    if(signature!==c.key){
      signature=c.key
      job?.abort();selected=waiting=undefined;health.clear();pending=false
      clearTimeout(timer);reset();status.textContent='';results.replaceChildren()
      apply(null,false)
      if(enabled())restore(signature)
    }
    const external=[...c.paths.filter(remote).map(p=>p.label.split(' → ')[0]),...c.polishes.filter(p=>p.remote).map(p=>p.label)]
    consent.hidden=!external.length||!enabled()
    notice.textContent='本次允许将'+(manager.ids().length?'个人样音':'内置样音')+'发往所选远端识别服务、识别文本发往远端润稿服务（'+external.join('、')+'）。可能留存或收费。'
    manager.setBusy(!!job||busy)
    allow.disabled=busy||!!job||manager.busy()
    start.disabled=!enabled()||busy||!!job||manager.busy()||!canBenchmark()
    cancel.hidden=!job
  }
  function show(rows,winner,c){
    results.replaceChildren()
    const pct=v=>v===null?'—':Math.round(v*100)+'%'
    for(const row of rows){
      const d=add(results,'details')
      add(d,'summary',(row===winner?'✓ ':'')+label(row,c)+' · 唤醒 '+pct(row.wake)+' · 正文 '+pct(row.speech)+' · '+Math.round(row.cost)+' ms · '+row.rate.toFixed(2)+'×')
      add(d,'small','检测 '+Math.round(row.gateMs)+' + 断句等待 '+Math.round(row.wait)+' + 识别 '+Math.round(row.asrMs)+' + 润稿 '+Math.round(row.polishMs)+' ms')
      for(const [expected,raw,output] of row.details)add(d,'p',expected+' → '+raw+(output!==raw?' → '+output:''))
    }
  }
  async function optimize(auto){
    if(job||signal.aborted||!enabled()||other||manager.busy()||!canBenchmark())return
    const c=config(),authorized=!auto&&approved===c.key&&allow.checked
    reset()
    const paths=c.paths.filter(p=>(authorized||!remote(p))&&(!auto||canProbe(p)))
    const polishes=c.polishes.filter(p=>authorized||!p.remote)
    if(c.blocked || !paths.length || (c.polishes.length&&!polishes.length)){
      status.textContent=c.blocked||'没有可用的本机链路。远端测试需要本次授权。'
      return
    }
    const controller=job=new AbortController(),s=controller.signal
    const timeout=setTimeout(()=>controller.abort(),300000)
    automatic=auto
    stamp++;pending=false
    clearTimeout(timer)
    const check=()=>{
      const next=config()
      if(!enabled()||!canBenchmark()||next.blocked||next.key!==c.key||(auto&&!idle()))controller.abort()
      s.throwIfAborted()
    }
    let clips=[],batch
    try{
      sync();refresh()
      results.replaceChildren()
      clips=manager.clips()
      if(!clips.length)clips=await window.otojiDemoAudio('0')
      check()
      const recognize=(path,pcm,signal)=>benchmark(path,pcm,signal,undefined,batch)
      if(clips.length>1)batch=window.OtojiBenchmark?.createReviewer?.()
      const rows=await compare({clips,paths,polishes,signal:s,check,quality,recognize,...c.pipeline,
        settings:c.settings,progress:(vad,path,n)=>{status.textContent='评测中 · '+names[vad]+' · '+path.label.split(' → ')[0]+' · '+n+'/'+clips.length}})
      check()
      const best=rank(rows,current()?.mode,auto)
      if(!auto)show(rows,best,c)
      if(!best){status.textContent='没有合格链路，保留当前设置。请检查唤醒口令和样音。';return}
      selected={mode:best.mode,model:best.model,vad:best.vad,at:Date.now()}
      health.clear()
      status.textContent=(auto?'自动优化':'本次优选')+' · '+label(best,c)+' · '+(manager.ids().length?'个人':'内置')+'样音 '+clips.length+' 段'
      const saved={at:selected.at,vad:best.vad,path:c.paths.findIndex(p=>p.mode===best.mode),polish:c.polishes.findIndex(p=>p.id===best.model)}
      cacheKey(c.key).then(k=>localStorage.setItem(k,JSON.stringify(saved))).catch(()=>{})
      if(!authorized && (paths.length<c.paths.length || polishes.length<c.polishes.length))
        status.textContent+=' · 仅评估可用本机链路'
      waiting=selected
    }catch(e){
      status.textContent=s.aborted?'优化已取消。':e.message==='wake'?'请先录制一段单独的唤醒口令。':'优化失败，保留当前链路。'
    }finally{
      clearTimeout(timeout)
      batch?.close()
      for(const clip of clips)if(clip.pcm.byteLength)clip.pcm.fill(0)
      job=null
      if(!signal.aborted){refresh();if(waiting)settle()}
    }
  }
  function settle(){
    clearTimeout(timer)
    if(!enabled()||signal.aborted||(!waiting&&!pending))return
    if(config().key!==signature){refresh();return}
    if(other||manager.busy()||job||!idle()||!canBenchmark()){timer=setTimeout(settle,5000);return}
    if(waiting){
      const w=waiting;waiting=null
      if(!config().blocked)apply(w,true)
      return
    }
    void optimize(true)
  }
  function sample(lane,value){
    if(enabled()&&!job&&!pending&&!waiting&&health.sample(lane,value)){
      pending=true
      status.textContent='连续三次'+({confidence:'置信度偏低',rate:'识别跟不上语速',delay:'出字较慢'})[lane]+'，空闲时本机优化。'
      timer=setTimeout(settle,5000)
    }
  }
  function close(){manager.stop();reset();results.replaceChildren();if(!automatic)job?.abort()}
  signal.addEventListener('abort',()=>{clearTimeout(timer);job?.abort()},{once:true})
  allow.onchange=e=>{approved=e.isTrusted&&allow.checked?signature:''}
  cancel.onclick=()=>job?.abort()
  start.onclick=e=>{if(e.isTrusted)void optimize(false)}
  ready=true
  return {sync,close,sample,running:()=>!!job&&!automatic,busy:()=>!!job||manager.busy(),interrupt(){if(automatic)job?.abort()},stop(){job?.abort();reset();manager.stop();pending=false;health.clear()},
    toggle(){signature='';job?.abort();health.clear();refresh()},
    pick(){return enabled()&&selected&&Date.now()-selected.at<3600000&&signature===config().key?selected:undefined},
    log(msg){
      if(!enabled()||!msg?.finalized||msg.finalized!==msg.sentences?.length||['cancelled','edited','paused','sensitive'].includes(msg.reason))return
      const key=[msg.target,msg.start,msg.finalized].join('/')
      if(seen.has(key))return
      seen.set(key,true)
      if(seen.size>100)seen.delete(seen.keys().next().value)
      sample('confidence',msg.segments?.[msg.finalized-1]?.confidence)
      if(msg.reason==='no-target')sample('delay',msg.recognizedAt-msg.speechEnd)
    }}
}
