// The external editor gets this simulator, never an active microphone stream.
function createOtojiDemo(config, sample, local, demo) {
  const root=document.getElementById('app')
  const controls=document.createElement('section')
  controls.innerHTML='<label>模拟语音<input aria-label="模拟语音"></label><button>播放文字</button><small role="status"></small>'
  root.before(controls)
  const input=controls.querySelector('input')
  const play=controls.querySelector('button')
  const status=controls.querySelector('small')
  input.value=sample
  if(!local){
    const link=document.createElement('a')
    link.href='https://otoji.org/play/?demo='+demo+'#'+encodeURIComponent(JSON.stringify({[config.part]:config}))
    link.target='_blank'
    link.rel='noopener noreferrer'
    link.textContent='在 OTOJI 体验原版麦克风示例 ↗'
    controls.append(link)
  }
  const style=document.createElement('style')
  style.textContent='*{box-sizing:border-box}body{margin:0;padding:16px;font:14px/1.55 system-ui;color:#18382e;background:#fff}section{display:flex;align-items:end;gap:8px;flex-wrap:wrap;border-bottom:1px solid #e2ebe6;padding-bottom:15px}section label{flex:1;min-width:125px;color:#47695d;font-size:12px}small{flex-basis:100%;overflow-wrap:anywhere;color:#a0412e}small:empty{display:none}button,input,textarea{font:inherit;border-radius:8px}input:not([type=checkbox]),textarea{display:block;width:100%;padding:9px;background:#f7faf8;border:1px solid #ccdbd3;color:inherit;font-size:14px}button{background:#196447;color:white;border:0;cursor:pointer;padding:9px 12px}button:disabled{opacity:.5}textarea{resize:vertical}p{margin:10px 0;color:#50655c}h2{font-size:18px;margin:18px 0 4px}ol{padding-left:22px}li{margin:6px 0;overflow-wrap:anywhere}output{color:#18704d}li button{margin-right:6px;padding:2px 7px}button[aria-pressed=true]{background:#be6612}'
  document.head.append(style)
  const listeners=new Set()
  const emit=(text,meta)=>listeners.forEach(fn=>fn(text,meta))
  if(local)window.addEventListener('message',event=>{
    if(event.source!==parent||event.data?.type!=='otoji.live')return
    event.ports[0].onmessage=({data})=>emit(data.text,data.meta)
  },{once:true})
  window.addEventListener('error',event=>status.textContent=event.message)
  let id=0
  play.onclick=()=>{
    const chars=Array.from(input.value.trim())
    if(!chars.length||play.disabled)return
    const target='demo-'+(++id)
    let i=0
    play.disabled=true
    const tick=setInterval(()=>{
      i+=Math.max(1,Math.ceil(chars.length/25))
      const final=i>=chars.length
      if(final){clearInterval(tick);play.disabled=false}
      emit(chars.slice(0,i).join(''),{target,final})
    },68)
  }
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)play.click()}
  return {
    config,
    onText(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    speak(text){
      if(!window.speechSynthesis){status.textContent='此浏览器无法朗读';return}
      const speech=new SpeechSynthesisUtterance(text)
      const voice=speechSynthesis.getVoices().find(v=>v.localService && v.lang.startsWith('zh'))
      if(!voice){status.textContent='未找到本机中文语音，请检查系统朗读设置。';return}
      speech.voice=voice
      speech.onerror=()=>status.textContent='朗读受限，请在独立窗口试用。'
      speechSynthesis.speak(speech)
    },
    open(){
      if(local)parent.postMessage('otoji.open','*')
      else window.open('https://otoji.org/#chain='+encodeURIComponent(JSON.stringify(config)),'_blank','noopener,noreferrer')
    }
  }
}
