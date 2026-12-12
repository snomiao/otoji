import assert from 'node:assert/strict'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import worker from '../worker/index.mjs'

const source = readFileSync(new URL('../public/polish.js', import.meta.url), 'utf8')
  .replace(/\}\)\(\);?\s*$/, 'window.testing = {address, publicTerms, conversations}\n})()')
const endpoint = 'https://proofreader.account.workers.dev/polish'
const token = randomBytes(32).toString('base64url')
const now = 120000

function load(bindings = {}) {
  const window = {}
  runInNewContext(source, {
    URL, window, AbortController, TextEncoder, Date: { now: () => now }, ...bindings,
  })
  return window.testing
}

function log(text, fields = {}) {
  return {
    type: 'log', tab: 'a'.repeat(16), page: 'b'.repeat(32), site: 'private.example',
    start: now, field: 'textarea', text, delivered: text, sentences: [text],
    reason: 'written', done: true, context: ['Otoji'], ...fields,
  }
}

// Complete requests explicitly to exercise out-of-order responses without scheduling sleeps.
// A fake fetch can also ignore cancellation, as a response body can already be in flight.
function session(handler) {
  const calls = [], reports = [], timers = new Map()
  const { conversations } = load({
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    fetch(url, options) {
      const gate = Promise.withResolvers()
      const call = { url, options, data: JSON.parse(options.body), ...gate,
        answer(text) { gate.resolve(Response.json({ text })) } }
      calls.push(call)
      return handler ? handler(call) : gate.promise
    },
  })
  const agent = conversations(endpoint, token, (key, index, value) => {
    reports.push({ key, index, ...value })
  })
  return { ...agent, calls, reports, timers }
}

test('accepts only private HTTPS workers.dev endpoints and canonicalizes the path', () => {
  const { address } = load()
  assert.equal(address(' https://Proofreader.Account.workers.dev/ '), endpoint)
  assert.equal(address(endpoint), endpoint)
  for (const url of [
    null, '', 'http://proofreader.account.workers.dev/', 'https://account.workers.dev/',
    'https://account.workers.dev.evil.example/', 'https://account.workers.dev@evil.example',
    'https://user:token@proofreader.account.workers.dev/', 'https://proofreader.account.workers.dev:8443/',
    'https://other.example/polish', endpoint + '/other', endpoint + '?key=bad', endpoint + '#secret',
  ]) assert.equal(address(url), '')
})

test('filters, de-duplicates and caps visible page terms', () => {
  const { publicTerms } = load()
  const names = [...'abcdefghijklmnopqr'].map(c => 'Name' + c)
  const privateTerms = ['password', '密碼', 'apiKey', 'secret', 'user@example.org',
    'https://example.org', 'card123456', 'two words', 'x', '名'.repeat(25), null, 3]
  assert.deepEqual([...publicTerms(undefined)], [])
  assert.deepEqual([...publicTerms([...privateTerms, '東京', '東京', 'Otoji', ...names])],
    ['東京', 'Otoji', ...names.slice(0, 14)])
})

test('a page waits for its preceding edit, while other tabs and SPA routes progress independently', async () => {
  const { update, calls, reports, timers } = session()
  const otherTab = { tab: 'c'.repeat(16) }, otherRoute = { page: 'd'.repeat(32) }
  update(log('first'), 'a')
  update(log('second'), 'b')
  update(log('third', otherTab), 'c')
  update(log('fourth', otherRoute), 'd')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['first', 'third', 'fourth'])
  assert.ok(calls.every(c => !c.data.history.length))
  calls[2].answer('Fourth.')
  calls[1].answer('Third.')
  await flush()
  assert.equal(calls.length, 3)
  calls[0].answer('First.')
  await flush()
  assert.deepEqual(calls[3].data.history, [{ user: 'first', assistant: 'First.' }])
  calls[3].answer('Second.')
  await flush()
  assert.deepEqual(reports.filter(r => r.text).map(r => r.key), ['d', 'c', 'a', 'b'])
  assert.equal(timers.size, 0)
})

test('keeps undelivered, interim, pre-opt-in, invalid and private text off the network', async () => {
  const { update, calls } = session()
  const blocked = ['no-target', 'edited', 'cancelled', 'paused', 'sensitive', 'waiting']
    .map(reason => ({ reason }))
  for (const [n, fields] of [...blocked,
    { start: now - 1 }, { page: '' }, { tab: undefined }, { field: 'password' },
    { delivered: '' }, { delivered: 'par' }, { done: false }, { finalized: 0 },
  ].entries()) update(log('partial', fields), 'blocked' + n)
  for (const [n, text] of ['', '  ', '字'.repeat(513), 'x\0y', '123456', '123 456 789',
    'https://example.org', 'user@example.org', 'API key', '验证码', '密碼', '暗証番号',
    'secret key', token].entries()) update(log(text), 'private' + n)
  await flush()
  assert.equal(calls.length, 0)
})

