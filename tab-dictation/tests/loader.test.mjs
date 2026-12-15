// The real dev installer runs in a disposable VM with manager-scoped APIs.
// No browser, microphone, persistent storage, service or network connection.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const base = 'https://mic.example.test/dictation'
const client = base + '/tab-dictation.user.js'
const loader = readFileSync(new URL('../loader.js', import.meta.url), 'utf8')
  .replaceAll('__TAB_DICTATION_BASE__', base)
const QUIET = 'tab-dictation.quiet.v1'
const LIVE = 'tab-dictation.live.v1', REV = 'tab-dictation.hmr.v1'
const now = 1700000000000
const live = {key:'a'.repeat(48), at:now}
const next = () => new Promise(resolve => setImmediate(resolve))

function fixture({url = 'https://editor.example.test/', state = null, focused = true,
  hidden = false, dev = true, browser = false} = {}) {
  const window = new EventTarget(), document = new EventTarget()
  document.documentElement = {dataset:{dev:String(dev), browser:String(browser)}}
  document.hidden = hidden
  document.hasFocus = () => focused
  document.draft = {text:'original', start:0, end:0}
  const log = [], warnings = [], requests = [], sockets = []
  const values = new Map([[LIVE,state]]), listeners = new Map(), timers = new Map(), menus = new Map()
  let id = 0, clock=now
  function set(key, value, remote = true) {
    const old = values.get(key)
    values.set(key, value)
    for (const entry of [...listeners.values()]) {
      if (entry.key === key) entry.fn(key, old, value, remote)
    }
  }
  function request(options) {
    const pending = {
      options, aborted:false,
      abort() {
        this.aborted = true
        options.onabort?.({status:0})
      },
      finish(text, extras = {}) {
        options.onload?.({status:200, responseText:text, finalUrl:options.url, ...extras})
      },
      timeout() { options.ontimeout?.({status:0}) }
    }
    requests.push(pending)
    return pending
  }
  class WebSocket {
    constructor(url) {
      this.url = url
      this.closed = false
      sockets.push(this)
    }
    receive(value) { this.onmessage?.({data:JSON.stringify(value)}) }
    close() { this.closed = true; this.onclose?.() }
  }
  const context = {
    window, document, location:new URL(url), WebSocket, Event, CustomEvent, AbortController, URL,
    Date:{now:() => clock}, queueMicrotask, console:{warn:message => warnings.push(message)},
    record:message => log.push(message),
    GM_getValue:(key, fallback) => values.has(key) ? values.get(key) : fallback,
    GM_setValue:(key,value) => set(key,value,false),
    GM_deleteValue:key => values.delete(key),
    GM_addValueChangeListener(key, fn) { listeners.set(++id, {key,fn}); return id },
    GM_removeValueChangeListener:key => listeners.delete(key),
    GM_registerMenuCommand(name, fn) { menus.set(++id, {name,fn}); return id },
    GM_unregisterMenuCommand:key => menus.delete(key),
    GM_openInTab:href => log.push('open ' + href),
    GM_xmlhttpRequest:request,
    setTimeout(fn, delay, ...args) { timers.set(++id,{fn,delay,args}); return id },
    clearTimeout:key => timers.delete(key),
  }
  runInNewContext(loader, context)
  return {
    log, warnings, listeners, menus, requests, timers, sockets, values, set, document, window,
    scripts:() => requests.filter(r => r.options.url === client),
    side:() => requests.filter(r => r.options.url !== client),
    focus(value) { focused = value; window.dispatchEvent(new Event(value ? 'focus' : 'blur')) },
    visibility(value) { document.hidden = !value; document.dispatchEvent(new Event('visibilitychange')) },
    change(revision, files) {
      document.dispatchEvent(new CustomEvent('tab-dictation:update', {detail:JSON.stringify({revision, files})}))
    },
    advance(ms){clock+=ms},
    fire(delay) {
      for (const [id, item] of [...timers]) if (item.delay === delay) {
        timers.delete(id)
        item.fn(...item.args)
      }
    }
  }
}

