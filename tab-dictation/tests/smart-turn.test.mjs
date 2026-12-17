import test from 'node:test'
import assert from 'node:assert/strict'
import {turnGate} from '../public/smart-turn.js'

function setup(){
  const posts=[],messages=[]
  const worker={postMessage:p=>posts.push(p),terminate(){this.stopped=true}}
  const gate=turnGate(worker,t=>messages.push(t))
  const emit=data=>worker.onmessage({data})
  const target={silent:3200,length:160000,chunks:[new Float32Array(80000).fill(1),new Float32Array(80000).fill(2)]}
  return {gate,worker,posts,emit,messages,target}
}
test('wait only on usable audio and cap unfinished turns',()=>{
  const {target,gate,emit,posts}=setup()
  const hold=()=>gate.hold(target,3200)
  assert.equal(hold(),false)
  emit({type:'ready'})
  assert.equal(hold(),true)
  assert.equal(posts[0].pcm.length,128000)
  assert.equal(posts[0].pcm[47999],1)
  assert.equal(posts[0].pcm[48000],2)
  target.silent=360*16
  assert.equal(hold(),false)
  emit({id:1,prob:.2})
  assert.equal(hold(),true)
  target.silent=800*16
  assert.equal(hold(),false)
  assert.equal(posts.length,1)
  gate.close()
})
test('stale turns cannot decide another field or resumed sentence',()=>{
  const {target,gate,emit,posts,worker}=setup()
  emit({type:'ready'})
  gate.hold(target,3200)
  assert.equal(gate.hold({...target},3200),false)
  gate.reset(target)
  emit({id:1,prob:.02})
  assert.equal(gate.hold(target,3200),true)
  emit({id:1,prob:.01})
  emit({id:2,prob:.95})
  assert.equal(gate.hold(target,3200),false)
  target.silent=0
  gate.hold(target,3200)
  target.silent=3200
  assert.equal(gate.hold(target,3200),true)
  assert.equal(posts.length,3)
  worker.onerror()
  assert.equal(worker.stopped,true)
  assert.equal(gate.hold(target,3200),false)
})
