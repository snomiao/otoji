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
const words = section('  const REPORT =', '  function mountWords()') + section('  function rankPages(', '  let monitoring')
const key = '5f'.repeat(24)
const env = {panelSession:null,local:false, hot:null, GM_addValueChangeListener(){}, GM_getValue:()=>null, crypto, TextEncoder, TextDecoder, atob, btoa, encoder:new TextEncoder()}
const plain = v => JSON.parse(JSON.stringify(v))

test('128 local terms fit the transport without expanding the cloud context', async () => {
  const slice = {key,polish:true}
  const terms = Array.from({length:128},(_,i) => ['新'+String.fromCharCode(0x4e00+i),128-i])
  const state = {...env, active:slice, topK:128, scope:'page', local:false, useContext:true,
    pageWords:() => terms, now:Date.now}
  const scan = runInNewContext(codec + '\n' + words + '\n;updateWords',state)
  await scan(slice)
  const decode = raw => JSON.parse(Buffer.from(raw,'base64').toString())
  assert.deepEqual(decode(slice.terms),terms.map(([word])=>word))
  assert.deepEqual(decode(slice.publicTerms),terms.slice(0,16).map(([word])=>word))
  assert.ok(slice.terms.length <= 2400)
  assert.ok(slice.publicTerms.length <= 1800)
  state.topK = 2
  await scan(slice)
  assert.equal(decode(slice.terms).length,2)
  assert.equal(decode(slice.publicTerms).length,2)
})

