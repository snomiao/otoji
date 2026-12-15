// Exercise the actual client state machine with deterministic transport and time.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const client = readFileSync(new URL('../client.user.js', import.meta.url), 'utf8')
function section(from, to) {
  const start = client.indexOf(from), end = client.indexOf(to, start)
  assert.ok(start >= 0 && end > start, 'missing client section ' + from)
  return client.slice(start, end)
}
const source = [
  section('function inputAllowed(', 'function currentLock('),
  section('const ownedDrafts =', 'function poll(slice)'),
  section('function poll(slice)', 'function reconcile()'),
  section('function reconcile()', 'function manual(')
].join('\n')

class Input {
  tagName = 'INPUT'
  maxLength = -1
  constructor(text = '') { this.value = text }
  get value() { return this.text }
  set value(next) { this.text = next }
  dispatchEvent() { return true }
}

function fixture() {
  let clock = 10000, sequence = 0, focused
  const requests = [], timers = new Map()
  const env = {
    STATE:'state',sendMode:'',hot:null,autoInput:true,inputSince:0,live:{key:'a'.repeat(48)},GM_getValue:()=>env.live,
    recordDelivery(){},closePanel:null,transform:null,wakeMode:false,focusTime:true, now:() => clock, currentLock:()=>null, pinned:()=>false,
    setTimeout(fn, delay = 0) {
      timers.set(++sequence, {at:clock + delay, fn})
      return sequence
    },
    clearTimeout:id => timers.delete(id),
    queueMicrotask:fn => env.setTimeout(fn),
    request:(path, key, headers, reply, current) => requests.push({path, key, headers, reply, current}),
    session:'a'.repeat(48), active:null, pendingSpeech:null, idleSince:0, fields:new WeakMap(), rendering:false, useContext:false,
    restart:0, pageId:'page', samePage:() => true, suppression:() => '',
    state(next) { assert.equal(next, null); env.session = '' },
    id:() => (++sequence).toString(16).padStart(32, '0'),
    headersFor:(s, at) => ({
      'X-TD-Target':s.id, 'X-TD-Start':String(s.start),
      'X-TD-At':String(at), 'X-TD-Version':String(s.version)
    }),
    eligible:(el,routed) => !!el && (routed || el === focused) && !el.private,
    deepFocus:() => focused,
    newGroup:el => ({el, expected:el.value, slices:[], prefix:'Before ', suffix:' after'}),
    value:el => el.value, selection:() => [7, 8], HTMLInputElement:Input, InputEvent:class {},
    combine:parts => parts.filter(Boolean).join(' '), space:() => '',
    showBadge(){}, refreshDebug(){}, acknowledge(){}, previewSpeech(s,text){s.preview=text}
  }
  runInNewContext(source, env)
  function advance(ms) {
    const end = clock + ms
    for (;;) {
      const due = [...timers].sort((a,b) => a[1].at - b[1].at)[0]
      if (!due || due[1].at > end) break
      timers.delete(due[0])
      clock = due[1].at
      due[1].fn()
    }
    clock = end
  }
  function focus(el) {
    focused = el
    env.reconcile()
    return env.active
  }
  function take(path) {
    const item = requests.shift()
    assert.equal(item?.path, path, 'expected ' + path)
    return item
  }
  const input = new Input('Before X after')
  const slice = focus(input)
  return {env, requests, advance, focus, take, input, slice}
}

function pendingRelease() {
  const f = fixture()
  f.take('/tick').reply(200, {text:'Alpha', version:1, finalLength:5})
  assert.equal(f.input.value, 'Before Alpha after')
  f.advance(50)
  f.focus(null)
  return {...f, release:f.take('/release')}
}

test('lost release and server error preserve the slice and version until the final correction', () => {
  const f = pendingRelease()
  const other = new Input('Before X after')
  f.focus(other)
  const second = f.take('/tick')
  assert.notEqual(second.headers['X-TD-Target'], f.slice.id)
  let previous = f.release
  for (const [code, body] of [[0], [503], [200, {version:1, closed:true, done:false}]]) {
    previous.reply(code, body)
    assert.ok(!f.slice.done)
    f.advance(2000)
    previous = f.take('/release')
    assert.deepEqual({...previous.headers}, {...f.release.headers})
    assert.equal(previous.headers['X-TD-Version'], '1')
  }
  previous.reply(200, {version:2, text:'Alpha done', done:true})
  assert.equal(f.slice.done, true)
  assert.equal(f.input.value, 'Before Alpha done after')
  assert.equal(other.value, 'Before X after')
  f.focus(f.input)
  assert.equal(f.input.value, 'Before Alpha done after')
  assert.equal(other.value, 'Before X after')
})

