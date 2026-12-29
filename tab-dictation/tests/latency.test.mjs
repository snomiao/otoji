import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source = readFileSync(new URL('../public/latency.js',import.meta.url),'utf8')
class Node {
  constructor(tag) { this.tag=tag; this.children=[]; this.style={} }
  appendChild(item) { this.children.push(item) }
  replaceChildren() { this.children.length=0 }
  setAttribute(name,value) { this[name]=value }
  removeAttribute(name) { delete this[name] }
  get text() { return [this.textContent,...this.children.map(c=>c.text)].join(' ') }
  find(tag) { return this.tag===tag ? this : this.children.map(c=>c.find(tag)).find(Boolean) }
}
function setup() {
  const root = new Node('div'), document = new EventTarget(), window = {}
  document.createElement = tag=>new Node(tag)
  let now = 10000, active = 0
  const paths = [{id:'a',mode:'lite',label:'A',polish:false},{id:'b',label:'B',polish:true}]
  const controller = new AbortController(), choices = []
  runInNewContext(source,{window,document,Date:{now:()=>now}})
  const api = window.TabDictationLatency.mount({root,signal:controller.signal,
    paths:()=>paths, current:()=>paths[active], choose:id=>{choices.push(id);return true}})
  function write(target='x') {
    document.dispatchEvent(new CustomEvent('tab-dictation:delivered',
      {detail:JSON.stringify({target,origin:'private.invalid',text:'private text'})}))
  }
  function log(extra={}) {
    api.log({target:'x',speechStart:8500,speechEnd:9500,recognizedAt:9800,
      reason:'waiting',finalized:1,text:'private text',...extra})
  }
  const row = i=>root.find('tbody').children[i]
  return {root,api,write,log,choices,row,controller,at:t=>{now=t},active:i=>{active=i;api.refresh()}}
}

test('real output can precede the log, acknowledgements and revisions do not double count',()=>{
  const {root,api,write,log,row,at}=setup()
  write()
  at(10100)
  log()
  log({reason:'written',delivered:'private text'})
  write()
  assert.equal(api.best(['a']),'a')
  assert.equal(api.best(['a','b']),undefined)
  assert.match(row(0).text,/A 1 500 ms 1500 ms/)
  assert.doesNotMatch(root.text,/private/)
  at(12000)
  log({finalized:2,speechEnd:11000,recognizedAt:11500})
  assert.match(row(0).text,/A 1 /)
  write()
  assert.match(row(0).text,/A 2 750 ms 2500 ms/)
})

test('median ranks only after every path has writes and polish completed, in either order',()=>{
  const {api,write,log,row,at,active}=setup()
  for (const [i,d] of [400,500,6000].entries()) {
    at(9500+d)
    log({target:'a'+i,reason:'written',delivered:'private text'})
  }
  assert.match(row(0).text,/A 3 500 ms/)
  api.stop()
  active(1)
  at(20000)
  write()
  log({speechStart:18000,speechEnd:19700,recognizedAt:19900})
  assert.equal(api.best(['a','b']),undefined)
  at(20100)
  api.polished('x')
  api.polished('x')
  assert.equal(api.best(['a','b']),'b')
  at(21000)
  api.polished('y')
  log({target:'y',speechStart:20000,speechEnd:20500,recognizedAt:20900})
  at(21600)
  write('y')
  assert.match(row(1).text,/B 2 750 ms/)
  assert.equal(api.best(['a','b']),'a')
})

test('invalid clocks, unmatched writes, partials, stale sessions and failed writes never rank',()=>{
  const {api,log,write,row,controller,at}=setup()
  log({recognizedAt:null})
  log({speechEnd:10001})
  log({finalized:0})
  log({sentences:['a','b']})
  log({reason:'cancelled'})
  log({reason:'written',delivered:'private'})
  write('other')
  assert.equal(api.best(['a']),undefined)
  api.stop()
  write()
  api.stop()
  log()
  at(135000)
  write()
  assert.match(row(0).text,/A 0 /)
  controller.abort()
  log({speechStart:134000,speechEnd:134500,recognizedAt:134800})
  write()
  assert.equal(api.best(['a']),undefined)
})

