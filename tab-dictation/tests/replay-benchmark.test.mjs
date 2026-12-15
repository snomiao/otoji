import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const code = await readFile(new URL('../public/replay-benchmark.js', import.meta.url), 'utf8')
const sample = new Int16Array([-32768, 0, 16384])
function setup(overrides = {}) {
  const window = {}
  const env = {
    window, navigator:{}, document:{ baseURI:'https://jr.example/otoji/' },
    location:{ origin:'https://jr.example' }, performance:{ now:() => 0 },
    URL, FormData, Blob, TextEncoder, Int16Array, AbortController, setTimeout, clearTimeout,
    ...overrides,
  }
  vm.runInNewContext(code, env)
  return window.OtojiBenchmark.run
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
  const run = setup({ Worker })
  const options = { cacheBrowserModel:async (signal, progress, mode) => events.push('cache ' + mode) }
  const [first, second] = await Promise.all([
    run({mode:'browser-lite'}, sample, null, options),
    run({mode:'lite'}, sample, null, {...options, inBrowser:true}),
  ])
  assert.equal(first.text, 'test')
  assert.equal(second.text, 'test')
  assert.deepEqual(events, Array(2).fill(['cache lite','worker','lite','release']).flat())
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
