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
  const window = bindings.window || {}
  runInNewContext(source, {
    URL, window, crypto, AbortController, TextEncoder, TextDecoder, Date: { now: () => now }, ...bindings,
  })
  return { ...window.testing, ...window.TabDictationPolish }
}

function log(text, fields = {}) {
  return {
    type: 'log', target: 'test-target', tab: 'a'.repeat(16), page: 'b'.repeat(32), site: 'private.example',
    start: now, field: 'textarea', text, delivered: text, sentences: [text],
    reason: 'written', done: true, context: ['Otoji'], ...fields,
  }
}

// Complete requests explicitly to exercise out-of-order responses without scheduling sleeps.
// A fake fetch can also ignore cancellation, as a response body can already be in flight.
function session(handler, ui, callback) {
  const calls = [], reports = [], timers = new Map(), events = []
  let clock = now
  const { conversations, mount } = load({
    Date: class extends Date { static now() { return clock } }, document: ui?.document,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    fetch(url, options) {
      const gate = Promise.withResolvers()
      const call = { url, options, data: JSON.parse(options.body), ...gate,
        answer(text, usage) { gate.resolve(Response.json({ text, usage })) } }
      calls.push(call)
      return handler ? handler(call) : gate.promise
    },
  })
  function onPolish(event) {
    events.push({ ...event })
    return callback?.(event)
  }
  const agent = ui ? mount({ ...ui, onPolish }) : conversations(endpoint, token, (key, index, value) => {
    reports.push({ key, index, ...value })
  }, onPolish)
  return { ...agent, calls, reports, timers, events, advance(ms) { clock += ms } }
}

const hit = { promptTokens: 400, cachedTokens: 256 }
const miss = { promptTokens: 400, cachedTokens: 0 }
const affinity = call => call.options.headers['X-Session-Affinity']

