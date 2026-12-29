import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const code = await readFile(new URL('../public/replay-benchmark.js', import.meta.url), 'utf8')
const sample = new Int16Array([-32768, 0, 16384])
const setup = overrides => runtime(overrides).run
function runtime(overrides = {}) {
  const window = {}
  const env = {
    window, navigator:{}, document:{ baseURI:'https://jr.example/otoji/' },
    location:{ origin:'https://jr.example' }, performance:{ now:() => 0 },
    URL, FormData, Blob, TextEncoder, Int16Array, AbortController, AbortSignal, setTimeout, clearTimeout,
    ...overrides,
  }
  vm.runInNewContext(code, env)
  return window.OtojiBenchmark
}

test('browser decoder runs sequentially, has no contextual inputs, releases workers', async () => {
  const events = []
  class Worker {
    constructor(source) {
      assert.equal(source.href, 'https://jr.example/otoji/worker.js')
      events.push('worker')
    }
    postMessage(msg) {
      if (msg.type === 'prepare') {
        events.push(msg.mode)
        queueMicrotask(() => this.onmessage({data:{ type:'ready' }}))
      } else {
        assert.deepEqual([...msg.samples], [-1,0,.5])
        assert.deepEqual(Object.keys(msg).sort(), ['final', 'id', 'samples', 'type'])
        this.onmessage({data:{type:'result', text:' test ', id:msg.id}})
      }
    }
    terminate() { events.push('release') }
  }
  let now=0
  const run = setup({ Worker,performance:{now:()=>now+=120} })
  const options = { cacheBrowserModel:async (signal, progress, mode) => events.push('cache ' + mode),
    onDecode:()=>events.push('decode') }
  const [first, second] = await Promise.all([
    run({mode:'browser-lite'}, sample, null, options),
    run({mode:'lite'}, sample, null, {...options, inBrowser:true}),
  ])
  assert.equal(first.text, 'test')
  assert.equal(first.latencyMs,120)
  assert.ok(first.elapsedMs>first.latencyMs)
  assert.equal(second.text, 'test')
  assert.deepEqual(events, Array(2).fill(['cache lite','worker','lite','decode','release']).flat())
})

test('only disposable browser GPU tests request or accept buffer peak data',async()=>{
  const modes=[]
  class Worker {
    postMessage(msg){
      if(msg.type==='prepare'){
        modes.push([msg.mode,!!msg.measureGpu])
        return this.onmessage({data:{type:'ready'}})
      }
      this.onmessage({data:{type:'result',text:'ok',id:msg.id,gpuBufferPeakBytes:1024}})
    }
    terminate(){}
  }
  const run=setup({Worker,Float16Array:class{},navigator:{gpu:{requestAdapter:async()=>({features:new Set(['shader-f16'])})}}})
  const options={cacheBrowserModel:async()=>{}}
  for(const mode of ['browser-qwen','browser-whisper-tiny-gpu']){
    const result=await run({mode},sample,null,options)
    assert.equal(result.gpuBufferPeakBytes,1024)
  }
  assert.equal((await run({mode:'browser-lite'},sample,null,options)).gpuBufferPeakBytes,undefined)
  assert.equal((await run({mode:'browser-qwen'},sample,null,{...options,offer:()=>false})).gpuBufferPeakBytes,undefined)
  assert.deepEqual(modes,[['qwen',true],['whisper-tiny-gpu',true],['lite',false],['qwen',false]])
})

test('skip unsupported models and invalid samples before download or transmission', async () => {
  let requests = 0
  const run = setup({fetch:() => requests++})
  await assert.rejects(run({mode:'browser-qwen'}, sample), /WebGPU/)
  await assert.rejects(setup({ navigator:{deviceMemory:2} })({mode:'browser-qwen'}, sample), /内存/)
  await assert.rejects(run({mode:'byok'}, new Int16Array(240001)), /15/)
  await assert.rejects(run({mode:'auto'}, sample), /15/)
  await assert.rejects(run({mode:'byok'}, sample), /授权/)
  assert.equal(requests, 0)
})

test('cancellation releases a stalled worker', async () => {
  const ctrl = new AbortController()
  let closed = false
  class Worker {
    postMessage() { ctrl.abort() }
    terminate() { closed = true }
  }
  await assert.rejects(setup({ Worker })({mode:'browser-lite'}, sample, ctrl.signal,
    {cacheBrowserModel:async () => {}}), {name:'AbortError'})
  assert.equal(closed, true)
})

