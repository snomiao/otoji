import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { joinRadio } from '../radio-transport'

class Socket {
  static OPEN=1
  static all:Socket[]=[]
  readyState=1
  messages:any[]=[]
  id:string
  onmessage?:Function
  onclose?:Function
  constructor(public url:string){
    this.id=new URL(url).searchParams.get('peerId')!
    Socket.all.push(this)
  }
  deliver(msg:any){this.onmessage?.({data:JSON.stringify(msg)})}
  send(text:string){this.messages.push(JSON.parse(text))}
  close(){this.readyState=3;this.onclose?.()}
}

class Connection {
  static all:Connection[]=[]
  closed=false
  channel={label:'mesh',readyState:'open',bufferedAmount:0,onopen:null as any}
  constructor(){Connection.all.push(this)}
  createDataChannel(){return this.channel}
  close(){this.closed=true}
}
async function waitFor(fn:()=>boolean){
  for(let i=0;i<100;i++){
    if(fn())return
    await Bun.sleep(10)
  }
  assert.fail('Expected state was never reached')
}
test('signal relay cannot forge greetings, redirect frames or replay a greeting as SDP',async()=>{
  const originals={WebSocket:globalThis.WebSocket, RTCPeerConnection:globalThis.RTCPeerConnection}
  Object.assign(globalThis,{WebSocket:Socket,RTCPeerConnection:Connection})
  const secret='CDs4#Y6gAEoSXfD!RY*7nGy7hM'
  const options={secret,name:'青松白露',onPeers(){},onMessage(){},onStatus(){}}
  const sessions:Awaited<ReturnType<typeof joinRadio>>[]=[]
  try{
    await assert.rejects(joinRadio({...options,secret:'too-short'}))
    await assert.rejects(joinRadio({...options,name:'<tab>'}))
    assert.equal(Socket.all.length,0)
    for(const name of [options.name,'星河灯塔','明月银杏']){
      sessions.push(await joinRadio({...options,name,secret:name==='明月银杏'?secret+'!':secret}))
    }
    const [a,b]=Socket.all.slice(0,2).sort((x,y)=>x.id<y.id?-1:1)
    const c=Socket.all[2]
    const room=(s:Socket)=>new URL(s.url).pathname
    assert.equal(room(a),room(b))
    assert.notEqual(room(a),room(c))
    for(const s of [a,b,c]){
      assert.ok(!decodeURIComponent(s.url).includes(secret))
      assert.ok(!decodeURIComponent(s.url).includes(options.name))
      s.deliver({type:'hello',peerId:s.id,peers:[{peerId:s===b?a.id:b.id}]})
    }
    await waitFor(()=>[a,b,c].every(s=>s.messages.length===1))
    const [n,body]=a.messages[0].data
    const receive=(data:any)=>b.deliver({type:'signal',from:a.id,data})
    receive({description:{type:'offer',sdp:'forged'}})
    receive(c.messages[0].data)
    receive([n, (body[0]==='B'?'A':'B')+body.slice(1)])
    receive([n+1,body])
    await Bun.sleep(80)
    assert.equal(Connection.all.length,0)
    receive([n,body])
    await waitFor(()=>Connection.all.length===1)
    receive([n,body])
    await Bun.sleep(30)
    assert.equal(Connection.all.length,1)
    for(const s of sessions){
      assert.equal(await s.send(a.id,'unconnected'),false)
      assert.equal(await s.send(a.id,'x'.repeat(4097)),false)
    }
    b.deliver({type:'peer-left',peerId:a.id})
    assert.ok(Connection.all[0].closed)
  }finally{
    sessions.forEach(s=>{s.close();s.close()})
    Object.assign(globalThis,originals)
  }
  assert.ok(Socket.all.every(s=>s.readyState===3))
})
