import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Use the dashboard's actual closure, including its worker and fallback policy.
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
const sleepGate=runInNewContext(source.slice(source.indexOf('  function localVAD('),
  source.indexOf('  function popupLinks('))+';sleepGate',{setTimeout,clearTimeout})
globalThis.window={}
await import('../public/wake-replay.js')
const run=window.otojiWakeReplay
const frames=(n,sample)=>new Array(n).fill(sample)
const audio=(...values)=>Int16Array.from(values.flatMap(v=>frames(320,v)))
const play=(pcm,overrides={},signal)=>run({pcm,signal,asset:file=>'./'+file,settings:{
  enabled:true,mode:'auto',vad:'energy',pre:40,post:40,threshold:.5,
  light:3,deep:0,voice:true,endpointMs:100,sleepGate,...overrides
}})

test('only selected pre/post and endpoint padding survive, even with a short last frame',async()=>{
  const pcm=audio(...frames(10,8),2000,2100,2200,...frames(50,41))
  const before=pcm.slice()
  const result=await play(pcm)
  // The live gate retains pre-roll + attack while waiting for confirmation.
  assert.deepEqual(result.pcm,audio(8,8,8,2000,2100,2200,41,41,0,0,0))
  assert.match(result.detail,/100 ms/)
  assert.equal(result.endpointMs,100)
  assert.ok(result.elapsedMs>=0)
  assert.deepEqual(before,pcm)
  const short=pcm.subarray(0,12*320+97)
  assert.deepEqual((await play(short)).pcm,short.slice(7*320))
})

test('an isolated transient, background or expired privacy timer cannot pass the gate',async()=>{
  for(const vad of ['energy','adaptive']){
    const rejected=await play(audio(...frames(20,1),2000,2,3),{vad})
    assert.equal(rejected.pcm.length,0)
    assert.equal(rejected.endpointMs,0)
    assert.match(rejected.detail,/未检测到语音/)
  }
  const delayed=audio(...frames(170,0),1000,2000,3000)
  for(const config of [{mode:'privacy'},{voice:false},{off:3},{deep:3,light:10,voice:false}]){
    assert.equal((await play(delayed,config)).pcm.length,0)
  }
  assert.ok((await play(delayed)).pcm.length>0)
  assert.equal((await play(audio(500,500),{threshold:.95})).pcm.length,0)
  assert.ok((await play(audio(500,500),{threshold:.15})).pcm.length>0)
})

test('separate wake clips cannot leak history, and disabled rules copy input without a worker',async()=>{
  const pcm=audio(2000,2000,...frames(50,5),2500,2500)
  const {pcm:out}=await play(pcm,{mode:'wake'})
  assert.deepEqual(out,audio(2000,2000,5,5,0,0,0,5,5,5,2500,2500))
  assert.equal((await play(audio(1,2,3),{mode:'wake'})).pcm.length,0)
  for(const config of [{enabled:false},{mode:'always'}]){
    const result=await play(pcm,{...config,vad:'silero'})
    assert.deepEqual(result.pcm,pcm)
    assert.notEqual(result.pcm.buffer,pcm.buffer)
    assert.equal((await play(audio(0,0),config)).pcm.length,0)
  }
})

function fakeWorker(t,reply){
  const workers=[]
  class Worker {
    constructor(url,options){
      assert.equal(options.type,'module')
      this.url=url
      workers.push(this)
      queueMicrotask(()=>this.emit({type:'ready'}))
    }
    emit(data){this.onmessage?.({data})}
    postMessage(data){queueMicrotask(()=>reply(this,data))}
    terminate(){this.stopped=true}
  }
  globalThis.Worker=Worker
  t.after(()=>{delete globalThis.Worker;delete globalThis.caches})
  return workers
}

test('the selected VAD receives normalized sequential frames, honors thresholds and requires three hits',async t=>{
  const workers=fakeWorker(t,(worker,{type,stamp,samples})=>{
    assert.equal(type,'frame')
    assert.equal(samples.length,320)
    assert.equal(samples[0],.5)
    worker.emit({type:'vad',stamp,prob:.6})
  })
  const pcm=audio(16384,16384,16384)
  assert.equal((await play(pcm,{vad:'silero',threshold:.7})).pcm.length,0)
  assert.deepEqual((await play(pcm,{vad:'webrtc',threshold:.7})).pcm,pcm)
  assert.equal((await play(pcm.subarray(0,640),{vad:'webrtc'})).pcm.length,0)
  assert.deepEqual(workers.map(w=>w.url),['./worker.js?mode=vad','./worker.js?mode=vad-webrtc','./worker.js?mode=vad-webrtc'])
  assert.ok(workers.every(w=>w.stopped))
})

test('only auto falls back to adaptive energy on malformed VAD replies',async t=>{
  const workers=fakeWorker(t,(worker,{stamp})=>worker.emit({type:'vad',stamp:stamp+20,prob:1}))
  const pcm=audio(3000,3000,3000)
  await assert.rejects(play(pcm,{vad:'silero'}),/不可用/)
  const result=await play(pcm,{vad:'auto'})
  assert.deepEqual(result.pcm,pcm)
  assert.match(result.detail,/自适应/)
  assert.ok(workers.every(w=>w.stopped))
})

test('cancellation stops a stalled private detector and never starts another',async t=>{
  const ctl=new AbortController()
  const workers=fakeWorker(t,()=>ctl.abort())
  const pcm=audio(2000,2000,2000)
  await assert.rejects(play(pcm,{vad:'webrtc'},ctl.signal),{name:'AbortError'})
  await assert.rejects(play(pcm,{vad:'webrtc'},ctl.signal),{name:'AbortError'})
  assert.equal(workers.length,1)
  assert.ok(workers[0].stopped)
})

test('optional Smart Turn extends only an unfinished phrase using an isolated cached worker',async t=>{
  const pcm=audio(...frames(20,2000),...frames(50,33))
  let probability=.2
  const workers=fakeWorker(t,(worker,{id,pcm})=>{
    assert.equal(pcm.length,128000)
    worker.emit({id,prob:probability})
  })
  const cold=await play(pcm,{smartTurn:true})
  assert.equal(workers.length,0)
  assert.match(cold.detail,/沿用静音/)
  globalThis.caches={match:async()=>({ok:true})}
  const held=await play(pcm,{smartTurn:true})
  assert.equal(held.pcm.length,cold.pcm.length+600*16)
  assert.equal(held.endpointMs,700)
  const noHangover=await play(pcm,{smartTurn:true,post:0})
  assert.equal(noHangover.pcm.length,held.pcm.length)
  assert.equal(noHangover.pcm[20*320],0)
  probability=.9
  const finished=await play(pcm,{smartTurn:true})
  assert.deepEqual(finished.pcm,cold.pcm)
  assert.ok(workers.every(w=>w.url==='./worker.js?mode=smart-turn' && w.stopped))
})

test('a failed turn or a stale answer falls back to the selected silence endpoint',async t=>{
  let broken=false
  const workers=fakeWorker(t,(worker,{id})=>worker.emit(broken?{type:'error'}:{id:id+1,prob:.1}))
  globalThis.caches={match:async()=>({ok:true})}
  const pcm=audio(...frames(22,2000),...frames(60,7))
  const expected=await play(pcm,{endpointMs:500})
  for(const invalid of [false,true]){
    broken=invalid
    const result=await play(pcm,{smartTurn:true,endpointMs:500})
    assert.deepEqual(result.pcm,expected.pcm)
    assert.match(result.detail,/沿用静音/)
  }
  assert.ok(workers.every(w=>w.stopped))
})