test('only consented audio goes to the exact HTTPS endpoint and redirects are forbidden', async () => {
  const api = {endpoint:'https://api.example/v1/audio/transcriptions', token:'dummy', model:'model'}
  const calls = []
  const run = setup({ fetch:async (...args) => {
    calls.push(args)
    return { ok:true, json:async () => ({text:'result'}) }
  } })
  for (const endpoint of ['http://api.example/audio/transcriptions', api.endpoint+'?extra=1',
    'https://key@api.example/audio/transcriptions']) {
    await assert.rejects(run({mode:'byok'}, sample, null, {api:{...api,endpoint}}))
  }
  assert.equal((await run({mode:'byok'}, sample, null, {api})).text, 'result')
  assert.equal(calls.length, 1)
  const [[url, opts]] = calls
  assert.equal(url, api.endpoint)
  assert.equal(opts.redirect, 'error')
  assert.equal(opts.credentials, 'omit')
  assert.equal(opts.referrerPolicy, 'no-referrer')
  assert.equal(opts.headers.Authorization, 'Bearer dummy')
  assert.deepEqual([...opts.body.keys()], ['model','file'])
  const wave = await opts.body.get('file').arrayBuffer()
  assert.equal(new DataView(wave).getUint32(24,true), 16000)
  assert.deepEqual(new Int16Array(wave,44), sample)
})

test('same-origin JR benchmark sends isolated PCM, ignores drafts and reports server RSS', async () => {
  let address, closed = false
  const sent = []
  class WebSocket {
    bufferedAmount = 0
    constructor(url) {
      address = url.href
      queueMicrotask(() => this.emit({type:'ready',resources:{ model:'lite', memoryBytes:124 }}))
    }
    emit(msg) { this.onmessage({data:JSON.stringify(msg)}) }
    send(frame) {
      sent.push(frame)
      if (sent.length === 40) queueMicrotask(() => {
        this.emit({type:'log',reason:'no-target',text:'draft',done:false})
        this.emit({type:'log',reason:'written',text:'wrong',done:true})
        this.emit({type:'log',reason:'no-target',text:'final',done:true})
      })
    }
    close() { closed = true }
  }
  const result = await setup({WebSocket})({mode:'lite'}, sample, null, {inBrowser:false})
  assert.equal(address, 'wss://jr.example/otoji/live?model=lite')
  assert.equal(closed, true)
  assert.equal(result.text, 'final')
  assert.equal(result.memoryBytes, 124)
  assert.equal(result.memoryKind, '服务进程')
  assert.ok(sent.every(frame => frame.byteLength === 648))
  assert.deepEqual(new Int16Array(sent[0],8,3), sample)
  assert.ok(sent.slice(1).every(frame => new Int16Array(frame,8).every(n => n === 0)))
  await assert.rejects(setup({ document:{baseURI:'https://bad.example/'} })({mode:'lite'}, sample), /同源/)
})

function fakeBrowser(overrides = {}) {
  const events = []
  class Worker {
    constructor() { events.push('worker') }
    postMessage(msg) {
      events.push(msg.type)
      if (msg.type === 'prepare') return this.onmessage({data:{type:'ready'}})
      this.onmessage({data:{type:'result', id:msg.id-1, text:'stale'}})
      this.onmessage({data:{type:'result', id:msg.id, text:' chunk '+msg.id+' '}})
    }
    terminate() { events.push('terminate') }
  }
  return { ...runtime({ Worker, ...overrides }), events,
    path:{mode:'browser-lite'}, options:{cacheBrowserModel:async()=>events.push('cache')} }
}

test('second pass reuses one prepared worker, changes modes, expires after 30 s and can reset',async()=>{
  const timers=new Map()
  const {createReviewer,events,path,options}=fakeBrowser({
    setTimeout(fn,ms){timers.set(fn,ms);return fn},
    clearTimeout(fn){timers.delete(fn)}
  })
  const reviewer=createReviewer()
  options.onDecode=()=>events.push('started')
  const decode=(mode=path.mode)=>reviewer.run({mode},sample,null,options)
  const results=await Promise.all([decode(),decode()])
  assert.deepEqual(results.map(r=>r.text),['chunk 1','chunk 2'])
  assert.deepEqual(events,['cache','worker','prepare','started','decode','started','decode'])
  assert.deepEqual([...timers.values()],[30000])
  await decode('browser-whisper-base')
  assert.deepEqual(events.slice(-6),['terminate','cache','worker','prepare','started','decode'])
  assert.deepEqual([...timers.values()],[30000])
  for(const retire of timers.keys())retire()
  assert.equal(events.at(-1),'terminate')
  assert.equal(timers.size,0)
  await decode()
  reviewer.close()
  reviewer.close()
  await decode()
  reviewer.close()
  assert.equal(events.filter(e=>e==='terminate').length,4)
  assert.equal(timers.size,0)
})