test('active timeout releases the old segment and resumes without discarding its late result', () => {
  const f = fixture()
  f.take('/tick').reply(0)
  const old = f.take('/release')
  assert.equal(old.headers['X-TD-Target'], f.slice.id)
  assert.ok(!f.slice.done)
  f.advance(150)
  const fresh = f.take('/tick')
  assert.notEqual(fresh.headers['X-TD-Target'], f.slice.id)
  fresh.reply(200, {version:1, text:'Beta', finalLength:4})
  old.reply(200, {version:2, text:'Alpha done', done:true})
  assert.equal(f.input.value, 'Before Alpha done Beta after')
})

test('stale rounds and previous sessions cannot overwrite or cancel current dictation', () => {
  const f = fixture()
  const tick = f.take('/tick')
  assert.equal(tick.current(), true)
  f.focus(null)
  const release = f.take('/release')
  assert.equal(tick.current(), false)
  tick.reply(403)
  assert.equal(f.env.session, f.slice.key)
  f.env.session = 'b'.repeat(48)
  assert.equal(release.current(), false)
  release.reply(200, {version:1, text:'stale', done:true})
  assert.equal(f.slice.text, '')
  f.advance(35000)
  assert.equal(f.requests.length, 0)
})

test('manual edits and session changes stop an already scheduled retry', () => {
  for (const edit of [true, false]) {
    const f = pendingRelease()
    f.release.reply(0)
    if (edit) {
      f.input.value = 'typed by hand'
      f.env.invalidate(f.slice.group)
    } else f.env.session = 'b'.repeat(48)
    f.advance(35000)
    assert.equal(f.requests.length, 0)
    assert.equal(f.input.value, edit ? 'typed by hand' : 'Before Alpha after')
  }
})

test('403, expired targets, failed recognition and final snapshots never retry', () => {
  for (const [code, body] of [[403], [410], [200, {failed:true}], [200, {version:1, done:true}]]) {
    const f = pendingRelease()
    f.release.reply(code, body)
    if (code === 403) assert.equal(f.env.session, '')
    else assert.equal(f.slice.done, true)
    f.advance(35000)
    assert.equal(f.requests.length, 0)
  }
})

test('a release cannot retry indefinitely or start another retry past 30 seconds', () => {
  const f = pendingRelease()
  let attempts = 0
  f.release.reply(0)
  for (;;) {
    f.advance(3000)
    if (!f.requests.length) break
    assert.ok(++attempts <= 6)
    f.take('/release').reply(0)
  }
  assert.equal(attempts, 6)
  assert.equal(f.slice.done, true)
  for (const delay of [29999, 30001]) {
    const late = pendingRelease()
    late.advance(delay)
    late.release.reply(0)
    late.advance(5000)
    assert.equal(late.requests.length, 0)
    assert.equal(late.slice.done, true)
  }
})

test('terminal paste appends only finalized text in the same focused terminal', () => {
  const begin = client.indexOf('  function terminalPaste(')
  const end = client.indexOf('  function eligible(', begin)
  assert.ok(begin >= 0 && end > begin)
  const sent = [], written = []
  const el = {value:'', dispatchEvent(e) { sent.push(e.clipboardData.text) }}
  const group = {el, expected:'', terminal:{}}
  const active = {id:'a', key:'test', group, text:'draft', version:1}
  const env = {
    inputAllowed:()=>true,recordDelivery(){},active, session:'test', rendering:false, debug:null, deepFocus:() => el,
    samePage:() => true, eligible:() => true, terminalScreen:() => group.terminal,
    selection:() => [0,0], acknowledge:(_, length) => written.push(length),
    DataTransfer:class { setData(type, text) { assert.equal(type, 'text/plain'); this.text = text } },
    ClipboardEvent:class { constructor(type, opts) { assert.equal(type, 'paste'); Object.assign(this,opts) } }
  }
  runInNewContext(section('var filterVoice', 'function rememberOwned(')+client.slice(begin,end), env)
  const paste = () => env.terminalPaste(group)
  paste()
  assert.deepEqual(sent, [])
  active.text = 'hello'
  active.finalVersion = active.version = 2
  paste()
  paste()
  active.text = 'hello 世界'
  active.finalVersion = active.version = 3
  paste()
  for (const text of ['changed', 'hello 世界\rsubmit', 'hello 世界\nsubmit',
    'hello 世界\u001b[1D', 'hello 世界\t', 'hello 世界\u2028']) {
    active.text = text
    active.finalVersion = ++active.version
    paste()
  }
  active.text = 'hello 世界 blocked'
  active.finalVersion = ++active.version
  env.inputAllowed=()=>false
  env.terminalPaste(group,true)
  env.inputAllowed=()=>true
  active.text = 'hello 世界 stale'
  env.deepFocus = () => null
  paste()
  env.deepFocus = () => el
  active.until = 1
  paste()
  assert.deepEqual(sent, ['hello', ' 世界'])
  assert.deepEqual(written, [5, 8])
})