// Mock only the downloaded client. Exercise every lifetime hook offered by the
// actual installer, including late callbacks from an already aborted request.
function program(name, extra = '') {
  return [
    '// ==UserScript==',
    '// ==/UserScript==',
    "const HUB = '" + base + "'",
    'const name = ' + JSON.stringify(name),
    "record('mounted ' + name)",
    "if (__tdHot.data.draft) document.draft = {...__tdHot.data.draft}",
    "const temporary = GM_addValueChangeListener('temp', () => record('temp'))",
    'GM_removeValueChangeListener(temporary)',
    "GM_addValueChangeListener('notice', () => record('listener ' + name))",
    "GM_registerMenuCommand(name, () => record('menu ' + name))",
    "window.addEventListener('probe', () => record('event ' + name), {signal:__tdHot.signal})",
    "setTimeout(tag => record('timer ' + tag), 50, name)",
    "clearTimeout(setTimeout(() => record('cancelled'), 5))",
    "GM_xmlhttpRequest({url:HUB + '/probe', onload:() => record('load ' + name),",
    "  onerror:() => record('error ' + name), onabort:() => record('abort ' + name),",
    "  ontimeout:() => record('timeout ' + name)})",
    "__tdHot.dispose(data => {data.draft = {...document.draft}; record('disposed ' + name)})",
    extra,
  ].join('\n')
}

function probe(h) {
  h.set('notice', 'sent')
  h.window.dispatchEvent(new Event('probe'))
  h.fire(5)
  h.fire(50)
}

test('idle editors load only in foreground; visibility and focus are rechecked before mounting', () => {
  const h = fixture({state:null, focused:false, hidden:true})
  h.set(LIVE,{...live, at:now - 15001})
  h.focus(true)
  assert.equal(h.requests.length, 0)
  h.visibility(true)
  assert.equal(h.scripts().length, 1)
  const request = h.scripts()[0]
  assert.equal(request.options.url, client)
  assert.equal(request.options.anonymous, true)
  assert.equal(request.options.nocache, true)
  assert.equal(request.options.method, 'GET')
  h.visibility(false)
  request.finish(program('idle'))
  h.focus(false)
  h.visibility(true)
  h.set(LIVE,null)
  assert.deepEqual(h.log,[])
  h.focus(true)
  assert.deepEqual(h.log,['mounted idle'])
  h.set(LIVE,live)
  h.set(LIVE,null)
  assert.deepEqual(h.log,['mounted idle'])
  assert.equal(h.scripts().length,1)
  assert.equal(h.sockets.length,0)
})

test('speech and stale or mismatched quiet markers defer only replacements and coalesce revisions',()=>{
  for(const url of [base+'/', 'https://editor.example.test/']){
    const h=fixture({state:live,url})
    h.scripts()[0].finish(program('active'))
    h.set(REV,'21')
    h.set(REV,'22')
    const ok={...live,quiet:true}
    for(const marker of [null,live,{...ok,quiet:false},{...ok,quiet:1},{...ok,key:'different'},
      {...ok,at:now-5500},{...ok,at:now+1},{...ok,at:String(now)}])h.set(QUIET,marker)
    assert.equal(h.scripts().length,1)
    assert.deepEqual(h.log,['mounted active'])
    h.set(QUIET,{...ok,at:now-5499})
    assert.equal(h.scripts().length,2)
    h.set(QUIET,{...ok,quiet:false})
    h.scripts()[1].finish(program('stale'))
    h.set(REV,'23')
    assert.deepEqual(h.log,['mounted active'])
    h.set(QUIET,ok)
    assert.equal(h.scripts().length,3)
    const owner={...live,key:'b'.repeat(48)}
    h.set(LIVE,owner)
    h.scripts()[2].finish(program('latest'))
    assert.deepEqual(h.log,['mounted active'])
    assert.equal(h.side()[0].aborted,false)
    h.set(QUIET,{...owner,quiet:true})
    assert.deepEqual(h.log,['mounted active','disposed active','mounted latest'])
    assert.equal(h.scripts().length,3)
    assert.equal(h.side()[0].aborted,true)
  }
})

test('stop or heartbeat expiry unblocks pending updates even without a quiet event',()=>{
  for(const stop of [true,false]){
    const h=fixture({state:live})
    h.scripts()[0].finish(program('old'))
    h.set(REV,'9')
    assert.equal(h.scripts().length,1)
    if(stop)h.set(LIVE,null)
    else {h.advance(15001);h.fire(15001)}
    assert.equal(h.scripts().length,2)
    h.scripts()[1].finish(program('new'))
    assert.deepEqual(h.log,['mounted old','disposed old','mounted new'])
  }
})

