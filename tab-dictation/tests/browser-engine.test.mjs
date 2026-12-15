// No microphone, model downloads or browser required. Exercise the public
// document/worker protocol with deterministic timing and transferable buffers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'

const source = file => readFileSync(new URL('../browser/' + file, import.meta.url), 'utf8')
const engine = source('engine.js')
const a = 'a'.repeat(32), b = 'b'.repeat(32)
const words = terms => Buffer.from(JSON.stringify(terms)).toString('base64')

function harness(mode = 'auto', hints = {}) {
  const document = new EventTarget()
  document.baseURI = 'https://example.test/dictation/'
  const controller = new AbortController()
  const events = [], tasks = [], progress = [], errors = [], modes = []
  let worker, socket, now = 1000, counter = 0
  class Worker {
    constructor(url, options) {
      assert.equal(url.href, document.baseURI + 'worker.js')
      assert.equal(options.type, 'module')
      worker = this
      this.terminated = false
    }
    postMessage(message, transfer = []) {
      assert.equal(this.terminated, false)
      if (message.type === 'prepare') return modes.push(message.mode)
      assert.equal(message.type, 'decode')
      assert.equal(transfer[0], message.samples.buffer)
      tasks.push(structuredClone(message, {transfer}))
    }
    terminate() { this.terminated = true }
    emit(data) { this.onmessage?.({ data }) }
  }
  const context = { ...hints, document, Worker, URL, queueMicrotask, CustomEvent, DOMException,
    Date:{ now:() => now }, crypto:webcrypto, TextDecoder, atob }
  runInNewContext(engine, context)
  const pending = mode === 'api' ? context.TabDictationBrowser.prepareApi(hints.api,controller.signal) :
    context.TabDictationBrowser.prepare(message => progress.push(message), controller.signal, mode, hints.prepareOptions)
  return {
    engine:context.TabDictationBrowser,
    get worker() { return worker }, tasks, pending, controller, events, progress, errors, modes,
    get socket() { return socket },
    get logs() { return events.filter(event => event.type === 'log') },
    polish(enabled) { socket.send(JSON.stringify({ type:'polish', enabled })) },
    set now(value) { now = value },
    async start(options) {
      worker?.emit({ type:'progress', message:'本地识别' })
      worker?.emit({ type:'ready' })
      const ready = await pending
      socket = ready.connect(options)
      socket.onmessage = e => events.push(JSON.parse(e.data))
      socket.onerror = e => errors.push(e.message)
      await Promise.resolve()
      return ready
    },
    audio(start, count, signal = () => .25, replay = false) {
      for (let i = 0; i < count; i++) {
        const stamp = start + i * 20
        const frame = new DataView(new ArrayBuffer(648))
        frame.setFloat64(0, stamp, true)
        for (let j = 0; j < 320; j++) frame.setInt16(8 + j * 2, signal(stamp + j / 16) * 32768, true)
        if (!replay) now = stamp + 20
        socket.send(frame.buffer,replay)
      }
    },
    query(key, start, at, release = false, version = 0, raw, extra = {}) {
      const ticket = (++counter).toString(16).padStart(32, '0')
      const headers = {
        'X-TD-Target':key, 'X-TD-Start':String(start), 'X-TD-At':String(at),
        'X-TD-Version':String(version), 'X-TD-Words':raw, ...extra
      }
      const path = release ? '/release' : '/tick'
      let reply
      document.addEventListener('tab-dictation.reply.' + ticket, e => { reply = JSON.parse(e.detail) }, { once:true })
      document.dispatchEvent(new CustomEvent('tab-dictation:request', {
        detail:JSON.stringify({ ticket, headers, path })
      }))
      return reply
    },
    vocabulary(manual, context) { socket.send(JSON.stringify({ type:'vocabulary', manual, context })) },
    finish(index, text) { worker.emit({ type:'result', id:tasks[index].id, text }) }
  }
}


const apiSettings = {
  endpoint:'https://transcriber.example.test/custom/v1/audio/transcriptions',
  token:'mock-session-secret', model:'whisper-1'
}
const settled = () => new Promise(resolve=>setImmediate(resolve))

function apiFixture(config = apiSettings, reply = () => ({ok:true,json:async()=>({text:' decoded '})}), mode = 'api') {
  const calls = [], timers = new Map()
  const h = harness(mode,{
    api:config, FormData, Blob, AbortController, AbortSignal,
    fetch:async (url,init) => { calls.push({url,init}); return reply() },
    setTimeout(fn,delay) { timers.set(fn,delay); return fn },
    clearTimeout(fn) { timers.delete(fn) }
  })
  async function flush(now = 3000) {
    h.now = now
    for (const [fn,ms] of [...timers]) {
      if (ms === 8000) continue
      timers.delete(fn)
      fn()
    }
    await settled()
  }
  return {h,calls,timers,flush}
}

test('API mode validates HTTPS without network discovery or reflecting invalid credentials', async()=>{
  for (const endpoint of [
    'http://example.test/audio/transcriptions','https://user:pass@example.test/audio/transcriptions',
    'https://example.test/audio/transcriptions?token=mock-session-secret',
    'https://example.test/audio/transcriptions#','https://example.test/audio/transcriptions?',
    'https://example.test/bad','/audio/transcriptions','https://example.test\\@evil.test/audio/transcriptions'
  ]) {
    const {h,calls} = apiFixture({...apiSettings,endpoint})
    await assert.rejects(h.pending, error => !error.message.includes('mock-session-secret'))
    assert.equal(calls.length,0)
  }
  for (const settings of [{model:''},{token:''},{token:'secret\nother'}]) {
    const {h,calls} = apiFixture({...apiSettings,...settings})
    await assert.rejects(h.pending)
    assert.equal(calls.length,0)
  }
})

test('API uploads final assigned PCM as mono WAV without terms, cookies, ambient referrer or interim requests', async()=>{
  const {h,calls,flush} = apiFixture()
  const ready = await h.start()
  assert.equal(ready.model,'api')
  assert.equal(h.worker,undefined)
  h.vocabulary(['NeverUpload'],true)
  h.query(a,1000,1000,false,0,words(['Context']),identity)
  h.audio(1000,24,t=>t<1240 ? .25 : -.25)
  h.query(a,1000,1480)
  assert.equal(calls.length,0)
  h.audio(1480,10,()=>0)
  h.query(a,1000,1680)
  await flush(2929)
  assert.equal(calls.length,0)
  await flush(2930)
  assert.equal(calls.length,1)
  const {url,init}=calls[0]
  assert.equal(url,apiSettings.endpoint)
  assert.equal(init.method,'POST')
  assert.equal(init.credentials,'omit')
  assert.equal(init.redirect,'error')
  assert.equal(init.referrerPolicy,'no-referrer')
  assert.equal(init.cache,'no-store')
  assert.equal(init.mode,'cors')
  assert.deepEqual(Object.keys(init.headers),['Authorization'])
  assert.equal(init.headers.Authorization,'Bearer '+apiSettings.token)
  assert.deepEqual([...init.body.keys()],['model','file'])
  assert.equal(init.body.get('model'),apiSettings.model)
  const file=init.body.get('file')
  assert.equal(file.name,'audio.wav')
  assert.equal(file.type,'audio/wav')
  const wav=Buffer.from(await file.arrayBuffer())
  assert.equal(wav.length,44+34*320*2)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  assert.equal(wav.readUInt32LE(4),wav.length-8)
  assert.equal(wav.toString('ascii',8,16),'WAVEfmt ')
  assert.equal(wav.readUInt16LE(20),1)
  assert.equal(wav.readUInt16LE(22),1)
  assert.equal(wav.readUInt32LE(24),16000)
  assert.equal(wav.readUInt16LE(34),16)
  assert.equal(wav.toString('ascii',36,40),'data')
  assert.equal(wav.readUInt32LE(40),wav.length-44)
  assert.equal(wav.readInt16LE(44),8192)
  assert.equal(wav.readInt16LE(44+12*640),-8192)
  assert.equal(wav.readInt16LE(44+24*640),0)
  assert.equal(h.logs.at(-1).text,'decoded')
  assert.equal(h.logs.at(-1).finalized,1)
  assert.ok(!JSON.stringify(h.events).includes(apiSettings.token))
  ready.close()
})

test('API skips unassigned, unconfirmed, private and incomplete destinations and honors delayed masks', async()=>{
  for (const scenario of ['orphan','missing','partial','paused','sensitive','late','late-after-switch','overlap','edited','cancelled']) {
    const {h,calls,flush} = apiFixture()
    await h.start()
    h.audio(1000,20)
    if (scenario!=='orphan') {
      const extra = scenario==='missing' ? {} : scenario==='partial' ? {'X-TD-Field':'input'} :
        ['paused','sensitive'].includes(scenario) ? {'X-TD-Mode':scenario} :
        ['edited','cancelled'].includes(scenario) ? {...identity,'X-TD-Reason':scenario} : identity
      h.query(a,1000,1400,true,0,undefined,extra)
    }
    if (scenario==='late-after-switch') h.query('c'.repeat(32),1400,1400,false,0,undefined,identity)
    if (scenario==='overlap') h.query(b,940,1120,true,0,undefined,{'X-TD-Mode':'sensitive'})
    if (scenario.startsWith('late')) h.query(b,1120,1280,true,0,undefined,{'X-TD-Mode':'sensitive'})
    h.audio(1400,100,()=>0)
    await flush(3600)
    assert.equal(calls.length,0,scenario)
    assert.equal(h.logs.length,0,scenario)
  }
})

test('speaker approval for this exact API job must precede upload', async()=>{
  for (const choice of ['reject','approve','timeout','failure','abort']) {
    const {h,calls,timers,flush}=apiFixture()
    const speaker=new EventTarget()
    let verification
    speaker.postMessage=message=>{ verification=message }
    await h.start({speaker})
    h.audio(1000,20)
    h.query(a,1000,1400,true,0,undefined,identity)
    assert.equal(verification.type,'verify')
    const verify=(id,ok)=>speaker.dispatchEvent(new MessageEvent('message',{data:{type:'verified',id,ok}}))
    verify(verification.id+1,true)
    await flush()
    assert.equal(calls.length,0)
    if (choice==='abort') h.controller.abort()
    if (choice==='reject') verify(verification.id,false)
    if (choice==='failure') speaker.dispatchEvent(new Event('error'))
    if (choice==='timeout') for (const [fn,ms] of timers) if (ms===8000) fn()
    verify(verification.id,true)
    await settled()
    assert.equal(calls.length,choice==='approve'?1:0,choice)
    assert.equal(h.logs.length,choice==='approve'?1:0,choice)
  }
})

test('API errors never retry or reflect provider data and cancellation drops in-flight results', async()=>{
  for (const reply of [
    ()=>{throw new Error(apiSettings.token)},
    ()=>({ok:false,status:401}), ()=>({ok:true,redirected:true}),
    ()=>({ok:true,json:async()=>({error:apiSettings.token})})
  ]) {
    const {h,calls,flush}=apiFixture(apiSettings,reply)
    await h.start()
    h.audio(1000,10)
    h.query(a,1000,1200,true,0,undefined,identity)
    await flush()
    assert.equal(calls.length,1)
    assert.equal(h.errors.length,1)
    assert.ok(!h.errors[0].includes(apiSettings.token))
    assert.equal(h.socket.readyState,3)
    assert.equal(h.logs.length,0)
  }
  const response=Promise.withResolvers()
  const {h,calls,flush}=apiFixture(apiSettings,()=>response.promise)
  await h.start()
  h.audio(1000,10)
  h.query(a,1000,1200,true,0,undefined,identity)
  await flush()
  h.controller.abort()
  assert.equal(calls[0].init.signal.aborted,true)
  response.resolve({ok:true,json:async()=>({text:'late'})})
  await settled()
  assert.deepEqual(h.logs,[])
  assert.deepEqual(h.errors,[])
})


