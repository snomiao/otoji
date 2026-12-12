// Run the actual isolated userscript functions with synthetic manager storage.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {webcrypto as crypto} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const client = readFileSync(new URL('../client.user.js', import.meta.url), 'utf8')
const relay = readFileSync(new URL('../browser/relay.js', import.meta.url), 'utf8')
function section(start, end) {
  const a = client.indexOf(start), b = client.indexOf(end, a)
  assert.ok(a >= 0 && b > a)
  return client.slice(a,b)
}
const codec = section('  const decoder = new TextDecoder()', '  // The hosted build')
const words = section('  function rankPages(', '  let monitoring')
const key = '5f'.repeat(24)
const env = {crypto, TextEncoder, TextDecoder, atob, btoa, encoder:new TextEncoder()}
const plain = v => JSON.parse(JSON.stringify(v))

function manager() {
  const values = new Map(), events = new Map(), log = []
  let next = 0
  function change(name, value) {
    const previous = values.get(name)
    if (value === undefined) values.delete(name)
    else values.set(name, value)
    log.push(JSON.stringify({name,value}))
    for (const [field, listener] of events.values()) {
      if (field === name) queueMicrotask(() => listener(name, previous, value, true))
    }
  }
  return {log, values, events,
    GM_getValue:(name, fallback) => structuredClone(values.get(name) ?? fallback),
    GM_setValue:change, GM_deleteValue:name => change(name),
    GM_addValueChangeListener:(name, callback) => {
      events.set(++next, [name,callback])
      return next
    },
    GM_removeValueChangeListener:n => events.delete(n)
  }
}

test('different pages under one origin share frequencies, rescan replaces rather than accumulating', async () => {
  const store = manager()
  const slice = {key}
  const location = {origin:'https://first.example', pathname:'/first'}
  const state = {...env, ...store, session:key, SITES:'sites', location, useContext:true, scope:'site',
    active:slice, topK:2, local:false, now:Date.now, document:{hidden:false, hasFocus:()=>true}}
  const site = runInNewContext(codec + '\n' + words + '\n;siteWords',state)
  const a = [['GalaxyFjord',2],['小茉藍',1]]
  assert.deepEqual(plain(await site(slice,a)),a)
  assert.deepEqual(plain(await site(slice,a)),a)
  location.pathname = '/next'
  const b = [['GalaxyFjord',1],['小茉藍',5],['NimbusZebra',1]]
  const totals = [['小茉藍',6],['GalaxyFjord',3],['NimbusZebra',1]]
  assert.deepEqual(plain(await site(slice,b)),totals)
  const scan = runInNewContext('updateWords', state)
  state.pageWords = () => b
  await scan(slice)
  assert.deepEqual(JSON.parse(Buffer.from(slice.terms,'base64').toString()), ['小茉藍','GalaxyFjord'])
  assert.deepEqual(plain(await site(slice,[])),a)
  for (const origin of ['http://first.example', 'https://first.example:444', 'https://second.example']) {
    location.origin = origin
    assert.deepEqual(plain(await site(slice,b)),[['小茉藍',5],['GalaxyFjord',1],['NimbusZebra',1]])
  }
  assert.doesNotMatch(store.log.join(''),/GalaxyFjord|小茉藍|NimbusZebra|first\.example|second\.example/)
})

test('two concurrent encrypted request/reply pairs deliver only to their target', async () => {
  const store = manager()
  const doc = new EventTarget()
  const session = {value:key}
  const makeRelay = (local, document) => {
    let sequence = 0
    const context = {...env, ...store, document, CustomEvent,
      clearTimeout, setTimeout:(fn,t) => t >= 4000 ? setTimeout(fn,t).unref() : setTimeout(fn,t)}
    const create = runInNewContext(codec + '\n' + relay + '\n;createRelay', context)
    return create(local, () => session.value, () => (++sequence).toString(16).padStart(32,'0'))
  }
  const microphone = makeRelay(true,doc)
  const send = makeRelay(false,new EventTarget())
  doc.addEventListener('tab-dictation:request', e => {
    const q = JSON.parse(e.detail)
    assert.equal(q.path,'/tick')
    const result = {status:200,body:{text:'private-result-' + q.headers.name}}
    doc.dispatchEvent(new CustomEvent('tab-dictation.reply.'+q.ticket,{detail:JSON.stringify(result)}))
  })
  function tick(name) {
    return new Promise(resolve => send('/tick',key,{name},(status, body)=>resolve([status,body?.text])))
  }
  assert.deepEqual(await Promise.all([tick('DraftAlpha'),tick('DraftBeta')]),
    [[200,'private-result-DraftAlpha'],[200,'private-result-DraftBeta']])
  assert.doesNotMatch(store.log.join(''),/DraftAlpha|DraftBeta|private-result|\/tick/)
  assert.equal(store.events.size,2)
  microphone.reset()
  assert.equal(store.values.size,0)
})

test('modified ciphertext and replies copied to a different ticket are rejected', async () => {
  const api = runInNewContext(codec + '\n;({seal,openBox,keyFor})', env)
  const k = await api.keyFor(key)
  assert.equal(k.algorithm.length, 256)
  assert.equal(k.extractable, false)
  const msg = await api.seal(k, 'ticket-a', {text:'temporary'})
  await assert.rejects(api.openBox(k,'ticket-b',msg))
  await assert.rejects(api.openBox(await api.keyFor('1a'.repeat(24)),'ticket-a',msg))
  const first = msg.data[0] === 'A' ? 'B' : 'A'
  await assert.rejects(api.openBox(k,'ticket-a',{...msg,data:first + msg.data.slice(1)}))
})

test('a lost manager change event recovers the encrypted reply from storage', {timeout:5000}, async () => {
  const store = manager()
  const timers = new Map()
  const ticket = 'd'.repeat(32)
  const box = 'tab-dictation.reply.' + ticket
  const ctx = {...env, ...store,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn },
    clearTimeout:fn => timers.delete(fn)
  }
  const api = runInNewContext(codec + '\n' + relay + '\n;({createRelay,keyFor,seal})', ctx)
  const send = api.createRelay(false, () => key, () => ticket)
  const body = {text:'late correction', version:2, done:true}
  const saved = await api.seal(await api.keyFor(key), box, {status:200, body})
  const received = Promise.withResolvers()
  await send('/release', key, {}, (status, value) => received.resolve([status, value]))
  // Simulate GM storage succeeding while the corresponding listener never fires.
  store.values.set(box, saved)
  const [deadline] = [...timers].sort((a,b) => b[1] - a[1])[0]
  deadline()
  assert.deepEqual(plain(await received.promise), [200, body])
  assert.equal(store.values.has(box), false)
  assert.equal(store.events.size, 0)
  assert.equal(timers.size, 0)
})