test('actions only select when stopped and never start or change an active mic',()=>{
  const {row,root,active,choices,write,log}=setup()
  const toggle = root.find('button')
  assert.equal(toggle.textContent,'测试延迟')
  toggle.onclick()
  assert.ok(row(1).find('button').disabled)
  row(0).find('button').onclick()
  assert.deepEqual(choices,[])
  active(-1)
  row(1).find('button').onclick()
  assert.deepEqual(choices,['b'])
  assert.match(root.text,/手动开启/)
  active(1)
  log({speechStart:9000,speechEnd:10000,recognizedAt:10000})
  write()
  assert.doesNotMatch(root.text,/本次说完/)
})

// Fake only the browser APIs used by the isolated benchmark. No device or network.
function bench(overrides={}) {
  const root=new Node('div'), document=new EventTarget(), window={}
  document.baseURI='https://local.invalid/otoji/'
  document.createElement=tag=>new Node(tag)
  const devices={mic:'first',noise:.002,workload:'normal'}
  const paths=[
    {id:'local',mode:'browser-lite',browser:true,label:'本地',enabled:true},
    {id:'server',mode:'lite',remote:true,label:'jr',enabled:true},
    {id:'unsafe',label:'低内存',enabled:true,safe:false},
    {id:'off',label:'未选择',enabled:false}]
  let clock=10000, streamCount=0, stopped=0, active=false, running=0, port
  const controller=new AbortController(), calls=[]
  const options={workload:devices,paths,results:[
    {text:'明天上午九点林小雨在上海测试 OTOJI 语音识别',elapsedMs:900,memoryKind:'RSS',memoryBytes:10485760},
    {text:'其他',elapsedMs:50,memoryKind:'RSS',memoryBytes:20971520}
  ]}
  class AudioContext {
    audioWorklet={addModule:url=>assert.equal(url.pathname,'/otoji/meter.js')}
    async resume(){}
    async close(){this.state='closed'}
    createMediaStreamSource(){return {connect(){}}}
  }
  class AudioWorkletNode {
    constructor(){port=this.port={}}
    connect(){}
    disconnect(){}
  }
  const navigator={mediaDevices:{getUserMedia:async()=>{
    streamCount++
    const track={getSettings:()=>({deviceId:devices.mic}),stop(){stopped++}}
    return {getAudioTracks:()=>[track],getTracks:()=>[track]}
  }}}
  runInNewContext(source,{window,document,Date:{now:()=>clock},performance:{now:()=>clock},
    navigator,AudioContext,AudioWorkletNode,AbortController,URL,setTimeout,clearTimeout,Int16Array,...overrides})
  const api=window.TabDictationLatency.mount({root,signal:controller.signal,paths:()=>paths,current:()=>null,
    canBenchmark:()=>!active,environment:()=>devices,benchmark:async(path,pcm,signal)=>{
      assert.equal(stopped,streamCount)
      assert.equal(running++,0)
      assert.equal(signal.aborted,false)
      assert.equal(pcm.length,320*30)
      assert.equal(pcm[0],900)
      calls.push({path,pcm})
      await Promise.resolve()
      running--
      return options.results[paths.indexOf(path)]
    }})
  window.otojiDemoAudio=async()=>Array.from({length:options.results[0].clipCount||1},()=>({label:'demo',reference:options.results[0].text,pcm:new Int16Array(9600).fill(900)}))
  const panel=root.children[1]
  const controls=panel.children.find(n=>n.tag==='div')
  const [start,finish,cancel]=controls.children
  const consent=root.find('input')
  return {...options,api,root,controller,calls,start,finish,cancel,
    consent(){consent.checked=true;consent.onchange()},
    block:b=>{active=b}, streams:()=>streamCount, stopped:()=>stopped,
    age:()=>{clock+=3600001},
    async record() {
      const done=start.onclick()
      await new Promise(setImmediate)
      assert.ok(api.busy())
      const frame=new ArrayBuffer(648)
      new Int16Array(frame,8).fill(900)
      for(let i=0;i<30;i++) port.onmessage({data:{frame}})
      finish.onclick()
      await done
    }}
}

