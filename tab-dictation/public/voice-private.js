// Dedicated, ephemeral pause listener. No editor relay or recognition timeline.
;(() => {
  function create({signal,engine,onText,onStatus,onPTT}) {
    let current,code='',held=false
    function release() {
      if(held){held=false;onPTT(false)}
    }
    function ptt(enabled,key) {
      const next=enabled && !signal.aborted && typeof key==='string' ? key : ''
      if(next!==code)release()
      code=next
    }
    const capture={signal,capture:true}
    window.addEventListener('keydown',e=>{
      if(!code || !e.isTrusted || e.code!==code || document.hidden || e.isComposing ||
         e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey)return
      if(e.composedPath().some(el=>el.isContentEditable ||
          el.matches?.('input,textarea,select,button,[role="textbox"],[role="combobox"],[role="button"]')))return
      if(e.repeat && !held)return
      e.preventDefault()
      if(!held){held=true;onPTT(true)}
    },capture)
    window.addEventListener('keyup',e=>{
      if(held && e.isTrusted && e.code===code){e.preventDefault();release()}
    },capture)
    window.addEventListener('blur',release,{signal})
    document.addEventListener('visibilitychange',release,{signal})
    signal.addEventListener('abort',()=>{ptt(false);stop()},{once:true})

    function stop() {
      const s=current
      if(!s)return
      current=null
      clearTimeout(s.timer)
      s.worker?.terminate()
      s.samples.fill(0)
      s.resolve(false)
    }
    function failed(s) {
      if(current!==s)return
      stop()
      onStatus('本地 SenseVoice 未下载或不可用，请手动恢复听写。')
    }
    async function load(s) {
      try {
        const status=await (await engine()).modelStatus()
        if(current!==s)return
        if(!status?.lite?.downloaded)return failed(s)
        const url=new URL('./worker.js?mode=private',document.baseURI)
        if(url.origin!==location.origin || !/^https?:$/.test(url.protocol))return failed(s)
        const worker=s.worker=new Worker(url,{type:'module'})
        worker.onerror=worker.onmessageerror=()=>failed(s)
        worker.onmessage=({data})=>{
          if(current!==s)return
          if(data.type==='private-ready')worker.postMessage({type:'prepare',mode:'lite'})
          if(data.type==='error')return failed(s)
          if(data.type==='ready'){
            clearTimeout(s.timer)
            s.ready=true
            s.resolve(true)
            onStatus('暂停中 · 仅本地 SenseVoice 监听恢复口令')
          }
          if(data.type==='result' && s.busy && data.id===s.id){
            clearTimeout(s.timer)
            s.busy=false
            const text=data.text?.trim()
            if(text && text.length<=128)onText(text)
          }
        }
      } catch { failed(s) }
    }
    function start() {
      if(signal.aborted)return Promise.resolve(false)
      if(current)return current.pending
      const s=current={samples:new Float32Array(16000*4),length:0,loud:0,quiet:0,id:0}
      s.pending=new Promise(resolve=>{s.resolve=resolve})
      s.timer=setTimeout(()=>failed(s),30000)
      onStatus('正在检查本地 SenseVoice…')
      void load(s)
      return s.pending
    }
    function reset(s) {
      s.samples.fill(0)
      s.length=s.loud=s.quiet=0
    }
    function frame(buffer,stamp,rms) {
      const s=current
      if(!s?.ready || s.busy || buffer?.byteLength!==648 || !Number.isFinite(rms))return
      if(stamp<s.stamp || stamp-s.stamp>120)reset(s)
      s.stamp=stamp
      const pcm=new Int16Array(buffer,8)
      for(let i=0;i<320;i++)s.samples[s.length++]=pcm[i]/32768
      if(rms>.009){s.loud++;s.quiet=0}
      else s.quiet++
      // Retain only 160 ms of leading context and a bounded short utterance.
      if(!s.loud && s.length>=320*8){
        s.samples.copyWithin(0,320,s.length)
        s.length-=320
        s.samples.fill(0,s.length,s.length+320)
        return
      }
      if(s.length<s.samples.length && s.quiet<14)return
      if(s.loud<6)return reset(s)
      s.busy=true
      s.timer=setTimeout(()=>failed(s),15000)
      try {
        // Structured clone isolates the worker's copy; both sides wipe theirs.
        s.worker.postMessage({type:'decode',id:++s.id,final:true,samples:s.samples.subarray(0,s.length)})
      } catch { failed(s) }
      finally { reset(s) }
    }
    return {start,stop,frame,ptt}
  }
  window.OtojiPrivateVoice={create}
})()
