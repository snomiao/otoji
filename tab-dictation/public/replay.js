// Playback never calls the ASR socket, journal, userscript or a remote provider.
;(() => {
  const rate=16000, perMs=16, maxMs=30000
  function create(store,codec,report) {
    const pcm=new Int16Array(maxMs*perMs)
    let start=0, length=0, expected=0, error='', live=false
    let enabled=true, pending=0, commits=Promise.resolve()
    let playback=null
    // Automatic results stay in local IndexedDB. Never write content to preferences.
    const autoKey='otoji.replay.review.v1'
    const subscribers=new Set()
    let auto=true
    try{auto=localStorage.getItem(autoKey)!=='off'}catch{}
    const autoReview=()=>enabled && auto
    const onReview=listener=>{
      subscribers.add(listener)
      return ()=>subscribers.delete(listener)
    }
    function notifyReview(removed){
      if(removed || !autoReview())reviewGeneration++
      for(const listener of subscribers)listener({enabled:autoReview(),removed})
    }
    function setAutoReview(value){
      auto=!!value
      try{localStorage.setItem(autoKey,auto?'on':'off')}catch{}
      notifyReview()
    }

    let renderReview,reviewGeneration=0
    const reviewed=()=>store.reviewed()
    const readReview=meta=>store.readReview(meta)
    const onResult=listener=>{renderReview=listener}
    async function review(update){
      if(!autoReview())return
      const current=++reviewGeneration
      renderReview?.(update)
      if(!update.complete && !update.updated)return
      try{
        await store.putReview(update)
        if(current===reviewGeneration)renderReview?.({...update,saved:true})
        return true
      }catch{
        if(current===reviewGeneration)renderReview?.({status:'自动重听结果未能保存，请检查浏览器存储。'})
        return false
      }
    }
    function status(){
      return store.status().then(state=>({...state,recording:live && enabled,error:error||state.error}))
    }
    function update(){ report({error,recording:live && enabled}) }
    function fail(){
      error='录音保存失败，请检查浏览器配额、释放空间或绑定文件夹。听写仍可继续。'
      update()
    }
    function flush(){
      if(!length)return commits
      const from=start, end=from+length/perMs
      const data=pcm.subarray(0,length)
      length=0
      // Bound outstanding writes even if the storage device is stalled.
      if(pending>=8){fail();return commits}
      let blob
      try{blob=codec.encode(data)}catch{fail();return commits}
      pending++
      const write=store.put({start:from,end,blob}).catch(fail).finally(()=>pending--)
      commits=Promise.all([commits,write]).then(()=>{})
      return commits
    }
    function capture(frame,stamp){
      if(!enabled)return
      if(!live){live=true;update()}
      let at=Math.round(stamp)
      if(!Number.isSafeInteger(at)||frame.byteLength!==648)return
      // Preserve the sample clock over minor delivery jitter; a suspended mic
      // produces a real gap. Clip boundaries never straddle a calendar minute.
      if(expected && Math.abs(expected-at)<12)at=expected
      else if(length)flush()
      const input=new Int16Array(frame,8)
      let pos=0
      while(pos<input.length){
        if(!length)start=at
        const n=Math.min(input.length-pos,pcm.length-length,(60000-at%60000)*perMs)
        pcm.set(input.subarray(pos,pos+n),length)
        pos+=n
        length+=n
        at+=n/perMs
        if(length===pcm.length || at%60000===0)flush()
      }
      expected=at
    }
    function finish(){
      live=false
      expected=0
      flush()
      pcm.fill(0)
      update()
    }
    function setEnabled(value){
      enabled=value
      notifyReview()
      if(!value)finish()
      else{error='';update()}
    }
    async function list(from,to,save=true){if(save)await flush();return store.list(from,to)}
    async function days(from,to){await flush();return store.days(from,to)}
    function stop(){
      const p=playback
      if(!p)return
      playback=null
      clearInterval(p.timer)
      p.cancel()
      void p.ctx.close().catch(()=>{})
    }
    async function play(from,to,progress=()=>{}){
      stop()
      const ctx=new AudioContext()
      let cancel
      const cancelled=new Promise(resolve=>{cancel=resolve})
      const p=playback={ctx,cancel}
      try{
        await Promise.race([ctx.resume(),cancelled])
        if(playback!==p)return
        const clips=await list(from,to)
        let next=0, cursor=from
        const queue=[]
        p.timer=setInterval(()=>{
          const item=queue.find(item=>ctx.currentTime>=item.when && ctx.currentTime<item.until)
          if(item)progress(item.at+Math.floor((ctx.currentTime-item.when)*1000))
        },100)
        for(const clip of clips){
          if(playback!==p)return
          const at=Math.max(cursor,clip.start), end=Math.min(to,clip.end)
          if(end<=at)continue
          const samples=await codec.decode(await store.read(clip.id))
          if(playback!==p)return
          const buffer=ctx.createBuffer(1,samples.length,rate)
          buffer.copyToChannel(samples,0)
          const node=ctx.createBufferSource()
          node.buffer=buffer
          node.connect(ctx.destination)
          const when=Math.max(ctx.currentTime,next)
          const duration=(end-at)/1000
          const ended=new Promise(resolve=>{node.onended=resolve})
          next=when+duration
          queue.push({at,when,until:next,ended})
          node.start(when,(at-clip.start)/1000,duration)
          cursor=end
          if(queue.length===2){
            await Promise.race([queue[0].ended,cancelled])
            queue.shift()
          }
        }
        if(queue.length)await Promise.race([queue[0].ended,cancelled])
        if(playback===p && cursor>from)progress(cursor)
      }finally{if(playback===p)stop()}
    }
    // Feed only the approved clip snapshot. Never include later recordings
    // or fill unrecorded wall-clock gaps with synthetic silence.
    async function* chunks(from,to,signal,snapshot) {
      signal.throwIfAborted()
      const clips=snapshot || await list(from,to)
      const buffer=new Int16Array(14*rate)
      let used=0,cursor=from
      function boundary() {
        // Prefer the middle of a quiet 100ms window in the last four seconds.
        let best=buffer.length, power=1600*160**2
        for(let end=buffer.length;end>=10*rate+1600;end-=320){
          let sum=0
          for(let i=end-1600;i<end;i++)sum+=buffer[i]**2
          if(sum<power){power=sum;best=end-800}
          if(!power)break
        }
        return best
      }
      for(const clip of clips.slice().sort((a,b)=>a.start-b.start)){
        signal.throwIfAborted()
        if(cursor>=to || clip.start>=to)break
        const start=Math.max(cursor,clip.start),end=Math.min(to,clip.end)
        if(start>=end)continue
        if(used && start>cursor){
          yield buffer.slice(0,used)
          signal.throwIfAborted()
          used=0
        }
        const blob=await store.read(clip.id)
        signal.throwIfAborted()
        const data=await codec.decode(blob)
        signal.throwIfAborted()
        let pos=Math.round((start-clip.start)*perMs)
        const limit=Math.round((end-clip.start)*perMs)
        if(limit>data.length)throw Error('录音长度与索引不一致，请检查备份。')
        while(pos<limit){
          if(used===buffer.length){
            const split=boundary()
            yield buffer.slice(0,split)
            signal.throwIfAborted()
            buffer.copyWithin(0,split)
            used-=split
          }
          const stop=Math.min(limit,pos+buffer.length-used)
          while(pos<stop)buffer[used++]=Math.round(data[pos++]*32768)
        }
        cursor=end
      }
      signal.throwIfAborted()
      if(used)yield buffer.slice(0,used)
    }
    async function* files(from,to){
      for(const clip of await list(from,to)){
        let blob=await store.read(clip.id)
        const start=Math.max(from,clip.start)
        if(start!==clip.start || clip.end>to){
          const data=await codec.decode(blob)
          const part=data.subarray((start-clip.start)*perMs,(Math.min(to,clip.end)-clip.start)*perMs)
          blob=codec.encode(Int16Array.from(part,x=>Math.round(x*32768)))
        }
        yield {start,blob}
      }
    }
    async function download(from,to){
      const name='otoji-'+new Date(from).toISOString().slice(0,16).replace(':','-')+'Z.zip'
      const range={start:from,end:to}
      if(window.showSaveFilePicker){
        const handle=await window.showSaveFilePicker({suggestedName:name,types:[{description:'录音 ZIP',accept:{'application/zip':['.zip']}}]})
        const stream=await handle.createWritable()
        try{
          for await(const bytes of codec.zip(files(from,to),range))await stream.write(bytes)
          await stream.close()
        }catch(e){await stream.abort().catch(()=>{});throw e}
      }else{
        const link=document.createElement('a')
        link.href=URL.createObjectURL(await codec.archive(files(from,to),range))
        link.download=name
        link.click()
        setTimeout(()=>URL.revokeObjectURL(link.href),60000)
      }
    }
    async function remove(from,to){
      stop()
      const rows=await list(from,to)
      if(rows.some(row=>row.start<from||row.end>to))throw Error('请选择完整小时或日期。')
      notifyReview({start:from,end:to})
      for(const row of rows)await store.remove(row.id)
    }
    return {reviewed,readReview,review,onResult,autoReview,setAutoReview,onReview,historyEnabled:()=>enabled,capture,finish,flush,setEnabled,list,days,status,play,stop,chunks,download,remove,
      bind:store.bind,unbind:store.unbind}
  }
  function mount(signal) {
    const button=document.getElementById('replay-open')
    const check=document.getElementById('replay-save')
    if(!button||!check)return
    const key='otoji.replay.save.v1'
    try{check.checked=localStorage.getItem(key)!=='off'}catch{}
    const archive=create(window.OtojiReplayStore,window.OtojiReplayCodec,({recording,error})=>{
      button.textContent=error?'保存异常':recording?'● 回放':'回放'
      button.dataset.recording=String(recording)
      button.title=error||'查看、导出或删除本浏览器的录音'
    })
    archive.setEnabled(check.checked)
    check.addEventListener('change',()=>{
      archive.setEnabled(check.checked)
      try{localStorage.setItem(key,check.checked?'on':'off')}catch{}
    },{signal})
    window.OtojiReplayUI.mount(button,archive,signal)
    document.addEventListener('visibilitychange',()=>{if(document.hidden)archive.flush()},{signal})
    signal.addEventListener('abort',()=>{archive.finish();archive.stop()},{once:true})
    return archive
  }
  window.OtojiReplay={create,mount}
})()