test('second pass abort and close release active and queued work, errors never reuse a failed worker',async()=>{
  const events=[]
  class Worker {
    postMessage(message){
      events.push(message.type)
      if(message.type==='prepare')this.onmessage({data:{type:'ready'}})
      else if(events.filter(e=>e==='decode').length===2)this.onerror()
    }
    terminate(){events.push('terminate')}
  }
  const {createReviewer,path,options}=fakeBrowser({Worker})
  const reviewer=createReviewer()
  const ctrl=new AbortController()
  const first=reviewer.run(path,sample,ctrl.signal,options)
  await new Promise(setImmediate)
  ctrl.abort()
  await assert.rejects(first,{name:'AbortError'})
  await assert.rejects(reviewer.run(path,sample,null,options),/中断/)
  const active=reviewer.run(path,sample,null,options)
  const queued=reviewer.run(path,sample,null,options)
  await new Promise(setImmediate)
  reviewer.close()
  await Promise.all([active,queued].map(result=>assert.rejects(result,{name:'AbortError'})))
  assert.deepEqual(events,Array(3).fill(['prepare','decode','terminate']).flat())
})

test('second pass uses only requested routes, sends BYOK individually, and keeps no warm model across API runs',async()=>{
  const urls=[]
  const {createReviewer,path,options,events}=fakeBrowser({fetch:async url=>{
    urls.push(url)
    return {ok:true,json:async()=>({text:'ok'})}
  }})
  const reviewer=createReviewer()
  await assert.rejects(reviewer.run({},sample),/15/)
  await assert.rejects(reviewer.run(path,new Int16Array(240001)),/15/)
  assert.deepEqual(events,[])
  const api={endpoint:'https://api.example/v1/audio/transcriptions',model:'test',token:'dummy'}
  await reviewer.run(path,sample,null,options)
  for(let i=0;i<2;i++)await reviewer.run({mode:'byok'},sample,null,{api,onDecode:()=>events.push('api')})
  assert.deepEqual(events,['cache','worker','prepare','decode','terminate','api','api'])
  assert.deepEqual(urls,[api.endpoint,api.endpoint])
  reviewer.close()
})

test('reviewer reset during stalled preparation frees the next request',async()=>{
  const {createReviewer,path,options,events}=fakeBrowser()
  const reviewer=createReviewer()
  const pending=reviewer.run(path,sample,null,{cacheBrowserModel:()=>new Promise(()=>{})})
  await new Promise(setImmediate)
  reviewer.close()
  await assert.rejects(pending,{name:'AbortError'})
  await reviewer.run(path,sample,null,options)
  reviewer.close()
  assert.deepEqual(events,['cache','worker','prepare','decode','terminate'])
})

test('second pass JR sends a full 15 seconds and starts a new socket per sample',async()=>{
  const audio=new Int16Array(15*16000)
  audio[audio.length-1]=1234
  const events=[]
  class WebSocket {
    bufferedAmount=0
    n=0
    constructor(url){
      events.push(url.search)
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:'ready',resources:{model:'qwen'}})}))
    }
    send(packet){
      if(++this.n===750)events.push(new DataView(packet).getInt16(646,true))
      if(this.n===790)queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:'log',reason:'no-target',done:true,text:'ok'})}))
    }
    close(){events.push('close')}
  }
  const reviewer=runtime({WebSocket,setTimeout:(fn,ms)=>ms===120000?setTimeout(fn,ms):setImmediate(fn),
    clearTimeout:id=>{clearTimeout(id);clearImmediate(id)}}).createReviewer()
  for(let i=0;i<2;i++){
    const result=await reviewer.run({mode:'qwen'},audio,null,{onDecode:()=>events.push('decode')})
    assert.equal(result.text,'ok')
  }
  reviewer.close()
  assert.deepEqual(events,Array(2).fill(['?model=qwen','decode',1234,'close']).flat())
})

test('successful benchmarks can transfer ownership after detaching all worker handlers', async () => {
  const {run, path, options, events} = fakeBrowser()
  let offer
  const result = await run(path,sample,null,{ ...options, offer:worker=>{
    offer = [worker.onmessage,worker.onerror,worker.onmessageerror,worker.onclose]
    worker.onmessage = ()=>{}
  }})
  assert.equal(result.text,'chunk 1')
  assert.deepEqual(offer,[null,null,null,null])
  assert.deepEqual(events,['cache','worker','prepare','decode'])
  for (const decline of [()=>false,()=>{throw Error('busy')}]) {
    await run(path,sample,null,{...options,offer:decline})
    assert.equal(events.at(-1),'terminate')
  }
})

