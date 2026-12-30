import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
function fixture(downloaded=true){
  const events={},workers=[],texts=[],status=[],keys=[]
  const ctl=new AbortController()
  const window={addEventListener:(name,fn)=>{events[name]=fn}}
  const document={...window,baseURI:'https://example.test/otoji/'}
  class Worker {
    constructor(url){
      this.url=url.href
      workers.push(this)
      this.jobs=[]
    }
    send(type,extra){this.onmessage({data:{type,...extra}})}
    postMessage(data){this.jobs.push(data);this.copy=structuredClone(data)}
    terminate(){this.terminated=true}
  }
  runInNewContext(source('public/voice-private.js'),{window,document,location:new URL(document.baseURI),
    Worker,setTimeout,clearTimeout,URL})
  const listener=window.OtojiPrivateVoice.create({
    signal:ctl.signal,engine:async()=>({modelStatus:async()=>({lite:{downloaded}})}),
    onText:t=>texts.push(t),onStatus:t=>status.push(t),onPTT:v=>keys.push(v)
  })
  return {listener,events,workers,ctl,texts,status,keys}
}

test('missing or unknown cache never starts a decoder',async()=>{
  for(const flag of [false,null]){
    const {listener,workers,status}=fixture(flag)
    assert.equal(await listener.start(),false)
    assert.deepEqual(workers,[])
    assert.match(status.at(-1),/手动恢复/)
  }
})

test('independent cached decoder requires handshake, wipes PCM and drops late results',async t=>{
  const {listener,workers,ctl,texts}=fixture()
  t.after(()=>ctl.abort())
  const pending=listener.start()
  assert.equal(listener.start(),pending)
  await new Promise(setImmediate)
  const [worker]=workers
  assert.equal(worker.url,'https://example.test/otoji/worker.js?mode=private')
  assert.equal(worker.jobs.length,0)
  worker.send('private-ready')
  assert.equal(worker.copy.mode,'lite')
  worker.send('ready')
  assert.equal(await pending,true)
  let stamp=0
  const push=(count,power)=>{
    const buffer=new ArrayBuffer(648)
    new Int16Array(buffer,8).fill(power*32768)
    while(count--)listener.frame(buffer,stamp+=20,power)
    assert.equal(new Int16Array(buffer,8)[0],power*32768)
  }
  push(100,0);push(1,.5);push(20,0)
  assert.equal(worker.jobs.length,1)
  push(14,.5);push(14,0)
  assert.ok(worker.copy.samples.includes(.5))
  assert.ok(worker.jobs.at(-1).samples.every(v=>!v))
  worker.send('result',{id:1,text:'  恢复听写 '})
  assert.deepEqual(texts,['恢复听写'])
  push(200,.5)
  assert.equal(worker.copy.samples.length,64000)
  ctl.abort()
  assert.ok(worker.terminated)
  worker.send('result',{id:2,text:'late'})
  assert.deepEqual(texts,['恢复听写'])
  assert.equal(await listener.start(),false)
})

test('PTT ignores synthetic, repeated and editable keystrokes, releases on focus loss or cancellation',()=>{
  const {listener,events,keys,ctl}=fixture()
  const key={code:'Space',isTrusted:true,preventDefault(){},composedPath:()=>[]}
  listener.ptt(true,'Space')
  for(const change of [{isTrusted:false},{repeat:true},{code:'KeyF'},{ctrlKey:true},
    {composedPath:()=>[{isContentEditable:true}]},{composedPath:()=>[{matches:()=>true}]}])
    events.keydown({...key,...change})
  assert.deepEqual(keys,[])
  for(const event of ['blur','visibilitychange','keyup']){
    events.keydown(key)
    events.keydown({...key,repeat:true})
    events.keyup({...key,isTrusted:false})
    assert.equal(keys.at(-1),true)
    events[event](key)
    assert.equal(keys.at(-1),false)
  }
  listener.stop()
  events.keydown(key)
  listener.ptt(false)
  listener.ptt(true,'Space')
  events.keydown(key)
  ctl.abort()
  assert.deepEqual(keys,[true,false,true,false,true,false,true,false,true,false])
})

test('private worker blocks evicted model fetch, accepts only local ORT and wipes decoder buffers',async()=>{
  const requests=[],messages=[]
  let padded
  const self={location:new URL('https://example.test/otoji/worker.js?mode=private'),
    postMessage:data=>messages.push(data),fetch:async(url,opts)=>requests.push([url,opts.redirect])}
  runInNewContext(source('browser/worker.js').replace(/^import .*$/gm,''),{self,URL,
    warmSenseVoice:()=>self.fetch('https://example.org/model.onnx'),
    sttRecognize:samples=>{padded=samples;return {text:'resume'}}})
  assert.equal(messages[0].type,'private-ready')
  await self.onmessage({data:{type:'prepare',mode:'lite'}})
  assert.equal(messages.at(-1).type,'error')
  await assert.rejects(self.fetch('/model.onnx'))
  await self.fetch('./ort-wasm-simd-threaded.wasm')
  assert.deepEqual(requests,[['https://example.test/otoji/ort-wasm-simd-threaded.wasm','error']])
  const samples=new Float32Array([.25])
  await self.onmessage({data:{type:'decode',final:true,id:1,samples}})
  assert.equal(messages.at(-1).text,'resume')
  assert.ok(padded.every(v=>!v))
  assert.equal(samples[0],0)
})
