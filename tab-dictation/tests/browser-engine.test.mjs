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

function harness() {
  const document = new EventTarget()
  document.baseURI = 'https://example.test/dictation/'
  const controller = new AbortController()
  const events = [], tasks = [], progress = [], errors = []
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
      if (message.type === 'prepare') return
      assert.equal(message.type, 'decode')
      assert.equal(transfer[0], message.samples.buffer)
      tasks.push(structuredClone(message, {transfer}))
    }
    terminate() { this.terminated = true }
    emit(data) { this.onmessage?.({ data }) }
  }
  const context = { document, Worker, URL, queueMicrotask, CustomEvent, DOMException,
    Date:{ now:() => now }, crypto:webcrypto, TextDecoder, atob }
  runInNewContext(engine, context)
  const pending = context.TabDictationBrowser.prepare(message => progress.push(message), controller.signal)
  return {
    worker, tasks, pending, controller, events, progress, errors,
    get socket() { return socket },
    set now(value) { now = value },
    async start() {
      worker.emit({ type:'progress', message:'本地识别' })
      worker.emit({ type:'ready' })
      const ready = await pending
      socket = ready.connect()
      socket.onmessage = e => events.push(JSON.parse(e.data))
      socket.onerror = e => errors.push(e.message)
      await Promise.resolve()
      return ready
    },
    audio(start, count, signal = () => .25) {
      for (let i = 0; i < count; i++) {
        const stamp = start + i * 20
        const frame = new DataView(new ArrayBuffer(648))
        frame.setFloat64(0, stamp, true)
        for (let j = 0; j < 320; j++) frame.setInt16(8 + j * 2, signal(stamp + j / 16) * 32768, true)
        now = stamp + 20
        socket.send(frame.buffer)
      }
    },
    query(key, start, at, release = false, version = 0, raw) {
      const ticket = (++counter).toString(16).padStart(32, '0')
      const headers = {
        'X-TD-Target':key, 'X-TD-Start':String(start), 'X-TD-At':String(at),
        'X-TD-Version':String(version), 'X-TD-Words':raw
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
  assert.deepEqual(h.events.at(-1), { type:'status', target:true, speech:true })
  h.controller.abort()
  assert.equal(h.socket.readyState, 3)
  assert.equal(h.worker.terminated, true)
  assert.equal(h.query(a, 1000, 1420), undefined)
  h.finish(0, 'late result')
  ready.close()
  assert.equal(h.errors.length, 0)
})

test('worker cancellation and startup errors reject before the microphone starts', async () => {
  const stopped = harness()
  stopped.controller.abort()
  await assert.rejects(stopped.pending, {name:'AbortError'})
  assert.ok(stopped.worker.terminated)
  const failed = harness()
  failed.worker.emit({ type:'error', message:'模型不可用' })
  await assert.rejects(failed.pending, /模型不可用/)
  assert.ok(failed.worker.terminated)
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
  assert.deepEqual(view.hotwords, ['Otoji', 'Kaka', 'NimbusZebra', '張凌嶸'])
  h.audio(1000, 23)
  h.query(a, 1000, 1460)
  assert.equal(h.tasks[0].final, false)
  h.finish(0, 'o to ji')
  const draft = h.query(a, 1000, 1460, true).body
  assert.equal(draft.text, 'Otoji')
  assert.equal(draft.version, 1)
  assert.equal(h.tasks[1].final, true)
  assert.deepEqual(h.query(b, 1460, 1460).body.hotwords, ['Otoji', 'Kaka'])
  h.finish(1, 'o to ji 和張 凌 嶸 nimbuszebra Kakashi')
  const final = h.query(a, 1000, 1460, true, 1).body
  assert.equal(final.text, 'Otoji 和張凌嶸 NimbusZebra Kakashi')
  assert.equal(final.done, true)
  assert.equal(final.version, 2)
  assert.equal(h.query(b, 1460, 1460).body.text, null)
})

test('vocabulary is opt-in, bounded, filtered and cleared when disabled', async () => {
  const h = harness()
  await h.start()
  h.vocabulary(['OwnTerm'], false)
  assert.deepEqual(h.query(a, 1000, 1000, false, 0, words(['PrivateTerm'])).body.hotwords, ['OwnTerm'])
  h.vocabulary(['OwnTerm'], true)
  const terms = Array.from({length:85}, (_, i) => 'Name' + i)
  const view = h.query(a, 1000, 1000, false, 0, words(['<bad>', '123', null, ...terms])).body
  assert.ok(view.hotwords.length <= 48)
  assert.ok(view.hotwords.join(',').length <= 256)
  assert.deepEqual(view.hotwords.slice(0, 3), ['OwnTerm', 'Name0', 'Name1'])
  h.vocabulary([], false)
  assert.deepEqual(h.query(a, 1000, 1000).body.hotwords, [])
  h.vocabulary([], true)
  assert.deepEqual(h.query(a, 1000, 1000, false, 0, '!invalid').body.hotwords, [])
})

test('unconfirmed audio, stale heartbeat, invalid focus and silent intervals are dropped', async () => {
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
  assert.equal(h.tasks.length, 0)
  h.now = 50000
  assert.equal(h.query(a, 1240, 2920).status, 410)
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

test('module worker pads utterance boundaries with silence and ignores noise-only labels', async () => {
  const sent = []
  const self = { postMessage: message => sent.push(message) }
  let seen
  // Replace just the external provider import with a deterministic test double.
  runInNewContext(source('worker.js').replace(/^import .*$/m, ''), {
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
