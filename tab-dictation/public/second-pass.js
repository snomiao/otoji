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
  function mount(signal,{config,run,configure,announce}){
    const $=id=>document.getElementById(id)
    const check=$('second-enable'),select=$('second-model'),rule=$('second-rule'),status=$('second-status')
    if(!check || !select || !rule)return
    const threshold=$('second-threshold'),root=$('second-pass')
    const store='otoji.second.v1'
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
      if(count>t.last){
        const i=count-1,segment=msg.segments?.[i]
        const start=segment?.start??(count===1?msg.speechStart:t.end)
        const end=segment?.end??msg.speechEnd
        const raw=msg.sentences[i]
        const why=rule.value==='always'?'每句':reason(raw,t.preview,segment?.confidence,Number(threshold.value))
        if(why && (segment || (t.last===i && count===msg.sentences.length))){
          t.jobs.set(i,{start,end,raw,why})
        }
        t.last=count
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
          const result=await run(mode,pcm,AbortSignal.any([token,AbortSignal.timeout(16000)]),api,onDecode)
          if(token.aborted)return
          const text=result?.text?.trim()
          if(!text || text.length>Math.min(480,row.raw.length*3+24) || /[\r\n]/u.test(text))throw Error()
          status.textContent=why+' · '+text
          return text
        }catch{failed=true;if(!token.aborted)status.textContent=why+' · 精听不可用，保留原文。'}
        finally{
          pcm.fill(0)
          if(!token.aborted){
            if(running)decoding--
            if(!--pending)delete root.dataset.busy
            phase(failed)
          }
        }
      })()
      return row.task
    }
    return {capture,observe,refine,reset(){dedicated=null;reset()},enabled:()=>check.checked}
  }
  window.OtojiSecondPass={mount,reason}
})()