test('sentences must be present in the acknowledged text in the same order', async () => {
  const { update, calls } = session()
  for (const [i, fields] of [
    { text: undefined, delivered: undefined },
    { text: '', delivered: '' },
    { sentences: ['unrelated'] },
    { sentences: ['second', 'first'] },
    { sentences: ['first', 'first'] },
  ].entries()) update(log('first second', fields), 'bad' + i)
  await flush()
  assert.equal(calls.length, 0)
})

test('retries snapshots only after delivery and submits newly finalized sentences exactly once', async () => {
  const { update, calls } = session()
  const partial = log('one partial', { done: false, finalized: 1, sentences: ['one', 'partial'] })
  update({ ...partial, reason: 'waiting', delivered: '' }, 'slice')
  update({ ...partial, delivered: 'one' }, 'slice')
  await flush()
  assert.equal(calls.length, 0)
  update(partial, 'slice')
  update(partial, 'slice')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['one'])
  calls[0].answer('One.')
  const final = log('one two', { finalized: 2, sentences: ['one', 'two'] })
  update(final, 'slice')
  update(final, 'slice')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['one', 'two'])
  calls[1].answer('Two.')
  await flush()
})

test('retains six successful turns at most and trims older turns to fit 32 KiB', async () => {
  for (const large of [false, true]) {
    const { update, calls } = session()
    const prior = []
    for (let i = 0; i < 9; ++i) {
      const text = large ? '𠮷'.repeat(511) + i : 'sentence ' + i
      const edit = large ? '𠮷'.repeat(767) + i : 'Sentence ' + i
      update(log(text), 'slice' + i)
      await flush()
      const { data, options, answer } = calls[i]
      assert.ok(Buffer.byteLength(options.body) <= 32768)
      assert.deepEqual(data.history, prior.slice(large ? -5 : -6))
      answer(edit)
      prior.push({ user: text, assistant: edit })
    }
    await flush()
  }
})

test('an edit cancels both running and queued work and a late answer never enters history', async () => {
  const { update, calls, reports } = session()
  const msg = log('one two', { sentences: ['one', 'two'] })
  update(msg, 'edited')
  await flush()
  update({ ...msg, reason: 'edited' }, 'edited')
  assert.equal(calls[0].options.signal.aborted, true)
  calls[0].answer('Too late.')
  update(log('new'), 'next')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['one', 'new'])
  assert.deepEqual(calls[1].data.history, [])
  calls[1].answer('New.')
  await flush()
  assert.deepEqual(reports.filter(r => r.text).map(r => r.key), ['next'])
  for (const i of [0, 1]) {
    const last = reports.findLast(r => r.key === 'edited' && r.index === i)
    assert.doesNotMatch(last.note, /正在/)
  }
})

test('closing the session suppresses a late JSON body, queued work and subsequent updates', async () => {
  const { update, calls, close, reports, timers } = session()
  const delayed = Promise.withResolvers()
  update(log('first'), 'first')
  update(log('second'), 'second')
  await flush()
  calls[0].resolve({ ok: true, json: () => delayed.promise })
  await flush()
  close()
  delayed.resolve({ text: 'Too late.' })
  update(log('third'), 'third')
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.signal.aborted, true)
  assert.ok(!reports.some(r => r.text))
  assert.equal(timers.size, 0)
})

test('a fetch timeout keeps the original and allows the next queued sentence to start', async () => {
  const { update, calls, reports, timers } = session(call => {
    const { signal } = call.options
    signal.addEventListener('abort', () => call.reject(signal.reason))
    return call.promise
  })
  update(log('first'), 'first')
  update(log('second'), 'second')
  await flush()
  const [[timeout, ms]] = timers
  assert.ok(ms > 0 && ms <= 30000)
  timeout()
  await flush()
  assert.match(reports.findLast(r => r.key === 'first').note, /保留原句/)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].data.history, [])
  calls[1].answer('Second.')
  await flush()
  assert.equal(timers.size, 0)
})

