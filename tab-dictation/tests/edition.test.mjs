import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source = file => readFileSync(new URL('../'+file, import.meta.url),'utf8')
const helper = source('edition.js')
const base = 'https://dev.test/dictation'
const liveKey = 'tab-dictation.live.v1'
const revision = 'tab-dictation.hmr.v1'
const dev = source('loader.js').replace('/*__TD_EDITION__*/', () => helper)
  .replace('__TAB_DICTATION_BASE__',base)
const tick = () => new Promise(resolve => setImmediate(resolve))
const fixtureClient = (body = '') => "// ==UserScript==\nconst HUB = '" + base +
  "'\nrecord('dev start')\n__tdHot.dispose(()=>record('dev stop'))\n" + body

// Independent manager worlds. Only their document and window are shared.
function fixture(hub = false) {
  const document = new EventTarget(), window = new EventTarget()
  document.documentElement = {dataset:{browser:'true',dev:'true'}}
  document.hasFocus = () => true
  let seq = 0, clock = 10000
  const log = [], requests = [], listeners = new Map(), menus = new Map(), timers = new Map()
  const values = new Map(), devListeners = []
  const context = {
    document, window, location:new URL(hub ? base+'/' : 'https://editor.test/'),
    AbortController, queueMicrotask, Event, CustomEvent,
    record:msg=>log.push(msg), console:{warn() {}},
    setTimeout(fn,ms) { timers.set(++seq,{fn,ms}); return seq },
    clearTimeout(key) { timers.delete(key) },
    Date:{now:()=>clock}
  }
  const production = () => runInNewContext(helper+`
    dictationEdition('prod', () => mountProduction((hot,listen,menu,later,cancel,request,unlisten) => {
      record('prod start')
      listen('test', () => record('old listener'))
      unlisten(listen('short', () => record('temporary')))
      menu('test', () => record('old menu'))
      later(() => record('old timer'), 30)
      request({onload:()=>record('old response')})
      window.addEventListener('test', () => record('prod event'), {signal:hot.signal})
      hot.dispose(() => record('prod stop'))
    }))
  `,{...context,
    GM_addValueChangeListener(name,fn) { listeners.set(++seq,fn); return seq },
    GM_removeValueChangeListener(key) { listeners.delete(key) },
    GM_registerMenuCommand(name,fn) { menus.set(++seq,fn); return seq },
    GM_unregisterMenuCommand(key) { menus.delete(key) },
    GM_xmlhttpRequest(req) { requests.push(req); return {abort() { req.aborted = true }} }
  })
  const development = () => runInNewContext(dev, {...context,
    GM_getValue:(name,fallback)=>values.get(name)??fallback,
    GM_addValueChangeListener:(k,fn)=>devListeners.push({k,fn}),
    GM_registerMenuCommand:()=>{}, GM_unregisterMenuCommand:()=>{},
    GM_setValue:()=>{}, GM_deleteValue:()=>{}, GM_removeValueChangeListener:()=>{},
    GM_openInTab:()=>{}, GM_xmlhttpRequest:req=>requests.push(req)
  })
  function set(key,value) {
    values.set(key,value)
    for (const {k,fn} of devListeners) if (k===key) fn(key,null,value,true)
  }
  return {production,development,log,menus,listeners,timers,requests,document,window,set,
    begin:()=>set(liveKey,{key:'a'.repeat(48),at:clock}),
    end:()=>set(liveKey,null),
    respond:(body,status=200)=>requests.at(-1).onload({status,responseText:fixtureClient(body)}),
    expire() {
      clock+=16000
      for (const [key,t] of [...timers]) if (t.ms >= 15000) { timers.delete(key); t.fn() }
    }
  }
}

test('loading or failed Dev leaves production active, including failed initial mount',async()=>{
  const h=fixture()
  h.production()
  h.development()
  assert.equal(h.requests.length,2)
  h.begin()
  assert.deepEqual(h.log,['prod start'])
  h.respond('',500)
  h.begin()
  h.respond('throw Error("mount failed")')
  await tick()
  assert.deepEqual(h.log,['prod start','dev start','dev stop'])
  assert.equal(h.menus.size,1)
  h.window.dispatchEvent(new Event('test'))
  assert.equal(h.log.at(-1),'prod event')
})

test('late Dev success cancels all production work and stale callbacks, and stays active for idle labels on stop',async()=>{
  const h=fixture()
  h.production()
  const pending=h.requests[0], listener=[...h.listeners.values()][0], menu=[...h.menus.values()][0]
  const timer=[...h.timers.values()][0]
  h.development()
  h.begin()
  h.respond()
  await tick()
  assert.equal(h.menus.size,0)
  assert.equal(h.listeners.size,0)
  assert.equal(pending.aborted,true)
  listener(); menu(); timer.fn(); pending.onload()
  h.window.dispatchEvent(new Event('test'))
  assert.deepEqual(h.log,['prod start','dev start','prod stop'])
  h.end()
  await tick()
  assert.deepEqual(h.log,['prod start','dev start','prod stop'])
  assert.equal(h.menus.size,0)
  assert.equal(h.listeners.size,0)
})

test('production arriving second defers to mounted Dev, survives rollback and stays deferred after mic expiry',async()=>{
  const h=fixture()
  h.begin(); h.development(); h.respond(); h.production()
  await tick()
  assert.deepEqual(h.log,['dev start'])
  h.set(revision,'9')
  assert.equal(h.requests.length,1)
  h.set('tab-dictation.quiet.v1',{key:'a'.repeat(48),at:10000,quiet:true})
  assert.equal(h.requests.length,2)
  h.respond('throw Error("bad reload")')
  await tick()
  assert.ok(!h.log.includes('prod start'))
  h.expire()
  await tick()
  assert.deepEqual(h.log,['dev start','dev stop','dev start','dev stop','dev start'])
})

test('hub claims only after mount, and a page message alone cannot claim Dev or supply code',async()=>{
  const h=fixture(true)
  h.production()
  h.document.dispatchEvent(new CustomEvent('tab-dictation:edition-change',{detail:'record("page")'}))
  h.development()
  await tick()
  assert.deepEqual(h.log,['prod start'])
  h.respond()
  await tick()
  assert.deepEqual(h.log,['prod start','dev start','prod stop'])
  h.end()
  await tick()
  assert.equal(h.log.at(-1),'prod stop')
})

test('both installers advertise coexistence and include dated release notes',()=>{
  const native=source('vite.config.js').match(/description: '([^']+)'/)[1]
  const browser=source('../web/dictation.build.ts').match(/@description +(.+)/)[1]
  assert.equal(native,browser)
  for(const description of [native,source('client.user.js').match(/@description +(.+)/)[1]]){
    assert.match(description,/可与.*同时启用/)
    assert.match(description,/最近更新: \d{4}-\d{2}-\d{2} · .+$/)
  }
})