test('streaming is toast-only until the same version is confirmed, including a second pending sentence', () => {
  const f = fixture()
  const poll = data => { f.take('/tick').reply(200,data); f.advance(140) }
  poll({version:1,text:'Draft',speech:true,refining:false})
  assert.equal(f.slice.preview,'Draft')
  assert.equal(f.input.value,'Before X after')
  poll({version:2,text:'Hello',speech:false,refining:true})
  assert.equal(f.input.value,'Before X after')
  poll({version:2,text:null,speech:false,refining:false})
  assert.equal(f.input.value,'Before Hello after')
  poll({version:3,text:'Hello world',finalLength:5})
  assert.equal(f.slice.preview,'world')
  assert.equal(f.input.value,'Before Hello after')
  poll({version:3,text:null,finalLength:11})
  assert.equal(f.input.value,'Before Hello world after')
  assert.equal(f.slice.preview,'')
})

test('original focus interval owns late finals, including when results arrive in reverse',()=>{
  const f=fixture()
  f.take('/tick').reply(200,{version:1,text:'partial',finalLength:0})
  f.advance(50)
  const other = new Input('Before X after')
  f.focus(other)
  const late=f.take('/release')
  f.take('/tick').reply(200,{version:1,text:'second',finalLength:6})
  late.reply(200,{version:2,text:'first',done:true})
  assert.equal(f.input.value,'Before first after')
  assert.equal(other.value,'Before second after')
  assert.equal(f.env.deepFocus(),other)
})

test('late results cannot overwrite edits, replacement, opt-out or private targets',()=>{
  for(const mode of ['edit','move','off','private']) {
    const f=pendingRelease()
    if(mode==='edit') f.input.value='manual'
    if(mode==='move') f.input.parentElement={}
    if(mode==='off') f.env.focusTime=false
    if(mode==='private') f.input.private=true
    f.release.reply(200,{version:2,text:'Alpha revised',done:true})
    assert.equal(f.input.value,mode==='edit'?'manual':'Before Alpha after')
  }
})

test('stable punctuation commits continuously and final correction replaces only the owned span',()=>{
  const f=fixture()
  let v=0
  const hear=(text,end=0)=>{f.take('/tick').reply(200,{text,version:++v,finalLength:end});f.advance(140)}
  hear('真的？第二')
  hear('真的？第二句，继续')
  assert.equal(f.input.value,'Before 真的？ after')
  hear('真的？第二句，继续说')
  assert.equal(f.input.value,'Before 真的？第二句， after')
  hear('真的？第二句，继续说。','真的？第二句，继续说。'.length)
  assert.equal(f.input.value,'Before 真的？第二句，继续说。 after')
  for(const prefix of ['Price 3.14','Dr. Smith','1,200','example.com']) {
    assert.equal(f.env.punctuationEnd(prefix,prefix+' next',0),0)
  }
})

function withInputSwitch() {
  const f = fixture()
  const e = f.env
  Object.assign(e, {
    validUntil:e.now()+15000, sendDelay:1500, level:1, autoSend:false,
    remoteNonce:'', syncWake:null, syncReading:null, refreshFocus(){}, scope:'site', topK:128, wordWeights:'320210110', defaultWeights:'320210110',
    document:{hidden:false,hasFocus:()=>true}, delayMs:()=>1500,
    suppression:el=>el?.private ? 'sensitive' : ''
  })
  runInNewContext(section('function state(value)', '  GM_addValueChangeListener(STATE,'), e)
  f.switchInput = (autoInput,notify=true) => {
    const status = {key:e.session, at:e.now(), autoInput, autoSend:true, level:1}
    e.live = {...status,...e.inputSettings(status,e.live)}
    if (notify) e.state(e.live)
  }
  return f
}