test('sortable headers use raw numeric metrics, keep missing last and leave recommendations alone',async()=>{
  const h=bench()
  h.results[0].elapsedMs=1000
  h.results[0].memoryBytes=9*1048576
  h.results[0].gpuBufferPeakBytes=32*1048576
  h.results[1].elapsedMs=90
  h.results[1].latencyMs=1200
  const headers=h.root.find('thead').children[0].children
  const order=()=>h.root.find('tbody').children.map(row=>row.children[0].textContent)
  const speed=headers[5].children[0]
  assert.equal(speed.type,'button')
  assert.equal(headers[5].scope,'col')
  h.consent()
  speed.onclick()
  assert.equal(headers[5]['aria-sort'],'ascending')
  assert.match(speed['aria-label'],/当前升序/)
  await h.record()
  assert.deepEqual(order(),['jr','本地','低内存'])
  speed.onclick()
  assert.equal(headers[5]['aria-sort'],'descending')
  assert.deepEqual(order(),['本地','jr','低内存'])
  headers[5].children[1].onclick()
  assert.deepEqual(order(),['jr','本地','低内存'])
  headers[5].children[2].onclick()
  assert.deepEqual(order(),['本地','jr','低内存'])
  headers[6].children[0].onclick()
  assert.equal(headers[5]['aria-sort'],undefined)
  assert.deepEqual(order(),['本地','jr','低内存'])
  headers[6].children[1].onclick()
  assert.deepEqual(order(),['本地','jr','低内存'])
  headers[4].children[0].onclick()
  assert.deepEqual(order(),['本地','jr','低内存'])
  headers[4].children[0].onclick()
  h.api.refresh()
  assert.deepEqual(order(),['jr','本地','低内存'])
  assert.equal(h.api.best(['local','server'],true),'local')
  assert.deepEqual(h.calls.map(c=>c.path.id),['local','server'])
  assert.deepEqual(h.paths.map(p=>p.id),['local','server','unsafe','off'])
})

test('sorting output delay leaves selection untouched and binds the action to its original path',()=>{
  const {root,row,choices,active}=setup()
  const button=root.find('thead').children[0].children[0].find('button')
  button.onclick()
  button.onclick()
  assert.match(row(0).text,/^ B /)
  assert.ok(row(0).find('button').disabled)
  assert.deepEqual(choices,[])
  active(-1)
  row(0).find('button').onclick()
  assert.deepEqual(choices,['b'])
})

test('passive path profiles work without smart probing and preserve absent measurements',()=>{
  const h=setup()
  const empty={rate:undefined,quality:undefined,delay:undefined,failed:false}
  assert.deepEqual({...h.api.profile({id:'a',mode:'lite'})},empty)
  h.api.usage('lite',1200,300)
  h.log()
  h.write()
  assert.deepEqual({...h.api.profile('lite')},{...empty,rate:4,delay:500})
  assert.deepEqual({...h.api.profile('b')},empty)
  assert.deepEqual(h.choices,[])
  h.controller.abort()
  assert.deepEqual({...h.api.profile('a')},empty)
})

test('profile considers current environment, estimates delay from tests, and tracks failure recovery',async()=>{
  const h=bench()
  const local=()=>h.api.profile(h.paths[0])
  h.results[0].latencyMs=380
  h.consent()
  await h.record()
  assert.deepEqual({...local()},{rate:600/900,delay:380,quality:1,failed:false})
  assert.equal(h.api.profile('server').quality,0)
  assert.equal(h.api.speed('browser-lite').mic,undefined)
  assert.equal(h.api.speed('browser-lite').points[0].mic,undefined)
  for(const [k,v] of Object.entries({mic:'second',noise:.03,workload:'busy'})){
    const old=h.workload[k]
    h.workload[k]=v
    assert.deepEqual({...local()},{rate:undefined,delay:undefined,quality:undefined,failed:false})
    h.workload[k]=old
  }
  const success=h.results[0]
  h.results[0]=null
  await h.record()
  assert.equal(local().failed,true)
  h.results[0]=success
  await h.record()
  assert.equal(local().failed,false)
  h.age()
  assert.deepEqual({...local()},{rate:undefined,delay:undefined,quality:undefined,failed:false})
})