test('hidden tabs retain bindings and skip a staged revision superseded while frozen',()=>{
  const h=fixture()
  h.scripts()[0].finish(program('bound'))
  h.set(REV,'1')
  h.focus(false)
  h.scripts()[1].finish(program('staged'))
  h.visibility(false)
  h.values.set(REV,'2')
  h.window.dispatchEvent(new Event('pageshow'))
  probe(h)
  assert.deepEqual(h.log,['mounted bound','listener bound','event bound','timer bound'])
  assert.equal(h.scripts().length,2)
  h.focus(true)
  h.visibility(true)
  assert.equal(h.scripts().length,3)
  h.scripts()[2].finish(program('latest'))
  assert.deepEqual(h.log.slice(-2),['disposed bound','mounted latest'])
})

test('late callbacks from timed-out requests cannot replace a retry of the same revision',()=>{
  const h=fixture()
  const first=h.scripts()[0]
  first.timeout()
  h.focus(true)
  first.finish(program('stale'))
  first.options.onerror()
  assert.deepEqual(h.log,[])
  h.scripts()[1].finish(program('ok'))
  assert.deepEqual(h.log,['mounted ok'])
  assert.equal(h.warnings.length,1)
})

test('badge updates are bridged monotonically and older events cannot downgrade shared state',()=>{
  const h=fixture({url:base+'/'})
  h.scripts()[0].finish(program('hub'))
  for(const [i,file] of ['badge-panel.js','badge-data.js'].entries()){
    h.change(String(10+i),[file])
    assert.equal(h.values.get(REV),i?'10':undefined)
    h.scripts().at(-1).finish(program(file))
    assert.equal(h.values.get(REV),String(10+i))
  }
  h.change('5',['client.user.js'])
  assert.equal(h.values.get(REV),'11')
  assert.equal(h.scripts().length,3)
})

test('a new revision disposes old manager resources and restores draft text and selection', () => {
  const h = fixture()
  h.scripts()[0].finish(program('a', "__tdHot.dispose(() => { throw new Error('isolated cleanup failure') })"))
  const old = h.side()[0]
  const late = [...h.timers.values()][0]
  const draft = {text:'Keep this\nexactly', start:4, end:9}
  h.document.draft = draft
  h.set(REV,'101')
  h.scripts()[1].finish(program('b'))
  assert.deepEqual(h.log, ['mounted a','disposed a','mounted b'])
  assert.equal(old.aborted, true)
  assert.equal(h.document.draft.text, draft.text)
  assert.equal(h.document.draft.start, 4)
  assert.equal(h.document.draft.end, 9)
  assert.notEqual(h.document.draft, draft)
  assert.equal(h.timers.size, 1)
  assert.equal(h.listeners.size, 4)
  assert.equal(h.menus.size, 2)
  assert.equal([...h.menus.values()].at(-1).name, 'b')
  old.finish('stale')
  old.timeout()
  old.options.onerror()
  late.fn(...late.args)
  h.set('temp', 1)
  probe(h)
  assert.deepEqual(h.log.slice(3), ['listener b','event b','timer b'])
  h.side()[1].timeout()
  h.visibility(false)
  h.set(REV, '102')
  assert.equal(h.side()[1].aborted, false)
  assert.equal(h.log.at(-1), 'timeout b')
  assert.equal(h.listeners.size, 4)
  assert.equal(h.menus.size, 2)
  assert.equal(h.scripts().length, 2)
  h.visibility(true)
  assert.equal(h.scripts().length, 3)
})

test('invalid, duplicate and superseded revisions cannot activate stale responses', async () => {
  const h = fixture()
  for (const value of ['',null,'unsafe','1.5','-10','3'.repeat(25),42]) h.set(REV,value)
  h.scripts()[0].finish(program('first'))
  assert.deepEqual(h.log, ['mounted first'])
  h.set(REV,'1')
  h.set(REV,'1')
  h.set(REV,'2')
  assert.equal(h.scripts().length, 2)
  h.scripts()[1].finish(program('obsolete'))
  assert.equal(h.scripts().length, 3)
  h.set(REV,'3')
  h.scripts()[2].timeout()
  await next()
  assert.equal(h.scripts().length, 4)
  h.scripts()[3].finish(program('latest'))
  h.set(REV,'3')
  h.set(REV,'2')
  assert.deepEqual(h.log, ['mounted first','disposed first','mounted latest'])
  assert.equal(h.scripts().length, 4)
})