for (const mode of ['lite','api']) {
  test('remote speaker with '+mode+' ASR shares one privacy horizon and requires a matching approval',async()=>{
    const {h,calls,flush,timers} = apiFixture(undefined,undefined,mode)
    const speaker = new EventTarget(), sent = []
    speaker.remote = true
    speaker.postMessage = (msg,transfer) => sent.push(structuredClone(msg,{transfer}))
    const verify = id=>speaker.dispatchEvent(new MessageEvent('message',{data:{type:'verified',id,ok:true}}))
    await h.start({speaker})
    h.audio(1000,20)
    h.query(a,1000,1400,true,0,undefined,identity)
    verify(undefined) // unsolicited reply while the privacy timer is pending
    await flush(2649)
    assert.equal(sent.length,0)
    await flush(2650)
    assert.equal(sent.length,1)
    assert.equal(sent[0].samples.length,20*320)
    assert.equal(h.tasks.length,0)
    assert.equal(calls.length,0)
    verify(sent[0].id)
    await settled()
    assert.equal(timers.size,0)
    assert.equal(calls.length,mode==='api'?1:0)
    assert.equal(h.tasks.length,mode==='lite'?1:0)
    if (mode==='lite') h.finish(0,'decoded')
    assert.equal(h.logs.at(-1).text,'decoded')
  })

  test('remote speaker with '+mode+' ASR never receives gaps, unassigned or protected PCM',async()=>{
    for (const scenario of ['gap','missing','sensitive','paused','late','overlap','cancel','abort']) {
      const {h,calls,flush} = apiFixture(undefined,undefined,mode)
      const speaker = new EventTarget(), sent = []
      speaker.remote = true
      speaker.postMessage = msg=>sent.push(msg)
      await h.start({speaker})
      h.audio(1000,20)
      if (scenario!=='gap') {
        const extra = scenario==='missing' ? {} :
          ['sensitive','paused'].includes(scenario) ? {'X-TD-Mode':scenario} :
          scenario==='cancel' ? {...identity,'X-TD-Reason':'cancelled'} : identity
        h.query(a,1000,1400,true,0,undefined,extra)
      }
      if (scenario==='late') h.query(b,1200,1400,true,0,undefined,{'X-TD-Mode':'sensitive'})
      if (scenario==='overlap') h.query(b,960,1080,true,0,undefined,{'X-TD-Mode':'paused'})
      if (scenario==='abort') h.controller.abort()
      h.audio(1400,100,()=>0)
      await flush(3600)
      assert.equal(sent.length,0,scenario)
      assert.equal(calls.length,0,scenario)
      assert.equal(h.tasks.length,0,scenario)
    }
  })
}

async function gated() {
  const checks = [], timers = new Map()
  const speaker = new EventTarget()
  speaker.postMessage = (message,transfer) => checks.push(structuredClone(message,{transfer}))
  speaker.terminate = () => assert.fail('the app owns the speaker worker')
  const h = harness('lite',{
    setTimeout(fn,ms) { timers.set(fn,ms); return fn },
    clearTimeout(fn) { timers.delete(fn) }
  })
  await h.start({speaker})
  assert.equal(h.events[0].speaker,true)
  const reply = data => speaker.dispatchEvent(new MessageEvent('message',{data}))
  const verify = (index,ok) => reply({type:'verified',id:checks[index].id,ok})
  const decisions = () => h.events.filter(e=>e.type === 'speaker').map(e=>e.ok)
  return {h,checks,verify,speaker,timers,decisions,reply}
}

test('speaker verification gates full final audio with neither previews nor early delivery', async () => {
  const {h,checks,verify,timers,decisions,reply} = await gated()
  h.query(a,1000,1000)
  h.audio(1000,24)
  h.query(a,1000,1480)
  assert.equal(h.tasks.length,0)
  assert.equal(checks.length,0)
  h.audio(1480,10,()=>0)
  h.query(a,1000,1680)
  assert.equal(checks[0].type,'verify')
  assert.equal(typeof checks[0].id,'number')
  assert.equal(h.tasks[0].final,true)
  assert.deepEqual(checks[0].samples,h.tasks[0].samples)
  assert.equal(checks[0].samples.length,34*320)
  assert.notEqual(checks[0].samples.buffer,h.tasks[0].samples.buffer)
  h.finish(0,'first')
  reply({type:'verified',id:checks[0].id+10,ok:true})
  assert.equal(h.logs.length,0)
  assert.equal(h.query(a,1000,1680).body.text,null)
  assert.deepEqual(decisions(),[])
  verify(0,true)
  assert.equal(timers.size,0)
  assert.equal(h.logs.length,1)
  assert.equal(h.query(a,1000,1680).body.text,'first')
  h.audio(1680,14,t=>t<1760 ? .25 : 0)
  h.query(a,1000,1960)
  verify(0,true)
  verify(1,false)
  verify(1,true)
  h.finish(1,'denied')
  assert.equal(h.logs.length,1)
  assert.equal(h.query(a,1000,1960, false,1).body.text,null)
  h.audio(1960,14,t=>t<2040 ? .25 : 0)
  h.query(a,1000,2240)
  verify(2,true)
  assert.equal(h.logs.length,1)
  h.finish(2,'last')
  assert.deepEqual(decisions(),[true,false,true])
  assert.equal(h.logs.at(-1).text,'first last')
  assert.equal(h.logs.at(-1).finalized,2)
  assert.ok(!JSON.stringify(h.events).includes('denied'))
  h.socket.close()
})

for (const reason of ['timeout','error','invalid','worker error','send failed','stop']) {
  test('speaker gate releases no text after ' + reason,async()=>{
    const {h,verify,timers,decisions,speaker,reply} = await gated()
    if (reason === 'send failed') speaker.postMessage = () => { throw Error('offline') }
    h.query(a,1000,1000)
    h.audio(1000,5)
    h.query(a,1000,1100,true)
    h.finish(0,'unverified')
    if (reason === 'timeout') {
      const [[timeout,delay]] = timers
      assert.equal(delay,8000)
      timeout()
    }
    if (reason === 'error') reply({type:'error'})
    if (reason === 'invalid') verify(0,'true')
    if (reason === 'worker error') speaker.dispatchEvent(new Event('error'))
    if (reason === 'stop') h.socket.close()
    if (reason !== 'send failed') verify(0,true)
    assert.equal(timers.size,0)
    assert.equal(h.logs.length,0)
    assert.deepEqual(decisions(),reason === 'stop' ? [] : [false])
    assert.ok(!JSON.stringify(h.events).includes('unverified'))
    if (reason !== 'stop') {
      const answer = h.query(a,1000,1100,true).body
      assert.equal(answer.text,null)
      assert.equal(answer.finalLength,0)
      assert.equal(answer.done,true)
    }
    h.socket.close()
  })
}

test('prepare, status, one-use connection, abort and immediate teardown', async () => {
  const h = harness()
  const ready = await h.start()
  assert.deepEqual(h.progress, ['本地识别'])
  assert.throws(() => ready.connect())
  assert.equal(h.events[0].type, 'ready')
  assert.match(h.events[0].key, /^[a-f0-9]{48}$/)
  assert.equal(h.events[0].vocabulary, true)
  assert.equal(h.socket.bufferedAmount, 0)
  assert.equal(h.socket.readyState, 1)
  h.query(a, 1000, 1000)
  h.audio(1000, 20)
  h.query(a, 1000, 1400)
  h.audio(1400, 1)
  assert.deepEqual(h.events.at(-1), { type:'status', target:true, route:a, speech:true })
  h.controller.abort()
  assert.equal(h.socket.readyState, 3)
  assert.equal(h.worker.terminated, true)
  assert.equal(h.query(a, 1000, 1420), undefined)
  h.finish(0, 'late result')
  ready.close()
  assert.equal(h.errors.length, 0)
})

test('model status checks exact cache keys and never reads weights or fetches assets',async()=>{
  const qwen = source('qwen.js')
  const root = qwen.match(/const root = '([^']+)'/)[1]
  const files = Array.from(qwen.matchAll(/'([^']+)':'[a-f0-9]{64}'/g),match=>root+match[1])
  assert.equal(files.length,8)
  const speaker = source('speaker-worker.ts').match(/const MODEL = "([^"]+)"/)[1]
  const base = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'
  const caches = new Map([
    ['otoji-qwen3-asr-v1',new Set([...files.slice(1),files[0]+'?variant'])],
    ['otoji-models-v1',new Set([base+'tokens.txt',base+'model.int8.onnx',base+'model.onnx'])],
    ['otoji-campp-v1',new Set([speaker])]
  ])
  const requests=[]
  const h = harness('lite',{
    fetch:(...args)=>requests.push(args),
    caches:{
      has:name=>caches.has(name),
      open:name=>({
        keys:()=>[...caches.get(name)].map(url=>({url})),
        delete:url=>caches.get(name).delete(url),
        match:url=>requests.push(url)
      })
    }
  })
  const {modelStatus, deleteModel, setSpeakerLoaded} = h.engine
  let info=await modelStatus()
  assert.deepEqual(['whisper-tiny','whisper-base','whisper-tiny-gpu'].map(id=>info[id].mb),[41,76,75])
  assert.equal(info.lite.loading,true)
  assert.equal(info.lite.loaded,false)
  assert.equal(info.lite.downloaded,true)
  assert.equal(await deleteModel('lite'),false)
  assert.equal(info.qwen.partial,true)
  assert.equal(info.qwen.downloaded,false)
  assert.equal(info.campp.downloaded,true)
  assert.deepEqual([info.qwen.mb,info.lite.mb,info.campp.mb],[624,228,28])
  caches.get('otoji-qwen3-asr-v1').add(files[0])
  await h.start()
  info=await modelStatus()
  assert.equal(info.qwen.downloaded,true)
  assert.equal(info.lite.loaded,true)
  assert.equal(info.lite.loading,false)
  assert.equal(await deleteModel('lite'),false)
  assert.equal(await deleteModel('constructor'),false)
  assert.equal(await deleteModel('qwen'),true)
  assert.deepEqual([...caches.get('otoji-qwen3-asr-v1')],[files[0]+'?variant'])
  setSpeakerLoaded('loading')
  assert.equal(await deleteModel('campp'),false)
  setSpeakerLoaded(true)
  assert.equal((await modelStatus()).campp.loaded,true)
  assert.equal(await deleteModel('campp'),false)
  setSpeakerLoaded(false)
  assert.equal(await deleteModel('campp'),true)
  assert.equal(caches.get('otoji-campp-v1').size,0)
  assert.equal(await h.socket.sleep(),true)
  assert.equal((await modelStatus()).lite.loaded,false)
  assert.equal(await deleteModel('lite'),true)
  assert.deepEqual([...caches.get('otoji-models-v1')],[base+'tokens.txt',base+'model.onnx'])
  assert.equal((await modelStatus()).lite.downloaded,false)
  const ready = h.socket.wake()
  assert.equal((await modelStatus()).lite.loading,true)
  h.worker.emit({type:'ready'})
  await ready
  assert.equal((await modelStatus()).lite.loaded,true)
  h.socket.close()
  assert.equal((await modelStatus()).lite.loaded,false)
  assert.deepEqual(requests,[])
})

