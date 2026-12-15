import {joinRadio} from './radio-transport.ts'
import {roomCode,peerName,validName,strong,normalize,matchPeer} from './radio-rules.js'

function mount(button,signal){
  const $=id=>document.getElementById('radio-'+id)
  const dialog=$('dialog')
  if(!dialog)return
  const listen=(el,event,fn)=>el.addEventListener(event,fn,{signal})
  const status=text=>{$('status').textContent=text}
  const notice=text=>{$('notice').textContent=text}
  const name=$('name'),code=$('code'),dest=$('dest'),draft=$('draft')
  let session,epoch=0,peers=[],unread=0,joined=false
  const routes=new Map()
  function badge(){
    button.textContent='网络'+(unread?' · '+unread:joined?' ●':'')
    button.dataset.online=String(joined)
  }
  function line(from,text){
    const row=document.createElement('div'),label=document.createElement('b')
    label.textContent=new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})+'  '+from
    row.append(label,document.createTextNode(text))
    const box=$('messages')
    box.append(row)
    if(box.children.length>100)box.firstChild.remove()
    box.scrollTop=box.scrollHeight
    if(!dialog.open){unread++;badge()}
  }
  function reserved(value){
    const prefix=normalize(document.getElementById('command-prefix')?.value||'')
    return ['小音小音','otojiotoji',prefix].filter(Boolean).some(word=>word.startsWith(normalize(value))||normalize(value).startsWith(word))
  }
  function conflict(p){
    if(reserved(p.name))return true
    return [ ...peers,{name:name.value} ].some(other=>other!==p &&
      (normalize(other.name).startsWith(normalize(p.name))||normalize(p.name).startsWith(normalize(other.name))))
  }
  function update(list){
    peers=list
    document.dispatchEvent(new Event('tab-dictation:radio-peers'))
    const before=dest.value
    dest.replaceChildren(new Option(list.length?'选择接收方':'等待电台上线',''))
    for(const p of peers){
      const option=new Option(p.name+(conflict(p)?' · 前缀冲突':''),p.id)
      option.disabled=conflict(p)
      dest.append(option)
    }
    dest.value=peers.some(p=>p.id===before&&!conflict(p))?before:''
    $('count').textContent=peers.length+' 台在线'
    $('peers').replaceChildren()
    for(const p of peers){
      const btn=document.createElement('button')
      btn.type='button'
      btn.textContent=p.name+(conflict(p)?' · 请改名':'')
      btn.disabled=conflict(p)
      btn.onclick=()=>{dest.value=p.id;draft.focus()}
      $('peers').append(btn)
    }
    $('example').textContent=(peers.find(p=>!conflict(p))?.name||'星河灯塔')+'，明天见。'
  }
  function mode(active){
    joined=active
    dialog.dataset.joined=String(active)
    for(const el of [name,code,$('roll'),$('rename')])el.disabled=active
    $('join').textContent=active?'退出电波':'加入电波'
    $('inbox').hidden=!active
    badge()
  }
  function leave(){
    epoch++
    session?.close()
    session=null
    routes.clear()
    $('messages').replaceChildren()
    unread=0
    draft.value=''
    code.type='password'
    $('show').textContent='显示'
    update([])
    mode(false)
    notice('')
    status('未加入')
  }
  async function send(peer,text){
    if(!session || !peers.includes(peer)||conflict(peer)||!text||text.length>2000){
      notice('请确认对方在线、前缀唯一，正文为 1–2000 字。')
      return false
    }
    const token=epoch
    let ok=false
    try{ok=await session.send(peer.id,text)}catch{}
    if(token!==epoch)return false
    if(ok)line('我 → '+peer.name,text)
    notice(ok?'已发往 '+peer.name:'连接已断开，未投送。')
    return ok
  }
  listen(button,'click',()=>{
    if(!code.value)code.value=roomCode()
    if(!name.value)name.value=peerName()
    dialog.showModal()
    unread=0
    badge()
  })
  listen($('close'),'click',()=>dialog.close())
  listen(dialog,'close',()=>{code.type='password';$('show').textContent='显示'})
  listen($('roll'),'click',()=>{code.value=roomCode();notice('已生成新房间码')})
  listen($('rename'),'click',()=>{name.value=peerName()})
  listen($('show'),'click',()=>{
    code.type=code.type==='password'?'text':'password'
    $('show').textContent=code.type==='password'?'显示':'隐藏'
  })
  listen($('copy'),'click',async()=>{
    try{await navigator.clipboard.writeText(code.value);notice('已复制房间码，请仅分享给可信的人。')}
    catch{notice('请显示房间码后手动复制。')}
  })
  listen($('join'),'click',async()=>{
    if(joined)return leave()
    if(!strong(code.value))return notice('房间码强度不足，请随机生成或使用更长、更复杂的口令。')
    if(reserved(name.value)&&name.value)return notice('电台名不能与语音指令唤名重叠。')
    if(!validName(name.value))return notice('电台名需为 2–16 个汉字、字母或数字。')
    if(!window.RTCPeerConnection||!crypto.subtle)return notice('请使用支持 WebRTC 的安全浏览器环境。')
    const token=++epoch
    notice('')
    mode(true)
    status('连接信令中…')
    try{
      const radio=await joinRadio({secret:code.value,name:name.value,
        onPeers:list=>{if(token===epoch)update(list)},
        onStatus:text=>{if(token===epoch)status(text)},
        onMessage:({name,text})=>{if(token===epoch)line(name+' → 我',text)}
      })
      if(token===epoch)session=radio
      else radio.close()
    }catch{if(token===epoch){leave();notice('无法连接电台，请检查网络和站点权限。')}}
  })
  listen(document,'securitypolicyviolation',event=>{
    if(joined&&event.blockedURI.startsWith('wss://otoji.org')){
      leave()
      notice('此服务器的连接策略尚未允许电台信令。请在 otoji.org 使用，或更新自部署服务。')
    }
  })
  listen($('send'),'click',async()=>{
    const value=draft.value
    $('send').disabled=true
    try{if(await send(peers.find(p=>p.id===dest.value),value.trim())&&draft.value===value)draft.value=''}
    finally{$('send').disabled=false}
  })
  listen(document,'tab-dictation:radio-reset',()=>routes.clear())
  listen($('voice'),'change',()=>{
    routes.clear()
    document.dispatchEvent(new Event('tab-dictation:radio-peers'))
  })
  listen(window,'pagehide',leave)
  signal.addEventListener('abort',()=>{leave();dialog.close();code.value='';name.value=''},{once:true})
  window.OtojiRadio.peers=()=>peers.map(({id,name})=>({id,name}))
  window.OtojiRadio.names=()=>!$('voice').checked?[]:peers.filter(p=>!conflict(p)).map(p=>p.name)
  window.OtojiRadio.route=({key,text,final})=>{
    if(!session||!$('voice').checked||reserved(text))return false
    const old=routes.get(key)
    if(old?.done)return true
    const match=matchPeer(text,peers,final)
    if(!match && !old)return false
    if(routes.size>256)routes.delete(routes.keys().next().value)
    if(match?.pending)return true
    const peer=match?.peer
    const blocked=!peer||conflict(peer)||!!(old && old.id!==peer.id)
    routes.set(key,{id:blocked?null:peer.id,done:final})
    if(blocked){notice('前缀冲突、已改变或电台离线，已取消投送。');return true}
    if(final && !match.body)notice('请在同一句中说出电台名和正文。')
    else if(final)void send(peer,match.body)
    else notice('指向 '+peer.name+' · 等待定稿')
    return true
  }
}
window.OtojiRadio={mount}