test('redirects, non-scripts, wrong service and unsuccessful responses preserve the old client', () => {
  const h = fixture()
  h.scripts()[0].finish(program('stable'))
  const script = program('bad')
  for (const [i, [text, options]] of [
    [script, {status:403}], [script, {finalUrl:'https://other.example.test/client.js'}],
    [script.replace(base, 'https://elsewhere.example.test'), {}],
    ['<html>' + script, {}], [null, {}],
  ].entries()) {
    h.set(REV,String(i + 1))
    h.scripts().at(-1).finish(text, options)
  }
  assert.deepEqual(h.log, ['mounted stable'])
  assert.equal(h.warnings.length, 5)
  assert.equal(h.side()[0].aborted, false)
})

test('syntax failure keeps the running instance, runtime failure remounts the previous version', () => {
  const h = fixture()
  h.scripts()[0].finish(program('good'))
  h.document.draft = {text:'unchanged', start:1, end:4}
  h.set(REV,'1')
  h.scripts()[1].finish(program('invalid', 'if ('))
  assert.deepEqual(h.log, ['mounted good'])
  assert.equal(h.side()[0].aborted, false)
  h.set(REV,'2')
  h.scripts()[2].finish(program('broken', "__tdHot.data.draft = {text:'corrupt'}; throw new Error('mount failed')"))
  assert.deepEqual(h.log, ['mounted good','disposed good','mounted broken','disposed broken','mounted good'])
  assert.equal(h.side()[0].aborted, true)
  assert.equal(h.side()[1].aborted, true)
  assert.equal(h.side()[2].aborted, false)
  assert.equal(h.document.draft.text, 'unchanged')
  assert.equal(h.warnings.length, 2)
  probe(h)
  assert.deepEqual(h.log.slice(5), ['listener good','event good','timer good'])
  h.focus(true)
  h.scripts()[3].finish(program('fixed'))
  assert.equal(h.log.at(-1), 'mounted fixed')
})

test('only the exact trusted hub bridges dev events, and only relevant filenames trigger a download', () => {
  for (const url of ['https://other.example.test/dictation/', base + '/extra/', base + '-other/']) {
    const h = fixture({url, state:null})
    h.change('1234', ['client.user.js'])
    assert.equal(h.sockets.length, 0)
    assert.equal(h.values.has(REV), false)
    assert.equal(h.scripts().length, 1)
  }
  const h = fixture({url:base + '/', state:null, focused:false, hidden:true, browser:true})
  assert.equal(h.document.documentElement.dataset.tabDictationDev, '1')
  assert.equal(h.sockets.length, 0)
  h.scripts()[0].finish(program('web'))
  h.change('bad', ['client.user.js'])
  h.change('5', ['public/app.js','public/style.css','https://elsewhere.test'])
  h.change('6', 'client.user.js')
  assert.equal(h.values.has(REV), false)
  h.change('7', ['browser/relay.js'])
  assert.equal(h.values.has(REV),false)
  h.scripts()[1].finish(program('web-next'))
  assert.equal(h.values.get(REV), '7')
  assert.equal(h.scripts().length, 2)
  assert.ok(h.scripts().every(request => request.options.url === client))
  assert.equal(fixture({url:base + '/', dev:false}).sockets.length, 0)
})

test('native hub ignores legacy personal terms, forwards only revisions, and ignores a closed socket', () => {
  const h = fixture({url:base + '/', state:null})
  const terms = []
  h.document.addEventListener('tab-dictation:personal', event => terms.push(JSON.parse(event.detail)))
  const socket = h.sockets[0]
  assert.equal(socket.url, 'wss://mic.example.test/dictation/__hot')
  h.document.dispatchEvent(new Event('DOMContentLoaded'))
  assert.equal(h.sockets.length, 1)
  socket.onmessage({data:'invalid JSON'})
  socket.receive(null)
  socket.receive({initial:true, revision:'0', files:['loader.js'], personal:['ExampleTerm']})
  assert.equal(h.values.has(REV), false)
  h.document.dispatchEvent(new Event('tab-dictation:ready'))
  assert.deepEqual(terms, [])
  h.scripts()[0].finish(program('hub'))
  socket.receive({revision:'1234', files:['common-words.bloom'], personal:['ExampleTerm']})
  assert.equal(h.values.has(REV),false)
  h.scripts()[1].finish(program('hub-next'))
  assert.equal(h.values.get(REV), '1234')
  assert.equal(h.scripts().length, 2)
  assert.equal(terms.length, 0)
  assert.ok(!JSON.stringify([...h.values]).includes('ExampleTerm'))
  h.window.dispatchEvent(new Event('pagehide'))
  assert.equal(socket.closed, true)
  socket.receive({revision:'1235', files:['loader.js'], personal:['Late']})
  assert.equal(h.values.get(REV), '1234')
  assert.equal(terms.length, 0)
  h.fire(2500)
  assert.equal(h.sockets.length, 1)
  h.window.dispatchEvent(new Event('pageshow'))
  h.sockets[1].close()
  h.fire(2500)
  assert.equal(h.sockets.length, 3)
  h.window.dispatchEvent(new Event('pagehide'))
})