test('benchmark requires fresh consent, serializes isolated PCM, excludes unchecked and unsafe paths',async()=>{
  const h=bench()
  h.block(true)
  await h.start.onclick()
  assert.equal(h.streams(),0)
  h.block(false)
  h.paths[0].enabled=false
  h.consent()
  h.paths[1].label='other host'
  await h.start.onclick()
  assert.equal(h.streams(),0)
  h.paths[0].enabled=true
  h.consent()
  await h.record()
  assert.deepEqual(h.calls.map(c=>c.path.id),['local','server'])
  assert.notEqual(h.calls[0].pcm,h.calls[1].pcm)
  assert.ok(h.calls.every(c=>c.pcm.every(n=>n===0)))
  assert.match(h.root.text,/100% 900 ms .*0.67×.*延迟 900 ms.*RSS 10 MiB/)
  assert.doesNotMatch(h.root.text,/未选择/)
  assert.equal(h.api.best(h.paths.map(p=>p.id)),undefined)
  assert.equal(h.api.best(h.paths.map(p=>p.id),true),'local')
  await h.record()
  assert.deepEqual(h.calls.map(c=>c.path.id),['local','server','local'])
  assert.equal(h.streams(),2)
  assert.equal(h.api.busy(),false)
})

test('quality ties rank real speed then comparable memory; device, noise, workload and elapsed time invalidate trials',async()=>{
  const h=bench()
  h.results[1].text=h.results[0].text
  h.consent()
  await h.record()
  const best=()=>h.api.best(['local','server'],true)
  assert.equal(best(),'server')
  h.paths[1].enabled=false
  assert.equal(best(),'local')
  h.paths[1].enabled=true
  for(const [k,v] of Object.entries({mic:'second',noise:.03,workload:'busy'})){
    const old=h.workload[k]
    h.workload[k]=v
    assert.equal(best(),undefined)
    h.workload[k]=old
  }
  h.age()
  assert.equal(best(),undefined)
  h.results[1].elapsedMs=h.results[0].elapsedMs
  h.consent()
  await h.record()
  assert.equal(best(),'local')
})

test('cancelling a recording releases the mic and never calls a recognizer',async()=>{
  const h=bench()
  h.consent()
  const done=h.start.onclick()
  await new Promise(setImmediate)
  h.cancel.onclick()
  await done
  assert.ok(h.stopped()>0)
  assert.equal(h.calls.length,0)
  assert.equal(h.api.busy(),false)
})

test('equivalent time, reference numbers and amounts match without losing real errors',async()=>{
  const h=bench()
  h.results[0].text='明天上午9点林小雨在上海测试 OTOJI 语音识别'
  h.results[1].text=h.results[0].text.replace('9点','8点')
  h.consent()
  await h.record()
  assert.match(h.root.text,/100% 900 ms/)
  assert.match(h.root.text,/原始/)
  assert.equal(h.api.best(['local','server'],true),'local')
})

test('speed is route-specific and keeps 30 real-time ratios until expiration',()=>{
  const {api,at,controller}=setup()
  for(let i=1;i<=32;i++)api.usage('lite',i*100,1000)
  api.usage('lite',80,0)
  assert.equal(api.speed('lite').points.length,30)
  assert.equal(api.speed('lite').rate,3.2)
  assert.equal(api.speed('lite').stale,false)
  assert.equal(api.speed('qwen'),null)
  at(3700000)
  assert.equal(api.speed('lite').stale,true)
  at(31*86400000)
  assert.equal(api.speed('lite'),null)
  controller.abort()
})