test('blocked browser storage leaves downloaded state unknown and deletion unavailable', async()=>{
  const h=harness('lite')
  await h.start()
  const info=await h.engine.modelStatus()
  assert.equal(info.lite.loaded,true)
  for (const row of Object.values(info)) assert.equal(row.downloaded,null)
  assert.equal(await h.engine.deleteModel('qwen'),false)
  h.socket.close()
})

test('sleep preserves the session and config, wake shares a single decoder load', async () => {
  const h = harness('qwen')
  await h.start()
  h.vocabulary(['ExampleTerm'],true)
  h.query(a,1000,1000)
  const first = h.worker
  const stale = first.onmessage
  assert.equal(await h.socket.sleep(),true)
  assert.equal(await h.socket.sleep(),true)
  assert.ok(first.terminated)
  assert.equal(h.socket.readyState,1)
  assert.ok(h.socket.busy())
  h.now = 1500
  assert.equal(h.query(a,1000,1500).status,200)
  const pending = h.socket.wake()
  assert.equal(h.socket.wake(),pending)
  assert.equal(await h.socket.sleep(),false)
  assert.notEqual(first,h.worker)
  stale({data:{type:'error',message:'late'}})
  assert.ok(h.socket.busy())
  h.worker.emit({type:'ready'})
  assert.equal(await pending,true)
  assert.equal(h.socket.busy(),false)
  assert.deepEqual(h.modes,['qwen','qwen'])
  assert.equal(h.events.filter(e=>e.type==='ready').length,1)
  h.audio(1500,5)
  h.query(a,1000,1600,true)
  h.finish(0,'exampleterm')
  assert.equal(h.logs.at(-1).text,'ExampleTerm')
  assert.equal(h.errors.length,0)
  h.socket.close()
})

test('sleep drains aged unassigned speech before releasing the worker', async () => {
  const h = harness('lite')
  await h.start()
  h.audio(1000,6)
  assert.equal(await h.socket.sleep(),false)
  h.now = 3000
  assert.equal(await h.socket.sleep(),false)
  assert.equal(h.tasks.length,1)
  assert.ok(h.tasks[0].final)
  assert.equal(h.worker.terminated,false)
  h.finish(0,'Late')
  assert.equal(h.logs.at(-1).reason,'no-target')
  assert.equal(await h.socket.sleep(),true)
  assert.ok(h.worker.terminated)
  h.socket.close()
})

test('a one-frame sound before sleep cannot trip VAD with a new frame after wake',async()=>{
  const h = harness('lite')
  await h.start()
  h.query(a,1000,1000)
  h.audio(1000,1)
  h.query(a,1000,1020)
  h.now=2000
  h.query(a,1000,2000)
  h.now=3000
  h.query(a,1000,3000)
  assert.equal(await h.socket.sleep(),true)
  const ready=h.socket.wake()
  h.worker.emit({type:'ready'})
  await ready
  h.audio(3000,1)
  h.query(a,1000,3020,true)
  assert.equal(h.tasks.length,0)
  h.socket.close()
})

test('deep sleep waits for speaker verification and retains the original gate', async () => {
  const {h,verify,checks} = await gated()
  h.query(a,1000,1000)
  h.audio(1000,6)
  h.query(a,1000,1120,true)
  h.finish(0,'First')
  h.now = 3000
  assert.equal(await h.socket.sleep(),false)
  verify(0,true)
  assert.equal(await h.socket.sleep(),true)
  const ready = h.socket.wake()
  h.worker.emit({type:'ready'})
  await ready
  h.query(b,3000,3000)
  h.audio(3000,6)
  h.query(b,3000,3120,true)
  assert.equal(checks.length,2)
  h.finish(1,'Blocked')
  verify(1,false)
  assert.equal(h.logs.at(-1).text,'First')
  h.socket.close()
})

test('aborting or failing a reload terminates the worker and settles the pending wake',async()=>{
  for (const fail of [false,true]) {
    const h = harness()
    await h.start()
    await h.socket.sleep()
    const pending = h.socket.wake()
    if (fail) h.worker.emit({type:'error',message:'unavailable'})
    else h.controller.abort()
    assert.equal(await pending,false)
    assert.equal(await h.socket.wake(),false)
    assert.equal(await h.socket.sleep(),false)
    assert.ok(h.worker.terminated)
    assert.equal(h.socket.readyState,3)
    assert.equal(h.errors.length,Number(fail))
  }
  const {h,calls} = apiFixture()
  await h.start()
  assert.equal(h.socket.sleep,undefined)
  assert.equal(h.socket.wake,undefined)
  assert.equal(calls.length,0)
  h.socket.close()
})

test('worker cancellation and startup errors reject before the microphone starts', async () => {
  const stopped = harness()
  stopped.controller.abort()
  await assert.rejects(stopped.pending, {name:'AbortError'})
  assert.ok(stopped.worker.terminated)
  const failed = harness()
  failed.worker.emit({ type:'error', message:'模型不可用' })
  await new Promise(resolve => setImmediate(resolve))
  failed.worker.emit({ type:'error', message:'模型不可用' })
  await assert.rejects(failed.pending, /模型不可用/)
  assert.ok(failed.worker.terminated)
})

test('the 200 ms endpoint ignores malformed changes and timestamps voiced frames, not result arrival', async () => {
  const h = harness()
  await h.start()
  const t = 1_790_000_000_000
  h.now = t
  h.query(a,t,t)
  for (const ms of [99,1501,120.5,'120',null])
    h.socket.send(JSON.stringify({type:'endpoint',ms}))
  h.audio(t,17,stamp => stamp >= t+100 && stamp < t+160 ? .25 : 0)
  h.query(a,t,t+340)
  assert.equal(h.tasks.length,0)
  h.audio(t+340,1,() => 0)
  h.query(a,t,t+360)
  assert.equal(h.tasks[0].final,true)
  h.audio(t+360,4)
  h.query(a,t,t+440)
  h.finish(0,'First')
  const log = h.logs.at(-1)
  assert.equal(log.speechStart,t+100)
  assert.equal(log.speechEnd,t+160)
  assert.equal(log.focusStart,t)
  assert.equal(log.focusEnd,undefined)
  h.query(a,t,t+440,true)
  h.now = t+5000
  h.finish(1,'Second')
  assert.equal(h.logs.at(-1).speechEnd,t+440)
  assert.equal(h.logs.at(-1).focusEnd,t+440)
})

test('the microphone endpoint changes in place without recreating the model or dropping audio', async () => {
  const h = harness()
  await h.start()
  const worker = h.worker
  h.query(a,1000,1000)
  h.socket.send(JSON.stringify({type:'endpoint',ms:1500}))
  h.audio(1000,13,stamp => stamp < 1060 ? .25 : 0)
  h.query(a,1000,1260)
  assert.equal(h.tasks.length,0)
  h.socket.send(JSON.stringify({type:'endpoint',ms:100}))
  h.audio(1260,1,() => 0)
  h.query(a,1000,1280)
  assert.equal(h.tasks[0].final,true)
  assert.equal(h.tasks[0].samples.length,280*16)
  h.finish(0,'Word')
  assert.equal(h.worker,worker)
  assert.equal(h.socket.readyState,1)
  assert.equal(h.logs.at(-1).speechEnd,1060)
  assert.equal(h.logs.at(-1).finalized,1)
})

test('one physical frame straddles two targets with no duplicated sample', async () => {
  const h = harness()
  await h.start()
  h.query(a, 1000, 1000)
  h.audio(1000, 15, time => time < 1187 ? .25 : -.25)
  assert.equal(h.query(a, 1000, 1187, true).body.done, false)
  const snapshot = h.query(b, 1187, 1300, true).body
  assert.equal(snapshot.closed, true)
  assert.equal(snapshot.refining, true)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].samples.length, 187 * 16)
  assert.ok(h.tasks[0].samples.every(x => x === .25))
  h.finish(0, 'Alpha')
  assert.equal(h.tasks[1].samples.length, 113 * 16)
  assert.ok(h.tasks[1].samples.every(x => x === -.25))
  h.finish(1, 'Beta')
  assert.deepEqual(h.logs.map(l => [l.focusStart,l.speechStart,l.speechEnd,l.focusEnd]),
    [[1000,1000,1187,1187],[1187,1187,1300,1300]])
  assert.equal(h.query(a, 1000, 1187, true).body.text, 'Alpha')
  assert.equal(h.query(b, 1187, 1300, true).body.text, 'Beta')
  assert.equal(h.query(b, 1187, 1300, true, 1).body.text, null)
})

test('late focus, repeated PCM and delayed release cannot replay consumed samples', async () => {
  const h = harness()
  await h.start()
  h.audio(1000, 10)
  h.audio(1180, 6)
  h.query(a, 1000, 1200)
  h.query(b, 1180, 1300, true)
  h.query(a, 1000, 1299, true)
  assert.equal(h.tasks[0].samples.length, 100 * 16)
  h.finish(0, 'new')
  assert.equal(h.tasks[1].samples.length, 200 * 16)
  h.finish(1, 'old')
  assert.equal(h.query(a, 1000, 1300, true).body.text, 'old')
  assert.equal(h.query(b, 1180, 1300, true).body.text, 'new')
})

test('draft and delayed final preserve target, term spelling and revision number', async () => {
  const h = harness()
  await h.start()
  h.vocabulary(['Otoji', 'otoji', 'Kaka'], true)
  const view = h.query(a, 1000, 1000, false, 0, words(['NimbusZebra', 'kaka', '張凌嶸'])).body
  assert.equal(view.manual, 2)
  assert.equal(view.hotwordCount, 4)
  assert.ok(!('hotwords' in view))
  h.audio(1000, 23)
  h.query(a, 1000, 1460)
  assert.equal(h.tasks[0].final, false)
  h.finish(0, 'o to ji')
  const draft = h.query(a, 1000, 1460, true).body
  assert.equal(draft.text, 'Otoji')
  assert.deepEqual(draft.hotwordSpans, [[0,5]])
  assert.equal(draft.version, 1)
  assert.equal(h.tasks[1].final, true)
  assert.deepEqual(h.query(b, 1460, 1460).body.hotwordCount, 2)
  h.finish(1, 'o to ji 和張 凌 嶸 nimbuszebra Kakashi')
  const final = h.query(a, 1000, 1460, true, 1).body
  assert.equal(final.text, 'Otoji 和張凌嶸 NimbusZebra Kakashi')
  assert.deepEqual(final.hotwordSpans, [[0,5],[7,10],[11,22]])
  assert.equal(final.done, true)
  assert.equal(final.version, 2)
  assert.equal(h.query(b, 1460, 1460).body.text, null)
})

test('page vocabulary follows the session setting and clears when disabled', async () => {
  const h = harness()
  await h.start()
  h.vocabulary(['OwnTerm'], false)
  assert.deepEqual(h.query(a, 1000, 1000, false, 0, words(['PrivateTerm'])).body.hotwordCount, 1)
  h.vocabulary(['OwnTerm'], true)
  const terms = Array.from({length:150}, (_, i) => 'Name' + i)
  const view = h.query(a, 1000, 1000, false, 0, words(['<bad>', '123', null, ...terms])).body
  assert.equal(view.hotwordCount,128)
  const long = Array.from({length:64}, (_,i)=>'LongSyntheticTerm' + i)
  const restricted = h.query(a, 1000, 1000, false, 0, words(long)).body.hotwordCount
  assert.ok(restricted > 48 && restricted < long.length)
  h.vocabulary([], false)
  assert.deepEqual(h.query(a, 1000, 1000).body.hotwordCount, 0)
  h.vocabulary([], true)
  assert.deepEqual(h.query(a, 1000, 1000, false, 0, '!invalid').body.hotwordCount, 0)
})

