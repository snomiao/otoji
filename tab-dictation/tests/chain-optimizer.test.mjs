import test from 'node:test'
import assert from 'node:assert/strict'
import {monitor,compare,rank,detectors} from '../public/chain-optimizer.js'

test('healthy or unknown confidence never triggers exploration; sustained failures trigger once',()=>{
  for(const [lane,ok,bad] of [['rate',1.2,.5],['delay',700,2600],['confidence',.92,.4]]){
    const m=monitor()
    for(const v of [ok,ok,ok,undefined,null,bad,bad,ok,bad,bad])assert.equal(m.sample(lane,v,1),false)
    assert.equal(m.sample(lane,bad,3),true)
    for(let t=4;t<300000;t+=1000)assert.equal(m.sample(lane,bad,t),false)
    for(let t=300010;t<999999;t+=140000)assert.equal(m.sample(lane,bad,t),false)
  }
})
const fixture=()=>({
  clips:[{kind:'wake',reference:'你好',pcm:new Int16Array(16000).fill(1)},
    {kind:'speech',reference:'下雨',pcm:new Int16Array(16000).fill(2)}],
  paths:[{mode:'fast'},{mode:'accurate'}],polishes:[{id:'p'},{id:'q'}],
  settings:{words:'你好',mode:'wake',enabled:true,vad:'auto',endpointMs:200},
  replay:async(pcm,s)=>({pcm:s.vad==='webrtc'?new Int16Array():pcm.slice(),elapsedMs:50}),
  recognize:async(p,pcm)=>({text:pcm[0]===1?(p.mode==='fast'?'你好呀':'你好。'):'下羽',elapsedMs:p.mode==='fast'?25:120}),
  route:text=>text,quality:(text,c)=>Number(text===c.reference),
  polish:async(id,text)=>id==='p'?'下雨':text,
  check(){},progress(){},signal:new AbortController().signal
})
test('wake, transcript and polish outcomes determine the winner; do not polish a wake phrase',async()=>{
  const opts=fixture()
  const inputs=[]
  const rows=await compare({...opts,polish:(id,text)=>{inputs.push(text);return opts.polish(id,text)}})
  assert.deepEqual([...new Set(inputs)],['下羽'])
  assert.equal(rows.length,12)
  const winner=rank(rows)
  assert.equal(winner.mode,'accurate')
  assert.equal(winner.model,'p')
  assert.equal(winner.quality,1)
  assert.ok(winner.cost>=370)
  assert.ok(winner.rate>1)
  assert.ok(rows.filter(r=>r.vad==='webrtc').every(r=>r.quality===0))
  assert.equal(opts.clips[0].pcm[0],1)
})
test('explicit VAD pins selection, missing wake sample and incorrect words cannot win',async()=>{
  const opts=fixture()
  opts.settings.vad='energy'
  assert.deepEqual(detectors(opts.settings),['energy'])
  opts.settings.words='再见'
  assert.equal(rank(await compare(opts)),undefined)
  opts.clips.shift()
  await assert.rejects(compare(opts),/wake/)
})
test('failed and aborted polish paths do not silently become raw scores',async()=>{
  const opts=fixture()
  opts.settings.vad='adaptive'
  opts.polish=()=>{throw Error()}
  assert.deepEqual(await compare(opts),[])
  await assert.rejects(compare({...opts,signal:AbortSignal.abort()}))
})
test('a marginal speed win does not switch a healthy incumbent automatically',()=>{
  const a={quality:.99,cost:700,rate:2,mode:'a'},b={...a,mode:'b',cost:670}
  assert.equal(rank([a,b],'a',true),a)
  assert.equal(rank([a,b],'a',false),b)
})