test('a synchronous quiet notification during installation cannot start a second installer',()=>{
  const h=fixture({url:base+'/',state:live})
  h.scripts()[0].finish(program('hub',"GM_setValue('tab-dictation.quiet.v1',{...GM_getValue('tab-dictation.live.v1'),quiet:true})"))
  assert.equal(h.scripts().length,1)
  h.change('20',['loader.js'])
  h.scripts()[1].finish(program('changed',"GM_setValue('tab-dictation.quiet.v1',null)"))
  assert.equal(h.scripts().length,2)
  assert.deepEqual(h.log,['mounted hub','disposed hub','mounted changed'])
})

test('a newer initial socket snapshot supersedes an in-flight initial client',()=>{
  const h=fixture({url:base+'/'})
  h.sockets[0].receive({initial:true,revision:'103',files:['client.user.js']})
  h.scripts()[0].finish(program('obsolete'))
  assert.equal(h.scripts().length,2)
  h.scripts()[1].finish(program('latest'))
  assert.deepEqual(h.log,['mounted latest'])
})

test('publish only after delivery guards and microphone owner both permit a swap', () => {
  const h=fixture({url:base+'/',browser:true,state:live})
  const updates=[]
  h.document.addEventListener('tab-dictation:client-updated',e=>updates.push(e.detail))
  h.document.routeBusy=true
  h.document.editorBusy=true
  h.set(QUIET,{...live,quiet:true})
  h.scripts()[0].finish(program('a',`
    __tdHot.guard(()=>!document.routeBusy)
    __tdHot.guard(()=>{if(document.editorBusy)throw Error('pending');return true})
  `))
  h.change('401',['client.user.js'])
  h.scripts()[1].finish(program('b'))
  assert.deepEqual(h.log,['mounted a'])
  assert.equal(h.values.has(REV),false)
  h.document.routeBusy=false
  h.fire(250)
  assert.equal(h.values.has(REV),false)
  h.set(QUIET,{...live,quiet:false})
  h.document.editorBusy=false
  h.fire(250)
  assert.equal(h.values.has(REV),false)
  assert.deepEqual(updates,[])
  h.set(QUIET,{...live,quiet:true})
  assert.deepEqual(h.log,['mounted a','disposed a','mounted b'])
  assert.equal(h.values.get(REV),'401')
  assert.deepEqual(updates,['401'])
})

test('only the latest guarded revision is published when an idle editor becomes safe',()=>{
  const h=fixture({url:base+'/'})
  h.document.busy=true
  h.scripts()[0].finish(program('original','__tdHot.guard(()=>!document.busy)'))
  for(const rev of ['61','62']){
    h.change(rev,['wake-client.js'])
    h.scripts().at(-1).finish(program(rev))
    assert.equal(h.values.has(REV),false)
  }
  h.document.busy=false
  h.fire(250)
  assert.deepEqual(h.log,['mounted original','disposed original','mounted 62'])
  assert.equal(h.values.get(REV),'62')
})

test('a failed hub candidate never advertises a revision to destination tabs', () => {
  const h=fixture({url:base+'/',browser:true})
  h.scripts()[0].finish(program('a'))
  h.change('402',['client.user.js'])
  h.scripts()[1].finish(program('b','throw Error("bad mount")'))
  assert.deepEqual(h.log,['mounted a','disposed a','mounted b','disposed b','mounted a'])
  assert.equal(h.values.has(REV),false)
})
