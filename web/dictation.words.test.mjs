import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { webcrypto as crypto } from 'node:crypto'
import { JSDOM } from 'jsdom'

const source = readFileSync(new URL('../tab-dictation/client.user.js',import.meta.url),'utf8')
const part = (a,b) => source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)))
const catalog = part('  const decoder = new TextDecoder()', '  // The hosted build') +
  part('  const REPORT =', '  // The shared status')

test('catalog keeps origins private and deletions survive rescans within one session', async () => {
  const { window } = new JSDOM('<section id="vocabulary"><textarea id="words">Manual,Keep</textarea></section>')
  const { document } = window
  const store = new Map(), listeners = new Map()
  const session = 'a'.repeat(48)
  const context = {
    SITES:'sites', local:true, hot:null, useContext:true, active:null, session, document, Event:window.Event,
    crypto, URL, TextEncoder, TextDecoder, encoder:new TextEncoder(), atob, btoa,
    GM_getValue:name=>store.get(name),
    GM_setValue:(name,value)=>store.set(name,value),
    GM_addValueChangeListener:(name,cb)=>listeners.set(name,cb),
    on:(node,type,fn)=>node.addEventListener(type,fn)
  }
  const api = runInNewContext(catalog + '\n;({resetWords,seal,openBox,wordDigest,keyFor,REPORT,readExclusions,wait:()=>pendingRemoval})',context)
  api.resetWords(session)
  const key = await api.keyFor(session)
  const deliver = async (origin,terms) => {
    const box = await api.seal(key,api.REPORT,{origin,terms})
    await listeners.get(api.REPORT)(null,null,box)
    assert.doesNotMatch(JSON.stringify(box), /Zebra|example/)
  }
  const first = 'https://one.example'
  const second = 'https://two.example:8080'
  const terms = [['Zebra',3],['Amber',2]]
  const slot = await api.wordDigest(session,first)
  const other = await api.wordDigest(session,second)
  const original = await api.seal(key,second,[{terms}])
  store.set('sites',{[slot]:await api.seal(key,first,[{terms}]),[other]:original})
  await deliver(first,terms)
  await deliver(second,terms)
  const get = selector => document.querySelector('#td-catalog '+selector)
  const rows = () => [...document.querySelectorAll('#td-catalog tbody tr')]
  assert.equal(rows().length,6)
  rows()[0].querySelector('button').click()
  assert.equal(document.querySelector('#words').value,'Keep')
  const filter = get('select')
  filter.value = first
  filter.dispatchEvent(new window.Event('change'))
  const search = get('input[type=search]')
  search.value = 'zeb'
  search.dispatchEvent(new window.Event('input'))
  assert.equal(rows().length,1)
  get('thead input').click()
  get('.td-tools button').click()
  await api.wait()
  assert.deepEqual(store.get('sites')[other],original)
  const pages = await api.openBox(key,first,store.get('sites')[slot])
  assert.equal(JSON.stringify(pages[0].terms),JSON.stringify([['Amber',2]]))
  await deliver(first,terms)
  assert.ok(!get('tbody').textContent.includes('Zebra'))
  context.location = {origin:first}
  assert.deepEqual([...(await api.readExclusions(session))],['zebra'])
  context.location.origin = second
  assert.equal((await api.readExclusions(session)).size,0)
  filter.value = second
  filter.dispatchEvent(new window.Event('change'))
  assert.ok(get('tbody').textContent.includes('Zebra'))
  assert.doesNotMatch(JSON.stringify([...store]),/one\.example|two\.example|Zebra|zebra|Manual|Keep/)
  api.resetWords('')
  assert.ok(!get('tbody').textContent.includes('Zebra'))
  window.close()
})