test('stale heartbeat and invalid focus never claim the microphone-only interval', async () => {
  const h = harness()
  await h.start()
  h.audio(1000, 12)
  assert.equal(h.query('bad', 1000, 1240).status, 400)
  assert.equal(h.query(a, 1240, 1341).status, 410)
  h.query(a, 1240, 1240)
  h.audio(1240, 18, () => 0)
  h.query(a, 1240, 1600)
  h.audio(1600, 66)
  assert.equal(h.query(a, 1240, 2920).body.done, true)
  assert.equal(h.query(b, 1240, 2920).status, 410)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].samples.length, 240 * 16)
  h.finish(0, 'unassigned')
  assert.equal(h.logs.at(-1).reason, 'no-target')
  assert.equal(h.query(a, 1240, 2920).body.text, null)
  h.now = 50000
  assert.equal(h.query(a, 1240, 2920).status, 410)
})


const identity = { 'X-TD-Tab':'1'.repeat(16), 'X-TD-Page':'2'.repeat(32),
  'X-TD-Site':'editor.example.test', 'X-TD-Field':'textarea' }
const receipt = (version, length, reason = 'written') => ({
  'X-TD-Written':String(version), 'X-TD-Length':String(length), 'X-TD-Reason':reason
})

test('a late receipt uses the exact written revision and UTF-16 prefix after release', async () => {
  const h = harness()
  await h.start()
  h.query(a, 1000, 1000, false, 0, undefined, identity)
  h.audio(1000, 22)
  h.query(a, 1000, 1440)
  h.finish(0, 'First😀 input')
  assert.equal(h.logs.at(-1).reason, 'waiting')
  const draft = h.query(a, 1000, 1440, true).body
  assert.equal(draft.text, 'First😀 input')
  assert.equal(draft.delivered, undefined)
  assert.equal(draft.tab, undefined)
  h.finish(1, 'Corrected sentence')
  const ack = headers => h.query(a, 1000, 1440, true, 2, undefined, headers)
  ack(receipt(1, 7))
  assert.deepEqual(h.logs.at(-1), {
    type:'log', target:a, start:1000, version:2, text:'Corrected sentence', delivered:'First😀',
    segments:[{start:1000,end:1440}], sentences:['Corrected sentence'], finalized:1, done:true, reason:'written',
    speechStart:1000, speechEnd:1440, recognizedAt:1440, focusStart:1000, focusEnd:1440,
    tab:identity['X-TD-Tab'], page:identity['X-TD-Page'], site:'editor.example.test', field:'textarea'
  })
  ack(receipt(2, 9))
  assert.equal(h.logs.at(-1).delivered, 'First😀')
  assert.equal(h.query(a, 1000, 1440, true, 1).body.text, 'Corrected sentence')
  ack(receipt(2, 9))
  assert.equal(h.logs.at(-1).delivered, 'Corrected')
  const count = h.logs.length
  for (const bad of [receipt(1, 12), receipt(2, 2), receipt(2, 9), receipt(3, 13), receipt(2, -2)])
    ack(bad)
  assert.equal(h.logs.length, count)
  ack(receipt(2, 9, 'edited'))
  ack(receipt(2, 15))
  assert.equal(h.logs.at(-1).reason, 'edited')
  assert.equal(h.logs.at(-1).delivered, 'Corrected')
})

test('completed sentences are reported while focused even when final text is unchanged', async () => {
  const h = harness()
  await h.start()
  h.query(a, 1000, 1000)
  h.audio(1000, 36, time => time < 1160 ? .25 : 0)
  h.query(a, 1000, 1720)
  h.finish(0, 'Alpha')
  assert.equal(h.logs.at(-1).finalized, 0)
  h.finish(1, 'Alpha')
  assert.equal(h.logs.at(-1).finalized, 1)
  assert.equal(h.logs.at(-1).done, false)
  h.audio(1720, 8, () => -.25)
  h.query(a, 1000, 1880, true)
  h.finish(2, 'Beta')
  assert.deepEqual(h.logs.at(-1).sentences, ['Alpha', 'Beta'])
  assert.equal(h.logs.at(-1).text, 'Alpha Beta')
  assert.equal(h.logs.at(-1).finalized, 2)
  assert.equal(h.logs.at(-1).done, true)
  assert.equal(h.logs.at(-1).version, 2)
})

test('only the microphone can enable polish and logs exclude private hints and unsafe labels', async () => {
  const h = harness()
  await h.start()
  h.vocabulary(['PrivateAlias'], true)
  const headers = { 'X-TD-Site':'user@test.local/path?secret=1', 'X-TD-Field':'password',
    'X-TD-Tab':'invalid', 'X-TD-Page':identity['X-TD-Page'], 'X-TD-Polish':'true',
    'X-TD-Hints':words(['VisibleTopic','privatealias','Other']),
    'X-TD-Context':words(['VisibleTopic','privatealias','<markup>','user@example.com','Case123',
      ...Array(11).fill(''), 'OutsideLimit']) }
  assert.equal(h.query(a, 1000, 1000, false, 0, undefined, headers).body.polish, false)
  h.audio(1000, 20)
  h.query(a, 1000, 1400)
  h.finish(0, 'Hello')
  for (const key of ['site', 'tab', 'field', 'context']) assert.ok(!(key in h.logs.at(-1)))
  h.polish(true)
  const active = h.query(a, 1000, 1400, false, 1, undefined, headers).body
  assert.equal(active.polish, true)
  assert.ok(!('context' in active))
  assert.deepEqual(h.logs.at(-1).context, ['VisibleTopic'])
  assert.deepEqual(h.logs.at(-1).homophones, ['VisibleTopic'])
  h.vocabulary(['PrivateAlias','visibletopic'], true)
  assert.deepEqual(h.logs.at(-1).homophones, [])
  assert.deepEqual(h.logs.at(-1).context, [])
  h.vocabulary([], false)
  h.query(a, 1000, 1400, false, 1, undefined, headers)
  assert.ok(!('context' in h.logs.at(-1)))
  h.vocabulary([], true)
  h.query(a, 1000, 1400, false, 1, undefined, headers)
  assert.deepEqual(h.logs.at(-1).context, ['VisibleTopic','privatealias'])
  h.polish(false)
  assert.ok(!('context' in h.logs.at(-1)))
  h.query(a, 1000, 1400, true, 1, undefined, headers)
  h.finish(1, 'Hello again')
  assert.ok(!('context' in h.logs.at(-1)))
  h.query(a, 1000, 1400, true, 2, undefined, { 'X-TD-Reason':'cancelled' })
  assert.equal(h.logs.at(-1).reason, 'cancelled')
})

test('standalone recognition ignores focus requests and only journals speech', async () => {
  const h = harness()
  await h.start({standalone:true})
  h.audio(1000, 60, time => time < 1160 ? .25 : 0)
  assert.equal(h.query(a,1000,1160,true),undefined)
  h.audio(2200,60,()=>0)
  h.finish(0,'standalone')
  if(h.tasks[1])h.finish(1,'standalone')
  assert.equal(h.logs.at(-1).reason,'no-target')
  assert.equal(h.logs.at(-1).delivered,'')
  h.socket.close()
})

test('unassigned audio waits for delayed focus before becoming a local-only log', async () => {
  const h = harness()
  await h.start()
  h.audio(1000, 60, time => time < 1100 ? .25 : 0)
  assert.equal(h.tasks.length, 0)
  assert.equal(h.query(a, 1000, 1100, true).status, 200)
  h.finish(0, 'Late target')
  h.audio(2200, 100, time => time < 2360 ? -.25 : 0)
  assert.equal(h.tasks.length, 2)
  h.finish(1, 'No destination')
  if (h.tasks[2]) h.finish(2, 'No destination')
  const log = h.logs.at(-1)
  assert.equal(log.reason, 'no-target')
  assert.equal(log.focusStart,undefined)
  assert.equal(log.focusEnd,undefined)
  assert.deepEqual([log.speechStart,log.speechEnd],[2200,2360])
  assert.equal(log.done, true)
  assert.equal(log.delivered, '')
  assert.ok(!log.tab && !log.site && !log.field)
  assert.equal(h.query(log.target, 2200, 2360).status, 400)
  assert.equal(h.query(a, 1000, 1100, true).body.text, 'Late target')
  assert.equal(h.query(b, 4200, 4200).body.text, null)
  assert.ok(h.tasks.slice(1).every(job => job.samples.every(sample => sample <= 0)))
})

test('a protected interval removes only the covered samples, including both partial frames', async () => {
  const h = harness()
  await h.start()
  const value = time => time < 1111 ? .25 : time < 1267 ? .75 : time < 1410 ? -.25 : 0
  h.audio(1000, 20, value)
  const hidden = h.query(a, 1111, 1267, true, 0, undefined, {'X-TD-Mode':'sensitive'}).body
  assert.equal(hidden.text, null)
  h.audio(1400, 95, value)
  assert.equal(h.tasks[0].samples.length, 111 * 16)
  assert.ok(h.tasks[0].samples.every(sample => sample === .25))
  h.finish(0, 'before')
  assert.ok(h.tasks[1].samples.every(sample => sample === -.25 || sample === 0))
  assert.equal(h.tasks[1].samples.filter(sample => sample === -.25).length, 143 * 16)
  h.finish(1, 'after')
  assert.deepEqual(h.logs.map(log => log.text), ['before', 'after'])
  assert.ok(h.logs.every(log => log.reason === 'no-target' && log.done))
})

for (const mode of ['sensitive', 'paused']) {
  test(mode + ' remains masked after a heartbeat gap until release or another target', async () => {
    const h = harness()
    await h.start()
    h.query(a, 1000, 1000, false, 0, undefined, { 'X-TD-Mode':mode })
    h.audio(1000, 160, () => .75)
    assert.equal(h.tasks.length, 0)
    assert.equal(h.logs.length, 0)
    assert.equal(h.events.at(-1).target, false)
    if (mode === 'paused') h.query(a, 1000, 4200, true)
    else h.query(b, 4200, 4200)
    h.audio(4200, 8, () => -.25)
    if (mode === 'sensitive') h.query(b, 4200, 4360, true)
    h.audio(4360, 96, () => 0)
    for (let i = 0; i < h.tasks.length; i++) {
      assert.ok(h.tasks[i].samples.every(value => value <= 0))
      h.finish(i, 'new speech')
    }
    assert.equal(h.logs.at(-1).reason, mode === 'paused' ? 'no-target' : 'waiting')
    assert.ok(h.logs.every(log => log.target !== a))
  })
}


test('an edited release can acknowledge a clipped prefix without exposing half an emoji', async () => {
  const h = harness()
  await h.start()
  h.polish(true)
  h.audio(1000, 6)
  h.query(a, 1000, 1120, true, 0, undefined, {'X-TD-Context':words(['NoPage'])})
  h.finish(0, 'A😀B')
  assert.equal(h.query(a, 1000, 1120, true).body.text, 'A😀B')
  h.query(a, 1000, 1120, true, 1, undefined, receipt(1, 2, 'edited'))
  assert.equal(h.logs.at(-1).reason, 'edited')
  assert.equal(h.logs.at(-1).delivered, 'A')
  assert.ok(!('context' in h.logs.at(-1)))
})

