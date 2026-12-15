import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
function setup(run){
  const nodes={}
  const document={getElementById:key=>nodes[key]??=Object.assign(new EventTarget(),{dataset:{},value:'',selectedOptions:[{textContent:'test'}]})}
  const window={}
  vm.runInNewContext(readFileSync(new URL('../public/second-pass.js',import.meta.url),'utf8'),
    {window,document,AbortController,AbortSignal,Int16Array})
  const calls=[]
  const stage=window.OtojiSecondPass.mount(new AbortController().signal,{
    announce(){},config(){},run:run|| (async(mode,pcm)=>{calls.push(pcm);return {text:'正确结果'}})
  })
  nodes['second-model'].value='browser-qwen'
  nodes['second-rule'].value='auto'
  nodes['second-threshold'].value='0.35'
  nodes['second-enable'].checked=true
  nodes['second-enable'].dispatchEvent(new Event('change'))
  const msg={target:'field',start:1000,finalized:1,reason:'written',sentences:['普通文字'],segments:[{start:1000,end:1500,confidence:.2}]}
  return {stage,nodes,calls,msg,reason:window.OtojiSecondPass.reason}
}
test('second-pass signals decoding only after setup and drops late activity on cancellation',async()=>{
  let begin,finish
  const {stage,nodes,msg}=setup((mode,pcm,signal,api,onDecode)=>{
    begin=onDecode
    return new Promise(done=>{finish=done})
  })
  const phase=()=>nodes['second-model'].dataset.phase
  for(let stamp=900;stamp<=1600;stamp+=20)stage.capture(new ArrayBuffer(648),stamp)
  stage.observe(msg)
  const pending=stage.refine(msg,0)
  assert.equal(phase(),'loading')
  begin()
  assert.equal(phase(),'running')
  stage.reset()
  begin()
  finish({text:'late'})
  assert.equal(await pending,undefined)
  assert.equal(phase(),'idle')
})
test('confidence is optional and local evidence can trigger a second pass',()=>{
  const {reason}=setup()
  assert.equal(reason('普通文字','',.9,.35),'')
  assert.match(reason('普通文字','',0,.35),/分差/)
  assert.match(reason('今天今天','',undefined,.35),/重复/)
  assert.match(reason('普通文字','完全不同',undefined,.35),/修订/)
})
test('only matching audio is decoded once and wiped, never crossing a gap or a sensitive target',async()=>{
  const {stage,msg,calls}=setup()
  for(let stamp=900;stamp<=1600;stamp+=20)stage.capture(new Int16Array(324).fill(900).buffer,stamp)
  stage.observe(msg)
  assert.equal(await stage.refine(msg,0),'正确结果')
  assert.equal(await stage.refine(msg,0),'正确结果')
  assert.equal(calls.length,1)
  assert.equal(calls[0].length,8000)
  assert.ok(calls[0].every(n=>n===0))
  stage.observe({...msg,reason:'sensitive'})
  assert.equal(stage.refine(msg,0),undefined)
  stage.reset()
  stage.capture(new ArrayBuffer(648),1000)
  stage.capture(new ArrayBuffer(648),1480)
  stage.observe(msg)
  assert.equal(stage.refine(msg,0),undefined)
})
