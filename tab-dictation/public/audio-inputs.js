// Browser capture API. Caller owns the AudioContext and the returned lease.
// Display capture must be requested synchronously from a trusted user gesture.
export async function openAudioInputs({context,deviceIds=['default'],display=false,signal,onEnd=()=>{},media=navigator.mediaDevices}){
  const ids=[...new Set(deviceIds)]
  if(!display&&!ids.length)throw Error('empty')
  if(ids.includes('default')&&ids.length>1)throw Error('duplicate-default')
  const streams=[],nodes=[]
  let ended=false
  function close(){
    if(ended)return
    ended=true
    signal?.removeEventListener('abort',close)
    for(const node of nodes)node.disconnect()
    for(const stream of streams)for(const t of stream.getTracks())t.stop()
  }
  const finished=()=>{
    if(ended)return
    close()
    onEnd()
  }
  function take(stream,screen){
    if(ended){
      stream.getTracks().forEach(t=>t.stop())
      throw Error('cancelled')
    }
    streams.push(stream)
    const track=stream.getAudioTracks()[0]
    if(!track || track.readyState!=='live')throw Error(screen?'no-display-audio':'missing-mic')
    // The video track is only a lifetime handle for the browser's share UI.
    for(const t of stream.getTracks()){
      if(t.kind==='video')t.enabled=false
      t.addEventListener('ended',finished,{once:true})
    }
    return track
  }
  signal?.throwIfAborted()
  signal?.addEventListener('abort',close,{once:true})
  try{
    let shared
    if(display){
      if(!media.getDisplayMedia)throw Error('unsupported-display')
      shared=take(await media.getDisplayMedia({video:true,audio:true,systemAudio:'include',selfBrowserSurface:'exclude'}),true)
    }
    const microphones=[]
    for(const id of ids){
      if(ended)throw Error('cancelled')
      const audio={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}
      if(id!=='default')audio.deviceId={exact:id}
      microphones.push(take(await media.getUserMedia({video:false,audio}),false))
    }
    const tracks=shared?[shared,...microphones]:microphones
    if(tracks.some(t=>t.readyState!=='live'))throw Error('cancelled')
    let stream=new MediaStream(tracks)
    if(tracks.length>1){
      const destination=context.createMediaStreamDestination()
      streams.push(destination.stream)
      for(const t of tracks){
        const source=context.createMediaStreamSource(new MediaStream([t]))
        const gain=context.createGain()
        nodes.push(source,gain)
        gain.gain.value=1/tracks.length
        source.connect(gain)
        gain.connect(destination)
      }
      stream=destination.stream
    }
    return {stream,close,microphones,shared}
  }catch(e){close();throw e}
}

function mount({signal,changed}){
  const get=id=>document.getElementById(id)
  const mic=get('input-mics'),screen=get('input-display'),button=get('mic-devices'),menu=get('mic-device-list')
  if(!mic||!screen||!button||!menu)return
  const media=navigator.mediaDevices
  const key='otoji.mic.devices.v1'
  let selected=['default'],devices=[],locked=false,serial=0
  try{
    const saved=JSON.parse(localStorage.getItem(key))
    if(Array.isArray(saved)&&saved.length&&saved.every(id=>typeof id==='string'&&id))selected=[...new Set(saved)]
  }catch{}
  screen.checked=false
  mic.checked=true
  const supported=!!media?.getDisplayMedia
  const read=()=>({display:screen.checked&&supported,deviceIds:mic.checked?selected.slice():[]})
  function render(){
    button.disabled=locked||!mic.checked
    mic.disabled=locked
    screen.disabled=locked||!supported
    const labels=selected.map(id=>id==='default'?'系统默认':devices.find(d=>d.id===id)?.label||'已选设备（待确认）')
    button.textContent=!mic.checked?'关闭':labels.length===1?labels[0]:labels.length+' 支 · '+labels.join('、')
    button.title=labels.join('、')
    get('display-tip').textContent=!supported?'此浏览器不支持共享音频':screen.checked?'勾选「共享音频」· 仅写笔记，按录音设置保存':'标签页或系统声音'
    menu.replaceChildren()
    for(const item of [{id:'default',label:'系统默认'},...devices]){
      const label=document.createElement('label'),box=document.createElement('input')
      box.type='checkbox';box.checked=selected.includes(item.id);box.disabled=locked
      label.append(box,document.createTextNode(' '+item.label))
      menu.append(label)
      box.onchange=()=>{
        if(locked)return
        selected=box.checked?item.id==='default'?['default']:[...selected.filter(id=>id!=='default'),item.id]:selected.filter(id=>id!==item.id)
        if(!selected.length)selected=['default']
        try{localStorage.setItem(key,JSON.stringify(selected))}catch{}
        render();changed()
      }
    }
    const hint=document.createElement('small')
    hint.textContent=devices.length?'勾选多个设备将混音。选择系统默认可重置。':'首次允许麦克风权限后可查看设备列表。'
    menu.append(hint)
    if(!devices.length&&!locked){
      const request=document.createElement('button')
      request.type='button';request.textContent='允许并列出设备'
      request.onclick=async event=>{
        if(!event.isTrusted||locked)return
        request.disabled=true
        try{
          const trial=await media.getUserMedia({audio:true,video:false})
          trial.getTracks().forEach(t=>t.stop())
          await refresh()
        }catch{hint.textContent='无法列出麦克风，请检查权限。';request.disabled=false}
      }
      menu.append(request)
    }
  }
  async function refresh(){
    const request=++serial
    try{
      const all=await media.enumerateDevices()
      if(signal.aborted||request!==serial)return
      devices=all.filter(d=>d.kind==='audioinput'&&d.deviceId&&!['default','communications'].includes(d.deviceId))
        .map((d,i)=>({id:d.deviceId,label:d.label||'麦克风 '+(i+1)}))
      render()
    }catch{}
  }
  for(const box of [mic,screen])box.addEventListener('change',()=>{
    if(!screen.checked&&!mic.checked){
      if(box===mic&&supported)screen.checked=true
      else mic.checked=true
    }
    render();changed()
  },{signal})
  button.addEventListener('click',refresh,{signal})
  media?.addEventListener?.('devicechange',refresh,{signal})
  render()
  return {read,refresh,lock(value){
    if(locked===value)return
    locked=value
    if(locked)menu.hidePopover?.()
    render()
  }}
}
if(typeof window!=='undefined')window.OtojiAudioInputs={open:openAudioInputs,mount}