test('demo consent is optional for local paths and tied to the destination',async()=>{
  const h=bench()
  const panel=h.root.children[1]
  const button=panel.find('section').children.find(n=>n.textContent==='测试样音')
  const checkbox=panel.children.filter(n=>n.tag==='label').at(-1).find('input')
  assert.ok(button && checkbox)
  await button.onclick({isTrusted:true})
  assert.deepEqual(h.calls.map(c=>c.path.id),['local'])
  checkbox.checked=true
  checkbox.onchange({isTrusted:true})
  h.paths[1].label='changed'
  await button.onclick({isTrusted:true})
  assert.deepEqual(h.calls.map(c=>c.path.id),['local','local'])
  checkbox.checked=true
  checkbox.onchange({isTrusted:true})
  await button.onclick({isTrusted:true})
  assert.deepEqual(h.calls.map(c=>c.path.id),['local','local','local','server'])
})

test('GPU buffer estimates stay separate from RAM and survive numeric-only local cache restore',async()=>{
  const storage=new Map()
  const overrides={TextEncoder,crypto:{subtle:{digest:async(_,bytes)=>bytes}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}}
  const h=bench(overrides)
  h.paths[0].mode='browser-qwen'
  h.results[0].gpuBufferPeakBytes=42*1048576
  h.results[1].gpuBufferPeakBytes=99*1048576
  h.consent()
  await h.record()
  await new Promise(setImmediate)
  assert.match(h.root.text,/RSS 10 MiB.*显存峰值约 42 MiB/)
  assert.match(h.root.text,/RSS 20 MiB.*显存未知/)
  const raw=storage.get('otoji.asrResults.v1')
  assert.ok(raw.includes('gpuBufferPeakBytes'))
  assert.ok(!raw.includes(h.results[0].text))
  const restored=bench(overrides)
  await new Promise(setImmediate)
  assert.match(restored.root.text,/显存峰值约 42 MiB/)
})

test('multi-clip tests separate latency from total time and qualify for routing',async()=>{
  const h=bench()
  h.results[0].clipCount=2
  h.paths[1].enabled=false
  h.results[0].latencyMs=130
  const button=h.root.children[1].find('section').children.find(n=>n.textContent==='测试样音')
  await button.onclick({isTrusted:true})
  assert.match(h.root.text,/0.67× · 延迟 130 ms.*2 段/)
  assert.equal(h.api.best(['local']),'local')
})

test('score Chinese scripts equally, keep exact script scores and real substitutions',()=>{
  const window={}
  runInNewContext(source,{window})
  const {benchmarkQuality,accuracy}=window.TabDictationLatency
  const clip={label:'真人 · 普通话 · 观点',reference:'我觉得这毫无道理；显然不公平。'}
  const text='我覺得這毫無道理，顯然不公平。'
  assert.equal(Math.round(accuracy(text,clip.reference)*100),69)
  assert.equal(benchmarkQuality(text,clip),1)
  assert.ok(benchmarkQuality(text.replace('道','到'),clip)<1)
  assert.ok(benchmarkQuality(text,{...clip,label:'真人 · 日语'})<1)
  assert.equal(benchmarkQuality('聽寫測試',{label:'中文',reference:'听写测试'}),1)
})

test('streaming timing is per model, numeric only, with explicit missing values',()=>{
  const {root,api,row,at}=setup()
  assert.equal(api.streamProfile('lite'),null)
  api.streaming('lite',{firstDraftMs:300,draftGapMs:null,finalMs:200,audioMs:2000,elapsedMs:500,drafts:1,text:'private text'})
  api.streaming('lite',{firstDraftMs:500,draftGapMs:400,finalMs:400,audioMs:2000,elapsedMs:1000,drafts:3})
  api.streaming('lite',{firstDraftMs:-1,finalMs:NaN})
  api.streaming('unknown',{finalMs:100})
  assert.deepEqual({...api.streamProfile('lite')},{count:2,firstDraftMs:400,draftGapMs:400,finalMs:300,rate:3})
  assert.equal(api.streamProfile('b'),null)
  api.refresh()
  assert.match(row(0).text,/首稿 400 ms · 稿间 400 ms · 尾延 300 ms · 3\.00×/)
  assert.doesNotMatch(root.text,/private/)
  api.streaming('lite',{firstDraftMs:null,finalMs:100})
  at(10000+3600001)
  assert.equal(api.streamProfile('lite'),null)
})
