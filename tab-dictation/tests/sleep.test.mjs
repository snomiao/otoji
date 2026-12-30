import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
const code=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
const gate=runInNewContext(code.slice(code.indexOf('  function sleepGate('),code.indexOf('  function mount(carry'))+';sleepGate',{Date:{now:()=>1}})
function setup(extra={},hooks={}){
  const opt={mode:'auto',enabled:true,light:3,deep:6,pre:60,post:200,voice:true,click:true,focus:true,threshold:.5,words:'小音小音,Otoji Otoji',...extra}
  const sent=[], phases=[], stops=[]
  const controller=gate({read:()=>opt,show:p=>phases.push(p),notify(){},send:t=>sent.push(t),pressure:()=>false,stop:e=>stops.push(e),release:async()=>true,reload:async()=>true,...hooks})
  const tick=(t,v=0)=>controller.tick(t,t,v)
  tick(0)
  return {controller,opt,sent,phases,stops,tick}
}
for(const vad of ['auto','adaptive'])test(vad+' learns a persistent noise floor, sleeps and wakes on speech',()=>{
  const {tick,phases}=setup({vad,deep:0})
  for(let t=20;t<=20000;t+=20)tick(t,t%1000===0?.045:.015+.001*Math.sin(t))
  assert.equal(phases.at(-1),'light')
  tick(20020,.08);tick(20040,.07)
  assert.equal(phases.at(-1),'on')
})
const flush=()=>new Promise(r=>setImmediate(r))
test('light sleep drops silence and replays bounded pre-roll once after two voiced frames',()=>{
  const {sent,phases,tick}=setup()
  tick(3199)
  for(let i=3200;i<3400;i+=20)tick(i)
  tick(3400,.1)
  assert.deepEqual(sent,[0,3199])
  tick(3420,.1)
  assert.deepEqual(phases,['on','light','on'])
  assert.deepEqual(sent,[0,3199,3340,3360,3380,3400,3420])
})
test('deep release retries after pending inference, wake loads once, privacy stops capture',async()=>{
  let attempts=0,loads=0
  const {tick,controller,phases}=setup({},{release:()=>++attempts>1,reload:()=>{loads++;return true}})
  tick(6100);await flush()
  tick(8100);await flush()
  controller.wake('focus');controller.wake('click');await flush()
  assert.deepEqual(phases,['on','light','deep','loading','on'])
  assert.equal(loads,1)
  const p=setup({mode:'privacy'})
  p.tick(3210)
  assert.equal(p.stops.length,1)
})
test('wake waits for a standalone final phrase and never accepts a protected log',()=>{
  const {controller,phases}=setup({mode:'wake'})
  for(const [word,finalized,reason] of [['小音小音',0],['小音小音，打开',1],['小音小音',1,'sensitive']]){
    assert.ok(controller.match({speechStart:5,finalized,sentences:[word],reason}))
    assert.equal(phases.at(-1),'word')
  }
  assert.ok(controller.match({speechStart:5,finalized:1,sentences:['OTOJI, Otoji!']}))
  assert.equal(phases.at(-1),'on')
  assert.equal(controller.match({}),false)
})
test('manual release preserves disabled sleep policy and auto reloads on next speech',async()=>{
  const {controller,opt,tick,phases}=setup({enabled:false})
  assert.equal(await controller.unload(),false)
  tick(4000)
  assert.equal(await controller.unload(),true)
  tick(4010,.1);tick(4030,.1)
  await flush()
  assert.equal(opt.enabled,false)
  assert.equal(phases.at(-1),'on')
})