async function turn(s, usage, elapsed = 0, fields = {}) {
  s.advance(elapsed)
  const i = s.calls.length
  s.update(log('word ' + i, fields), 'turn' + i)
  await flush()
  const call = s.calls[i]
  assert.equal(s.calls.length, i + 1)
  call.answer('Word ' + i + '.', usage)
  await flush()
  const report = s.reports.at(-1)
  assert.equal(report.text, 'Word ' + i + '.')
  return { history: call.data.history.map(h => h.user), info: report.cacheInfo }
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
  assert.equal(affinity(calls[3]), affinity(calls[0]))
  assert.equal(new Set(calls.map(affinity)).size, 3)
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
  assert.equal(calls.length, 1)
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

test('a cold request is excluded and the page switches above 75% at exactly 80%', async () => {
  const s = session()
  const cold = await turn(s, hit)
  assert.match(cold.info, /近 0 轮 · 缓存 256\/400 tokens · 前缀命中估计 样本不足/)
  assert.match((await turn(s, miss)).info, /缓存 0\/400 tokens/)
  await turn(s, hit)
  assert.match((await turn(s, hit)).info, /样本不足/)
  await turn(s, hit)
  const low = await turn(s, hit)
  assert.match(low.info, /75%（3\/4）/)
  assert.deepEqual(low.history, ['word 3', 'word 4'])
  const high = await turn(s, miss)
  assert.match(high.info, /80%（4\/5）/)
  assert.deepEqual(high.history, ['word 3', 'word 4', 'word 5'])
  const back = await turn(s, hit)
  assert.deepEqual(back.history, ['word 5', 'word 6'])
  assert.match(back.info, /67%（4\/6）/)
})

test('the timing window starts on completion and queued work cannot inflate the gap', async () => {
  const s = session()
  for (let i = 0; i < 4; ++i) await turn(s, hit, 10000)
  s.update(log('pending'), 'running')
  await flush()
  s.advance(11000)
  s.update(log('queued'), 'later')
  await flush()
  assert.equal(s.calls.length, 5)
  s.calls[4].answer('Pending.', hit)
  await flush()
  assert.equal(s.calls[5].data.history.length, 4)
  s.calls[5].answer('Queued.', hit)
  await flush()
  const medium = await turn(s, hit, 10001)
  assert.deepEqual(medium.history, ['pending', 'queued'])
  assert.match(medium.info, /样本不足/)
  for (let i = 0; i < 2; ++i) await turn(s, hit, 60000)
  assert.equal((await turn(s, hit, 60000)).history.length, 3)
  for (let i = 0; i < 4; ++i) {
    const idle = await turn(s, hit, 60001)
    assert.equal(idle.history.length, 2)
  }
  assert.deepEqual((await turn(s, hit)).history, ['word 11', 'word 12', 'word 13'])
})

test('invalid or missing counters do not create misses, expand history or leak values', async () => {
  const s = session()
  for (let i = 0; i < 5; ++i) await turn(s, hit)
  const invalid = [
    undefined, null, {}, [], { promptTokens: 10 }, { cachedTokens: 3 },
    ...[-1, 1.2, 401, '0', token, false, null].map(cachedTokens => ({ ...hit, cachedTokens })),
    ...[0, -1, 500.1, 2 ** 54, '400', null].map(promptTokens => ({ ...miss, promptTokens })),
  ]
  for (const [i, usage] of invalid.entries()) {
    const result = await turn(s, usage)
    if (i) assert.equal(result.history.length, 2)
    assert.match(result.info, /缓存指标缺失/)
    assert.doesNotMatch(result.info, /缓存 0\//)
    assert.ok(!result.info.includes(token))
  }
  const next = await turn(s, hit)
  assert.equal(next.history.length, 2)
  assert.match(next.info, /100%（4\/4）/)
  assert.equal((await turn(s, hit)).history.length, 3)
})

test('a page keeps at most 12 measured gaps and no other tab inherits its estimate', async () => {
  const s = session()
  for (let i = 0; i < 4; ++i) await turn(s, miss)
  for (let i = 0; i < 12; ++i) await turn(s, hit)
  assert.match((await turn(s, hit)).info, /100%（12\/12）/)
  for (const fields of [{ page: 'e'.repeat(32) }, { tab: 'f'.repeat(16) }]) {
    const first = await turn(s, hit, 0, fields)
    assert.equal(first.history.length, 0)
    assert.match(first.info, /样本不足/)
  }
  assert.equal(new Set(s.calls.map(affinity)).size, 3)
  assert.ok(s.calls.every(call => /^[a-f0-9]{32}$/.test(affinity(call))))
  for (const call of s.calls) {
    assert.deepEqual(Object.keys(call.data).sort(), ['context', 'history', 'text'])
    assert.ok(!call.options.body.includes(affinity(call)))
    assert.ok(!JSON.stringify(s.reports).includes(affinity(call)))
    assert.ok(!JSON.stringify(s.events).includes(affinity(call)))
    for (const secret of [log('').tab, log('').page, log('').site, token])
      assert.ok(!affinity(call).includes(secret) && !call.options.body.includes(secret))
  }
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
      const limit = i < 4 ? 2 : large ? 5 : 6
      prior.splice(0, Math.max(0, prior.length - limit))
      assert.deepEqual(data.history, prior)
      answer(edit, hit)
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
  const { update, calls, reports, timers, events } = session(call => {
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
  assert.deepEqual(events.map(e => [e.raw, e.text]), [['first', ''], ['second', 'Second.']])
})

test('errors, rate limits and invalid model output preserve the original and stay out of history', async () => {
  const { update, calls, reports, events } = session()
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
    assert.equal(events.length, i + 1)
    assert.equal(events.at(-1).raw, 'keep me')
    assert.equal(events.at(-1).text, '')
  }
  assert.ok(!reports.some(r => r.text))
})

test('a single page accepts at most eight queued sentences', async () => {
  const { update, calls, reports, close, events } = session()
  for (let i = 0; i < 9; ++i) update(log('word ' + i), 'queued' + i)
  await flush()
  assert.equal(calls.length, 1)
  assert.match(reports.findLast(r => r.key === 'queued8').note, /保留原句/)
  assert.deepEqual(events.map(e => [e.raw, e.text]), [['word 8', '']])
  close()
  calls[0].answer('Late answer.')
  await flush()
  assert.equal(calls.length, 1)
})

test('a busy 32-page pool allows retry after one queue drains without replacing an active queue', async () => {
  const { update, calls, reports, close, timers, events } = session()
  const page = n => ({ page: n.toString(16).padStart(32, '0') })
  for (let i = 0; i < 32; ++i) update(log('page ' + i, page(i)), 'p' + i)
  const next = log('new page', page(32))
  update(next, 'p32')
  update(next, 'p32')
  await flush()
  assert.deepEqual(events.map(e => [e.raw, e.text]), [['new page', '']])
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
  calls[32].answer('New page.')
  await flush()
  assert.equal(events.filter(e => e.raw === 'new page').length, 1)
  assert.deepEqual(calls[33].data.history, [{ user: 'page 31', assistant: 'Page thirty one.' }])
  close()
  for (const call of calls) call.answer('Late result.')
  await flush()
  assert.equal(timers.size, 0)
})

test('mixed-script receipts keep sentence indexes intact while private sentences stay local', async () => {
  const { update, calls, reports, events } = session(({ data }) => Response.json({ text: data.text + '。' }))
  const sentences = ['go', 'home', '東京', '密碼', '明天']
  update(log('go home東京密碼明天', { sentences }), 'mixed')
  await flush()
  assert.deepEqual(calls.map(c => c.data.text), ['go', 'home', '東京', '明天'])
  assert.ok(calls.every(c => !c.options.body.includes('密碼')))
  assert.deepEqual(reports.filter(r => r.text).map(r => r.index), [0, 1, 2, 4])
  assert.match(reports.find(r => r.index === 3).note, /本地/)
  assert.deepEqual(events.find(e => e.index === 3), {
    target: 'test-target', tab: 'a'.repeat(16), page: 'b'.repeat(32), index: 3, raw: '密碼', text: '',
  })
})

test('dashboard and Worker interoperate using only bounded text fields and an in-memory credential', async () => {
  crypto.subtle.timingSafeEqual ??= timingSafeEqual
  const prompts = []
  const env = {
    ALLOWED_ORIGINS: 'https://otoji.org', POLISH_TOKEN: token,
    POLISH_LIMIT: { limit: () => ({ success: true }) },
    AI: { run(_model, { messages }, options) {
      prompts.push(JSON.parse(messages[1].content))
      assert.equal(new Headers(options.extraHeaders).get('X-Session-Affinity'), affinity(calls[0]))
      return { usage: { prompt_tokens: 400, prompt_tokens_details: { cached_tokens: 256 } }, choices: [{ finish_reason: 'stop',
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
  assert.match(reports.at(-1).cacheInfo, /缓存 256\/400 tokens/)
})

test('one callback per confirmed sentence survives a changing draft after the acknowledged prefix', async () => {
  const { update, calls, events } = session()
  const first = log('one', { finalized: 1, done: false })
  update(first, 'slice')
  await flush()
  assert.equal(events.length, 0)
  update(log('one provisional', {
    sentences: ['one', 'provisional'], finalized: 1, done: false, reason: 'waiting', delivered: 'one',
  }), 'slice')
  calls[0].answer('One.')
  await flush()
  assert.deepEqual(events, [{
    target: first.target, tab: first.tab, page: first.page, index: 0, raw: 'one', text: 'One.',
  }])
  const final = log('one two', { sentences: ['one', 'two'], finalized: 2 })
  update(final, 'slice')
  update(final, 'slice')
  await flush()
  calls[1].answer('Two.')
  await flush()
  assert.deepEqual(events[1], {
    target: first.target, tab: first.tab, page: first.page, index: 1, raw: 'two', text: 'Two.',
  })
  assert.equal(events.length, 2)
})

test('stale receipts and changed destinations invalidate pending success and failure callbacks', async () => {
  const { update, calls, events } = session()
  const changes = [
    { target: 'other' }, { tab: 'd'.repeat(16) }, { page: 'c'.repeat(32) },
    { field: 'rich' }, { page: undefined }, { start: now + 1 }, { finalized: 0 },
    { reason: 'waiting', delivered: '' }, { delivered: 'o' }, { reason: 'edited' },
    { reason: 'cancelled' }, { reason: 'sensitive' }, { reason: 'paused' },
    { text: 'new', delivered: 'new', sentences: ['new'] },
  ]
  for (const [i, change] of changes.entries()) {
    const key = 'target' + i
    update(log('original'), key)
    await flush()
    update(log('original', change), key)
    if (i % 2) calls[i].answer('Original.')
    else calls[i].reject(new Error('late failure'))
    await flush()
    assert.equal(calls[i].options.signal.aborted, true)
    assert.equal(events.length, 0)
  }
  update(log('old session', { start: now - 1 }), 'old')
  await flush()
  assert.equal(calls.length, changes.length)
})

test('callback failures never cause duplicate notifications or break a page queue', async () => {
  const { update, reports, events } = session(
    ({ data }) => Response.json({ text: data.text + '.' }), null,
    ({ index }) => {
      if (index === 0) throw new Error('unavailable')
      return Promise.reject(new Error('failed send'))
    })
  update(log('one two', { sentences: ['one', 'two'] }), 'slice')
  await flush()
  assert.deepEqual(events.map(e => e.text), ['one.', 'two.'])
  assert.deepEqual(reports.filter(r => r.text).map(r => r.text), ['one.', 'two.'])
})

function dashboardUI() {
  const byId = new Map(), sent = [], rendered = [], outputs = []
  const node = () => ({
    set id(value) { byId.set(value, this) },
    appendChild(child) { rendered.push(child); return child },
    setAttribute() {}, replaceChildren() {}, remove() {}, querySelector() {},
    querySelectorAll(selector) { return selector === '.log-row' ? [node()] : [] },
    addEventListener(type, listener, { signal }) {
      this[type] = (isTrusted = true) => { if (!signal.aborted) listener({ isTrusted }) }
    },
  })
  for (const id of ['polish-picker','polish-enabled','polish-range','polish-model','polish-model-info','polish-context',
    'polish-local-controls','polish-local-status']) byId.set(id,node())
  const ui = {
    root: node(), state: {}, document: { createElement: node, querySelector: node, getElementById:id=>byId.get(id) },
    send(value) { sent.push({ ...value }) },
    onOutput(target) { outputs.push(target) },
  }
  return { ui, byId, sent, rendered, node, outputs }
}

test('local suggestions need a supported private server, trusted opt-in and a ready connection', async () => {
  const { ui, byId, node, sent, rendered, outputs } = dashboardUI()
  const requests = []
  ui.localRequest = (body, signal) => {
    const gate = Promise.withResolvers()
    requests.push({ body, signal, ...gate })
    return gate.promise
  }
  const dashboard = session(null, ui)
  const toggle = byId.get('polish-offline-toggle')
  byId.get('polish-token').value = token
  assert.equal(dashboard.isLocal(), false)
  assert.equal(dashboard.activeModel(),null)
  toggle.click(false)
  assert.equal(dashboard.isEnabled(), false)
  toggle.click()
  assert.equal(dashboard.isLocal(), true)
  assert.equal(dashboard.activeModel(),'auto')
  assert.equal(byId.get('polish-token').value, '')
  assert.equal(byId.get('polish-toggle').disabled, true)
  assert.equal(byId.get('polish-rewrite').disabled, true)
  dashboard.update(log('early'), node(), 'early')
  dashboard.ready()
  assert.deepEqual(sent, [{ type: 'polish', enabled: true }])
  dashboard.update(log('hello'), node(), 'first')
  await flush()
  assert.equal(requests.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].body)), { text:'hello', context:['Otoji'], history:[], model:'auto', includeContext:true, origin:'' })
  requests[0].resolve({text:'Hello.', model:'Qwen3-0.6B'})
  await flush()
  assert.deepEqual(outputs,['test-target'])
  assert.ok(rendered.some(el => el.textContent === '本机 · Qwen3-0.6B 建议'))
  rendered.findLast(el => el.className === 'polish-trace').ontoggle()
  assert.ok(rendered.some(el => /Qwen3-0.6B[\s\S]*Hello\.[\s\S]*仅供复制/.test(el.textContent)))
  dashboard.update(log('next'), node(), 'second')
  await flush()
  assert.equal(requests[1].body.history[0].assistant, 'Hello.')
  requests[1].reject(new Error('insufficient memory'))
  await flush()
  assert.ok(rendered.some(el => el.textContent === '润稿未完成，已保留原句'))
  dashboard.clear()
  dashboard.update(log('stop'), node(), 'third')
  await flush()
  assert.equal(requests[2].body.history.length, 0)
  dashboard.stop()
  assert.equal(requests[2].signal.aborted, true)
  requests[2].resolve({text:'Late.'})
  await flush()
  assert.equal(dashboard.isLocal(), false)
  assert.equal(dashboard.isEnabled(), false)
  assert.equal(dashboard.events.length, 0)
  assert.equal(dashboard.calls.length, 0)
  assert.ok(!rendered.some(el => el.textContent === 'Late.'))
})

test('installed model selection is local, opt-in and never exports disabled context', async () => {
  const {ui,byId,node,rendered,sent} = dashboardUI()
  const requests = []
  const tag = 'qwen3.5:2b'
  let models = [{name:tag,size:2**31},{name:'other',size:2**31},{name:'qwen<script>',size:42}]
  ui.localModels = async () => models
  ui.localRequest = async (body,signal) => {
    requests.push({body,signal})
    return {text:'Hello.',model:tag}
  }
  const dashboard = session(null,ui)
  const model = byId.get('polish-model'), context = byId.get('polish-context')
  assert.equal(byId.get('polish-picker').hidden,false)
  assert.equal(context.checked,true)
  await flush()
  assert.equal(model.value,'auto')
  assert.ok(rendered.some(child => child.textContent === tag + ' · 2148 MB'))
  assert.ok(!rendered.some(child => child.value === 'other' || child.value === 'qwen<script>'))
  model.value = 'uninstalled'
  model.change()
  assert.equal(model.value,'auto')
  model.value = tag
  model.change()
  assert.equal(dashboard.isEnabled(),false)
  assert.equal(requests.length,0)
  assert.equal(sent.length,0)
  dashboard.ready()
  byId.get('polish-offline-toggle').click()
  const origin = 'https://private.example:8443'
  dashboard.update(log('hello',{origin}),node(),'one')
  await flush()
  assert.equal(dashboard.activeModel(),tag)
  assert.equal(requests[0].body.model,tag)
  assert.equal(requests[0].body.origin,origin)
  assert.equal(requests[0].body.includeContext,true)
  context.checked = false
  context.change()
  for (const key of ['two','three']) {
    dashboard.update(log('hello',{origin:'https://different.example'}),node(),key)
    await flush()
    const {body} = requests.at(-1)
    assert.equal(body.includeContext,false)
    assert.equal(body.origin,'')
    assert.equal(body.context.length,0)
    assert.equal(body.history.length,0)
  }
  assert.equal(requests.length,3)
  models = []
  model.focus()
  await flush()
  assert.equal(model.value,tag)
  assert.match(byId.get('polish-model-info').textContent,/不可用/)
  model.value = 'auto'
  model.change()
  dashboard.update(log('hello',{origin}),node(),'four')
  await flush()
  assert.equal(requests[3].body.model,'auto')
  assert.equal(dashboard.calls.length,0)
  assert.equal(dashboard.events.length,0)
  dashboard.dispose()
})

test('unified native switch cannot silently change provider or share local page context', async()=>{
  const {ui,byId,node,sent} = dashboardUI()
  const requests = []
  ui.localModels = async()=>[{name:'qwen3:4b',size:2048}]
  ui.localRequest = async body=>{requests.push(body);return {text:'Okay.'}}
  const dashboard = session(null,ui)
  dashboard.ready()
  const check = byId.get('polish-enabled'), model = byId.get('polish-model')
  const range = byId.get('polish-range')
  check.checked = true
  check.change(false)
  assert.equal(check.checked,false)
  check.checked = true
  check.change()
  assert.equal(dashboard.isLocal(),true)
  assert.equal(sent.length,1)
  await flush()
  range.value = 'page'
  range.change()
  const origin = 'https://private.example'
  for (const key of ['a','b','a']) {
    dashboard.update(log('okay',{origin,page:key.repeat(32)}),node(),key+requests.length)
    await flush()
  }
  assert.deepEqual(requests.map(r=>r.history.length),[0,0,1])
  assert.equal(requests[0].page,'a'.repeat(32))
  assert.equal(requests[0].origin,origin)
  range.value = 'sentence'
  range.change()
  assert.equal(byId.get('polish-context').checked,false)
  dashboard.update(log('okay',{origin}),node(),'sentence')
  await flush()
  assert.equal(requests[3].includeContext,false)
  assert.equal(requests[3].history.length,0)
  assert.equal(requests[3].context.length,0)
  model.value = 'api'
  model.change()
  assert.equal(check.checked,false)
  assert.equal(dashboard.isEnabled(),false)
  check.checked = true
  check.change()
  assert.equal(check.checked,false)
  assert.match(byId.get('polish-notice').textContent,/确认发送范围/)
  assert.equal(dashboard.calls.length,0)
  assert.equal(requests.length,4)
})

test('browser auto requires explicit API consent, page affinity isolates history, sentence discloses only text',async()=>{
  const {ui,byId,node,rendered} = dashboardUI()
  ui.document.documentElement = {dataset:{browser:'true'}}
  const dashboard = session(null,ui)
  dashboard.ready()
  const check = byId.get('polish-enabled'), model = byId.get('polish-model')
  const range = byId.get('polish-range')
  check.checked = true
  check.change()
  assert.equal(check.checked,false)
  assert.equal(dashboard.isEnabled(),false)
  assert.ok(rendered.some(e=>e.open))
  const consent = () => {
    byId.get('polish-url').value = endpoint
    byId.get('polish-token').value = token
    byId.get('polish-toggle').click()
    assert.equal(check.checked,true)
    assert.equal(model.value,'api')
  }
  range.value = 'page'
  range.change()
  consent()
  const run = async (page,key)=>{
    dashboard.update(log('hello',{origin:'https://private.example',page:page.repeat(32)}),node(),key)
    await flush()
    const call = dashboard.calls.at(-1)
    assert.deepEqual(Object.keys(call.data).sort(),['context','history','text'])
    call.answer('Hello.')
    await flush()
    return call
  }
  const a = await run('a','a1'), b = await run('b','b1'), again = await run('a','a2')
  assert.notEqual(affinity(a),affinity(b))
  assert.equal(affinity(a),affinity(again))
  assert.equal(b.data.history.length,0)
  assert.equal(again.data.history.length,1)
  assert.deepEqual(again.data.context,['Otoji'])
  range.value = 'sentence'
  range.change()
  assert.equal(check.checked,false)
  assert.equal(dashboard.isEnabled(),false)
  assert.equal(byId.get('polish-token').value,'')
  assert.ok(rendered.some(e=>e.textContent?.includes('不含提示词和历史')))
  consent()
  for (const key of ['s1','s2']) {
    const call = await run('a',key)
    assert.deepEqual(call.data,{text:'hello',context:[],history:[]})
  }
  check.checked = false
  check.change()
  assert.equal(dashboard.isEnabled(),false)
})

function customProvider(browser = true) {
  const h = dashboardUI()
  h.ui.document.documentElement = {dataset:{browser:String(browser)}}
  const dashboard = session(null,h.ui)
  const field = id=>h.byId.get('polish-'+id)
  dashboard.ready()
  field('model').value = 'byok'
  field('model').change()
  field('byok-url').value = 'https://chat.example.test/v1/chat/completions'
  field('byok-model').value = 'family/test:small'
  field('byok-key').value = token
  const approve = trusted=>{
    field('byok-consent').checked = true
    field('byok-consent').change(trusted)
  }
  return {...h,field,dashboard,approve}
}

test('custom endpoint requires explicit trusted consent bound to HTTPS recipient and scope',async()=>{
  const {field,dashboard,approve,node,rendered,outputs} = customProvider()
  assert.equal(field('range').value,'sentence')
  assert.equal(field('rewrite').disabled,true)
  for (const url of ['http://api.example/v1/chat/completions','https://u:p@api.example/v1/chat/completions',
    'https://api.example/bad','https://api.example/chat/completions?k=1','https://api.example/chat/completions#key']) {
    field('byok-url').value = url
    approve()
    field('toggle').click()
    assert.equal(dashboard.isEnabled(),false)
  }
  field('byok-url').value = 'https://chat.example.test/v1/chat/completions'
  field('byok-url').input()
  assert.ok(rendered.some(el=>el.textContent?.includes('https://chat.example.test')))
  approve(false)
  field('toggle').click()
  assert.equal(dashboard.isEnabled(),false)
  approve()
  field('byok-url').value = 'https://other.example.test/v1/chat/completions'
  field('toggle').click()
  assert.equal(dashboard.isEnabled(),false)
  approve()
  field('byok-model').input()
  assert.equal(field('byok-consent').checked,false)
  approve()
  field('toggle').click(false)
  assert.equal(dashboard.isEnabled(),false)
  field('toggle').click()
  assert.equal(dashboard.suggestionsOnly(),true)
  assert.equal(dashboard.activeModel(),'byok:family/test:small')
  assert.equal(dashboard.isLocal(),false)
  assert.equal(field('byok-key').value,'')
  dashboard.update(log('hello'),node(),'a')
  await flush()
  const call = dashboard.calls[0]
  assert.equal(call.url,'https://other.example.test/v1/chat/completions')
  assert.equal(call.options.headers.Authorization,'Bearer '+token)
  assert.equal(call.options.credentials,'omit')
  assert.equal(call.options.referrerPolicy,'no-referrer')
  assert.equal(call.options.redirect,'error')
  assert.equal(affinity(call),undefined)
  assert.equal(call.data.model,'family/test:small')
  assert.equal(call.data.messages.length,2)
  assert.deepEqual(call.data.messages.at(-1),{role:'user',content:'hello'})
  assert.ok(!/Otoji|private\.example/.test(call.options.body))
  assert.ok(!call.options.body.includes(token))
  call.resolve(Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Hello.'}}]}))
  await flush()
  assert.deepEqual(outputs,['test-target'])
  assert.ok(rendered.some(el=>el.className==='polish-text' && el.textContent==='Hello.'))
  assert.ok(rendered.some(el=>el.textContent==='自带密钥 · family/test:small 建议'))
  assert.equal(dashboard.events.length,0)
  dashboard.update(log('later'),node(),'b')
  await flush()
  field('range').value = 'page'
  field('range').change()
  assert.equal(dashboard.calls[1].options.signal.aborted,true)
  assert.equal(dashboard.isEnabled(),false)
  assert.equal(field('byok-consent').checked,false)
  assert.equal(field('byok-key').value,'')
  assert.ok(rendered.every(el=>!el.textContent?.includes(token)))
  dashboard.calls[1].answer('late')
  await flush()
  assert.equal(dashboard.events.length,0)
})

test('custom completions reject malformed, oversized, tool, reasoning and echoed credential replies',async()=>{
  const {field,dashboard,approve,node,rendered,outputs} = customProvider()
  approve()
  field('toggle').click()
  const replies = [{tool_calls:[{}],content:'tool'}, {content:'<think>reason</think>'}, {content:token},
    {content:'a'.repeat(65536)}, {content:['invalid']}, {role:'user',content:'wrong'}]
  for (const [i,message] of replies.entries()) {
    dashboard.update(log('test'),node(),'item-'+i)
    await flush()
    dashboard.calls[i].resolve(Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',...message}}]}))
    await flush()
  }
  assert.deepEqual(outputs,[])
  assert.ok(!rendered.some(el=>el.className==='polish-text'))
  assert.equal(dashboard.events.length,0)
  field('model').value = 'api'
  field('model').change()
  assert.equal(dashboard.isEnabled(),false)
  assert.equal(field('byok-consent').checked,false)
  assert.equal(field('token').value,'')
  assert.equal(field('rewrite').disabled,false)
})

test('private dashboard allows approved BYOK endpoints and clears unused secrets on stop',()=>{
  const {field,dashboard,approve} = customProvider(false)
  approve()
  field('toggle').click()
  assert.equal(dashboard.suggestionsOnly(),true)
  dashboard.stop()
  assert.equal(dashboard.isEnabled(),false)
  field('byok-key').value = token
  dashboard.dispose()
  assert.equal(field('byok-key').value,'')
  assert.equal(dashboard.calls.length,0)
})

test('browser mode hides the local provider even with a transport', () => {
  const { ui, byId } = dashboardUI()
  ui.document.documentElement = { dataset:{browser:'true'} }
  ui.localRequest = ui.localModels = () => assert.fail()
  session(null, ui)
  assert.equal(byId.get('polish-picker').hidden,false)
  assert.equal(byId.has('polish-refresh'),false)
  assert.equal(byId.has('polish-offline-toggle'), false)
})

test('dashboard enables by trusted click only and never replays callbacks on restore, clear, stop or unload', async () => {
  const { ui, byId, node, sent, rendered, outputs } = dashboardUI()
  const dashboard = session(null, ui)
  assert.equal(byId.has('polish-offline-toggle'), false)
  const { update, calls, events, isEnabled } = dashboard
  const enable = trusted => {
    byId.get('polish-url').value = endpoint
    byId.get('polish-token').value = token
    byId.get('polish-toggle').click(trusted)
  }
  assert.equal(isEnabled(), false)
  enable(false)
  assert.equal(isEnabled(), false)
  enable(true)
  assert.equal(isEnabled(), true)
  update(log('before ready'), node(), 'early')
  await flush()
  assert.equal(calls.length, 0)
  dashboard.ready()
  assert.deepEqual(sent, [{ type: 'polish', enabled: true }])
  update(log('hello'), node(), 'first')
  await flush()
  calls[0].answer('Hello.', hit)
  await flush()
  const info = rendered.find(child => child.className === 'polish-cache')
  assert.match(info.textContent, /缓存 256\/400 tokens · 前缀命中估计 样本不足/)
  const details = rendered.findLast(child => child.className === 'polish-trace')
  details.ontoggle()
  const trajectory = rendered.findLast(child => child.className === '' && child.textContent?.includes('上屏原文'))
  assert.match(trajectory.textContent,/hello[\s\S]*Hello\./)
  assert.ok(!trajectory.textContent.includes(token))
  assert.equal(events.length, 1)
  dashboard.restore('test-target', node(), 'first')
  assert.equal(dashboard.activeModel(),'api')
  assert.deepEqual(outputs,['test-target'])
  assert.equal(events.length, 1)
  for (const [i, action] of ['clear', 'stop', 'dispose'].entries()) {
    update(log('late'), node(), 'late' + i)
    await flush()
    if (i === 0) assert.equal(affinity(calls[1]), affinity(calls[0]))
    else {
      assert.notEqual(affinity(calls[i + 1]), affinity(calls[i]))
      assert.deepEqual(calls[i + 1].data.history, [])
    }
    dashboard[action]()
    assert.equal(isEnabled(), action === 'clear')
    assert.equal(calls[i + 1].options.signal.aborted, true)
    if (action === 'stop') {
      enable(true)
      dashboard.ready()
    }
    calls[i + 1].answer('Late.')
    await flush()
    assert.equal(events.length, 1)
  }
  enable(true)
  assert.equal(isEnabled(), false)
})

test('origin shares a queue and complete traces across tabs while scheme, port and host stay isolated', async () => {
  const s = session()
  const origin = 'https://private.example'
  const second = {origin, tab:'c'.repeat(16),page:'d'.repeat(32)}
  s.update(log('元马',{origin,context:['源码'],homophones:['源码','omitted']}),'one')
  s.update(log('second',second),'two')
  s.update(log('third',{origin:origin + ':8443'}),'port')
  s.update(log('fourth',{origin:'http://private.example'}),'scheme')
  s.update(log('fifth',{origin:'https://other.example',site:'other.example'}),'host')
  await flush()
  assert.equal(s.calls.length,4)
  assert.equal(new Set(s.calls.map(affinity)).size,4)
  s.calls[0].answer('源码',hit)
  await flush()
  const next = s.calls[4]
  assert.deepEqual(next.data.history,[{user:'元马',assistant:'源码'}])
  assert.equal(affinity(s.calls[0]),affinity(next))
  assert.ok(!next.options.body.includes(origin))
  next.answer('Second.')
  await flush()
  const first = s.reports.find(r => r.text === '源码').trace
  assert.equal(first.matches.join(','),'源码')
  assert.equal(first.status,200)
  assert.equal(s.reports.at(-1).trace.conversation,first.conversation)
  assert.equal(JSON.stringify(s.reports.at(-1).trace.request),next.options.body)
  assert.ok(!JSON.stringify(s.reports).includes(token))
  assert.equal(s.events.at(-1).tab,second.tab)
  s.close()
})

// Simulate fresh documents on the same origin. No request runs until mic ready.
function mountedPreference(store,{models=async()=>[{name:'qwen3:4b',size:1024}],browser=false,nano}={}) {
  const h=dashboardUI(), requests=[]
  h.ui.document.documentElement={dataset:{browser:String(browser)}}
  const {mount}=load({
    window:{OtojiBrowserPolish:nano},localStorage:store,document:h.ui.document,setTimeout,clearTimeout,
    fetch:()=>assert.fail('unexpected API request')
  })
  const dashboard=mount({...h.ui,localModels:models,
    localRequest:async body=>{requests.push(body);return {text:'Hello.'}}})
  const field=id=>h.byId.get('polish-'+id)
  return {...h,requests,dashboard,field}
}

test('persist only local polish model, enabled intent and range; restore after inventory and gate on mic readiness',async()=>{
  const data=new Map()
  const store={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)}
  const first=mountedPreference(store)
  await flush()
  first.field('model').value='qwen3:4b'
  first.field('model').change()
  first.field('range').value='sentence'
  first.field('range').change()
  first.field('enabled').checked=true
  first.field('enabled').change()
  first.dashboard.stop()
  first.dashboard.dispose()
  assert.deepEqual([...data.keys()],['otoji.polish.v1'])
  assert.deepEqual(JSON.parse(data.get('otoji.polish.v1')),{model:'qwen3:4b',range:'sentence',enabled:true})
  const next=mountedPreference(store)
  assert.equal(next.dashboard.isEnabled(),false)
  await flush()
  assert.equal(next.dashboard.activeModel(),'qwen3:4b')
  assert.equal(next.field('enabled').checked,true)
  assert.equal(next.field('range').value,'sentence')
  next.dashboard.update(log('early'),next.node(),'early')
  await flush()
  assert.deepEqual(next.sent,[])
  assert.deepEqual(next.requests,[])
  next.dashboard.ready()
  next.dashboard.update(log('hello'),next.node(),'turn')
  await flush()
  assert.equal(next.requests.length,1)
  assert.equal(next.requests[0].model,'qwen3:4b')
  assert.equal(next.requests[0].includeContext,false)
  next.dashboard.stop()
  next.dashboard.ready()
  assert.equal(next.dashboard.activeModel(),'qwen3:4b')
  next.field('enabled').checked=false
  next.field('enabled').change()
  next.dashboard.dispose()
  const off=mountedPreference(store)
  await flush()
  assert.equal(off.field('model').value,'qwen3:4b')
  assert.equal(off.dashboard.isEnabled(),false)
  off.dashboard.dispose()
})

test('local preferences never authorize cloud, leak API details or fallback when missing',async()=>{
  let raw=JSON.stringify({model:'qwen3:4b',range:'page',enabled:true})
  const store={getItem:()=>raw,setItem:(_,v)=>{raw=v}}
  for(const options of [{models:async()=>[]},{browser:true}]){
    const h=mountedPreference(store,options)
    await flush()
    assert.equal(h.dashboard.isEnabled(),false)
    assert.equal(h.field('range').value,'page')
    h.dashboard.dispose()
  }
  const gate=Promise.withResolvers()
  const h=mountedPreference(store,{models:()=>gate.promise})
  h.field('model').value='byok'
  h.field('model').change()
  h.field('byok-url').value='https://chat.example.test/v1/chat/completions'
  h.field('byok-model').value='family/test:small'
  h.field('byok-key').value=token
  h.field('byok-consent').checked=true
  h.field('byok-consent').change()
  h.field('toggle').click()
  gate.resolve([{name:'qwen3:4b',size:1024}])
  await flush()
  assert.equal(h.dashboard.activeModel(),'byok:family/test:small')
  h.dashboard.dispose()
  assert.deepEqual(JSON.parse(raw),{model:'auto',range:'sentence',enabled:false})
  for(const value of [raw,'{','{"model":"api","enabled":true}','{"model":"byok","enabled":true}']){
    raw=value
    const next=mountedPreference(store)
    await flush()
    assert.equal(next.dashboard.isEnabled(),false)
    assert.equal(next.field('byok-key').value||'','')
    assert.equal(next.field('byok-consent').checked||false,false)
    next.dashboard.dispose()
  }
})

test('saved Gemini Nano only prepares on a local request and never downloads or switches providers',async()=>{
  let prepared=0,requested=0
  const nano={available:async()=>true,async prepare(){prepared++},async request(){requested++;return {text:'Hello.'}}}
  const store={getItem:()=>JSON.stringify({model:'browser',range:'page',enabled:true})}
  const h=mountedPreference(store,{browser:true,nano})
  await flush()
  assert.equal(h.dashboard.activeModel(),'browser')
  assert.equal(prepared,0)
  h.dashboard.ready()
  assert.equal(prepared,0)
  h.dashboard.update(log('hello'),h.node(),'sample')
  await flush()
  assert.equal(prepared,1)
  assert.equal(requested,1)
  assert.deepEqual(h.requests,[])
  h.dashboard.dispose()
  const next=mountedPreference(store,{nano:{...nano,available:async()=>false}})
  await flush()
  assert.equal(next.dashboard.isEnabled(),false)
  next.dashboard.dispose()
})

test('wait mode polishes the second pass before issuing an exact raw delivery candidate',async()=>{
  const {ui,byId,node}=dashboardUI()
  ui.delivery=true
  const gate=Promise.withResolvers()
  const requests=[]
  ui.localRequest=body=>{requests.push(body.text);return gate.promise}
  const dashboard=session(null,ui)
  byId.get('polish-offline-toggle').click()
  dashboard.ready()
  const target='a'.repeat(32)
  const row=log('helo',{target,reason:'waiting',delivered:'',finalized:1})
  dashboard.update(row,node(),'first',true,async()=> 'hello')
  await flush()
  assert.deepEqual(requests,['hello'])
  assert.equal(dashboard.suggestionsOnly(),false)
  assert.deepEqual(dashboard.events,[])
  gate.resolve({text:'Hello.',model:'test'})
  await flush()
  assert.equal(dashboard.events.length,1)
  assert.equal(dashboard.events[0].raw,'helo')
  assert.equal(dashboard.events[0].text,'Hello.')
  dashboard.update({...row,reason:'written',delivered:'helo'},node(),'first',true)
  await flush()
  assert.equal(requests.length,1)
  dashboard.dispose()
})