test('a delayed protected release wins even if a newer target arrived before its first tick', async () => {
  for (const firstTick of [false,true]) {
    const h = harness()
    await h.start()
    if (firstTick) h.query(a, 1000, 1000, false, 0, undefined, {'X-TD-Mode':'sensitive'})
    h.audio(1000, 15, time => time < 1175 ? .75 : .25)
    h.query(b, 1300, 1300)
    const protect = h.query(a, 1000, 1175, true, 0, undefined, {'X-TD-Mode':'sensitive'})
    assert.equal(protect.status, firstTick ? 200 : 410)
    h.audio(1300, 6, () => -.25)
    h.query(b, 1300, 1420, true)
    h.finish(0, 'Target B')
    h.audio(1420, 80, () => 0)
    assert.equal(h.tasks.length, 2)
    assert.equal(h.tasks[1].samples.length, 125 * 16)
    assert.ok(h.tasks[1].samples.every(sample => sample === .25))
    h.finish(1, 'Spoken between')
    assert.equal(h.logs.at(-1).reason, 'no-target')
    assert.equal(h.query(b, 1300, 1420, true).body.text, 'Target B')
  }
})

test('out-of-order late releases never shorten an already confirmed protected interval', async () => {
  for (const firstRelease of [false, true]) {
    const h = harness()
    await h.start()
    h.audio(1000, 15, time => time < 1175 ? .75 : .25)
    h.query(b, 1300, 1300)
    for (const [at, release] of [[1175, firstRelease], [1050, true], [1010, false]]) {
      const reply = h.query(a, 1000, at, release, 0, undefined, {'X-TD-Mode':'paused'})
      assert.equal(reply.status, 410)
    }
    h.audio(1300, 6, () => -.25)
    h.query(b, 1300, 1420, true)
    h.finish(0, 'Target B')
    h.audio(1420, 80, () => 0)
    assert.equal(h.tasks.length, 2)
    assert.equal(h.tasks[1].samples.length, 125 * 16)
    assert.ok(h.tasks[1].samples.every(sample => sample === .25))
  }
})

test('overlapping new target cannot consume already confirmed protected samples', async () => {
  const h = harness()
  await h.start()
  h.audio(1000, 15, time => time < 1200 ? .75 : -.25)
  h.query(a, 1000, 1200, true, 0, undefined, {'X-TD-Mode':'paused'})
  h.query(b, 1185, 1300, true)
  assert.equal(h.tasks[0].samples.length, 100 * 16)
  assert.ok(h.tasks[0].samples.every(sample => sample === -.25))
  h.finish(0, 'Approved')
  h.audio(1300, 90, () => 0)
  assert.equal(h.tasks.length, 1)
})

test('rolling previews use only the last four seconds and preserve the complete final audio', async () => {
  const h = harness()
  await h.start()
  h.query(a,1000,1000)
  const script = [
    ['Start with a Quick, brown fo', 'Start with a Quick, brown fo'],
    ['quick brown fox jumps', 'Start with a quick brown fox jumps'],
    ['own fox jumps today', 'Start with a quick brown fox jumps today'],
    ['unrelated noisy preview', 'Start with a quick brown fox jumps today']
  ]
  let queued = 0
  for (let i = 0; i < 30; i++) {
    const at = 1000 + 200 * i
    h.audio(at,10,time => time < 1500 ? -.25 : .25)
    h.query(a,1000,at+200)
    if (h.tasks.length === queued) continue
    const job = h.tasks[queued]
    assert.equal(job.final,false)
    assert.ok(job.samples.length <= 4 * 16000)
    if (i >= 20) {
      assert.equal(job.samples.length,4 * 16000)
      assert.ok(job.samples.every(value => value === .25))
    }
    const [text,expected] = script[i < 20 ? 0 : i < 23 ? 1 : i < 26 ? 2 : 3]
    h.finish(queued++,text)
    assert.equal(h.logs.at(-1).text,expected)
    assert.equal(h.logs.at(-1).finalized,0)
    assert.equal(h.query(a,1000,at+200).body.finalLength,0)
  }
  assert.ok(queued >= 10)
  h.query(a,1000,7000,true)
  const full = h.tasks[queued]
  assert.equal(full.final,true)
  assert.equal(full.samples.length,6 * 16000)
  assert.ok(full.samples.subarray(0,8000).every(x => x === -.25))
  assert.ok(full.samples.subarray(8000).every(x => x === .25))
  h.finish(queued,'An authoritative correction.')
  assert.deepEqual(h.logs.at(-1).sentences,['An authoritative correction.'])
  assert.equal(h.logs.at(-1).finalized,1)
})

test('rolling CJK previews join across punctuation and never finalize rejected words', async () => {
  const h = harness()
  await h.start()
  h.query(a,1000,1000)
  let jobs = 0
  for (let i = 0; i < 24; i++) {
    const at = 1000 + 200 * i
    h.audio(at,10)
    h.query(a,1000,at+200)
    if (h.tasks.length > jobs)
      h.finish(jobs++, i < 20 ? '明天去東京，大學' : '東京大學圖書館')
  }
  assert.equal(h.logs.at(-1).text,'明天去東京大學圖書館')
  assert.equal(h.logs.at(-1).finalized,0)
  h.query(a,1000,5800,true)
  h.finish(jobs,'')
  assert.deepEqual(h.logs.at(-1).sentences,[])
  assert.equal(h.logs.at(-1).text,'')
  assert.equal(h.logs.at(-1).finalized,0)
  assert.equal(h.query(a,1000,5800,true).body.finalLength,0)
})

test('uninterrupted speech finalizes after twelve seconds with coalesced drafts', async () => {
  const h = harness()
  await h.start()
  h.query(a, 1000, 1000)
  for (let i = 0; i < 60; i++) {
    h.audio(1000 + i * 200, 10)
    h.query(a, 1000, 1200 + i * 200)
  }
  assert.equal(h.tasks.length, 1)
  h.finish(0, 'draft')
  assert.equal(h.tasks.length, 2)
  assert.equal(h.tasks[1].final, true)
  assert.equal(h.tasks[1].samples.length, 16000 * 12)
  h.finish(1, 'final')
  assert.equal(h.query(a, 1000, 13000, true).body.text, 'final')
})

test('backpressure stops the session instead of retaining an unbounded audio queue', async () => {
  const h = harness()
  await h.start()
  for (let i = 0; i < 10; i++) {
    const start = 1000 + i * 100
    h.audio(start, 5)
    h.query(i.toString().padStart(32, '0'), start, start + 100, true)
  }
  assert.equal(h.worker.terminated, true)
  assert.equal(h.socket.readyState, 3)
  assert.match(h.errors[0], /队列/)
})

test('WebGPU buffer estimates count live allocations through decode and detach on success or failure', async()=>{
  for(const mode of ['measure','normal','error','frozen']){
    class GPUBuffer {
      constructor(size){this.size=size}
      destroy(){}
    }
    class GPUDevice {
      createBuffer({size}){return new GPUBuffer(size)}
    }
    const create=GPUDevice.prototype.createBuffer,destroy=GPUBuffer.prototype.destroy
    if(mode==='frozen')Object.freeze(GPUBuffer.prototype)
    const sent=[],self={postMessage:m=>sent.push(m)},device=new GPUDevice()
    let hooked=false
    runInNewContext(source('worker.js').replace(/^import .*$/gm,''),{
      self,GPUBuffer,GPUDevice,prepareQwen:async()=>{
        hooked=GPUDevice.prototype.createBuffer!==create
        const temp=device.createBuffer({size:64})
        device.createBuffer({size:128})
        temp.destroy()
        temp.destroy()
        if(mode==='error')throw Error()
        return async()=>{
          device.createBuffer({size:80})
          return 'ok'
        }
      }
    })
    await self.onmessage({data:{type:'prepare',mode:'qwen',measureGpu:mode!=='normal'}})
    if(mode!=='error')await self.onmessage({data:{type:'decode',id:1,samples:new Float32Array(16)}})
    assert.equal(sent.at(-1).type,mode==='error'?'error':'result')
    assert.equal(hooked,mode==='measure'||mode==='error')
    assert.equal(sent.at(-1).gpuBufferPeakBytes,mode==='measure'?208:undefined)
    assert.equal(GPUDevice.prototype.createBuffer,create)
    assert.equal(GPUBuffer.prototype.destroy,destroy)
  }
})

test('module worker pads utterance boundaries with silence and ignores noise-only labels', async () => {
  const sent = []
  const self = { postMessage: message => sent.push(message) }
  let seen
  // Replace just the external provider import with a deterministic test double.
  runInNewContext(source('worker.js').replace(/^import .*$/gm, ''), {
    self,
    warmSenseVoice:async (_id, notify) => notify({stage:'ready'}),
    sttRecognize:async samples => {
      seen = samples
      return {event:samples.length > 1600 ? 'Speech' : 'BGM', text:'Hello'}
    }
  })
  await self.onmessage({data:{type:'prepare'}})
  assert.equal(sent.at(-1).type, 'ready')
  const samples = new Float32Array(1600).fill(.25)
  await self.onmessage({data:{type:'decode', id:1, samples, final:false}})
  assert.equal(sent.at(-1).text, '')
  await self.onmessage({data:{type:'decode', id:2, samples, final:true}})
  assert.equal(sent.at(-1).text, 'Hello')
  assert.equal(seen.length, 1600 + 5120)
  assert.ok(seen.subarray(0, 2560).every(x => x === 0))
  assert.ok(seen.subarray(-2560).every(x => x === 0))
  assert.ok(seen.subarray(2560, -2560).every(x => x === .25))
})

test('Qwen keeps intentional affirmations but rejects repeated 嗯 from silence or a short noise burst', async () => {
  const sent = []
  const self = {postMessage:message=>sent.push(message)}
  let hypothesis = '嗯，嗯嗯。'
  runInNewContext(source('worker.js').replace(/^import .*$/gm, ''), {
    self, prepareQwen:async()=>async()=>hypothesis
  })
  await self.onmessage({data:{type:'prepare',mode:'qwen'}})
  let id = 0
  async function decode(samples,final) {
    await self.onmessage({data:{type:'decode',id:++id,samples,final}})
    assert.equal(sent.at(-1).id,id)
    return sent.at(-1).text
  }
  const voiced = (length, amplitude = .05) => Float32Array.from({length},
    (_,i)=>amplitude*Math.sin(2*Math.PI*i/80))

  const quiet = voiced(6400,.004)
  const offset = Float32Array.from(quiet,v=>v+.024)
  const burst = quiet.slice()
  burst.set(voiced(640), 1600)
  for (const samples of [new Float32Array(6400),quiet,offset,burst]) {
    assert.equal(await decode(samples,false),'')
    assert.equal(await decode(samples,true),'')
  }

  const twoAffirmations = new Float32Array(3200)
  twoAffirmations.set(voiced(640),0)
  twoAffirmations.set(voiced(640),1600)
  assert.equal(await decode(twoAffirmations,true),'嗯，嗯嗯。')
  hypothesis = '嗯嗯。'
  assert.equal(await decode(quiet,true),'')
  assert.equal(await decode(twoAffirmations,true),'嗯嗯。')
  hypothesis = '嗯。'
  assert.equal(await decode(voiced(640),true),'嗯。')
  hypothesis = '好。'
  assert.equal(await decode(voiced(640),true),'好。')
  hypothesis = '嗯嗯，好。'
  assert.equal(await decode(voiced(640),true),'嗯嗯，好。')
})

