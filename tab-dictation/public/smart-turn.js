// Each prediction belongs to one pause in one field. Never carry context across a target.
export function turnGate(worker,status){
  let ready=false, stopped=false, pending, serial=0
  const pauses=new WeakMap()
  function close(){
    if(stopped)return
    stopped=true
    clearTimeout(pending?.timer)
    pending=null
    worker.terminate()
  }
  const fail=()=>{close();status('不可用，沿用静音断句')}
  worker.onerror=fail
  worker.onmessage=({data})=>{
    if(stopped)return
    if(data.type==='ready'){ready=true;status('已就绪');return}
    if(data.type==='error')return fail()
    if(!pending || data.id!==pending.id)return
    clearTimeout(pending.timer)
    pending.incomplete=data.prob>=0 && data.prob<.5
    pending.done=true
    pending=null
  }
  function reset(target){pauses.delete(target)}
  function hold(target,threshold){
    if(stopped || !ready)return false
    if(!target.silent){reset(target);return false}
    const silent=target.silent/16
    if(silent<40)return false
    let pause=pauses.get(target)
    if(!pause){
      if(pending || target.length<3200)return false
      const pcm=new Float32Array(128000)
      let end=pcm.length
      for(let i=target.chunks.length-1;i>=0 && end;i--){
        const frame=target.chunks[i],n=Math.min(end,frame.length)
        end-=n
        pcm.set(frame.subarray(frame.length-n),end)
      }
      pending=pause={id:++serial,done:false,incomplete:false}
      pauses.set(target,pause)
      pause.timer=setTimeout(fail,1500)
      try{worker.postMessage({id:pause.id,pcm},[pcm.buffer])}catch{fail();return false}
    }
    // Wait at most 160 ms for inference, or 600 ms for an unfinished thought.
    return silent<threshold/16+(pause.done?(pause.incomplete?600:0):160)
  }
  return {hold,reset,close}
}

export function mountTurn({signal,create}){
  const box=document.getElementById('smart-turn'),label=document.getElementById('smart-turn-state')
  if(!box || !label)return
  const key='otoji.smartTurn.v1'
  try{box.checked=localStorage.getItem(key)==='on'}catch{}
  let gate
  const status=text=>{label.textContent=text}
  function apply(){
    gate?.close()
    gate=undefined
    status(box.checked?'按需加载 · 8.7 MB':'')
    if(box.checked)try{gate=turnGate(create(),status)}catch{status('不可用，沿用静音断句')}
    window.otojiTurn=gate
  }
  box.addEventListener('change',()=>{
    try{localStorage.setItem(key,box.checked?'on':'off')}catch{}
    apply()
  },{signal})
  signal.addEventListener('abort',()=>{gate?.close();if(window.otojiTurn===gate)delete window.otojiTurn},{once:true})
  apply()
}
