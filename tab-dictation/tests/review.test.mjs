import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
const src=fs.readFileSync(new URL('../public/review.js',import.meta.url),'utf8')
function fixture(){
  const lifetime=new AbortController(),events=[],saved=[],navigator={deviceMemory:8}
  let tick,notify
  const window={OtojiBenchmark:{async review(item,chunks,signal,options,write){
    events.push(item.mode)
    for await(const chunk of chunks)write('重听。')
  }}}
  vm.runInNewContext(src,{window,performance,navigator,AbortSignal,AbortController,DOMException,
    setTimeout:fn=>{tick=fn},clearTimeout(){},setInterval(){},clearInterval(){}})
  const api=window.OtojiReviewEngine.create({paths:()=>['byok','lite','qwen'].map(mode=>({
    mode,id:mode,enabled:true,safe:true,browser:mode!=='byok',remote:mode==='byok'
  })),prepare:()=>({}),interrupt(){},lifetime:lifetime.signal})
  const now=Date.now()-200000
  const archive={autoReview:()=>true,onReview(fn){notify=fn;return ()=>{}},
    list:()=>[{start:now,end:now+1000,id:'clip'}],reviewed:()=>saved,
    async *chunks(){yield new Int16Array([1])},
    review(r){if(r.complete)saved[0]=r;return true}}
  api.auto({archive,idle:()=>true,cache:()=>({lite:{downloaded:true},qwen:{downloaded:true}}),
    patch:()=>{events.push('patch');return false}})
  return {api,events,saved,navigator,tick:()=>tick(),archive,cancel:()=>notify({enabled:false})}
}
test('automatic review defers on memory pressure, saves full text before patch and deduplicates',async()=>{
  const f=fixture()
  f.navigator.deviceMemory=4
  await f.tick()
  assert.deepEqual(f.events,[])
  f.navigator.deviceMemory=8
  await f.tick()
  await f.tick()
  assert.deepEqual(f.events,['qwen','patch'])
  assert.equal(f.saved[0].text,'重听。')
  assert.match(f.saved[0].summary,/重听/)
})
test('removing source while reading suppresses writes',async()=>{
  const f=fixture()
  f.archive.chunks=async function*(){f.cancel();yield new Int16Array(1)}
  await f.tick()
  assert.equal(f.saved.length,0)
  assert.ok(!f.events.includes('patch'))
})
test('enabled remote route needs separate archive permission',async()=>{
  const f=fixture()
  await assert.rejects(f.api.run({id:'byok',signal:new AbortController().signal}),/确认/)
  assert.deepEqual(f.events,[])
})

test('storage failure leaves editable notes untouched',async()=>{
  const f=fixture()
  f.archive.review=()=>false
  await f.tick()
  assert.deepEqual(f.events,['qwen'])
})