test('Whisper and SenseVoice retain their own repeated affirmations', async () => {
  const worker = source('worker.js').replace(/^import .*$/gm, '')
    .replace("import('./whisper.js')", 'whisper')
  for (const mode of ['whisper-tiny','lite']) {
    const sent = []
    const self = {postMessage:message=>sent.push(message)}
    runInNewContext(worker, {
      self, whisper:{prepareWhisper:async()=>async()=>'嗯嗯。'},
      warmSenseVoice:async()=>{}, sttRecognize:async()=>({text:'嗯嗯。',event:'Speech'})
    })
    await self.onmessage({data:{type:'prepare',mode}})
    assert.equal(sent.at(-1).type,'ready')
    await self.onmessage({data:{type:'decode',id:1,samples:new Float32Array(3200),final:true}})
    assert.equal(sent.at(-1).text,'嗯嗯。')
  }
})

test('an empty final from the Qwen worker leaves a previously finalized sentence alone', async () => {
  const h = harness('qwen')
  await h.start()
  h.query(a,1000,1000)
  h.audio(1000,13,t=>t<1060 ? .05 : 0)
  h.query(a,1000,1260)
  assert.equal(h.tasks[0].final,true)
  h.finish(0,'Keep this sentence.')
  h.audio(1260,13,t=>t<1320 ? .05 : 0)
  h.query(a,1000,1520)
  assert.equal(h.tasks[1].final,true)
  h.finish(1,'')
  const result = h.query(a,1000,1520,true).body
  assert.equal(result.text,'Keep this sentence.')
  assert.equal(result.finalLength,result.text.length)
  assert.deepEqual(h.logs.at(-1).sentences,['Keep this sentence.'])
})

test('Auto chooses lightweight before any Qwen load on small devices or near-exhausted heaps', async () => {
  const MiB = 1024 * 1024
  for (const hints of [
    {navigator:{deviceMemory:4}},
    {navigator:{deviceMemory:8}, performance:{memory:{jsHeapSizeLimit:4096*MiB, usedJSHeapSize:3900*MiB}}}
  ]) {
    const h = harness('auto', hints)
    assert.deepEqual(h.modes,['lite'])
    const ready = await h.start()
    assert.equal(ready.lowMemory,true)
    assert.equal(ready.model,'lite')
    assert.match(h.progress[0], /SenseVoice/)
    assert.deepEqual(h.events[1], {type:'resources', model:'lite', lowMemory:true, highCpu:false})
    ready.close()
  }
})

test('explicit choice wins and inaccessible memory hints do not force fallback', async () => {
  const selected = harness('qwen', {navigator:{deviceMemory:2}})
  const ready = await selected.start()
  assert.equal(ready.model,'qwen')
  assert.equal(ready.lowMemory,true)
  ready.close()
  const unknown = harness('auto', {
    navigator:{get deviceMemory() { throw Error('denied') }},
    performance:{get memory() { throw Error('denied') }},
    PressureObserver:class { constructor() { throw Error('unsupported') } }
  })
  const normal = await unknown.start()
  assert.equal(normal.model,'qwen')
  assert.equal(normal.lowMemory,false)
  normal.close()
})

test('CPU and heap pressure report changes without reloading the worker or switching during capture', async () => {
  let notify, disconnected = false, observing
  class PressureObserver {
    constructor(callback) { notify = callback }
    async observe(source) { observing = source }
    disconnect() { disconnected = true }
  }
  const memory = {jsHeapSizeLimit:2**31,usedJSHeapSize:2**28}
  const h = harness('auto',{PressureObserver,performance:{memory}})
  const ready = await h.start()
  assert.equal(observing,'cpu')
  const reports = () => h.events.filter(event => event.type === 'resources')
  notify([{state:'serious'}])
  notify([{state:'critical'}])
  assert.equal(reports().length,2)
  assert.equal(reports().at(-1).highCpu,true)
  memory.usedJSHeapSize = 2**31 - 100
  h.audio(1000,260,() => 0)
  assert.deepEqual(reports().at(-1),{type:'resources',model:'qwen',lowMemory:true,highCpu:true})
  memory.usedJSHeapSize = 2**28
  notify([{state:'critical'},{state:'nominal'}])
  assert.deepEqual(reports().at(-1),{type:'resources',model:'qwen',lowMemory:false,highCpu:false})
  assert.deepEqual(h.modes,['qwen'])
  assert.equal(h.worker.terminated,false)
  assert.equal(h.socket.readyState,1)
  ready.close()
  assert.equal(disconnected,true)
  const count = reports().length
  notify([{state:'critical'}])
  assert.equal(reports().length,count)
})

test('a failed WebGPU worker is terminated before using the lightweight recognizer', async () => {
  const h = harness()
  const first = h.worker
  assert.deepEqual(h.modes, ['qwen'])
  first.emit({ type:'error', message:'GPU unavailable' })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(first.terminated)
  assert.deepEqual(h.modes, ['qwen', 'lite'])
  h.worker.emit({type:'ready'})
  const ready = await h.pending
  assert.equal(ready.model, 'lite')
  ready.close()
})

test('explicit Qwen failure never silently starts another model', async () => {
  const h = harness('qwen')
  h.worker.emit({type:'error', message:'GPU unavailable'})
  await assert.rejects(h.pending, /GPU unavailable/)
  assert.deepEqual(h.modes, ['qwen'])
  assert.equal(h.worker.terminated, true)
})

test('lightweight selection skips GPU setup and download', async () => {
  const h = harness('lite')
  assert.deepEqual(h.modes, ['lite'])
  h.worker.emit({type:'ready'})
  const ready = await h.pending
  assert.equal(ready.model, 'lite')
  ready.close()
})

test('Qwen byte-level BPE joins UTF-8 split between adjacent tokens', async () => {
  const {detokenizer} = await import('../browser/qwen.js')
  const decode = detokenizer({'ĠAlice':1, 'Ġä':2, '½ł':3, 'å¥½':4})
  assert.equal(decode([1,2,3,4]), 'Alice 你好')
})

test('log-mel drops the final centered frame and clamps silent input', async () => {
  const {logMel} = await import('../browser/qwen.js')
  const filters = Array(128).fill(new Float32Array(201).fill(1))
  const mel = logMel(new Float32Array(1600), filters)
  assert.equal(mel.length, 128 * 10)
  assert.ok(mel.every(n => n === -1.5))
})

test('Qwen rejects corrupted assets before creating a model session', async () => {
  const context = { crypto:webcrypto, fetch:async () => new Response('corrupt') }
  runInNewContext(source('qwen.js').replace(/^export /gm, ''), context)
  await assert.rejects(context.asset('tokenizer.json'), /Invalid model checksum/)
})

test('a five-minute-old startup utterance is recognized at capture time without a target',async()=>{
  const h=harness()
  await h.start()
  h.now=301000
  h.audio(1000,110,t=>t<1160?.25:0,true)
  assert.ok(h.tasks.length)
  h.finish(0,'Buffered')
  if(h.tasks[1]) h.finish(1,'Buffered')
  const log=h.logs.at(-1)
  assert.equal(log.reason,'no-target')
  assert.equal(log.speechStart,1000)
  assert.equal(log.speechEnd,1160)
  assert.equal(log.done,true)
  h.socket.close()
})

test('turning off connectors gates browser relay requests without aborting recognition',async()=>{
  const h=harness()
  let enabled=false
  await h.start({relayEnabled:()=>enabled})
  h.now=1000
  assert.equal(h.query(a,1000,1000),undefined)
  enabled=true
  assert.equal(h.query(a,1000,1000).status,200)
  h.socket.close()
})

test('no-target speech retains binding priority without carrying page or custom terms into decoder prompts',async()=>{
  const h=harness('qwen')
  await h.start()
  h.socket.send(JSON.stringify({type:'vocabulary',manual:['竹猫星桥','PrivateTerm'],bindingCount:1,context:false}))
  h.now=301000
  h.audio(1000,110,t=>t<1160?.25:0,true)
  assert.ok(h.tasks.length)
  assert.deepEqual(h.tasks[0].names,['竹猫星桥'])
  h.finish(0,'竹 猫 星 桥')
  if(h.tasks[1])h.finish(1,'竹 猫 星 桥')
  assert.equal(h.logs.at(-1).sentences[0],'竹猫星桥')
  h.socket.close()
})

test('Qwen keeps language detection neutral across Japanese, Chinese and mixed meetings',async()=>{
  const context={}
  runInNewContext(source('qwen.js').replace(/^export /gm,''),context)
  for(const [language,text] of [
    ['language Japanese','会議資料を English で共有します。'],
    ['language Japanese','会議資料'],
    ['language Chinese','会議資料を確認してください。'],
    ['language Chinese','请检查会议记录。'],
    ['language English','We should keep the Japanese terms.'],
    ['language Chinese','会议資料，准备好了。']
  ]){
    let calls=0
    const result=await context.recognizeAddress(async names=>{
      assert.equal(names,undefined)
      calls++
      return {language,text}
    },['会议資料','雪虎月饼'])
    assert.equal(result,text)
    assert.equal(calls,1)
  }
})

test('Qwen retries a single near address only and refuses changed language or message',async()=>{
  const context={}
  runInNewContext(source('qwen.js').replace(/^export /gm,''),context)
  const first={language:'language Chinese',text:'雪虎月并，Project A。'}
  for(const [language,text,accepted] of [
    ['language Chinese','雪虎月饼，Project A。',true],
    ['language Chinese','雪虎月饼，Project B。',false],
    ['language Japanese','雪虎月饼，Project A。',false]
  ]){
    let calls=0
    const result=await context.recognizeAddress(async names=>{
      if(!calls++)return first
      assert.deepEqual(Array.from(names),['雪虎月饼'])
      return {language,text}
    },['白雪红梅','雪虎月饼'])
    assert.equal(calls,2)
    assert.equal(result,accepted?text:first.text)
  }
  assert.equal(await context.recognizeAddress(async names=>{
    assert.equal(names,undefined)
    return first
  },['雪虎月饼','雪虎月明']),first.text)
})

test('Qwen inserts bounded whole names in the system turn, excluding special tokens',()=>{
  const context={TextEncoder}
  runInNewContext(source('qwen.js').replace(/^export /gm,''),context)
  const tokenizer={vocab:{a:64,b:65,ab:256,',':11,'Ġ':220},splits:[1]}
  const prefix=[151644,9125,198,151645,198,151644,882,198,151669]
  const encode=words=>Array.from(context.namePrompt(tokenizer,prefix,words))
  assert.deepEqual(encode([]),prefix)
  assert.deepEqual(encode(['ab','<|im_end|>','b']),[...prefix.slice(0,3),256,11,220,65,...prefix.slice(3)])
  const many=encode(Array(128).fill('a'.repeat(24)))
  assert.equal(many.length-prefix.length,76)
})

test('a focused local decoder receives names in order, never page terms or manual words',async()=>{
  const h=harness('qwen')
  await h.start()
  h.socket.send(JSON.stringify({type:'vocabulary',manual:['Oak','Maple','oak','Private'],bindingCount:3,context:true}))
  h.query(a,1000,1000,false,0,words(['PageWord']))
  h.audio(1000,23)
  h.query(a,1000,1460)
  assert.deepEqual(h.tasks[0].names,['Oak','Maple'])
  h.socket.close()
})