test('log-only closes pending drafts and skips ordinary targets, while keeping password masks alive',()=>{
  const f=withInputSwitch()
  const old=f.take('/tick')
  f.switchInput(false)
  assert.equal(f.env.active,null)
  assert.equal(f.env.live.autoSend,false)
  const late=f.take('/release')
  old.reply(200,{version:1,text:'stale',finalLength:5})
  f.advance(160)
  assert.equal(f.requests.length,0)
  f.input.private=true
  f.advance(160)
  assert.equal(f.env.active.mode,'sensitive')
  f.take('/tick')
  f.switchInput(true)
  assert.equal(f.env.active.mode,'sensitive')
  f.input.private=false
  const fresh=f.focus(f.input)
  assert.notEqual(fresh.id,f.slice.id)
  f.take('/release')
  late.reply(200,{version:2,text:'stale',done:true})
  assert.equal(f.input.value,'Before X after')
  f.take('/tick').reply(200,{version:1,text:'fresh',finalLength:5})
  assert.equal(f.input.value,'Before fresh after')
})

test('old intervals cannot write while manager notifications lag or a beforeinput handler disables delivery',()=>{
  for (const scenario of ['off','missed','handler']) {
    const f=withInputSwitch()
    if (scenario==='handler') f.input.dispatchEvent=()=>{ f.switchInput(false); return true }
    else {
      f.switchInput(false,false)
      if (scenario==='missed') f.switchInput(true,false)
    }
    f.take('/tick').reply(200,{version:1,text:'blocked',finalLength:7})
    assert.equal(f.input.value,'Before X after',scenario)
  }
})

test('input is on by default and re-enable fences wake logs that began while off',()=>{
  const f=withInputSwitch(), e=f.env
  assert.equal(e.inputSettings({key:e.session},null).autoInput,true)
  let listen
  const routed=[]
  e.on=(_,name,fn)=>{ listen=fn }
  e.onWake(null,'tab-dictation:wake-log',event=>routed.push(event.detail))
  const speak=start=>listen({detail:JSON.stringify({start})})
  f.switchInput(false)
  speak(9000)
  f.advance(50)
  f.switchInput(true)
  const cutoff=e.inputSince
  f.advance(10)
  f.switchInput(true)
  assert.equal(e.inputSince,cutoff)
  speak(9000)
  speak(cutoff)
  speak(cutoff+1)
  assert.deepEqual(routed,[JSON.stringify({start:cutoff+1})])
})

test('automatic lock cannot authorize a pending send once manager storage switches off',()=>{
  const f=withInputSwitch(), e=f.env
  runInNewContext(section('function locked(slice,l)', 'function toggleLock(event)'),e)
  const l=e.active.group.lock={el:f.input,target:e.active.id,key:e.session,mode:'local',nonce:'n'}
  Object.assign(e,{hot:null,currentLock:()=>l,sendMode:'local',autoSend:true})
  Object.assign(e.live,{sendMode:'local',autoSend:true,level:1,at:e.now()})
  assert.equal(e.locked(f.slice,l),true)
  e.live.autoInput=false
  assert.equal(e.locked(f.slice,l),false)
})

test('short-loop filter suppresses final input while retaining unfiltered protocol offsets',()=>{
  const f=fixture()
  const text='Yeah. Yeah. Yeah. Finish the report.'
  f.take('/tick').reply(200,{text,version:1,finalLength:text.length})
  assert.equal(f.input.value,'Before Finish the report. after')
  assert.equal(f.slice.text,text)
  const off=fixture()
  off.env.filterVoice=false
  off.take('/tick').reply(200,{text,version:1,finalLength:text.length})
  assert.equal(off.input.value,'Before '+text+' after')
  const humming=fixture()
  const hum='嗯嗯嗯嗯。'
  humming.take('/tick').reply(200,{text:hum,version:1,finalLength:hum.length})
  assert.equal(humming.input.value,'Before X after')
  const noise=fixture()
  noise.take('/tick').reply(200,{text:'Yeah. Yeah. Yeah.',version:1,finalLength:17})
  assert.equal(noise.input.value,'Before X after')
})
