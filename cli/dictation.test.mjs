import {test} from 'node:test'
import assert from 'node:assert/strict'
import OtojiDictation from 'otoji/dictation'
import OtojiExtension from 'otoji/ext'

const config = {schema:'otoji.chain.v1', part:'dictation', title:'会議 #1? / % & +'}

test('dictation and extension imports reject each other’s configuration', () => {
  const ext = {...config, part:'ext'}
  assert.equal(OtojiExtension(ext).url, 'https://otoji.org/#chain=' + encodeURIComponent(JSON.stringify(ext)))
  assert.throws(() => OtojiExtension(config), TypeError)
  assert.throws(() => OtojiDictation(ext), TypeError)
  assert.throws(() => OtojiExtension({...ext, toJSON:()=>config}), TypeError)
})

test('the package subpath launches only on request and exposes no opener handle', t => {
  const calls = []
  globalThis.window = {open(...args) { calls.push(args); return {} }}
  t.after(() => { delete globalThis.window })
  const chain = structuredClone(config)
  const launcher = OtojiDictation(chain)
  chain.title = 'changed'
  const url = 'https://otoji.org/#chain=' + encodeURIComponent(JSON.stringify(config))
  assert.equal(launcher.url, url)
  assert.deepEqual(calls, [])
  assert.equal(launcher.open(), undefined)
  assert.deepEqual(calls, [[url, '_blank', 'noopener,noreferrer']])
})

test('custom launch URLs replace the old hash and require HTTPS or HTTP loopback', () => {
  for (const baseURL of ['http://localhost:17860/', 'http://127.0.0.1/', 'http://[::1]/', 'https://example.org/otoji/']) {
    const base = new URL(baseURL + '#old')
    const {url} = OtojiDictation(config, {baseURL:base})
    assert.ok(url.startsWith(baseURL + '#chain='))
    assert.equal(base.hash, '#old')
  }
  for (const baseURL of ['javascript:alert(1)', 'data:text/html,test', 'file:///tmp/', 'ftp://localhost/',
    'http://localhost.example.org/', 'http://127.0.0.1.example.org/', 'https://user:pass@example.org/']) {
    assert.throws(() => OtojiDictation(config, {baseURL}), TypeError)
  }
})

test('schema validation covers serialized data and size is measured in UTF-8 bytes', () => {
  for (const value of [null, {}, {schema:'other'}, {...config, toJSON:()=>({})}]) {
    assert.throws(() => OtojiDictation(value), TypeError)
  }
  const title = config.title + 'a'.repeat(16384 - Buffer.byteLength(JSON.stringify(config)))
  assert.doesNotThrow(() => OtojiDictation({...config, title}))
  assert.throws(() => OtojiDictation({...config, title:title+'a'}), RangeError)
})