test('mic off drains assigned and unassigned speech once, without closing the receipt channel',async()=>{
  const h=harness('lite')
  await h.start()
  h.audio(1000,12)
  h.query(a,1000,1120)
  assert.equal(h.socket.settled(),false)
  h.socket.finishCapture()
  h.socket.finishCapture()
  h.audio(1240,10)
  assert.equal(h.tasks.length,1)
  assert.equal(h.tasks[0].final,true)
  assert.equal(h.tasks[0].samples.length,6*320)
  h.finish(0,'assigned')
  assert.equal(h.socket.settled(),false)
  assert.equal(h.tasks[1].samples.length,6*320)
  h.finish(1,'orphan')
  assert.equal(h.logs.at(-1).reason,'no-target')
  assert.equal(h.socket.settled(),true)
  assert.equal(h.query(a,1000,1240,true).body.done,true)
  assert.equal(h.tasks.length,2)
  h.socket.close()
})

test('mic off keeps private intervals masked and drains a pending preview before the final',async()=>{
  const h=harness('lite')
  await h.start()
  h.audio(1000,20)
  h.query(a,1000,1400)
  h.query(b,1400,1400,false,0,undefined,{'X-TD-Mode':'sensitive'})
  h.audio(1400,12,()=>-.25)
  h.socket.finishCapture()
  assert.equal(h.tasks[0].final,false)
  h.finish(0,'draft')
  assert.equal(h.socket.settled(),false)
  assert.equal(h.tasks[1].final,true)
  assert.ok(h.tasks[1].samples.every(v=>v>0))
  h.finish(1,'final')
  assert.equal(h.socket.settled(),true)
  assert.equal(h.tasks.length,2)
  h.socket.close()
})

test('prepared worker ownership transfers only on successful adoption',async()=>{
  const h=harness('lite')
  await h.start()
  const old=h.worker
  const controller=new AbortController()
  const pending=h.engine.prepare(()=>{},controller.signal,'qwen')
  const worker=h.worker
  worker.emit({type:'ready'})
  const prepared=await pending
  h.audio(1000,6)
  assert.equal(h.socket.adoptPrepared('qwen',prepared),false)
  assert.equal(old.terminated,false)
  assert.equal(worker.terminated,false)
  h.now=4000
  assert.equal(h.socket.adoptPrepared('qwen',prepared),false)
  old.emit({type:'result',id:h.tasks[0].id,text:'old'})
  assert.equal(h.socket.adoptPrepared('whisper-tiny',prepared),false)
  assert.equal(h.socket.adoptPrepared('qwen',prepared),true)
  assert.equal(old.terminated,true)
  controller.abort()
  prepared.close()
  assert.throws(()=>prepared.connect())
  assert.equal(worker.terminated,false)
  h.audio(4000,6)
  h.socket.finishCapture()
  h.finish(1,'new')
  assert.equal(h.socket.settled(),true)
  h.socket.close()
  assert.equal(worker.terminated,true)
})

test('a probe decoder can take over only between utterances without replacing the session',async()=>{
  const h=harness('lite')
  await h.start()
  const first=h.worker
  const next=new first.constructor(new URL('https://example.test/dictation/worker.js'),{type:'module'})
  assert.equal(h.socket.adopt('whisper-tiny',next),true)
  assert.ok(first.terminated)
  assert.equal(h.events.filter(e=>e.type==='ready').length,1)
  h.audio(1000,12)
  assert.equal(h.socket.adopt('lite',first),false)
  assert.equal(next.terminated,false)
  h.socket.close()
  assert.ok(next.terminated)
})

test('native mode checks the fixed loopback service and streams PCM without credentials',async()=>{
  const calls=[]
  const h=harness('native',{AbortSignal,AbortController,fetch:async(url,init)=>{
    calls.push({url,init})
    return {ok:true,json:async()=>url.endsWith('/health')?
      {service:'otoji-native',ok:true,gpu:'Metal',model:'Whisper Small'}:{text:' native sentence '}}
  }})
  const ready=await h.pending
  assert.equal(ready.model,'native')
  const worker=h.engine.nativeDecoder()
  let packet
  worker.onmessage=({data})=>{packet=data}
  await worker.postMessage({type:'prepare'})
  await worker.postMessage({type:'decode',id:42,samples:new Float32Array([-1,0,1])})
  assert.equal(packet.text,'native sentence')
  assert.equal(packet.id,42)
  assert.deepEqual([...calls.at(-1).init.body],[-32768,0,32767])
  assert.equal(calls.at(-1).url,'http://127.0.0.1:17866/decode')
  assert.ok(calls.every(c=>c.init.redirect==='error' && c.init.credentials==='omit'))
  worker.terminate()
  ready.close()
})
test('native decoder never falls back to remote recognition on an unexpected identity',async()=>{
  const h=harness('native',{AbortSignal,AbortController,fetch:async()=>({ok:true,json:async()=>({ok:true})})})
  await assert.rejects(h.pending,/Metal/)
  assert.equal(h.worker,undefined)
})

for (const [mode,port,model] of [
  ['native-qwen-q4',17870,'Qwen3-ASR 0.6B Q4'],
  ['native-qwen-17-q4',17871,'Qwen3-ASR 1.7B Q4']
]) test(mode+' pins health, preparation and PCM to the matching Q4 service',async()=>{
  const base='http://127.0.0.1:'+port
  const calls=[]
  let identity=model
  const h=harness(mode,{AbortSignal,AbortController,fetch:async(url,init)=>{
    calls.push({url,init})
    return {ok:true,json:async()=>url.endsWith('/health')?
      {service:'otoji-native',ok:true,gpu:'Metal',prepare:true,model:identity}:
      url.endsWith('/prepare')?{ok:true}:{text:'保留原文'}}
  }})
  const ready=await h.pending
  assert.equal(ready.model,mode)
  assert.equal(h.worker,undefined)
  ready.close()
  assert.deepEqual(calls.map(c=>c.url),[base+'/health',base+'/prepare'])
  assert.equal(calls[1].init.body.byteLength,0)
  calls.length=0
  const decoder=h.engine.nativeDecoder(mode)
  const packets=[]
  decoder.onmessage=({data})=>packets.push(data)
  await decoder.postMessage({type:'prepare'})
  await decoder.postMessage({type:'decode',id:2,samples:new Float32Array([0,.25])})
  assert.equal(packets.at(-1).text,'保留原文')
  assert.deepEqual([...calls.at(-1).init.body],[0,8192])
  identity='Qwen3-ASR 0.6B'
  await decoder.postMessage({type:'prepare'})
  assert.equal(packets.at(-1).type,'error')
  await decoder.postMessage({type:'decode',id:3,samples:new Float32Array([.5])})
  assert.deepEqual(calls.map(c=>c.url),[base+'/health',base+'/prepare',base+'/decode',base+'/health'])
  assert.ok(calls.every(c=>c.init.redirect==='error' && c.init.credentials==='omit'))
  decoder.terminate()
})

test('unknown native modes do not fall back to another decoder',async()=>{
  const h=harness('native-qwen-unknown')
  await assert.rejects(h.pending,/未知本机模型/)
  assert.equal(h.worker,undefined)
})

test('native Qwen explicitly prepares Metal with an empty request after identity verification',async()=>{
  const calls=[]
  const h=harness('native-qwen',{AbortSignal,AbortController,fetch:async(url,init)=>{
    calls.push([url,init.method,init.body?.byteLength])
    return {ok:true,json:async()=>({service:'otoji-native',ok:true,gpu:'Metal',prepare:true,model:'Qwen3-ASR 0.6B'})}
  }})
  const ready=await h.pending
  ready.close()
  assert.deepEqual(calls,[['http://127.0.0.1:17869/health',undefined,undefined],['http://127.0.0.1:17869/prepare','POST',0]])
})

test('native Qwen uses its own pinned endpoint and rejects a Whisper identity',async()=>{
  for(const model of ['Qwen3-ASR 0.6B','Whisper Small']){
    const calls=[]
    const h=harness('native-qwen',{AbortSignal,AbortController,fetch:async url=>{
      calls.push(url)
      return {ok:true,json:async()=>({service:'otoji-native',ok:true,gpu:'Metal',model})}
    }})
    if(model==='Whisper Small')await assert.rejects(h.pending,/Metal/)
    else {
      const ready=await h.pending
      assert.equal(ready.model,'native-qwen')
      ready.close()
    }
    assert.deepEqual(calls,['http://127.0.0.1:17869/health'])
    assert.equal(h.worker,undefined)
  }
})

test('reopening before the last decode completes keeps both recordings',async()=>{
  const h=harness('lite')
  await h.start()
  h.audio(1000,12)
  h.socket.finishCapture()
  h.socket.resumeCapture()
  h.audio(2000,12)
  h.socket.finishCapture()
  h.finish(0,'first')
  h.finish(1,'second')
  assert.equal(h.tasks.length,2)
  assert.equal(h.socket.settled(),true)
  h.socket.close()
})

// A fake native-qwen service that enforces the /stream contract of
// native-qwen/STREAMING.md and records every sample it receives.
function fakeQwen({stream=1,fail=()=>false}={}){
  const calls=[], sessions=new Map(), received=new Map(), closed=[]
  const fetch=async(url,init)=>{
    calls.push({url,init})
    const u=new URL(url), body=init.body
    const reply=(data,status=200)=>({ok:status===200,status,json:async()=>data})
    if(u.pathname==='/health')return reply({service:'otoji-native',ok:true,gpu:'Metal',prepare:true,model:'Qwen3-ASR 0.6B',...(stream&&{stream})})
    if(u.pathname==='/prepare')return reply({ok:true})
    if(u.pathname==='/decode')return reply({text:' legacy '+body.length+' '})
    const id=u.searchParams.get('session')
    assert.match(id,/^[0-9a-f]{32}$/)
    assert.equal(init.credentials,'omit')
    if(u.pathname==='/stream/cancel'){closed.push(id);sessions.delete(id);return reply({},204)}
    assert.equal(u.pathname,'/stream')
    if(fail(u))return reply({},500)
    const seq=Number(u.searchParams.get('seq')), offset=Number(u.searchParams.get('offset')), last=u.searchParams.get('final')==='1'
    const s=sessions.get(id) ?? (seq===0 && offset===0 ? {seq:0,offset:0,words:0} : null)
    if(!s || s.seq!==seq || s.offset!==offset)return reply({},409)
    sessions.set(id,s)
    s.seq++
    s.offset+=body.length
    received.set(id,[...(received.get(id)||[]),...body])
    if(last){sessions.delete(id);closed.push(id);return reply({text:'final '+s.offset,stable:'',revision:s.seq,final:true})}
    s.words=Math.floor(s.offset/8000)
    return reply({text:Array.from({length:s.words},(_,i)=>'w'+i).join(' '),stable:'',revision:s.seq,final:false})
  }
  return {fetch,calls,sessions,received,closed}
}

test('incremental native Qwen is opt-in and negotiated, otherwise packets and /decode stay legacy',async()=>{
  for(const [incremental,stream,expected] of [[false,1,false],[true,0,false],[true,1,true]]){
    const fake=fakeQwen({stream})
    const context={AbortSignal,AbortController,fetch:fake.fetch,crypto:webcrypto,document:new EventTarget(),URL,queueMicrotask,CustomEvent,DOMException,TextDecoder,atob,Date}
    runInNewContext(engine,context)
    const decoder=context.TabDictationBrowser.nativeDecoder('native-qwen',{incremental})
    const packets=[]
    decoder.onmessage=({data})=>packets.push(data)
    assert.equal(decoder.incremental,false)
    await decoder.postMessage({type:'prepare'})
    assert.equal(decoder.incremental,expected)
    await decoder.postMessage({type:'decode',id:1,samples:new Float32Array(4),final:false,stream:{key:'k:0',start:0,end:4}})
    assert.equal(fake.calls.at(-1).url.split('?')[0],'http://127.0.0.1:17869/'+(expected?'stream':'decode'))
    assert.equal(packets.at(-1).whole,expected||undefined)
    decoder.terminate()
  }
  // A worker without negotiation never receives the utterance range.
  const h=harness()
  await h.start()
  h.query(a,1000,1000)
  h.audio(1000,23)
  h.query(a,1000,1460)
  assert.ok(h.tasks.length)
  assert.ok(h.tasks.every(t=>!('stream' in t)))
})

