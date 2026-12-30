// Review never joins the live microphone, delivery pipelines.
;(()=>{
  const sentences=text=>text.replace(/([。！？.!?])(?=\s|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu,'$1\n')
    .split(/\n+/).flatMap(s=>s.trim().match(/.{1,240}/gu)||[]).filter(Boolean)

  // Local fallback: rank distinctive sentences, then restore chronological order.
  function extract(text){
    const lines=Array.from(new Set(sentences(text)))
    const words=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'word'}):null
    const freq=new Map()
    const items=lines.map((line,i)=>{
      const terms=new Set((words?Array.from(words.segment(line),p=>p.isWordLike?p.segment:''):
        line.match(/[\p{L}\p{N}]+/gu)||[]).map(s=>s.toLowerCase()).filter(s=>s.length>1))
      for(const term of terms)freq.set(term,(freq.get(term)||0)+1)
      return {line,terms,i}
    })
    const selected=[],covered=new Set()
    for(let k=0;k<Math.min(6,Math.ceil(Math.sqrt(items.length)));k++){
      let best,score=-1
      for(const item of items){
        if(selected.includes(item))continue
        let value=0
        for(const term of item.terms)if(!covered.has(term))value+=1+Math.log(freq.get(term))
        value/=Math.sqrt(1+item.terms.size)
        if(value>score){best=item;score=value}
      }
      if(!best || (!score && selected.length))break
      selected.push(best)
      for(const term of best.terms)covered.add(term)
    }
    return selected.sort((a,b)=>a.i-b.i).map(x=>'• '+x.line).join('\n')
  }

  async function summarize(text,signal){
    signal.throwIfAborted()
    const fallback=()=>({method:'本地关键句摘录',summary:extract(text)})
    const api=globalThis.Summarizer
    if(!api || text.length<120)return fallback()
    let model
    try{
      const lang=/[ぁ-ヿ]/u.test(text)?'ja':/[\p{Script=Han}]/u.test(text)?'zh':'en'
      const options={type:'key-points',format:'plain-text',length:'short',
        expectedInputLanguages:[lang],outputLanguage:lang}
      if(await api.availability(options)!=='available')return fallback()
      signal.throwIfAborted()
      model=await api.create({...options,signal})
      const parts=[]
      for(const block of text.match(/[\s\S]{1,3000}/gu)||[]){
        signal.throwIfAborted()
        parts.push(await model.summarize(block,{signal}))
      }
      const joined=parts.join('\n').trim()
      if(!joined)return fallback()
      return {method:'浏览器本地摘要',summary:joined.length>3000?extract(joined):joined}
    }catch{
      signal.throwIfAborted()
      return fallback()
    }finally{model?.destroy?.()}
  }

  const quality={'whisper-tiny':1,'whisper-tiny-gpu':1,lite:2,'whisper-base':3,qwen:4}
  const modelOf=item=>item.mode.replace(/^browser-/,'')
  function headroom(){
    const heap=performance.memory
    return !(navigator.deviceMemory>0 && navigator.deviceMemory<=4) &&
      !(heap?.jsHeapSizeLimit && (heap.usedJSHeapSize>heap.jsHeapSizeLimit*.7 ||
        heap.jsHeapSizeLimit-heap.usedJSHeapSize<512*1024*1024))
  }
  function nextBatch(clips,saved,model,now){
    const groups=new Map()
    for(const clip of clips){
      if(clip.external)continue
      const bucket=Math.floor(clip.start/60000)
      if((bucket+1)*60000>now-35000)continue
      if(!groups.has(bucket))groups.set(bucket,[])
      groups.get(bucket).push(clip)
    }
    for(const rows of [...groups.values()].reverse()){
      const sourceKey=JSON.stringify(rows.map(r=>r.id))
      if(saved.some(r=>r.sourceKey===sourceKey && quality[r.model]>=quality[model]))continue
      return {start:rows[0].start,end:rows.at(-1).end,sourceKey,model,rows}
    }
  }

  function automate(api,{archive,idle,cache,patch,lifetime}){
    let session,timer,pressure,observer,stamp=performance.now(),lag=0
    const cancel=()=>session?.abort()
    const ready=()=>!lifetime.aborted && archive.autoReview() && idle() && headroom() &&
      pressure!=='serious' && pressure!=='critical' && lag<250
    try{
      observer=new PressureObserver(entries=>{
        pressure=entries.at(-1)?.state
        if(!ready())cancel()
      })
      observer.observe('cpu').catch(()=>{})
    }catch{}
    const clock=setInterval(()=>{
      const now=performance.now()
      lag=now-stamp-2000
      stamp=now
      if(session && !ready())cancel()
    },2000)
    const unsubscribe=archive.onReview(cancel)
    let offset=0
    const skipped=new Set()
    async function cycle(){
      if(!ready() || api.busy())return
      session=new AbortController()
      const signal=session.signal
      try{
        const now=Date.now(), day=86400000, until=now-offset*day
        const clips=await archive.list(until-day-60000,until,false)
        if(!clips.length){offset=(offset+1)%7;return}
        const cached=await cache()
        const item=api.local().filter(p=>cached[modelOf(p)]?.downloaded)
          .sort((a,b)=>quality[modelOf(b)]-quality[modelOf(a)])[0]
        if(!item)return
        const batch=nextBatch(clips.filter(row=>!skipped.has(row.id)),await archive.reviewed(),modelOf(item),now)
        if(!batch){offset=(offset+1)%7;return}
        if(signal.aborted || !ready())return
        const {rows,...meta}=batch
        const {start,end}=meta
        let result
        try{result=await api.run({id:item.id,signal,chunks:archive.chunks(start,end,signal,rows),
          onText:text=>archive.review({...meta,text,status:'正在本机重听 · '+item.label})})}catch(error){
          if(signal.aborted)return
          if(error.name==='EmptyAudio')for(const row of rows)skipped.add(row.id)
          throw error
        }
        if(signal.aborted || !ready())return
        const stored=await archive.review({...meta,...result,complete:true,status:'已保存重听全文 · '+item.label})
        if(stored!==true || signal.aborted || !ready())return
        const changed=patch?.(start,end,result.text)
        await archive.review({...meta,...result,complete:true,status:changed?'已更新笔记':'保留现有笔记 · 可查看重听全文'})
      }finally{session=undefined}
    }
    async function tick(){
      try{
        if(navigator.locks)await navigator.locks.request('otoji-asr-probe',{ifAvailable:true},lock=>lock&&cycle())
        else await cycle()
      }catch{
        if(!lifetime.aborted && archive.autoReview())archive.review({status:'自动重听暂停，稍后重试'})
      }finally{if(!lifetime.aborted)timer=setTimeout(tick,30000)}
    }
    timer=setTimeout(tick,20000)
    lifetime.addEventListener('abort',()=>{
      cancel();clearInterval(clock);clearTimeout(timer);observer?.disconnect();unsubscribe()
    },{once:true})
    return cancel
  }
  function create({paths,prepare,interrupt,lifetime}){
    let busy=false
    const choices=()=>paths().filter(p=>p.safe && (p.browser || p.enabled))
      .sort((a,b)=>Number(b.browser)-Number(a.browser))
    return {
      busy:()=>busy,
      local:()=>choices().filter(p=>p.browser && !p.remote),
      auto(options){this.interrupt=automate(this,{...options,lifetime})},
      models:()=>choices().map(({id,label,remote})=>({id,label,remote})),
      async run({id,signal,chunks,onText,consent=false}){
        const item=choices().find(p=>p.id===id)
        if(busy || !item || item.remote && !consent)throw Error('请确认重听模型和发送范围。')
        const stop=AbortSignal.any([signal,lifetime])
        stop.throwIfAborted()
        busy=true
        try{
          interrupt()
          const options=await prepare(item)
          async function* checked(){
            for await(const pcm of chunks){
              stop.throwIfAborted()
              if(!choices().some(p=>p.id===item.id))throw Error('识别配置已变化，请重新确认。')
              try{yield pcm}finally{if(pcm.byteLength)pcm.fill(0)}
            }
          }
          let text=''
          await window.OtojiBenchmark.review(item,checked(),stop,options,line=>{
            stop.throwIfAborted()
            if(!line.trim())return
            text+=(text?'\n':'')+line.trim()
            onText(text)
          })
          stop.throwIfAborted()
          if(!text)throw new DOMException('所选时间内没有识别到语音。','EmptyAudio')
          const result=await summarize(text,stop)
          stop.throwIfAborted()
          return {text,...result}
        }finally{busy=false}
      }
    }
  }
  window.OtojiReviewEngine={create}
})()
