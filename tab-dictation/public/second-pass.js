// In-memory second pass. Never infer a missing destination or read from the archive.
;(()=>{
  const clean=text=>text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'')
  function reason(text,previous,score,threshold){
    if(Number.isFinite(score)&&score>=0&&score<threshold)return '候选分差 '+score.toFixed(2)
    const now=clean(text),before=clean(previous||'')
    if(/(.{2,9})\1{1,}/u.test(now) || /\b(?:yeah|the|ok(?:ay)?)\b.{0,3}\p{Script=Han}/iu.test(text))return '短语重复或夹杂语气词'
    if(before.length>=4 && now.length>=4 && !now.startsWith(before) && !before.startsWith(now)){
      let changed=0
      for(let i=0;i<Math.min(before.length,now.length);i++)if(before[i]!==now[i])changed++
      if(changed>=2 && changed>Math.min(before.length,now.length)*.3)return '初稿修订较大'
    }
    return ''
  }
  // Rates are seconds of audio processed per wall second. Count only
  // finalized speech selected for review, never the duration of an open mic.
  function planner(now=Date.now){
    const recent=[],observed=new Map()
    let since=now()
    function load(seconds){
      const time=now()
      while(recent.length && recent[0].at<=time-60000)recent.shift()
      if(seconds>0)recent.push({at:time,seconds})
      return Math.min(1,recent.reduce((n,r)=>n+r.seconds,0)/Math.min(60,Math.max(10,(time-since)/1000)))
    }
    const speed=row=>observed.get(row.mode)?.rate || row.rate
    const usable=row=>row.safe && row.enabled && row.mode!=='byok' && !row.failed && !(observed.get(row.mode)?.until>now())
    const quick=row=>row.delay>0?row.delay:speed(row)>0?2000/speed(row):Infinity
    // Cold-start hints only. A measured accuracy takes priority over parameter count.
    const rank=row=>row.mode==='browser-native-qwen'?5:
      row.mode.includes('qwen')?4:row.mode.includes('native')?3:row.mode.includes('base')?2:row.mode.includes('lite')?1:0
    function first(rows){
      return rows.filter(usable).sort((a,b)=>quick(a)-quick(b) ||
        (speed(b)||0)-(speed(a)||0) || Number(b.mode.includes('lite'))-Number(a.mode.includes('lite')))[0]
    }
    function candidates(rows,current,demand,backlog){
      if(backlog>=2)return []
      const original=rows.find(r=>r.mode===current)
      return rows.filter(row=>{
        if(!usable(row) || row.mode===current)return false
        // Require local evidence before automatic review with the larger Q4
        // decoder. Auto language detection can translate instead of transcribing.
        if(row.mode==='browser-native-qwen-17-q4' && (row.quality==null || !(speed(row)>0)))return false
        if(original?.quality!=null && row.quality!=null && row.quality<original.quality)return false
        if(row.quality==null && original && rank(row)<=rank(original))return false
        const rate=speed(row)
        if(rate>0)return rate*.85>=demand && (!backlog || rate>=demand*1.5)
        return !backlog && (row.quality!=null || !original || rank(row)>rank(original))
      }).sort((a,b)=>(b.quality??-1)-(a.quality??-1) || rank(b)-rank(a) || quick(a)-quick(b))
    }
    function measured(mode,seconds,ms){
      const old=observed.get(mode)?.rate
      if(!(seconds>0 && ms>0)){observed.set(mode,{until:now()+30000});return}
      const rate=seconds*1000/ms
      observed.set(mode,{rate:old>0?old*.55+rate*.45:rate})
    }
    return {first,candidates,load,measured,reset(){recent.length=0;observed.clear();since=now()}}
  }
  function mount(signal,{config,run,configure,announce,release,patch}){
    const $=id=>document.getElementById(id)
    const check=$('second-enable'),select=$('second-model'),rule=$('second-rule'),status=$('second-status')
    if(!check || !select || !rule)return
    const threshold=$('second-threshold'),root=$('second-pass')
    const store='otoji.second.v1'
    const plan=planner()
    let dedicated,api,session=new AbortController(),pending=0,decoding=0
    function phase(failed=false){
      select.dataset.phase=decoding?'running':pending?'loading':failed?'error':'idle'
    }
    const frames=[],targets=new Map()
    const on=(node,type,fn)=>node.addEventListener(type,fn,{signal})
    try{
      const prefs=JSON.parse(localStorage.getItem(store))
      if(prefs){
        if([...select.options].some(o=>o.value===prefs.mode))select.value=prefs.mode
        rule.value=prefs.rule==='always'?'always':'auto'
        if(Number.isFinite(prefs.threshold))threshold.value=String(prefs.threshold)
        check.checked=!!prefs.on && select.value!=='byok'
      }
    }catch{}
    function caption(){
      const option=select.querySelector?.('option[value="byok"]')
      if(option)option.textContent=(api||dedicated)?'API · '+(api||dedicated).model:'云端 · Whisper API'
    }
    function reset(){
      session.abort()
      release?.()
      plan.reset()
      delete select.dataset.active
      session=new AbortController()
      for(const f of frames)f.pcm.fill(0)
      frames.length=0
      targets.clear()
      status.textContent=''
      if(select.value==='byok')check.checked=false
      api=null
      caption()
      pending=decoding=0
      phase()
      delete root.dataset.busy
    }
    function change(){
      const wanted=check.checked
      reset()
      check.checked=wanted
      threshold.value=String(Math.min(1,Math.max(0,Number(threshold.value)||0)))
      if(check.checked && select.value==='byok'){
        const c=dedicated||config()
        if(!c || !confirm('将精听片段直接发给 '+new URL(c.endpoint).host+' · '+c.model+'，可能留存音频并收费。仅本次开麦有效。')){
          check.checked=false
          status.textContent=c?'未授权云端精听。':'请先配置语音识别 API。'
        }else {api=c;caption()}
      }
      try{localStorage.setItem(store,JSON.stringify({on:check.checked,mode:select.value,rule:rule.value,threshold:Number(threshold.value)}))}catch{}
      announce()
    }
    for(const el of [select,rule,threshold,check])on(el,'change',change)
    on($('second-configure'),'click',()=>{
      $('second-options').hidePopover?.()
      configure(c=>{
        reset()
        dedicated=api=c
        select.value='byok'
        check.checked=true
        caption()
        status.textContent='二次精听 · '+c.model
        announce()
      })
    })
    signal.addEventListener('abort',reset,{once:true})
    function capture(frame,stamp){
      if(!check.checked || frame.byteLength!==648)return
      frames.push({stamp,pcm:new Int16Array(frame,8,320).slice()})
      if(frames.length>1000)frames.shift().pcm.fill(0)
    }
    function observe(msg){
      if(!check.checked || !Array.isArray(msg.sentences) || !Number.isSafeInteger(msg.finalized))return
      const key=msg.target+'/'+msg.start
      if(['sensitive','paused','edited','cancelled'].includes(msg.reason)){targets.delete(key);return}
      let t=targets.get(key)
      if(!t){
        targets.set(key,t={jobs:new Map(),last:0})
        if(targets.size>40)targets.delete(targets.keys().next().value)
      }
      const count=msg.finalized
      if(count>msg.sentences.length)return
      for(let i=t.last;i<count;i++){
        const segment=msg.segments?.[i]
        const start=segment?.start??(i===0?msg.speechStart:t.end)
        const end=segment?.end??(i===count-1?msg.speechEnd:undefined)
        const raw=msg.sentences[i]
        const why=rule.value==='always'?'每句':reason(raw,t.preview,segment?.confidence,Number(threshold.value))
        if(why && (segment || (i===count-1 && count===msg.sentences.length))){
          t.jobs.set(i,{start,end,raw,why})
        }
        t.last=i+1
        t.end=end
        t.preview=''
      }
      if(count<msg.sentences.length)t.preview=msg.sentences[count]
    }
    function refine(msg,index){
      const row=targets.get(msg.target+'/'+msg.start)?.jobs.get(index)
      if(!row || row.raw!==msg.sentences[index])return
      if(row.task)return row.task
      const {start,end,why}=row
      if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start || end-start>15000 ||
        (msg.focusStart && start<msg.focusStart) || (msg.focusEnd && end>msg.focusEnd))return
      const span=frames.filter(f=>f.stamp>=start-0.5 && f.stamp+20<=end+0.5)
      if(!span.length||span.length>750 ||span[0].stamp-start>21||end-span.at(-1).stamp>41 ||
        span.some((f,i)=>i && Math.abs(f.stamp-span[i-1].stamp-20)>2))return
      const mode=select.value,token=session.signal
      const demand=plan.load((end-start)/1000)
      if(mode==='auto' && pending>=2){status.textContent='精听积压，保留首遍';return}
      if(pending>=3 || (mode==='byok' && (!api||api!==(dedicated||config()))))return
      const pcm=new Int16Array(span.length*320)
      span.forEach((f,i)=>pcm.set(f.pcm,i*320))
      pending++
      phase()
      root.dataset.busy='true'
      status.textContent=why+' · '+(api?.model||select.selectedOptions[0].textContent)
      row.task=(async()=>{
        let running=false,failed=false
        function onDecode(){
          if(token.aborted || running)return
          running=true
          decoding++
          phase()
        }
        try{
          const result=await run(mode,pcm,AbortSignal.any([token,AbortSignal.timeout(16000)]),api,onDecode,
            {plan,demand,backlog:pending-1,active:name=>{if(!token.aborted)select.dataset.active=name}})
          if(token.aborted)return
          if(result?.skip){status.textContent=result.skip;return row.raw}
          const text=result?.text?.trim()
          if(!text || text.length>Math.min(480,row.raw.length*3+24) || /[\r\n]/u.test(text))throw Error()
          status.textContent=why+' · '+text
          if(text!==row.raw)patch?.(start,end,text)
          return text
        }catch{failed=true;if(!token.aborted)status.textContent=why+' · 精听不可用，保留原文。'}
        finally{
          pcm.fill(0)
          if(!token.aborted){
            if(running)decoding--
            if(!--pending){delete root.dataset.busy;delete select.dataset.active}
            phase(failed)
          }
        }
      })()
      return row.task
    }
    return {capture,observe,refine,reset(){dedicated=null;reset()},enabled:()=>check.checked}
  }
  window.OtojiSecondPass={mount,reason,planner}
})()
