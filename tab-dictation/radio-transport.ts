import { PeerMesh } from "../web/src/net/peers"
import { SignalingClient, type Handler, type Signaling } from "../web/src/net/signaling"

import { strong, validName } from './radio-rules.js'

interface Peer { id:string; name:string }
interface Options {
  secret:string
  name:string
  onPeers:(list:Peer[])=>void
  onMessage:(msg:Peer & {text:string})=>void
  onStatus:(status:string)=>void
}
const utf8=new TextEncoder()
const protocol='otoji-radio-v1'
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

const validText=(v:unknown)=>typeof v==='string' && v.length<=4096 && !!v.trim()

// Public rendezvous token and private cipher key are independent halves of
// PBKDF2 output. No name, secret, or stable device id in the WebSocket URL.
async function derive(secret:string) {
  const key=await crypto.subtle.importKey('raw',utf8.encode(secret),'PBKDF2',false,['deriveBits'])
  const bits=new Uint8Array(await crypto.subtle.deriveBits({
    name:'PBKDF2',salt:utf8.encode(protocol),iterations:210000,hash:'SHA-512'
  },key,512))
  const room=protocol+'-'+Array.from(bits.slice(0,32),b=>b.toString(16).padStart(2,'0')).join('')
  const cipher=await crypto.subtle.importKey('raw',bits.slice(32),'AES-GCM',false,['encrypt','decrypt'])
  bits.fill(0)
  return {room,cipher}
}
function link(){
  return {name:'', online:false, pending:0, sent:[0,0], seen:[0,0],
    input:Promise.resolve(),output:Promise.resolve()}
}

export async function joinRadio({secret,name,onPeers,onMessage,onStatus}:Options){
  if(typeof name!=='string' || !validName(name) || typeof secret!=='string' || !strong(secret))throw Error('请检查房间口令和呼号')
  if(!globalThis.RTCPeerConnection || !globalThis.crypto?.subtle)throw Error('此浏览器不支持安全电台连接')
  onStatus('正在加入电波…')
  const {room,cipher}=await derive(secret)
  let me:string=crypto.randomUUID()
  const client=new SignalingClient(room,'radio','','radio',false,undefined,me)
  let mesh:PeerMesh|undefined
  let closed=false
  const links=new Map<string,ReturnType<typeof link>>()
  const refresh=()=>onPeers([...links].filter(([,p])=>p.online).map(([id,p])=>({id,name:p.name})))

  // Lane 0 is signaling (encrypted greetings and authenticated ICE/SDP).
  // Lane 1 only travels on the addressed RTCDataChannel. Bind direction,
  // lane and sequence to each frame and serialize concurrent crypto work.
  function sendFrame(id:string,lane:0|1,payload:unknown):Promise<boolean>{
    const p=links.get(id)
    if(!p || (lane && !p.online) || p.pending>=96)return Promise.resolve(false)
    p.pending++
    const task=p.output.then(async()=>{
      if(links.get(id)!==p)return false
      const seq=++p.sent[lane]
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const additionalData=utf8.encode([protocol,me,id,lane,seq].join('/'))
      const bytes=utf8.encode(JSON.stringify(payload))
      if(bytes.length>48000)return false
      const body=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},cipher,bytes))
      if(links.get(id)!==p || !mesh)return false
      const frame=[seq,btoa(String.fromCharCode(...iv,...body))]
      if(lane===0){client.signal(id,frame);return true}
      const size=mesh.bufferedAmount(id)
      return p.online && size>=0 && size<65536 && mesh.send(id,JSON.stringify(frame))
    }).catch(()=>false).finally(()=>{p.pending--})
    p.output=task.then(()=>{})
    return task
  }

  function receive(id:string,lane:0|1,frame:unknown){
    const p=links.get(id)
    if(!p || !Array.isArray(frame) || frame.length!==2 || p.pending>=96)return
    const [seq,body]=frame
    if(!Number.isSafeInteger(seq) || seq<=0 || typeof body!=='string' || body.length>65000)return
    p.pending++
    p.input=p.input.then(async()=>{
      if(seq<=p.seen[lane] || links.get(id)!==p)return
      const bytes=Uint8Array.from(atob(body),c=>c.charCodeAt(0))
      const additionalData=utf8.encode([protocol,id,me,lane,seq].join('/'))
      const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},cipher,bytes.slice(12))
      if(links.get(id)!==p || !mesh)return
      const data=JSON.parse(new TextDecoder().decode(clear))
      p.seen[lane]=seq
      if(lane){
        if(p.name && validText(data))onMessage({id,name:p.name,text:data})
      }else if(!p.name && typeof data?.name==='string' && validName(data.name)){
        p.name=data.name
        mesh.consider(id)
      }else if(p.name && seq<=256 && (data?.description || data?.candidate)){
        handlers.get('signal')?.({from:id,data})
      }
    }).catch(()=>{}).finally(()=>{p.pending--})
  }

  // PeerMesh only consumes signal and on; never pass bare SDP to the relay.
  const handlers=new Map<string,Handler>()
  const signaling={
    on(type:string,fn:Handler){handlers.set(type,fn);return ()=>{handlers.delete(type)}},
    signal(to:string,data:unknown){void sendFrame(to,0,data)}
  } as Signaling
  function discover(id:string){
    if(!mesh || links.size>=31 || typeof id!=='string' || !uuid.test(id) || id===me || links.has(id))return
    links.set(id,link())
    void sendFrame(id,0,{name})
  }
  function reset(){
    links.clear()
    mesh?.destroy()
    mesh=undefined
    refresh()
  }
  client.on('hello',msg=>{
    if(closed || mesh || msg.peerId!==me || !Array.isArray(msg.peers))return
    const active:PeerMesh=new PeerMesh(signaling,me,{
      onChannelOpen(id,label){
        const p=links.get(id)
        if(mesh!==active || !p?.name || label!=='mesh' || active.bufferedAmount(id)<0)return
        p.online=true
        refresh()
      },
      onPeerState(id,state){
        const p=links.get(id)
        if(mesh!==active || !p)return
        p.online=state==='connected' && active.bufferedAmount(id)>=0
        refresh()
        if(state==='failed')onStatus('部分电台连接失败，请尝试重新加入')
      },
      onData(id,label,data){
        if(mesh!==active || label!=='mesh' || typeof data!=='string' || data.length>65536)return
        try{receive(id,1,JSON.parse(data))}catch{/* Ignore malformed frames. */}
      }
    })
    mesh=active
    onStatus('已加入电波')
    for(const peer of msg.peers.slice(0,31))discover(peer?.peerId)
  })
  client.on('peer-joined',msg=>discover(msg.peer?.peerId))
  client.on('peer-left',msg=>{
    if(!links.delete(msg.peerId))return
    handlers.get('peer-left')?.(msg)
    refresh()
  })
  client.on('signal',msg=>receive(msg.from,0,msg.data))
  client.on('close',()=>{
    if(closed)return
    reset()
    client.peerId=me=crypto.randomUUID()
    onStatus('信令连接已断开，正在重连…')
  })
  client.connect()
  return {
    send:(id:string,text:string)=>validText(text)?sendFrame(id,1,text):Promise.resolve(false),
    close(){
      if(closed)return
      closed=true
      client.close()
      reset()
    }
  }
}
