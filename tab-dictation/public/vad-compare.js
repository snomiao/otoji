// Local-only wake simulation. No test frame enters the ASR, recorder or delivery code.
;(() => {
  'use strict'
  const quietFrames=100, totalFrames=300, frameMs=20

  function mount({signal,track,asset}) {
    const root=document.getElementById('vad-compare')
    const dialog=document.getElementById('sleep-dialog')
    if(!root || !dialog || signal.aborted)return
    const threshold=document.getElementById('sleep-threshold')
    const add=(parent,tag,text='')=>{
      const el=document.createElement(tag)
      el.textContent=text
      parent.appendChild(el)
      return el
    }
    root.replaceChildren()
    const line=add(root,'div')
    line.className='line'
    const button=add(line,'button','轻声唤醒对比')
    button.type='button'
    const status=add(line,'span','先安静 2 秒，看到提示后轻声说话 4 秒。')
    status.setAttribute('role','status')
    const table=add(root,'table')
    table.hidden=true
    table.setAttribute('aria-label','同一段轻声的本地唤醒测试')
    const head=add(add(table,'thead'),'tr')
    for(const title of ['检测方式','安静误触','轻声唤醒','峰值'])add(head,'th',title).scope='col'
    const body=add(table,'tbody')
    const note=add(root,'p')
    note.className='hint'
    const privacy='测试仅在本机运行，不保存音频。已开启的听写和录音会继续。'
    note.textContent=privacy
    let current
    function stop(message){
      const run=current
      if(!run)return
      current=null
      clearTimeout(run.timer)
      run.capture?.disconnect()
      if(run.node){
        run.node.port.onmessage=null
        run.node.disconnect()
      }
      run.stream?.getTracks().forEach(t=>t.stop())
      run.ctx?.close().catch(()=>{})
      for(const item of run.items){
        item.close?.()
        if(!item.failed && item.count<totalFrames)item.wake.textContent='未完成'
      }
      status.textContent=message
      button.textContent='重新测试'
    }
    function result(run,item,n,score,delay){
      if(run!==current || item.failed)return
      if(n===quietFrames)item.attack=0
      const neural=!!item.mode
      const cutoff=neural ? (item.mode==='vad-webrtc' ? .5 : run.threshold) :
        Math.max(.003*10**run.threshold,item.adaptive?item.noise*2.6:0)
      const loud=score>=cutoff
      if(!loud && item.adaptive)item.noise=item.noise*.98+Math.min(score,.012)*.02
      const onset=neural?3:2
      item.attack=loud?item.attack+1:0
      if(item.attack===onset){
        if(n<quietFrames)item.quiet.textContent='有'
        else if(!item.hit){
          item.hit=true
          item.wake.textContent=Math.round((n-quietFrames+1)*frameMs+delay)+' ms'
        }
      }
      if(n>=quietFrames){
        item.peak=Math.max(item.peak,neural?score:Math.max(0,Math.min(1,Math.log10(score/.003))))
        if(n%5===4)item.level.textContent=item.peak.toFixed(2)
      }
      item.count++
      if(item.count===quietFrames && item.quiet.textContent==='—')item.quiet.textContent='无'
      if(item.count===totalFrames && !item.hit)item.wake.textContent='未唤醒'
      complete(run)
    }
    function complete(run){
      if(current===run && run.items.every(i=>i.failed || i.count===totalFrames))
        stop('对比完成 · 优先选安静时无误触、轻声能唤醒的方式。')
    }
    function worker(run,item){
      return new Promise(resolve=>{
        let instance,timer,ready=false
        const queue=[]
        item.close=()=>{
          clearTimeout(timer)
          instance?.terminate()
          instance=null
          queue.length=0
          resolve()
        }
        item.fail=()=>{
          if(current!==run || item.failed)return
          item.failed=true
          item.wake.textContent='不可用'
          item.close()
          complete(run)
        }
        try{
          instance=new Worker(asset('worker.js?mode='+item.mode),{type:'module'})
          timer=setTimeout(item.fail,8000)
          instance.onerror=instance.onmessageerror=item.fail
          instance.onmessage=({data})=>{
            if(run!==current || item.failed)return
            if(!ready && data?.type==='ready'){
              ready=true
              clearTimeout(timer)
              resolve()
              return
            }
            const frame=queue.shift()
            if(!ready || !frame || data?.type!=='vad' || data.stamp!==frame.stamp ||
               !Number.isFinite(data.prob) || data.prob<0 || data.prob>1)return item.fail()
            result(run,item,frame.n,data.prob,performance.now()-frame.sent)
          }
          item.post=(pcm,n,stamp)=>{
            if(item.failed)return
            if(queue.length>=32)return item.fail()
            const samples=Float32Array.from(pcm,x=>x/32768)
            queue.push({n,stamp,sent:performance.now()})
            try{instance.postMessage({type:'frame',stamp,samples},[samples.buffer])}
            catch{item.fail()}
          }
        }catch{item.fail()}
      })
    }
    async function start(){
      const value=Number(threshold?.value)
      const run=current={items:[],threshold:value>=.05&&value<=.95?value:.5}
      body.replaceChildren()
      for(const [name,mode,adaptive] of [['Silero','vad'],['WebRTC','vad-webrtc'],['自适应音量',null,true],['固定音量']]){
        const row=add(body,'tr')
        add(row,'th',name).scope='row'
        run.items.push({mode,adaptive,noise:.002,count:0,attack:0,peak:0,
          quiet:add(row,'td','—'),wake:add(row,'td','—'),level:add(row,'td','—')})
      }
      table.hidden=false
      button.textContent='停止测试'
      status.textContent='正在准备本地检测模型…'
      note.textContent='阈值 '+run.threshold.toFixed(2)+'，WebRTC 为二元判断。计时从轻声提示开始，峰值仅在同一检测方式内可比。'+privacy
      function timeout(ms,text){
        clearTimeout(run.timer)
        run.timer=setTimeout(()=>{if(current===run)stop(text)},ms)
      }
      const abort=()=>{if(current===run)stop('麦克风已中断。')}
      try{
        timeout(15000,'加载超时，请重试。')
        const ctx=run.ctx=new AudioContext()
        await Promise.all([ctx.resume(),ctx.audioWorklet.addModule(asset('meter.js')),
          ...run.items.filter(i=>i.mode).map(item=>worker(run,item))])
        if(run!==current)return
        status.textContent='正在连接麦克风…'
        timeout(30000,'未收到麦克风权限，请重试。')
        const live=track?.()
        if(live && (live.readyState!=='live' || !live.enabled || live.muted))return abort()
        const stream=live ? new MediaStream([live.clone()]) :
          await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false})
        if(run!==current){stream.getTracks().forEach(t=>t.stop());return}
        run.stream=stream
        const mic=stream.getAudioTracks()[0]
        mic.addEventListener('ended',abort)
        mic.addEventListener('mute',abort)
        const node=run.node=new AudioWorkletNode(ctx,'capture',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]})
        run.capture=ctx.createMediaStreamSource(stream)
        node.onprocessorerror=abort
        let count=0,last
        timeout(12000,'采集超时，请重试。')
        status.textContent='请保持安静 · 2 秒'
        node.port.onmessage=({data})=>{
          if(current!==run || count>=totalFrames)return
          if(live && (live.readyState!=='live'||!live.enabled||live.muted))return abort()
          const {start:stamp,frame}=data
          if(!Number.isFinite(stamp) || frame?.byteLength!==648 ||
            (last!==undefined && Math.abs(stamp-last-frameMs)>2))return stop('音频不连续，请重试。')
          last=stamp
          const n=count++
          const pcm=new Int16Array(frame,8)
          let sum=0,power=0
          for(const x of pcm){sum+=x;power+=x*x}
          const rms=Math.sqrt(Math.max(0,power/320-(sum/320)**2))/32768
          for(const item of run.items){
            if(item.mode)item.post?.(pcm,n,stamp)
            else result(run,item,n,rms,0)
          }
          pcm.fill(0)
          if(count===totalFrames){
            stream.getTracks().forEach(t=>t.stop())
            if(current!==run)return
            status.textContent='正在汇总…'
            timeout(1200,'部分模型未能及时返回结果。')
          }else if(count%50===0){
            status.textContent=count<quietFrames?'请保持安静 · 1 秒':
              '现在轻声说「今天是星期几」 · '+(totalFrames-count)/50+' 秒'
          }
        }
        run.capture.connect(node)
        node.connect(ctx.destination)
      }catch{
        if(run===current)stop('无法准备测试，请检查麦克风权限和浏览器音频支持。')
      }
    }
    button.addEventListener('click',event=>{
      if(current)return stop('已停止测试。')
      if(event.isTrusted && dialog.open && !document.hidden)void start()
    },{signal})
    const cancel=()=>stop('已停止测试。')
    dialog.addEventListener('close',cancel,{signal})
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()},{signal})
    window.addEventListener('pagehide',cancel,{signal})
    signal.addEventListener('abort',()=>{cancel();root.replaceChildren()},{once:true})
    return {stop:cancel}
  }
  window.OtojiVadCompare={mount}
})()
