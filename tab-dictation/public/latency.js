// Keep real delivery timings separate from isolated recognition tests. A transient
// target ID joins the capture, write and optional polish signals in any order.
(() => {
  'use strict'
  const TTL = 120000
  const median = values => {
    const sorted = values.slice().sort((a,b)=>a-b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid])/2
  }
  const ms = n => Math.round(n) + ' ms'

  const reference='明天上午九点，林小雨在上海测试 Otoji 语音识别。'
  const normalize=s=>Array.from(s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,''))
  // Character accuracy, with substitutions, insertions and deletions counting equally.
  // Only fold number forms in the benchmark's known numeric contexts.
  function numbers(text) {
    const digit=c=>'零一二三四五六七八九'.indexOf(c)
    return text.normalize('NFKC')
      .replace(/[零一二三四五六七八九]{3,}/g,n=>Array.from(n,digit).join(''))
      .replace(/[一二三四五六七八九]?十[一二三四五六七八九]?(?=元|点|點)/g,n=>{
        const [t,u]=n.split('十')
        return String((t?digit(t):1)*10+(u?digit(u):0))
      })
      .replace(/[零一二三四五六七八九](?=元|点|點)/g,digit)
  }
  function accuracy(text,reference) {
    const a=normalize(reference), b=normalize(text.slice(0,512))
    let prev=Array.from({length:a.length+1},(_,i)=>i)
    for (const [j,c] of b.entries()) {
      const next=[j+1]
      for (let i=0;i<a.length;i++) next.push(Math.min(prev[i+1]+1,next[i]+1,prev[i]+Number(c!==a[i])))
      prev=next
    }
    return Math.max(0,1-prev[a.length]/a.length)
  }
  const remote=p=>p.mode==='byok'||p.remote===true||
    (p.remote!==false && !p.browser && !p.mode?.startsWith('browser-'))
  const enabled=p=>p.enabled!==false && (p.mode!=='byok' || p.enabled===true)
  function fresh(sample,env) {
    const age=Date.now()-sample.at
    return age>=0 && age<60*60*1000 &&
      (!env.mic || !sample.mic || env.mic===sample.mic) &&
      (!env.mic || !sample.micHash || env.micHash===sample.micHash) &&
      (!env.workload || !sample.workload || env.workload===sample.workload) &&
      !(Number.isFinite(env.noise) && Number.isFinite(sample.noise) &&
        Math.abs(Math.log2((env.noise+.0005)/(sample.noise+.0005)))>=2)
  }

  // A dedicated, short-lived capture never connects to the delivery or replay pipeline.
  async function capture(signal,onReady,live) {
    const pcm=new Int16Array(16000*10), floors=[]
    let stream, worklet, timer, released=false, size=0, voiced=0
    const context=new AudioContext({latencyHint:'interactive'})
    const release=()=>{
      if (released) return
      released=true
      clearTimeout(timer)
      if (worklet) {worklet.port.onmessage=null; worklet.disconnect()}
      stream?.getTracks().forEach(track=>track.stop())
      if (context.state!=='closed') context.close().catch(()=>{})
    }
    signal.addEventListener('abort',release,{once:true})
    try {
      const request=(live ? Promise.resolve(new MediaStream([live.clone()])) : navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,
        noiseSuppression:true,autoGainControl:true},video:false})).then(s=>{
        if (released || signal.aborted || context.state==='closed') s.getTracks().forEach(t=>t.stop())
        else stream=s
      })
      // A permission prompt can remain unanswered. Cancellation must still
      // release the dashboard; the request above rejects any late stream.
      await Promise.race([
        Promise.all([request,context.resume(),context.audioWorklet.addModule(new URL('./meter.js',document.baseURI))]),
        new Promise((_,reject)=>signal.addEventListener('abort',reject,{once:true}))
      ])
      signal.throwIfAborted()
      const track=stream.getAudioTracks()[0]
      const mic=track.getSettings?.().deviceId
      worklet=new AudioWorkletNode(context,'capture')
      const source=context.createMediaStreamSource(stream)
      await new Promise((resolve,reject)=>{
        const finish=()=>resolve()
        signal.addEventListener('abort',reject,{once:true})
        track.onended=()=>reject()
        timer=setTimeout(()=>reject(),13000)
        worklet.port.onmessage=({data})=>{
          const frame=new Int16Array(data.frame,8,320)
          pcm.set(frame,size)
          size+=frame.length
          let sum=0
          for (const v of frame) sum+=(v/32768)**2
          const rms=Math.sqrt(sum/frame.length)
          if (rms>.008) voiced++
          floors.push(rms)
          if (size===pcm.length) finish()
        }
        source.connect(worklet)
        worklet.connect(context.destination)
        onReady(finish)
      })
      if (voiced<12 || size<8000) return
      floors.sort((a,b)=>a-b)
      return {pcm:pcm.slice(0,size),mic,noise:floors[Math.floor(floors.length/10)]}
    } finally {
      signal.removeEventListener('abort',release)
      release()
      pcm.fill(0)
    }
  }
  // Normal prior on log latency (one 1.5 s observation), fixed observation
  // variance. A beta prior with fractional successes tracks text accuracy.
  // Discount old evidence so device and network changes can reverse a choice.
  function posterior(points,now=Date.now()){
    let weight=0, logs=0, accuracy=1, total=2, successful=0
    for(const v of points){
      const age=now-v.at
      if(age<0 || age>3600000)continue
      const w=2**(-age/900000)
      weight+=w
      logs+=Math.log(Math.max(1,v.ms))*w
      accuracy+=v.quality*w
      total+=w
      if(v.quality>0)successful+=w
    }
    if(!weight)return
    return {ms:Math.exp((Math.log(1500)+logs)/(1+weight)),quality:accuracy/total,weight,successful}
  }
  function fastest(rows){
    const measured=rows.filter(r=>r.estimate?.successful>0)
    if(!measured.length)return
    const threshold=Math.max(.4,Math.max(...measured.map(r=>r.estimate.quality))-.15)
    return measured.filter(r=>r.estimate.quality>=threshold)
      .sort((a,b)=>a.estimate.ms-b.estimate.ms)[0]?.path.id
  }
  // Native Metal and WebGPU compete for the same local GPU and memory.
  const deviceKey=(p,fallback)=>p.peerId || (p.device==='native'?'browser':p.device) || fallback
  function sampleDevices(rows){
    const groups=new Map()
    for(const row of rows){
      const key=deviceKey(row.path,row.path.mode)
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(row)
    }
    return Array.from(groups.values(),group=>{
      // Random exploration with preference for missing or stale observations.
      const unknown=group.filter(r=>!r.estimate)
      if(unknown.length)return unknown[Math.floor(Math.random()*unknown.length)].path
      const weights=group.map(r=>1/(.2+r.estimate.weight))
      let n=Math.random()*weights.reduce((a,b)=>a+b,0)
      return (group.find((_,i)=>(n-=weights[i])<0)||group[0]).path
    })
  }
  function mount({root,signal,idle,adopt,canProbe=()=>true,current,paths,choose,benchmark,liveTrack=()=>null,canBenchmark=()=>true,environment=()=>({}),onEnvironment}) {
    const rates=new Map(), samples=new Map(), pending=new Map(), trials=new Map(), failures=new Set()
    let armed, message='', closed=false, run, finishCapture, consentKey='', lastMic='', lastNoise
    // The route may contain a private endpoint. Keep only a digest and numeric metrics.
    const resultKey='otoji.asrResults.v1', cacheKeys=new Map(), restored=new Set()
    function digest(id){
      if(!cacheKeys.has(id))cacheKeys.set(id,(async()=>{
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id))
        return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
      })().catch(()=>null))
      return cacheKeys.get(id)
    }
    function readCache(){
      try{
        const data=JSON.parse(localStorage.getItem(resultKey))
        if(Array.isArray(data))return data.filter(r=>r && Number.isFinite(r.at) &&
          r.at<=Date.now() && r.at>Date.now()-30*86400000).slice(0,48)
      }catch{}
      return []
    }
    const micTags=new Map()
    function micTag(id){
      if(!id)return
      if(!micTags.has(id)){
        micTags.set(id,null)
        digest('mic/'+id).then(tag=>{
          micTags.set(id,tag)
          if(!closed)refresh()
        })
      }
      return micTags.get(id)
    }
    function recordRate(id,audioMs,elapsedMs,source){
      const rate=audioMs/elapsedMs
      if(!(audioMs>0 && elapsedMs>0 && rate>0 && Number.isFinite(rate)))return
      const point={at:Date.now(),rate,source,...env()}
      rates.set(id,[...(rates.get(id)||[]),point].slice(-30))
      saveResults(id)
    }
    function speed(mode){
      const route=paths().find(p=>p.mode===mode)
      const points=rates.get(route?.id)?.filter(p=>Date.now()-p.at<30*86400000)
      const latest=points?.at(-1)
      if(!latest)return null
      const visible=points.map(({at,rate,source,workload})=>({at,rate,source,workload}))
      return {...visible.at(-1),points:visible,stale:!fresh(latest,env())}
    }
    function usage(mode,audioMs,elapsedMs){
      const route=paths().find(p=>p.mode===mode)
      if(route)recordRate(route.id,audioMs,elapsedMs,'usage')
    }
    async function saveResults(id){
      const key=await digest(id)
      if(!key || closed)return
      const metrics=({at,mic,micHash,noise,workload,delay,total,quality,raw,speed,memory,kind,gpuBufferPeakBytes,basis,sample,clipCount,audioMs,elapsedMs,latencyMs})=>
        ({at,micHash:micHash||micTag(mic),noise,workload,delay,total,quality,raw,speed,memory,kind,gpuBufferPeakBytes,basis,sample,clipCount,audioMs,elapsedMs,latencyMs})
      const row={key,at:Date.now(),rates:rates.get(id)?.map(({rate,source,...rest})=>({rate,source,...metrics(rest)})),tests:trials.get(id)?.map(metrics),writes:samples.get(id)?.map(metrics)}
      try{localStorage.setItem(resultKey,JSON.stringify([row,...readCache().filter(r=>r.key!==key)].slice(0,48)))}catch{}
    }
    async function restoreResults(id){
      if(restored.has(id))return
      restored.add(id)
      const key=await digest(id)
      if(!key || closed)return
      const row=readCache().find(r=>r.key===key)
      if(!row)return
      const valid=n=>Number.isFinite(n)&&n>=0
      function load(map,values,limit,check){
        if(map.has(id)||!Array.isArray(values))return
        const rows=values.slice(-limit).filter(v=>v && valid(v.at) && v.at<=Date.now() && check(v))
        if(rows.length)map.set(id,rows)
      }
      load(rates,row.rates,30,v=>valid(v.rate)&&v.rate>0&&['test','usage','probe'].includes(v.source))
      load(trials,row.tests,5,v=>valid(v.speed)&&valid(v.raw)&&v.raw<=1&&valid(v.quality)&&v.quality<=1 &&
        typeof v.sample==='string'&&typeof v.basis==='string'&&(!v.memory||valid(v.memory)&&typeof v.kind==='string'))
      load(samples,row.writes,31,v=>valid(v.total)&&valid(v.delay)&&v.total>=v.delay)
      refresh()
    }
    function env() {
      const {mic,noise,workload}=environment()||{}
      return {mic:mic||lastMic,micHash:micTag(mic||lastMic),noise:Number.isFinite(noise)?noise:lastNoise,workload}
    }
    const matrix=()=>paths().filter(enabled)
    const eligible=()=>matrix().filter(p=>p.safe!==false)
    const key=list=>JSON.stringify(list.filter(remote).map(p=>[p.id,p.label]))
    const ratio=(audio,elapsed)=>elapsed>0 && audio>0?(audio/elapsed).toFixed(2)+'×':'—'
    function add(parent,tag,text='') {
      const node = document.createElement(tag)
      node.textContent = text
      parent.appendChild(node)
      return node
    }
    root.replaceChildren()
    root.setAttribute('data-no-reading','')
    root.setAttribute('data-no-dictation','')
    const toggle = add(root,'button',benchmark?'测试已启用模型':'测试延迟')
    toggle.type = 'button'
    const modal=!!benchmark && typeof HTMLDialogElement!=='undefined'
    const panel = add(root,modal?'dialog':'div')
    if(modal){
      panel.id='asr-benchmark'
      panel.setAttribute('aria-labelledby','benchmark-heading')
      const header=add(panel,'div')
      header.className='line'
      add(header,'h2','识别模型测试').id='benchmark-heading'
      const close=add(header,'button','关闭')
      close.type='button'
      close.onclick=()=>panel.close()
      toggle.setAttribute('aria-haspopup','dialog')
      panel.onclose=()=>{
        stopPreview()
        demoConsent.checked=false
        run?.abort()
        panel.hidden=true
        consent.checked=false
        consentKey=''
        toggle.setAttribute('aria-expanded','false')
      }
    }
    panel.hidden = true
    panel.style.overflowX = 'auto'
    const note = add(panel,'p')
    note.setAttribute('role','status')
    const setting='otoji.smartASR.v1'
    let smart, info, timer, probe, status='', snapshot='', tickBusy=false
    const observations=new Map()
    const enabledSmart=()=>!!smart?.checked
    const statsKey=path=>setting+'.'+(path.browser?'browser.':'host.')+path.mode
    function historyFor(path){
      if(!observations.has(path.id)){
        let values=[]
        if(path.mode!=='byok'){
          try{
            const rows=JSON.parse(localStorage.getItem(statsKey(path)))
            if(Array.isArray(rows))values=rows.slice(-32).filter(v=>v && Number.isFinite(v.at) &&
              Number.isFinite(v.ms) && v.ms>0 && Number.isFinite(v.quality) && v.quality>=0 && v.quality<=1)
          }catch{}
        }
        observations.set(path.id,values)
      }
      return observations.get(path.id)
    }
    const observe=(path,elapsed,quality,duration)=>{
      // Standardize to four seconds. Persist no audio, transcripts, device IDs or API URLs.
      const history=historyFor(path)
      history.push({...env(),at:Date.now(),ms:elapsed*4/Math.max(.5,duration),quality})
      if(history.length>32)history.shift()
      if(path.mode!=='byok'){
        try{localStorage.setItem(statsKey(path),JSON.stringify(history.map(({at,ms,quality,workload})=>({at,ms,quality,workload}))))}catch{}
      }
    }
    function estimates(list){
      const context=env()
      const rows=list.map(path=>({path,estimate:posterior(historyFor(path).filter(v=>fresh(v,context))),
        actual:live(samples,path.id,context)}))
      // A user-visible write includes segmentation and polishing, while a probe
      // includes model preparation. Only mix the two when all contenders have writes.
      const measured=rows.filter(r=>r.estimate)
      if(measured.length && measured.every(r=>r.actual.length>=2)){
        for(const row of measured){
          const weight=Math.min(.85,row.actual.length/(row.actual.length+2))
          row.estimate.ms=weight*median(row.actual.map(v=>v.delay))+(1-weight)*row.estimate.ms
        }
      }
      return rows
    }
    function recommend(ids){
      if(!enabledSmart())return
      const list=eligible().filter(p=>ids.includes(p.id))
      if(list.length<2)return
      return fastest(estimates(list))
    }
    // Passive measurements remain useful with smart probing disabled. Reading
    // a profile never schedules a benchmark or changes the selected path.
    function profile(path){
      if(typeof path==='string')path=paths().find(p=>p.id===path || p.mode===path)
      const id=path?.id
      if(closed || !id)return {rate:undefined,delay:undefined,quality:undefined,failed:false}
      const context=env()
      const writes=live(samples,id,context)
      const tests=live(trials,id,context)
      const latest=live(rates,id,context).at(-1)
      const estimate=path.mode && (!writes.length || !tests.length)
        ? posterior(historyFor(path).filter(p=>fresh(p,context))) : undefined
      const middle=values=>values.length?median(values):undefined
      const sample=tests.at(-1)
      const rate=latest?.rate ?? (sample?.audioMs>0 && sample.elapsedMs>0
        ? sample.audioMs/sample.elapsedMs : undefined)
      const delay=middle(writes.map(v=>v.delay)) ??
        middle(tests.map(t=>Number.isFinite(t.latencyMs) && t.latencyMs>0?t.latencyMs:t.speed)) ??
        estimate?.ms
      const quality=middle(tests.map(t=>t.quality)) ?? estimate?.quality
      return {rate,delay,quality,failed:failures.has(id)}
    }
    function interrupt(){
      if(probe && !probe.signal.aborted)probe.abort()
    }
    function schedule(delay){
      clearTimeout(timer)
      if(!closed && enabledSmart())timer=setTimeout(tick,delay)
    }
    async function tick(){
      if(closed || !enabledSmart() || tickBusy)return
      tickBusy=true
      let attempted=false
      async function round(){
        if(closed || !enabledSmart() || run || preview || !canBenchmark() || !idle())return
        const list=eligible()
        if(matrix().length<2 || !list.length)return
        const ids=list.map(p=>p.id).join('\n')
        const valid=()=>!closed && enabledSmart() && !run && !preview && canBenchmark() && idle() &&
          eligible().map(p=>p.id).join('\n')===ids
        const controller=probe=new AbortController()
        const signal=controller.signal
        let sample
        try{
          const targets=sampleDevices(estimates(list.filter(p=>canProbe(p))))
          if(!targets.length)return
          const index=Math.floor(Math.random()*window.otojiDemoCommonCount)
          ;[sample]=await window.otojiDemoAudio(String(index))
          if(!valid() || signal.aborted)return
          attempted=true
          status='抽测中 · '+targets.map(p=>p.label).join('、')
          refresh()
          let ok=0
          await Promise.allSettled(targets.map(async path=>{
            const pcm=sample.pcm.slice()
            let worker
            try{
              if(!valid() || signal.aborted || !canProbe(path))return
              const result=await benchmark(path,pcm,signal,adopt && path.browser ? candidate=>{
                if(signal.aborted)return false
                worker=candidate
                return true
              }:undefined)
              if(!valid() || signal.aborted)return
              if(typeof result?.text!=='string' || !Number.isFinite(result.elapsedMs))throw Error()
              const quality=accuracy(numbers(result.text.slice(0,512)),numbers(sample.reference))
              observe(path,result.elapsedMs,quality,sample.pcm.length/16000)
              recordRate(path.id,sample.pcm.length/16,result.elapsedMs,'probe')
              ok++
              if(worker && quality>=.6 && valid()){
                const rows=estimates(list)
                const active=rows.find(r=>r.path.id===current()?.id)
                const next=rows.find(r=>r.path.id===path.id)
                if(active?.path.browser && active.estimate?.weight>=1 && next.estimate?.weight>=1 &&
                  next.estimate.ms<active.estimate.ms*.85 && fastest(rows)===path.id &&
                  adopt(path,worker))worker=undefined
              }
            }catch{
              if(!signal.aborted && valid())observe(path,30000,0,4)
            }finally{worker?.terminate();if(pcm.byteLength)pcm.fill(0)}
          }))
          status=signal.aborted?'抽测已让位给听写或手动测试':'上轮 '+sample.label+' · '+ok+'/'+targets.length+' 成功'
        }finally{
          sample?.pcm.fill(0)
          if(probe===controller)probe=undefined
        }
      }
      try{
        if(navigator.locks?.request)
          await navigator.locks.request('otoji-asr-probe',{ifAvailable:true},lock=>lock&&round())
        else await round()
      }catch{status='暂时无法抽测，稍后重试'}
      finally{
        tickBusy=false
        if(!closed){
          const warming=attempted && estimates(eligible().filter(p=>canProbe(p))).some(row=>!row.estimate)
          schedule(attempted&&!warming?180000+Math.random()*180000:30000)
          refresh()
        }
      }
    }
    if(modal && idle){
      const box=add(panel,'section')
      box.className='smart-routing'
      const label=add(box,'label')
      smart=add(label,'input')
      smart.type='checkbox'
      smart.id='smart-asr'
      smart.autocomplete='off'
      add(label,'strong','智能路由')
      info=add(box,'span')
      info.setAttribute('role','note')
      add(box,'small','首次每 30 秒补测，随后空闲时每 3–6 分钟随机抽测已选模型，每台设备一次。仅用内置真人中英样音，可能下载模型并调用已授权的远端或计费 API。结合实测写入延迟和准确率。浏览器模型空闲时切换，跨设备下次开麦生效。')
      try{smart.checked=localStorage.getItem(setting)==='on'}catch{}
      smart.onchange=event=>{
        if(!event.isTrusted)return
        try{localStorage.setItem(setting,smart.checked?'on':'off')}catch{}
        interrupt()
        schedule(5000)
        refresh()
      }
      function changedNetwork(){
        interrupt()
        for(const p of paths().filter(remote)){
          observations.delete(p.id)
          samples.delete(p.id)
          trials.delete(p.id)
          try{localStorage.removeItem(statsKey(p))}catch{}
        }
        status='网络已变化，等待重新抽测'
        schedule(12000)
        refresh()
      }
      window.addEventListener('online',changedNetwork,{signal})
      navigator.connection?.addEventListener?.('change',changedNetwork,{signal})
      schedule(12000)
    }
    let source, prompt, hint, report, consent, destinations, start, finish, cancel
    const clips=window.otojiDemoClips || []
    const bundles={common:'真人中英',human:'全部真人',synthetic:'全部合成',all:'全部样音'}
    const sizes={common:window.otojiDemoCommonCount,human:8,synthetic:10,all:clips.length}
    let preview, play, testDemo, caption, demoConsent, demoDest, demoKey='', recordingRun=false
    function stopPreview(){
      if(!preview)return
      preview.close().catch(()=>{})
      preview=null
      play.textContent='▶ 试听'
      caption.textContent=clips[source.value]?.reference || ''
    }
    async function listen(){
      interrupt()
      if(preview)return stopPreview()
      const ctx=preview=new AudioContext()
      play.textContent='■ 停止'
      try {
        await ctx.resume()
        if(ctx!==preview)return
        for(const clip of await window.otojiDemoAudio(source.value)){
          if(ctx!==preview)return
          caption.textContent=clip.label+' · '+clip.reference
          const node=ctx.createBufferSource()
          node.buffer=ctx.createBuffer(1,clip.pcm.length,16000)
          node.buffer.copyToChannel(Float32Array.from(clip.pcm,x=>x/32768),0)
          node.connect(ctx.destination)
          await new Promise(resolve=>{
            node.onended=resolve
            ctx.onstatechange=()=>{if(ctx.state==='closed')resolve()}
            node.start()
          })
        }
      } catch {
        if(ctx===preview){message='试听失败，请检查音频输出。';refresh()}
      } finally {
        if(ctx===preview)stopPreview()
      }
    }
    if (benchmark) {
      hint=add(panel,'p')
      prompt=add(panel,'strong',reference)
      add(panel,'small','不同设备并行，同一设备依次测试。可能下载模型。建议选多段真人样音，单段结果仅供参考。')
      add(panel,'small','速度＝音频时长 ÷ 含准备的总耗时，1× 为实时。延迟为模型就绪后提交音频到返回结果的中位数。页面 JS 堆不含完整 WASM 和显存，服务进程为共享占用。')
      const label=add(panel,'label')
      label.style.display='block'
      consent=add(label,'input')
      consent.type='checkbox'
      destinations=add(label,'span')
      consent.onchange=event=>{
        if (event && !event.isTrusted) consent.checked=false
        consentKey=consent.checked?key(eligible()):''
      }
      const controls=add(panel,'div')
      start=add(controls,'button','录音并测试')
      finish=add(controls,'button','结束录音')
      cancel=add(controls,'button','取消')
      for(const btn of [start,finish,cancel]) btn.type='button'
      const row=add(panel,'section')
      row.className='sample-row'
      source=add(row,'select')
      source.setAttribute('aria-label','选择样音')
      for(const [key,label] of Object.entries(bundles))
        add(source,'option',label+' · '+sizes[key]+' 段').value=key
      clips.forEach(({label},i)=>{add(source,'option',(label.startsWith('真人')?'':'合成 · ')+label).value=String(i)})
      const sampleKey='otoji.asr.demo.v2'
      try {
        const saved=localStorage.getItem(sampleKey)
        if(saved && Array.from(source.options).some(o=>o.value===saved))source.value=saved
      } catch {}
      play=add(row,'button','▶ 试听')
      play.type='button'
      play.onclick=listen
      testDemo=add(row,'button','测试样音')
      testDemo.type='button'
      testDemo.onclick=e=>{if(e.isTrusted)return testAll(true)}
      caption=add(panel,'p')
      caption.textContent=clips[source.value]?.reference || ''
      const credit=add(panel,'small','真人录音和逐字稿来自 ')
      const dataset=add(credit,'a','Google FLEURS')
      dataset.href='https://huggingface.co/datasets/google/fleurs'
      const license=add(credit,'a','CC BY 4.0')
      license.href='https://creativecommons.org/licenses/by/4.0/'
      for(const link of [dataset,license]){
        link.target='_blank'
        link.rel='noopener noreferrer'
        link.style.marginRight='5px'
      }
      add(credit,'span','已调整响度并转为 MP3。SenseVoice 支持中、英、日、韩、粤语。')
      source.onchange=()=>{
        try {localStorage.setItem(sampleKey,source.value)} catch {}
        stopPreview()
        caption.textContent=clips[source.value]?.reference || ''
        demoConsent.checked=false
        message=''
        refresh()
      }
      const labelDemo=add(panel,'label')
      labelDemo.style.display='block'
      demoConsent=add(labelDemo,'input')
      demoConsent.type='checkbox'
      demoDest=add(labelDemo,'span')
      demoConsent.onchange=e=>{
        if(!e.isTrusted)demoConsent.checked=false
        demoKey=demoConsent.checked?key(eligible()):''
      }
      report=add(panel,'details')
      report.hidden=true
      start.onclick=event=>{if (!event || event.isTrusted) return testAll()}
      finish.onclick=()=>finishCapture?.()
      cancel.onclick=()=>run?.abort()
    } else add(panel,'p','用同一句话逐条实测。只统计成功写入，润稿路径等待润稿完成。')
    const table = add(modal ? add(panel,'div') : panel,'table')
    const header = add(add(table,'thead'),'tr')
    const body = add(table,'tbody')
    // Sorting only moves rendered rows. Keep recommendation inputs, test order,
    // selected path and consent bound to the original matrix.
    const rows=[],controls=[]
    let sortKey,descending=false
    function orderRows(){
      if(!sortKey)return
      const ordered=rows.slice().sort((a,b)=>{
        const x=a[sortKey],y=b[sortKey]
        if(x==null || y==null)return Number(x==null)-Number(y==null)
        const cmp=typeof x==='number'?x-y:x.localeCompare(y,'zh',{numeric:true})
        return descending?-cmp:cmp
      })
      body.replaceChildren()
      for(const row of ordered)body.appendChild(row.tr)
    }
    function reflectSort(){
      for(const th of header.children)th.removeAttribute('aria-sort')
      for(const {th,button,key,label,high} of controls){
        const active=key===sortKey
        if(active)th.setAttribute('aria-sort',descending?'descending':'ascending')
        button.textContent=label+(active?(descending?' ↓':' ↑'):' ↕')
        button.title='按'+label+((active?!descending:high)?'降序':'升序')+'排列'
        button.setAttribute('aria-label',button.title+(active?(descending?'，当前降序':'，当前升序'):''))
      }
    }
    function column(...metrics){
      const th=add(header,'th')
      th.scope='col'
      for(const [key,label,high=false] of metrics){
        const button=add(th,'button')
        button.type='button'
        button.style.cssText='font:inherit;color:inherit;border:0;margin:0;padding:3px 2px;white-space:nowrap'
        controls.push({th,button,key,label,high})
        button.onclick=()=>{
          descending=sortKey===key?!descending:high
          sortKey=key
          reflectSort()
          orderRows()
        }
      }
    }
    column(['label','路径'])
    column(['count','写入次数',true])
    column(['delay','说完→输出'])
    column(['total','开口→输出'])
    if(benchmark){
      column(['quality','字准确率',true])
      column(['speed','耗时'],['rate','倍速',true],['latency','延迟'])
      column(['memory','内存'],['gpu','显存'])
      column(['status','状态'])
    }else column(['status','操作'])
    reflectSort()
    add(panel,'small','写入耗时取最近 31 次成功输出的中位数，含已启用的润稿，缺少写入事件时使用回执。只保留当前页最近一小时、环境相近的测量。')
    if (benchmark) add(panel,'small',' 同组样音按句平均，取最近 5 次中位数。字准确率忽略标点、空格、大小写，统一编号、时间和金额的中文数字写法。悬停查看原始分。内存按来源标注，— 表示不可测。显存按本次 WebGPU 缓冲区分配峰值估算，实际占用可能不同。测试指标仅缓存在本机，保留 30 天。超过 1 小时或环境明显变化后需重测。')
    function live(map,id,context) {
      return (map.get(id)||[]).filter(s=>fresh(s,context))
    }
    function best(ids,preview=false) {
      if (closed) return
      const context=env()
      const candidates=eligible().filter(p=>ids.includes(p.id) && !failures.has(p.id))
      if (!candidates.length) return
      const scores=candidates.map(p=>{
        const values=live(samples,p.id,context)
        const tests=live(trials,p.id,context)
        return {id:p.id,covered:tests.some(t=>t.clipCount>=2),sample:tests.at(-1)?.sample,delay:values.length?median(values.map(v=>v.delay)):undefined,
          quality:tests.length?median(tests.map(t=>t.quality)):undefined,
          speed:tests.length?median(tests.map(t=>t.speed)):undefined,memory:tests.at(-1)?.memory,
          kind:tests.at(-1)?.kind}
      })
      if (scores.every(s=>s.quality!==undefined && s.sample===scores[0].sample)) {
        if(!preview && !scores.every(s=>s.covered || s.delay!==undefined))return
        const compareMemory=scores.every(s=>s.memory && s.kind!=='页面 JS 堆' && s.kind===scores[0].kind)
        const useWrites=scores.every(s=>s.delay!==undefined)
        scores.sort((a,b)=>b.quality-a.quality || (useWrites?a.delay-b.delay:a.speed-b.speed) ||
          (compareMemory?a.memory-b.memory:0))
        return scores[0].quality>0?scores[0].id:undefined
      }
      if (scores.some(s=>s.delay===undefined)) return
      return scores.sort((a,b)=>a.delay-b.delay)[0].id
    }
    function arm(path) {
      if (closed) return
      const active = current()
      if (active && active.id !== path.id) {
        message = '请先停止当前听写，再选择其他路径。'
      } else if (!active && !choose(path.id)) {
        message = '当前无法选择此路径，请检查配置。'
      } else {
        armed = {id:path.id,at:Date.now()}
        message = path.label + (active ? '：请说一句话并等待写入。' : '：请手动开启麦克风，再说一句话。')
      }
      refresh()
    }
    async function testAll(demo=false) {
      if (closed || run || !canBenchmark()) return
      const available=eligible()
      const approved=key(available)
      const authorized=demo ? demoConsent.checked && demoKey===approved : consent.checked && consentKey===approved
      const list=available.filter(p=>!remote(p)||authorized)
      const skipped=available.length-list.length
      if (!list.length) {
        message=skipped?'请授权远端测试，或启用本地模型。':'没有可测试的模型。'
        refresh()
        return
      }
      interrupt()
      const controller=run=new AbortController()
      consent.checked=false
      consentKey=''
      stopPreview()
      demoConsent.checked=false
      recordingRun=!demo
      message=demo?'正在解码样音…':'正在准备麦克风…'
      report.replaceChildren()
      report.hidden=true
      refresh()
      let clips=[]
      try {
        if(demo) clips=await window.otojiDemoAudio(source.value)
        else {
          const recording=await capture(controller.signal,finish=>{
            finishCapture=finish
            message='正在录音，请朗读参考句。'
            refresh()
          },liveTrack())
          finishCapture=undefined
          controller.signal.throwIfAborted()
          if (!recording) { message='没有检测到足够的语音，请靠近麦克风重试。'; return }
          lastMic=recording.mic
          lastNoise=recording.noise
          onEnvironment?.({mic:lastMic,noise:lastNoise})
          clips=[{...recording,label:'录音',reference}]
        }
        controller.signal.throwIfAborted()
        report.hidden=false
        const basis=demo?(bundles[source.value]||clips[0].label):'我的声音'
        add(report,'summary',basis+' · '+clips.length+' 段 · 查看逐句原文和评分')
        const groups=new Map()
        for(const p of list){
          const device=deviceKey(p,'default')
          if(!groups.has(device)) groups.set(device,[])
          groups.get(device).push(p)
        }
        let completed=0, count=0, changed=false
        const check=p=>{
          controller.signal.throwIfAborted()
          const allowed=eligible()
          if (!canBenchmark() || !allowed.some(item=>item.id===p.id && remote(item)===remote(p)) || (remote(p) && key(allowed)!==approved)) {
            changed=true
            controller.abort()
            controller.signal.throwIfAborted()
          }
        }
        const jobs=Array.from(groups.values(),async group=>{
          for(const p of group){
            const scores=[]
            for(const clip of clips){
              check(p)
              message='正在测试 '+(++count)+' / '+(list.length*clips.length)+' · '+p.label+' · '+clip.label
              refresh()
              const copy=clip.pcm.slice()
              try {
                const begin=performance.now()
                const result=await benchmark(p,copy,controller.signal)
                const elapsed=performance.now()-begin
                check(p)
                if(typeof result?.text!=='string')throw Error()
                const speed=Number.isFinite(result.elapsedMs)&&result.elapsedMs>=0?result.elapsedMs:elapsed
                const reported=Number.isFinite(result.memoryBytes)&&result.memoryBytes>0
                const memory=reported?result.memoryBytes:p.browser?performance.memory?.usedJSHeapSize:undefined
                const kind=reported?result.memoryKind||'实测':'页面 JS 堆'
                const raw=accuracy(result.text,clip.reference)
                const quality=accuracy(numbers(result.text.slice(0,512)),numbers(clip.reference))
                const delta=quality===raw?'':'（原始 '+Math.round(raw*100)+'%）'
                const latencyMs=Number.isFinite(result.latencyMs)&&result.latencyMs>0?result.latencyMs:speed
                const audioMs=clip.pcm.length/16
                const gpuBufferPeakBytes=p.browser && Number.isSafeInteger(result.gpuBufferPeakBytes) &&
                  result.gpuBufferPeakBytes>0 ? result.gpuBufferPeakBytes : undefined
                scores.push({audioMs,latencyMs,quality,raw,speed,memory,kind,gpuBufferPeakBytes})
                add(report,'p',p.label+' · '+clip.label+' · '+Math.round(quality*100)+'%'+delta+' · 音频 '+ms(audioMs)+' · 总耗时 '+ms(speed)+' · 延迟 '+ms(latencyMs)+' · '+ratio(audioMs,speed)+' ｜ '+clip.reference+' → '+result.text.slice(0,512))
              } catch {
                controller.signal.throwIfAborted()
                add(report,'p',p.label+' · '+clip.label+' · 测试失败')
              } finally {
                if(copy.byteLength) copy.fill(0)
              }
            }
            if(scores.length!==clips.length){
              failures.add(p.id)
              trials.delete(p.id)
              continue
            }
            const sample=demo?source.value:'mic'
            const values=(trials.get(p.id)||[]).filter(v=>v.sample===sample)
            const peak=scores.reduce((a,b)=>(a.memory||0)>(b.memory||0)?a:b)
            const gpuBufferPeakBytes=Math.max(...scores.map(r=>r.gpuBufferPeakBytes||0))||undefined
            const audioMs=scores.reduce((n,r)=>n+r.audioMs,0)
            const elapsedMs=scores.reduce((n,r)=>n+r.speed,0)
            values.push({...env(),at:Date.now(),sample,basis,clipCount:scores.length,audioMs,elapsedMs,latencyMs:median(scores.map(r=>r.latencyMs)),raw:scores.reduce((n,r)=>n+r.raw,0)/scores.length,quality:scores.reduce((n,r)=>n+r.quality,0)/scores.length,
              speed:median(scores.map(r=>r.speed)),memory:peak.memory,kind:peak.kind,gpuBufferPeakBytes})
            trials.set(p.id,values.slice(-5))
            if(elapsedMs>0)recordRate(p.id,audioMs,elapsedMs,'test')
            else saveResults(p.id)
            failures.delete(p.id)
            completed++
            refresh()
          }
        })
        const settled=await Promise.allSettled(jobs)
        if(changed){message='配置已改变，测试已停止。';return}
        controller.signal.throwIfAborted()
        if(settled.some(r=>r.status==='rejected'))throw Error()
        message='已完成 '+completed+' / '+list.length+' 条路径。'+(skipped?'未授权，跳过 '+skipped+' 条远端路径。':'')
      } catch {
        message=controller.signal.aborted?'已取消测试。':demo?'样音测试无法完成。':'无法录音，请检查麦克风权限。'
      } finally {
        for(const clip of clips)clip.pcm.fill(0)
        finishCapture=run=undefined
        refresh()
      }
    }
    function refresh() {
      if (closed) return
      toggle.disabled=!!run
      const active=current(), context=env(), list=matrix()
      if(benchmark)for(const path of paths())restoreResults(path.id)
      if (benchmark) {
        const available=list.filter(p=>p.safe!==false)
        const remotePaths=available.filter(remote)
        if (key(available)!==consentKey) consent.checked=false
        consent.disabled=!!run
        consent.hidden=destinations.hidden=!remotePaths.length
        source.disabled=play.disabled=!!run
        testDemo.disabled=!canBenchmark() || !available.length || !!run
        if(key(available)!==demoKey)demoConsent.checked=false
        demoConsent.disabled=!!run
        demoConsent.hidden=demoDest.hidden=!remotePaths.length
        hint.textContent='请朗读下句，最长 10 秒。'+(liveTrack()?'听写继续，朗读和外放的试听内容都可能被写入或发送，建议戴耳机。':'测试录音不存档，不写入聊天框。')
        const optional=available.length>remotePaths.length?'不勾选只测本地。':''
        const hosts=remotePaths.map(p=>p.label).join('、')
        destinations.textContent='同意将这次录音发给 '+hosts+'。服务商可能留存录音并收费。'+optional
        demoDest.textContent='同意将所选样音（'+(sizes[source.value]||1)+' 段）发给 '+hosts+'，可能收费。'+optional
        start.hidden=!!run
        start.disabled=!canBenchmark() || !available.length
        finish.hidden=!finishCapture
        cancel.hidden=!run
      }
      note.textContent=message || (benchmark ? (canBenchmark()?'仅测试当前启用的识别路径。':'请等待声纹登记完成。') :
        '测试不会自动开启麦克风或切换正在使用的路径。')
      body.replaceChildren()
      rows.length=0
      const ids=list.map(p=>p.id)
      const route=recommend(ids)
      const winner=enabledSmart()?route:(benchmark?best(ids):undefined)
      const provisional=benchmark && !winner && !enabledSmart()?best(ids,true):undefined
      if(smart){
        const state=JSON.stringify(ids)
        if(snapshot!==state){if(snapshot && enabledSmart())schedule(12000);snapshot=state;interrupt();status=''}
        const selected=list.find(p=>p.id===route)
        info.textContent=!enabledSmart()?'已关闭':list.length<2?'请勾选至少两个模型':
          [selected?(active?.id===selected.id?'当前最优 ':'优先 ')+selected.label:'等待空闲抽测',status].filter(Boolean).join(' · ')
      }
      for (const path of list) {
        const tr=add(body,'tr')
        add(tr,'td',path.label)
        const currentWrites=live(samples,path.id,context)
        const values=currentWrites.length?currentWrites:samples.get(path.id)||[]
        const row={tr,label:path.label,count:values.length}
        rows.push(row)
        add(tr,'td',String(values.length)+(values.length && !currentWrites.length?' · 历史':''))
        for (const k of ['delay','total']){
          row[k]=values.length?median(values.map(v=>v[k])):undefined
          add(tr,'td',values.length ? ms(row[k]) : '—')
        }
        if (benchmark) {
          const recent=live(trials,path.id,context)
          const records=recent.length?recent:trials.get(path.id)||[]
          const last=records.at(-1)
          row.quality=last?median(records.map(r=>r.quality)):undefined
          row.speed=last?.speed
          row.memory=last?.memory||undefined
          const score=add(tr,'td',last ? Math.round(100*row.quality)+'%' : '—')
          if(last)score.title=last.basis+' · 原始字准确率 '+Math.round(100*median(records.map(r=>r.raw)))+'%'
          const duration=add(tr,'td',last ? ms(last.speed) : '—')
          if(last?.audioMs>0 && last?.elapsedMs>0 && Number.isFinite(last.latencyMs)){
            row.rate=last.audioMs/last.elapsedMs
            row.latency=last.latencyMs
            const detail=add(duration,'small',ratio(last.audioMs,last.elapsedMs)+' · 延迟 '+ms(last.latencyMs))
            detail.style.display='block'
            add(duration,'small',last.clipCount+' 段 · '+ms(last.audioMs)+' 音频').style.display='block'
            duration.title='上次测试每段中位耗时 · 总耗时 '+ms(last.elapsedMs)
          }
          const memoryCell=add(tr,'td',last?.memory ? last.kind+' '+Math.ceil(last.memory/1048576)+' MiB' : '—')
          const gpu=last?.gpuBufferPeakBytes
          const measured=path.browser && Number.isSafeInteger(gpu) && gpu>0
          if(measured)row.gpu=gpu
          const gpuCell=add(memoryCell,'small',measured?'显存峰值约 '+Math.ceil(gpu/1048576)+' MiB':'显存未知')
          gpuCell.style.display='block'
          gpuCell.title=measured?'按测试工作线程创建和显式销毁的 WebGPU 缓冲区估算，未计纹理、驱动开销和隐式回收。':'此路径暂无可观测的 WebGPU 缓冲区数据。'
          const estimate=enabledSmart()?posterior(historyFor(path).filter(v=>fresh(v,context))):null
          const state=add(tr,'td',path.safe===false?(path.unavailableReason||'暂不可用'):failures.has(path.id)?'测试失败':
            last && !recent.length?'历史 · 需重测':path.id===winner?'推荐':path.id===provisional?'单段领先':last?'已测试':'待测试')
          row.status=state.textContent
          if(last){
            const time=add(state,'small',new Intl.DateTimeFormat(undefined,{dateStyle:'short',timeStyle:'short'}).format(last.at))
            time.style.display='block'
          }
          if(estimate){
            const detail=add(state,'small','估计 '+ms(estimate.ms))
            detail.style.display='block'
            detail.title='按 4 秒语音折算，包含模型准备时间 · 估计字准确率 '+Math.round(100*estimate.quality)+'%'
          }
          continue
        }
        const selected=active?.id===path.id
        const button=add(add(tr,'td'),'button',armed?.id===path.id ? '等待写入' :
          selected ? '测试下一句' : '选择测试')
        button.type='button'
        row.status=button.textContent
        button.disabled=!!active && !selected
        button.onclick=()=>arm(path)
      }
      orderRows()
    }
    toggle.onclick = () => {
      if (closed) return
      if (run) return
      panel.hidden = !panel.hidden
      toggle.setAttribute('aria-expanded',String(!panel.hidden))
      if (!panel.hidden) {if(modal)panel.showModal(); refresh()}
    }
    toggle.setAttribute('aria-expanded','false')

    function slot(target,now) {
      if (closed || typeof target !== 'string' || !target || target.length > 128) return
      const active = current()
      if (!active) return
      for (const [id,row] of pending) if (now-row.at > TTL) pending.delete(id)
      let row = pending.get(target)
      if (row && row.id !== active.id) return
      if (!row) {
        if (pending.size >= 128) pending.delete(pending.keys().next().value)
        row = {id:active.id,polish:!!active.polish}
        pending.set(target,row)
      }
      row.at = now
      return row
    }
    function complete(row) {
      if (!row.end || !row.write || (row.polish && !row.finish)) return
      const output = Math.max(row.write,row.finish || 0)
      const delay = output - row.end, total = output - row.start
      if (delay < 0 || delay > TTL) return
      const values = samples.get(row.id) || []
      values.push({...env(),at:Date.now(),delay,total})
      failures.delete(row.id)
      if (values.length > 31) values.shift()
      samples.set(row.id,values)
      saveResults(row.id)
      if (armed?.id === row.id && row.end >= armed.at) {
        message = '本次说完到输出 ' + ms(delay) + '，开口到输出 ' + ms(total) + '。'
        armed = undefined
      }
      row.end = row.start = row.write = row.finish = undefined
      refresh()
    }
    function record(target,kind) {
      const now = Date.now(), row = slot(target,now)
      if (!row || (kind === 'finish' && !row.polish)) return
      row[kind] ??= now
      complete(row)
    }
    function delivered(event) {
      let data
      try { data = JSON.parse(event.detail) } catch { return }
      if (!data?.clear) record(data?.target,'write')
    }
    function log(msg) {
      if (!msg || ['edited','cancelled','no-target','paused','sensitive'].includes(msg.reason)) return
      const now = Date.now()
      const {speechStart:start,speechEnd:end,recognizedAt:recognized,finalized} = msg
      if (![start,end,recognized].every(Number.isFinite) || start <= 0 || start >= end ||
          recognized < end || recognized > now || now-end > TTL ||
          (finalized !== undefined && (!Number.isSafeInteger(finalized) || finalized < 1 ||
            finalized < msg.sentences?.length))) return
      const row = slot(msg.target,now)
      if (!row) return
      // Each finalized prefix contributes at most one observation. A newer
      // prefix supersedes a missed one; never reuse an earlier write.
      const count = finalized ?? recognized
      if (row.count > count) return
      if (row.count !== count) {
        row.count = count
        row.start = start
        row.end = end
        if (row.write < recognized) row.write = undefined
        if (row.finish < recognized) row.finish = undefined
      }
      if (!row.end) return
      if (msg.reason === 'written' && msg.delivered &&
          (!msg.text || msg.text === msg.delivered)) row.write ??= now
      complete(row)
    }
    function stop() {
      if(recordingRun)run?.abort()
      pending.clear()
      armed = undefined
      message = ''
      refresh()
    }
    function dispose() {
      closed = true
      if(timer)clearTimeout(timer)
      interrupt()
      stopPreview()
      run?.abort()
      trials.clear()
      failures.clear()
      pending.clear()
      samples.clear()
      document.removeEventListener('tab-dictation:delivered',delivered)
      toggle.onclick = null
    }
    document.addEventListener('tab-dictation:delivered',delivered)
    if (signal?.aborted) dispose()
    else signal?.addEventListener('abort',dispose,{once:true})
    refresh()
    return {log,speed,usage,profile,recommend,interrupt,busy:()=>!!run,polished:target=>record(target,'finish'),best,refresh,stop}
  }
  window.TabDictationLatency = {mount}
})()
