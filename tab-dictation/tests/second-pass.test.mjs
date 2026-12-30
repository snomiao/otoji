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
  return {stage,nodes,calls,msg,planner:window.OtojiSecondPass.planner,reason:window.OtojiSecondPass.reason}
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

test('shared models prioritize latency then quality within recent speech throughput',()=>{
  let time=0
  const plan=setup().planner(()=>time)
  const rows=[['lite',3,110,.6],['qwen',.5,1200,.98],['base',2,320,.8],['byok',5,10,1]]
    .map(([mode,rate,delay,quality])=>({mode,rate,delay,quality,safe:true,enabled:true}))
  assert.equal(plan.first(rows).mode,'lite')
  time=60000
  const choose=(seconds,backlog=0)=>plan.candidates(rows,'lite',plan.load(seconds),backlog)[0]?.mode
  assert.equal(choose(12),'qwen')
  assert.equal(choose(35),'base')
  assert.equal(choose(0,2),undefined)
  time+=61000
  plan.measured('qwen',0,0)
  assert.equal(choose(5),'base')
  time+=31000
  assert.equal(choose(0),'qwen')
  rows[1].enabled=false
  rows[2].safe=false
  assert.equal(choose(0),undefined)
})

test('a bundled final keeps both bounded segments and an automatic skip delivers the first pass',async()=>{
  const {stage,nodes,msg}=setup(async()=>({skip:'busy'}))
  nodes['second-model'].value='auto'
  nodes['second-rule'].value='always'
  for(let stamp=1000;stamp<2000;stamp+=20)stage.capture(new ArrayBuffer(648),stamp)
  msg.sentences.push('第二句')
  msg.segments.push({start:1500,end:2000})
  msg.finalized=2
  stage.observe(msg)
  assert.equal(await stage.refine(msg,0),'普通文字')
  assert.equal(await stage.refine(msg,1),'第二句')
})

test('Metal review waits for quality and speed evidence on 1.7B',()=>{
  const plan=setup().planner()
  const rows=['native-qwen-q4','native-qwen','native-qwen-17-q4'].map(name=>({
    mode:'browser-'+name,enabled:true,safe:true
  }))
  const choose=()=>plan.candidates(rows,rows[0].mode,.4,0)[0]?.mode
  assert.equal(choose(),rows[1].mode)
  rows[2].quality=.99
  assert.equal(choose(),rows[1].mode)
  rows[2].rate=1
  assert.equal(choose(),rows[2].mode)
  rows[1].quality=.95
  rows[2].quality=.92
  assert.equal(choose(),rows[1].mode)
  rows[1].rate=.25
  assert.equal(choose(),rows[2].mode)
  rows[2].enabled=false
  assert.equal(choose(),undefined)
})