test('multibyte label limits preserve whole terms and skip an oversized candidate', () => {
  const encode = runInNewContext(codec + '\n' + words + '\n;encodeList',{...env})
  const expected = ['张小明','Zoe']
  const limit = Buffer.byteLength(JSON.stringify(expected))
  const packed = encode([expected[0],'𠀀'.repeat(24),expected[1]],limit)
  const data = Buffer.from(packed,'base64')
  assert.equal(data.length,limit)
  assert.deepEqual(JSON.parse(data),expected)
  const large = Array.from({length:128},(_,i)=>'𠀀'.repeat(23)+String.fromCharCode(0x4e00+i))
  for (const size of [1300,1700]) {
    const bytes=Buffer.from(encode(large,size),'base64')
    const decoded=JSON.parse(bytes)
    assert.ok(bytes.length<=size && decoded.length>0 && decoded.length<128)
    assert.deepEqual(decoded,large.slice(0,decoded.length))
  }
})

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
  assert.deepEqual(plain(await site(slice,a)),a.map(([w,n])=>[w,n*4]))
  assert.deepEqual(plain(await site(slice,a)),a.map(([w,n])=>[w,n*4]))
  location.pathname = '/next'
  const b = [['GalaxyFjord',1],['小茉藍',5],['NimbusZebra',1]]
  const totals = [['小茉藍',21],['GalaxyFjord',6],['NimbusZebra',4]]
  assert.deepEqual(plain(await site(slice,b)),totals)
  const scan = runInNewContext('updateWords', state)
  state.pageWords = () => b
  await scan(slice)
  assert.deepEqual(JSON.parse(Buffer.from(slice.terms,'base64').toString()), ['小茉藍','GalaxyFjord'])
  assert.deepEqual(plain(await site(slice,[])),a)
  for(let i=0;i<15;i++){
    location.pathname='/more/'+i
    await site(slice,[['Frequent',5]])
  }
  location.pathname='/current'
  state.pageWords=()=>[['Fresh',1]]
  await scan(slice)
  assert.deepEqual(JSON.parse(Buffer.from(slice.terms,'base64').toString()),['Frequent','Fresh'])
  assert.equal(slice.frequency.get('GalaxyFjord'),2)
  assert.equal(slice.frequency.get('Frequent'),75)
  state.pageWords=()=>[['Replacement',1]]
  await scan(slice)
  assert.ok(!slice.frequency.has('Fresh'))
  assert.deepEqual(slice.ranked.join(','),'Frequent,Replacement')
  for (const origin of ['http://first.example', 'https://first.example:444', 'https://second.example']) {
    location.origin = origin
    assert.deepEqual(plain(await site(slice,b)),[['小茉藍',20],['GalaxyFjord',4],['NimbusZebra',4]])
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

test('receipt promotes visible homophones above top K without forwarding offscreen matches', async () => {
  const slice = {key,polish:true,group:{},text:'查看元马和服物',length:0}
  const state = {...env,active:slice,topK:2,scope:'page',useContext:true,now:Date.now,
    pageWords:visible => [['原样',4],['另外',3],['源码',1],...(visible ? [] : [['服务',1]])]}
  const api = runInNewContext(codec + '\n' + words + '\n;({updateWords,prioritize,homophones})',state)
  await api.updateWords(slice)
  const decode = raw => JSON.parse(Buffer.from(raw,'base64').toString())
  assert.deepEqual(decode(slice.terms),['原样','另外'])
  slice.length = slice.text.length
  api.prioritize(slice)
  assert.deepEqual(decode(slice.terms),['源码','服务'])
  assert.deepEqual(decode(slice.publicTerms),['源码','原样'])
  assert.deepEqual(plain(slice.hints),['源码'])
  assert.deepEqual(plain(api.homophones('源码 元，马',['源码','园码'])),['园码'])
  assert.deepEqual(plain(api.homophones('元，马',['源码'])),[])
})

test('rewrite updates a unique span, preserves subsequent drafts and rejects moved carets and edits', () => {
  const el = {value:'a 元马',maxLength:-1}
  const group = {slices:[],el,prefix:'a ',suffix:'',points:[4,4],expected:el.value}
  const slice = {group,written:2,version:2,text:'元马',length:2}
  group.slices.push(slice)
  const state = {inputAllowed:()=>true,active:slice,value:el=>el.value,eligible:()=>true,deepFocus:()=>el,samePage:()=>true,
    document:{hasFocus:()=>true},suspended:false,blocked:false,composing:false,rendering:false,
    validUntil:100,now:()=>50,selection:()=>[4,4],space:()=>'',
    replaceDraft(g,next){g.expected = el.value = next}}
  const api = runInNewContext(section('  function displayed(', '  if (!local) GM_addValueChangeListener(REWRITE') +
    '\n;({rewriteDraft,displayed})',state)
  const apply = () => api.rewriteDraft(slice,{raw:'元马',text:'源码'})
  el.value += '!'
  assert.equal(apply(),false)
  el.value = group.expected
  group.points = [3,3]
  assert.equal(apply(),false)
  group.points = [4,4]
  group.lock = {}
  assert.equal(apply(),false)
  group.lock = null
  state.inputAllowed=()=>false
  assert.equal(apply(),false)
  assert.equal(el.value,'a 元马')
  state.inputAllowed=()=>true
  assert.equal(apply(),true)
  assert.equal(el.value,'a 源码')
  assert.equal(apply(),false)
  slice.text += '展示'
  assert.equal(api.displayed(slice),'源码展示')
})

test('encrypted live page weights add before Top K and never scan disabled origins',async()=>{
  const store=manager()
  const slice={key,round:42}
  let foreignScans=0
  function tab(origin,path,hidden,active,pageWords) {
    const window={}
    window.top=window
    const state={...env,...store,window,session:key,validUntil:Date.now()+60000,suspended:false,blocked:false,
      SITES:'sites',location:{origin,pathname:path},useContext:true,scope:'site',active,topK:2,
      now:Date.now,document:{hidden,hasFocus:()=>!!active},pageWords}
    return runInNewContext(codec+'\n'+words+'\n;({updateWords,set:w=>wordWeights=w})',state)
  }
  const origin='https://one.example'
  const main=tab(origin,'/a',false,slice,()=>[['Fresh',1],['Shared',1]])
  const peer=tab(origin,'/b',false,null,()=>[['Shared',2]])
  const remote=tab('https://two.example','/',true,null,()=>{foreignScans++;return [['Other',8]]})
  async function scan(expected) {
    await main.updateWords(slice)
    for(let i=0;i<100 && slice.ranked.join()!==expected;i++) await new Promise(r=>setTimeout(r,5))
    assert.equal(slice.ranked.join(),expected)
  }
  await scan('Shared,Fresh')
  assert.equal(slice.frequency.get('Shared'),6)
  assert.equal(foreignScans,0)
  for(const t of [main,peer,remote]) t.set('320210111')
  await scan('Other,Shared')
  assert.equal(foreignScans,1)
  assert.equal(slice.round,42)
  assert.doesNotMatch(store.log.join(''),/Shared|Other|Fresh|one\.example|two\.example/)
})