test('errors, rate limits and invalid model output preserve the original and stay out of history', async () => {
  const { update, calls, reports } = session()
  const failures = [
    [c => c.resolve(new Response(null, { status: 429 })), /请求较多/],
    [c => c.resolve(new Response(null, { status: 401 })), /口令/],
    [c => c.resolve(new Response(null, { status: 503 }))],
    [c => c.reject(new Error('private network error'))],
    [c => c.resolve(new Response('broken JSON'))],
    [c => c.resolve(Response.json({}))], [c => c.answer('<think>hidden</think>')],
    [c => c.answer('')], [c => c.answer('長'.repeat(100))], [c => c.answer(token)],
  ]
  for (const [i, [fail, expected = /保留原句/]] of failures.entries()) {
    const msg = log('keep me'), key = 'target' + i
    update(msg, key)
    await flush()
    assert.deepEqual(calls[i].data.history, [])
    fail(calls[i])
    await flush()
    assert.match(reports.at(-1).note, expected)
    assert.equal(msg.text, 'keep me')
    update(msg, key)
    await flush()
    assert.equal(calls.length, i + 1)
  }
  assert.ok(!reports.some(r => r.text))
})

test('a single page accepts at most eight queued sentences', async () => {
  const { update, calls, reports, close } = session()
  for (let i = 0; i < 9; ++i) update(log('word ' + i), 'queued' + i)
  await flush()
  assert.equal(calls.length, 1)
  assert.match(reports.findLast(r => r.key === 'queued8').note, /保留原句/)
  close()
  calls[0].answer('Late answer.')
  await flush()
  assert.equal(calls.length, 1)
})

test('a busy 32-page pool allows retry after one queue drains without replacing an active queue', async () => {
  const { update, calls, reports, close, timers } = session()
  const page = n => ({ page: n.toString(16).padStart(32, '0') })
  for (let i = 0; i < 32; ++i) update(log('page ' + i, page(i)), 'p' + i)
  const next = log('new page', page(32))
  update(next, 'p32')
  await flush()
  assert.equal(calls.length, 32)
  assert.match(reports.findLast(r => r.key === 'p32').note, /保留原句/)
  calls[0].answer('Page zero.')
  await flush()
  update(next, 'p32')
  update(log('follow up', page(31)), 'follow')
  await flush()
  assert.equal(calls.length, 33)
  assert.deepEqual(calls[32].data.history, [])
  assert.equal(calls[32].data.text, 'new page')
  calls[31].answer('Page thirty one.')
  await flush()
  assert.deepEqual(calls[33].data.history, [{ user: 'page 31', assistant: 'Page thirty one.' }])
  close()
  for (const call of calls) call.answer('Late result.')
  await flush()
  assert.equal(timers.size, 0)
})

test('mixed-script receipts keep sentence indexes intact while private sentences stay local', async () => {
  const { update, calls, reports } = session(({ data }) => Response.json({ text: data.text + '。' }))
  const sentences = ['go', 'home', '東京', '密碼', '明天']
  update(log('go home東京密碼明天', { sentences }), 'mixed')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['go', 'home', '東京', '明天'])
  assert.ok(calls.every(c => !c.options.body.includes('密碼')))
  assert.deepEqual(reports.filter(r => r.text).map(r => r.index), [0, 1, 2, 4])
  assert.match(reports.find(r => r.index === 3).note, /本地/)
})

test('dashboard and Worker interoperate using only bounded text fields and an in-memory credential', async () => {
  crypto.subtle.timingSafeEqual ??= timingSafeEqual
  const prompts = []
  const env = {
    ALLOWED_ORIGINS: 'https://otoji.org', POLISH_TOKEN: token,
    POLISH_LIMIT: { limit: () => ({ success: true }) },
    AI: { run(_model, { messages }) {
      prompts.push(JSON.parse(messages[1].content))
      return { choices: [{ finish_reason: 'stop',
        message: { content: JSON.stringify({ text: '打开 Otoji。' }) } }] }
    } },
  }
  const { update, calls, reports } = session(({ url, options }) => worker.fetch(
    new Request(url, { ...options, headers: { ...options.headers, Origin: env.ALLOWED_ORIGINS } }), env))
  const names = [...'abcdefghijklmnopqr'].map(c => 'Name' + c)
  update(log('打开 oto ji', {
    context: ['密碼', 'user@example.org', ...names],
    custom: ['PersonalTerm'], url: 'https://private.example/my-page', field: 'rich',
  }), 'target')
  await flush()
  assert.deepEqual(prompts, [{ text: '打开 oto ji', context: names.slice(0, 16), history: [] }])
  assert.equal(calls[0].url, endpoint)
  const { options } = calls[0]
  assert.equal(options.method, 'POST')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.referrerPolicy, 'no-referrer')
  assert.equal(options.redirect, 'error')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.headers.Authorization, 'Bearer ' + token)
  assert.equal(reports.at(-1).text, '打开 Otoji。')
})