test('review streams through one decoder in order with callback backpressure', async () => {
  const {review, path, options, events} = fakeBrowser()
  async function* recording() {
    yield sample
    events.push('next')
    yield new Int16Array(14*16000)
  }
  await review(path,recording(),null,{...options,offer:()=>events.push('offered')},async text=>{
    await new Promise(setImmediate)
    events.push(text)
  })
  assert.deepEqual(events,['cache','worker','prepare','decode','chunk 1','next','decode','chunk 2','terminate'])
  events.length=0
  await review(path,[],null,options,()=>{})
  for (const invalid of [new Int16Array(0),new Int16Array(14*16000+1),new Uint8Array(4)])
    await assert.rejects(review(path,[invalid],null,options,()=>{}),/14/)
  assert.deepEqual(events,[])
})

test('review aborts during stalled reads, releases the worker and preserves device ordering', async () => {
  const {run, review, path, options, events} = fakeBrowser()
  const first = new AbortController(), second = new AbortController()
  const stalled = review(path,[sample],first.signal,options,()=>new Promise(()=>{}))
  await new Promise(setImmediate)
  const queued = review(path,[sample],second.signal,options,()=>{})
  second.abort()
  await assert.rejects(queued,{name:'AbortError'})
  const last = run(path,sample,null,options)
  await new Promise(setImmediate)
  assert.deepEqual(events,['cache','worker','prepare','decode'])
  first.abort()
  await assert.rejects(stalled,{name:'AbortError'})
  await last
  assert.deepEqual(events,Array(2).fill(['cache','worker','prepare','decode','terminate']).flat())
})

test('review times out each decode, never offers a failed worker, and closes the input iterator', async () => {
  const events=[]
  class Worker {
    postMessage() { /* stalled preparation */ }
    terminate() { events.push('terminate') }
  }
  const {review,run,path,options}=fakeBrowser({ Worker,setTimeout:(cb,ms)=>{
    assert.equal(ms,120000)
    return setTimeout(cb,5)
  } })
  async function* recording() {
    try {yield sample} finally {events.push('close')}
  }
  options.offer=()=>events.push('offered')
  await assert.rejects(review(path,recording(),null,options,()=>events.push('output')),/超时/)
  await assert.rejects(run(path,sample,null,options),/超时/)
  assert.deepEqual(events,['close','terminate','terminate'])
})

test('review pins BYOK destination and stops on a consumer error before reading more audio', async () => {
  const api={endpoint:'https://api.example/v1/audio/transcriptions',model:'a',token:'dummy'}
  const urls=[]
  const {review}=runtime({fetch:async(url,opts)=>{
    urls.push(url)
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'error')
    return {ok:true,json:async()=>({text:'ok'})}
  }})
  await assert.rejects(review({mode:'byok'},[sample,sample,sample],null,{api},text=>{
    assert.equal(text,'ok')
    api.endpoint='https://changed.example/v1/audio/transcriptions'
    if(urls.length===2)throw Error('stopped')
  }),/stopped/)
  assert.deepEqual(urls,Array(2).fill('https://api.example/v1/audio/transcriptions'))
})

test('review uses a fresh, same-origin JR session per chunk and aborts the pending socket', async () => {
  const ctrl=new AbortController()
  const results=[],closed=[],destinations=[]
  class WebSocket {
    bufferedAmount=0
    constructor(url) {
      destinations.push(url.href)
      this.id=destinations.length
      queueMicrotask(()=> {
        if (this.id===2) return ctrl.abort()
        this.onmessage({data:JSON.stringify({type:'ready',resources:{model:'lite'}})})
        this.onmessage({data:JSON.stringify({type:'log',reason:'no-target',text:'first',done:true})})
      })
    }
    send() {}
    close() {closed.push(this.id)}
  }
  const {review}=runtime({WebSocket})
  await assert.rejects(review({mode:'lite'},[sample,sample,sample],ctrl.signal,{},s=>results.push(s)),{name:'AbortError'})
  assert.deepEqual(results,['first'])
  assert.deepEqual(closed,[1,2])
  assert.deepEqual(destinations,Array(2).fill('wss://jr.example/otoji/live?model=lite'))
})

test('Q4 benchmarks and automated review use the local Metal decoder for both sizes',async()=>{
  const invoked=[]
  const engine={nativeDecoder(mode){
    invoked.push(mode)
    return {postMessage({type,id}){
      queueMicrotask(()=>this.onmessage({data:type==='prepare'?{type:'ready'}:{type:'result',id,text:mode}}))
    },terminate(){}}
  }}
  const bench=runtime()
  const reviewer=bench.createReviewer()
  try{
    for(const mode of ['native-qwen-q4','native-qwen-17-q4']){
      const path={mode:'browser-'+mode,device:'native'}
      assert.equal((await bench.run(path,sample,null,{engine})).text,mode)
      assert.equal((await reviewer.run(path,sample,null,{engine})).text,mode)
    }
    assert.deepEqual(invoked,['native-qwen-q4','native-qwen-q4','native-qwen-17-q4','native-qwen-17-q4'])
  }finally{reviewer.close()}
})
