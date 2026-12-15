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
  function accuracy(text) {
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
      (!env.workload || !sample.workload || env.workload===sample.workload) &&
      !(Number.isFinite(env.noise) && Number.isFinite(sample.noise) &&
        Math.abs(Math.log2((env.noise+.0005)/(sample.noise+.0005)))>=2)
  }

  // A dedicated, short-lived capture never connects to the delivery or replay pipeline.
  async function capture(signal,onReady) {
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
      const request=navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,
        noiseSuppression:true,autoGainControl:true},video:false}).then(s=>{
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
  function mount({root,signal,current,paths,choose,benchmark,canBenchmark=()=>!current(),environment=()=>({}),onEnvironment}) {
    const samples=new Map(), pending=new Map(), trials=new Map(), failures=new Set()
    let armed, message='', closed=false, run, finishCapture, consentKey='', lastMic='', lastNoise
    function env() {
      const {mic,noise,workload}=environment()||{}
      return {mic:mic||lastMic,noise:Number.isFinite(noise)?noise:lastNoise,workload}
    }
    const matrix=()=>paths().filter(enabled)
    const eligible=()=>matrix().filter(p=>p.safe!==false)
    const key=list=>JSON.stringify(list.filter(remote).map(p=>[p.id,p.label]))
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
    let consent, destinations, start, finish, cancel
    if (benchmark) {
      add(panel,'p','关闭听写后，单独录制一次，最长 10 秒。请照读下句，读完点「结束录音」。依次测试各路径，可能下载模型。测试录音不存档，不写入聊天框。')
      add(panel,'strong',reference)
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
      start.onclick=event=>{if (!event || event.isTrusted) return testAll()}
      finish.onclick=()=>finishCapture?.()
      cancel.onclick=()=>run?.abort()
    } else add(panel,'p','用同一句话逐条实测。只统计成功写入，润稿路径等待润稿完成。')
    const table = add(modal ? add(panel,'div') : panel,'table')
    const header = add(add(table,'thead'),'tr')
    for (const label of ['路径','写入次数','说完→输出','开口→输出',...(benchmark?['字准确率','识别耗时','内存','状态']:['操作'])]) add(header,'th',label)
    const body = add(table,'tbody')
    add(panel,'small','写入耗时取最近 31 次成功输出的中位数，含已启用的润稿，缺少写入事件时使用回执。只保留当前页最近一小时、环境相近的测量。')
    if (benchmark) add(panel,'small',' 识别单测取最近 5 次中位数，按字符编辑距离评分，忽略标点、空格和大小写。内存按来源标注，— 表示不可测。麦克风、噪声或负载明显改变后请重测。')
    function live(map,id,context) {
      return (map.get(id)||[]).filter(s=>fresh(s,context))
    }
    function best(ids) {
      if (closed) return
      const context=env()
      const candidates=eligible().filter(p=>ids.includes(p.id) && !failures.has(p.id))
      if (!candidates.length) return
      const scores=candidates.map(p=>{
        const values=live(samples,p.id,context)
        const tests=live(trials,p.id,context)
        return {id:p.id,delay:values.length?median(values.map(v=>v.delay)):undefined,
          quality:tests.length?median(tests.map(t=>t.quality)):undefined,
          speed:tests.length?median(tests.map(t=>t.speed)):undefined,memory:tests.at(-1)?.memory,
          kind:tests.at(-1)?.kind}
      })
      if (scores.every(s=>s.quality!==undefined)) {
        const compareMemory=scores.every(s=>s.memory && s.kind===scores[0].kind)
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
    async function testAll() {
      if (closed || run || !canBenchmark()) return
      const list=eligible()
      const approved=key(list)
      if (list.some(remote) && (!consent.checked || consentKey!==approved)) {
        message='请先确认录音发送范围。'
        refresh()
        return
      }
      if (!list.length) return
      const controller=run=new AbortController()
      consent.checked=false
      consentKey=''
      message='正在请求麦克风权限…'
      refresh()
      let recording
      try {
        recording=await capture(controller.signal,finish=>{
          finishCapture=finish
          message='正在录音，请朗读参考句。'
          refresh()
        })
        finishCapture=undefined
        controller.signal.throwIfAborted()
        if (!recording) { message='没有检测到足够的语音，请靠近麦克风重试。'; return }
        lastMic=recording.mic
        lastNoise=recording.noise
        onEnvironment?.({mic:lastMic,noise:lastNoise})
        let completed=0
        for (const [i,p] of list.entries()) {
          controller.signal.throwIfAborted()
          const allowed=eligible()
          if (!canBenchmark() || !allowed.some(item=>item.id===p.id) || key(allowed)!==approved) {
            message='配置已改变，测试已停止。'
            return
          }
          message=(i+1)+' / '+list.length+' · 正在测试 '+p.label
          refresh()
          const context=env()
          const copy=recording.pcm.slice()
          try {
            const begin=performance.now()
            const result=await benchmark(p,copy,controller.signal)
            const elapsed=performance.now()-begin
            controller.signal.throwIfAborted()
            if (typeof result?.text!=='string') throw Error()
            const speed=Number.isFinite(result.elapsedMs)&&result.elapsedMs>=0?result.elapsedMs:elapsed
            const reported=Number.isFinite(result.memoryBytes)&&result.memoryBytes>0
            const memory=reported?result.memoryBytes:p.browser?performance.memory?.usedJSHeapSize:undefined
            const kind=reported?result.memoryKind||'实测':'页面 JS 堆'
            const values=trials.get(p.id)||[]
            values.push({...context,at:Date.now(),quality:accuracy(result.text),speed,memory,kind})
            trials.set(p.id,values.slice(-5))
            failures.delete(p.id)
            completed++
          } catch {
            controller.signal.throwIfAborted()
            failures.add(p.id)
            trials.delete(p.id)
          } finally {
            if (copy.byteLength) copy.fill(0)
          }
        }
        message='已完成 '+completed+' / '+list.length+' 条路径。'
      } catch {
        message=controller.signal.aborted?'已取消测试。':'无法录音，请检查麦克风权限。'
      } finally {
        recording?.pcm.fill(0)
        finishCapture=run=undefined
        refresh()
      }
    }
    function refresh() {
      if (closed) return
      toggle.disabled=!!run
      const active=current(), context=env(), list=matrix()
      if (benchmark) {
        const available=list.filter(p=>p.safe!==false)
        const remotePaths=available.filter(remote)
        if (key(available)!==consentKey) consent.checked=false
        consent.disabled=!!run
        consent.hidden=destinations.hidden=!remotePaths.length
        destinations.textContent=remotePaths.length?'同意将这次录音发给 '+remotePaths.map(p=>p.label).join('、')+' 进行识别。服务商可能留存录音并收费。':''
        start.hidden=!!run
        start.disabled=!canBenchmark() || !available.length
        finish.hidden=!finishCapture
        cancel.hidden=!run
      }
      note.textContent=message || (benchmark ? (canBenchmark()?'仅测试当前启用的识别路径。':'请先关闭听写再测试。') :
        '测试不会自动开启麦克风或切换正在使用的路径。')
      body.replaceChildren()
      const winner=benchmark?best(list.map(p=>p.id)):undefined
      for (const path of list) {
        const tr=add(body,'tr')
        add(tr,'td',path.label)
        const values=live(samples,path.id,context)
        add(tr,'td',String(values.length))
        for (const k of ['delay','total'])
          add(tr,'td',values.length ? ms(median(values.map(v=>v[k]))) : '—')
        if (benchmark) {
          const records=live(trials,path.id,context)
          const last=records.at(-1)
          add(tr,'td',last ? Math.round(100*median(records.map(r=>r.quality)))+'%' : '—')
          add(tr,'td',last ? ms(median(records.map(r=>r.speed))) : '—')
          add(tr,'td',last?.memory ? last.kind+' '+Math.ceil(last.memory/1048576)+' MiB' : '—')
          add(tr,'td',path.safe===false?'暂不可用':failures.has(path.id)?'测试失败':
            path.id===winner?'推荐':last?'已测试':trials.has(path.id)?'需重测':'待测试')
          continue
        }
        const selected=active?.id===path.id
        const button=add(add(tr,'td'),'button',armed?.id===path.id ? '等待写入' :
          selected ? '测试下一句' : '选择测试')
        button.type='button'
        button.disabled=!!active && !selected
        button.onclick=()=>arm(path)
      }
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
      pending.clear()
      armed = undefined
      message = ''
      refresh()
    }
    function dispose() {
      closed = true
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
    return {log,busy:()=>!!run,polished:target=>record(target,'finish'),best,refresh,stop}
  }
  window.TabDictationLatency = {mount}
})()