function directDecoder(fake){
  const context={AbortSignal,AbortController,fetch:fake.fetch,crypto:webcrypto,document:new EventTarget(),URL,queueMicrotask,CustomEvent,DOMException,TextDecoder,atob,Date}
  runInNewContext(engine,context)
  const decoder=context.TabDictationBrowser.nativeDecoder('native-qwen',{incremental:true})
  const packets=[]
  decoder.onmessage=({data})=>data.type==='result' && packets.push(data)
  const fill=(n,v=.5)=>new Float32Array(n).fill(v)
  return {decoder,packets,fill}
}

test('incremental drafts send only new samples, a short tail and a final flush',async()=>{
  const fake=fakeQwen()
  const {decoder,packets,fill}=directDecoder(fake)
  await decoder.postMessage({type:'prepare'})
  // Utterance at absolute samples 1000..: drafts are rolling windows.
  await decoder.postMessage({type:'decode',id:1,samples:fill(9000),final:false,stream:{key:'t:0',start:1000,end:10000}})
  await decoder.postMessage({type:'decode',id:2,samples:fill(9000),final:false,stream:{key:'t:0',start:1000,end:17000}})
  await decoder.postMessage({type:'decode',id:3,samples:fill(16001),final:true,stream:{key:'t:0',start:1000,end:17001}})
  const streamed=fake.calls.filter(c=>c.url.includes('/stream?'))
  assert.deepEqual(streamed.map(c=>c.init.body.length),[9000,7000,1])
  assert.deepEqual([...fake.received.values()].map(r=>r.length),[16001])
  assert.deepEqual(packets.map(p=>[p.id,p.text,p.whole]),[[1,'w0',true],[2,'w0 w1',true],[3,'final 16001',true]])
  assert.equal(fake.calls.some(c=>c.url.includes('/decode')),false)
  // Duplicate drafts with no new samples cost no request.
  await decoder.postMessage({type:'decode',id:4,samples:fill(10),final:false,stream:{key:'u:0',start:0,end:10}})
  const before=fake.calls.length
  await decoder.postMessage({type:'decode',id:5,samples:fill(10),final:false,stream:{key:'u:0',start:0,end:10}})
  assert.equal(fake.calls.length,before)
  assert.equal(packets.at(-1).id,5)
  decoder.terminate()
})

test('gaps and failures fall back to one legacy decode without double delivery',async()=>{
  // Window starts after the utterance start: no session, legacy rolling draft.
  {
    const fake=fakeQwen()
    const {decoder,packets,fill}=directDecoder(fake)
    await decoder.postMessage({type:'prepare'})
    await decoder.postMessage({type:'decode',id:1,samples:fill(100),final:false,stream:{key:'g:0',start:0,end:500}})
    assert.deepEqual(packets.map(p=>[p.text,p.whole]),[['legacy 100',undefined]])
    decoder.terminate()
  }
  // A skipped stretch after a session started cancels it; the final decodes once.
  {
    const fake=fakeQwen()
    const {decoder,packets,fill}=directDecoder(fake)
    await decoder.postMessage({type:'prepare'})
    await decoder.postMessage({type:'decode',id:1,samples:fill(100),final:false,stream:{key:'g:0',start:0,end:100}})
    await decoder.postMessage({type:'decode',id:2,samples:fill(100),final:false,stream:{key:'g:0',start:0,end:300}})
    await decoder.postMessage({type:'decode',id:3,samples:fill(300),final:true,stream:{key:'g:0',start:0,end:300}})
    assert.equal(fake.closed.length,1)
    assert.deepEqual(packets.map(p=>[p.id,p.text]),[[1,''],[2,'legacy 100'],[3,'legacy 300']])
    decoder.terminate()
  }
  // A failing final stream request is decoded once via /decode.
  {
    const fake=fakeQwen({fail:u=>u.searchParams.get('final')==='1'})
    const {decoder,packets,fill}=directDecoder(fake)
    await decoder.postMessage({type:'prepare'})
    await decoder.postMessage({type:'decode',id:1,samples:fill(100),final:false,stream:{key:'f:0',start:0,end:100}})
    await decoder.postMessage({type:'decode',id:2,samples:fill(150),final:true,stream:{key:'f:0',start:0,end:150}})
    assert.deepEqual(packets.map(p=>[p.id,p.text,p.whole]),[[1,'',true],[2,'legacy 150',undefined]])
    assert.equal(fake.calls.filter(c=>c.url.includes('/decode')).length,1)
    assert.equal(fake.closed.length,1)
    decoder.terminate()
  }
  // A failing draft replies once, empty, and later drafts use the legacy path.
  {
    let n=0
    const fake=fakeQwen({fail:()=>++n===2})
    const {decoder,packets,fill}=directDecoder(fake)
    await decoder.postMessage({type:'prepare'})
    await decoder.postMessage({type:'decode',id:1,samples:fill(100),final:false,stream:{key:'d:0',start:0,end:100}})
    await decoder.postMessage({type:'decode',id:2,samples:fill(200),final:false,stream:{key:'d:0',start:0,end:200}})
    await decoder.postMessage({type:'decode',id:3,samples:fill(300),final:false,stream:{key:'d:0',start:0,end:300}})
    assert.deepEqual(packets.map(p=>[p.id,p.text,p.whole]),[[1,'',true],[2,'',true],[3,'legacy 300',undefined]])
    decoder.terminate()
  }
})

test('terminate cancels open sessions and no reply follows',async()=>{
  const fake=fakeQwen()
  const {decoder,packets,fill}=directDecoder(fake)
  await decoder.postMessage({type:'prepare'})
  for(let i=0;i<10;i++)await decoder.postMessage({type:'decode',id:i,samples:fill(10),final:false,stream:{key:'s:'+i,start:0,end:10}})
  // Client-side sessions are bounded; the oldest are cancelled.
  assert.equal(fake.closed.length,2)
  decoder.terminate()
  assert.equal(fake.calls.filter(c=>c.url.includes('/stream/cancel')).length,10)
  const count=packets.length
  await decoder.postMessage({type:'decode',id:99,samples:fill(10),final:true,stream:{key:'s:9',start:0,end:10}})
  assert.equal(packets.length,count)
})

test('repeated long speech through the queue streams every sample exactly once',async()=>{
  const fake=fakeQwen()
  const h=harness('native-qwen',{AbortSignal,AbortController,fetch:fake.fetch,prepareOptions:{incremental:true}})
  await h.start()
  h.query(a,1000,1000)
  let t=1000
  const speak=async frames=>{
    for(let i=0;i<frames;i+=10){
      h.query(a,1000,t)
      h.audio(t,10)
      t+=200
      for(let k=0;k<4;k++)await settled()
    }
  }
  const quiet=async frames=>{
    for(let i=0;i<frames;i+=10){
      h.query(a,1000,t)
      h.audio(t,10,()=>0)
      t+=200
      for(let k=0;k<4;k++)await settled()
    }
  }
  await speak(150)
  // Streamed drafts are visible but never part of the finalized prefix that
  // commands and auto-send act on.
  const draft=h.query(a,1000,t).body
  assert.match(draft.text,/^w0 w1/)
  assert.equal(draft.finalLength,0)
  await speak(100)
  await quiet(30)
  await speak(250)
  await quiet(30)
  const streams=fake.calls.filter(c=>c.url.includes('/stream?'))
  assert.ok(streams.length>4,'drafts streamed')
  assert.equal(fake.calls.filter(c=>c.url.includes('/decode')).length,0)
  // Two utterances, two sessions, each closed by its final flush.
  assert.equal(fake.received.size,2)
  assert.equal(fake.closed.length,2)
  for(const samples of fake.received.values()){
    // Every request continued at the previous offset (else the fake answers
    // 409 and the queue would fall back to /decode), so no prefix was resent.
    assert.ok(samples.length>=16000*5 && samples.length<16000*5.6,String(samples.length))
  }
  const log=h.logs.at(-1)
  assert.equal(log.sentences.length,2)
  assert.ok(log.sentences.every(s=>/^final \d+$/.test(s)),JSON.stringify(log.sentences))
  assert.equal(log.finalized,2)
  h.socket.close()
})

test('stream metrics use the injected clock, count only changed drafts and carry no text',async()=>{
  let ticks=0
  const h=harness('lite',{performance:{now:()=>++ticks*10}})
  await h.start()
  h.query(a,1000,1000)
  h.audio(1000,23)
  h.query(a,1000,1460)
  assert.equal(h.tasks[0].final,false)
  h.now=1600
  h.finish(0,'hello')
  h.audio(1460,40)
  h.query(a,1000,2260)
  const drafts=h.tasks.filter(t=>!t.final)
  assert.ok(drafts.length>=2)
  h.now=2300
  h.finish(1,'hello')          // unchanged: not a new draft
  h.audio(2260,40)
  h.query(a,1000,3060)
  h.now=3100
  h.finish(h.tasks.length-1,'hello world')
  h.query(a,1000,3060,true)
  h.audio(3060,20,()=>0)
  const final=h.tasks.findIndex(t=>t.final)
  assert.ok(final>0)
  h.now=4000
  h.finish(final,'hello world.')
  const metrics=h.events.filter(e=>e.type==='stream-metrics')
  assert.equal(metrics.length,1)
  const m=metrics[0]
  assert.equal(m.elapsedMs,h.tasks.length*10)
  assert.equal(m.firstDraftMs,600)
  assert.equal(m.drafts,2)
  assert.equal(m.draftGapMs,1500)
  assert.ok(m.finalMs>0 && m.finalMs<1000,String(m.finalMs))
  assert.deepEqual(Object.keys(m).sort(),['audioMs','draftGapMs','drafts','elapsedMs','finalMs','firstDraftMs','type'])
  // A cancelled session emits nothing further.
  h.socket.close()
  assert.equal(h.events.filter(e=>e.type==='stream-metrics').length,1)
})

test('semantic holds defer silence but explicit release still flushes',async()=>{
  let resets=0
  const h=harness('lite',{otojiTurn:{hold:()=>true,reset(){resets++}}})
  await h.start()
  const t=1790000000000
  h.now=t
  h.query(a,t,t)
  h.audio(t,14,s=>s<t+60?.25:0)
  h.query(a,t,t+280)
  assert.equal(h.tasks.length,0)
  h.query(a,t,t+280,true)
  assert.equal(h.tasks[0].final,true)
  assert.ok(resets>0)
})

test('live captions respect focus masks and require a known target',async()=>{
  for(const headers of [identity,{}, {...identity,'X-TD-Mode':'sensitive'}, {...identity,'X-TD-Mode':'paused'}]){
    const h=harness('lite')
    let n=0
    await h.start({caption:pcm=>n+=pcm.length})
    const t=1790000000000
    h.now=t
    h.query(a,t,t,false,0,null,headers)
    h.audio(t,5)
    h.query(a,t,t+100,false,0,null,headers)
    assert.equal(n,headers===identity?1600:0)
  }
})
