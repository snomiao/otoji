import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {webcrypto} from 'node:crypto'

const src = readFileSync(new URL('../reading-client.js',import.meta.url),'utf8')
const client = readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
const cryptoHelpers = client.slice(client.indexOf('  const decoder = new TextDecoder()'),
  client.indexOf('  // The hosted build supplies'))
const site = 'https://news.example'
const rule = {id:'rule-1',origin:site,selector:'#feed',initial:true,enabled:true}
function element(...items) {
  const el = {id:'', nodeType:1, isConnected:true, closest(){return this.private},
    getAttribute(){return null}, matches(){return !!this.broad}, childNodes:[]}
  el.childNodes = items.map(item => Object.assign(typeof item === 'string'
    ? {nodeType:3,data:item,length:item.length} : item,{parentElement:el}))
  return el
}
async function until(fn) {
  for (let i=0;i<200 && !fn();i++) await new Promise(resolve=>setTimeout(resolve,5))
  assert.ok(fn())
}
function fixture() {
  const key = 'a'.repeat(48)
  const state = {key,at:1000}
  const cache = new Map([['tab-dictation.live.v1',state]]), writes = [], listeners = []
  function set(name,value) {
    if (value) { cache.set(name,value); writes.push(value) }
    else cache.delete(name)
    for (const [k,cb] of listeners) if (k === name) cb(name,null,value)
  }
  function tab(local, origin = site, owner = '') {
    const document = new EventTarget(), window = new EventTarget()
    window.top = window
    const page = {document,owner,menus:[],messages:[],scans:[],queries:0}
    document.querySelector = css => { page.queries++; return css === '#feed' ? page.feed : null }
    document.addEventListener('tab-dictation:read',e=>page.messages.push(JSON.parse(e.detail)))
    const api = runInNewContext(cryptoHelpers + '\n' + src + '\n;({installReading,seal,keyFor,openBox})',{
      document,window,URL,AbortController,location:{origin},crypto:webcrypto,btoa,atob,TextDecoder,
      encoder:new TextEncoder(),CustomEvent,clearTimeout:()=>{},
      setTimeout(fn,ms){ if(ms===450) page.scans.push(fn); return 1 },
      GM_setValue:set, GM_getValue:k=>cache.get(k), GM_deleteValue:k=>set(k,null),
      GM_addValueChangeListener:(k,cb)=>listeners.push([k,cb]),
      GM_registerMenuCommand:(label,fn)=>page.menus.push(fn),
      getComputedStyle:el=>({visibility:el.hidden?'hidden':'visible',opacity:'1'}),
      MutationObserver:class {
        constructor(fn){ this.fn = fn }
        observe(){page.mutate = this.fn}
        disconnect(){page.mutate = null}
      }
    })
    page.sync = api.installReading({...api,local,now:()=>1000,id:()=>key.slice(0,32),
      owner:()=>page.owner,session:()=>state.key,on:(target,...args)=>target.addEventListener(...args)})
    page.configure = (rules,enabled=true) => document.dispatchEvent(new CustomEvent('tab-dictation:reading-config',
      {detail:JSON.stringify({enabled,rules})}))
    return page
  }
  return {tab,key,state,writes,cache}
}

test('only the owning hub receives encrypted same-origin updates and observers stop with the session', async()=>{
  const {key,tab,writes,state,cache} = fixture()
  const hub = tab(true,'https://hub.example',key), other = tab(true,'https://hub.example')
  const page = tab(false), wrong = tab(false,'https://news.example.evil')
  page.feed = element('Public message',Object.assign(element('excluded'),{private:true}),
    Object.assign(element('hidden'),{hidden:true}), Object.assign(element('credential'),{id:'password'}))
  hub.configure([rule])
  await until(()=>hub.messages.length)
  assert.deepEqual(hub.messages,[{id:rule.id,text:'Public message',origin:site}])
  assert.equal(wrong.queries,0)
  assert.equal(other.messages.length,0)
  assert.doesNotMatch(JSON.stringify(writes),/Public|news\.example|feed/)
  page.feed = element('Public message continued')
  page.mutate(); page.mutate()
  assert.equal(page.scans.length,1)
  page.scans.shift()()
  await until(()=>hub.messages.length===2)
  assert.equal(hub.messages[1].text,'continued')
  state.key = ''
  hub.sync(); page.sync()
  assert.equal(page.mutate,null)
  assert.equal(cache.has('tab-dictation.reading.v1'),false)
})

test('initial opt-out, replacement, menu stop and disabled rules', async()=>{
  const {tab,key} = fixture()
  const hub = tab(true,'https://hub.example',key), page=tab(false)
  page.feed = element('Existing')
  hub.configure([{...rule,initial:false}])
  await until(()=>page.mutate)
  page.feed = element('Later')
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length)
  assert.deepEqual(hub.messages.map(m=>m.text),['Later'])
  page.menus.at(-1)()
  assert.equal(page.mutate,null)
  const next = tab(false)
  await until(()=>next.mutate)
  hub.configure([{...rule,enabled:false}])
  await until(()=>!next.mutate)
})

test('only the selected range is read and a non-owner cannot enable monitoring', async()=>{
  const {tab,key,writes} = fixture()
  const hub = tab(true,'https://hub.example',key), other = tab(true,'https://hub.example')
  const page = tab(false)
  other.configure([rule])
  assert.equal(writes.length,0)
  hub.configure([rule])
  await until(()=>page.mutate)
  const root=element('Only these words please'), n=root.childNodes[0]
  page.document.getSelection=()=>({rangeCount:1,getRangeAt:()=>({
    commonAncestorContainer:n,startContainer:n,startOffset:5,endContainer:n,endOffset:16,intersectsNode:()=>true
  })})
  page.menus[0]()
  await until(()=>hub.messages.length)
  assert.equal(hub.messages[0].text,'these words')
  assert.match(hub.messages[0].id,/^manual-/)
  assert.doesNotMatch(JSON.stringify(writes),/these words/)
})

test('voice binding requires a focused page and a small nonprivate selection, reads it and follows updates', async()=>{
  const {tab,key,writes,state} = fixture()
  const hub = tab(true,'https://hub.example',key), page = tab(false)
  assert.equal(hub.sync.bindSelection, undefined)
  const bind = page.sync.bindSelection
  const doc = page.document
  doc.hasFocus = () => true
  const root = page.feed = Object.assign(element('Other text. Read me'),{id:'feed'})
  const text = root.childNodes[0]
  let selection = {rangeCount:1,isCollapsed:false,getRangeAt:()=>({
    commonAncestorContainer:text,startContainer:text,endContainer:text,startOffset:12,endOffset:19,
    intersectsNode:()=>true
  })}
  doc.getSelection = () => selection
  assert.equal(bind(),false)
  hub.configure([{...rule,selector:'#unmatched'}])
  await until(()=>page.mutate)
  for (const property of ['private','hidden','broad']) {
    root[property] = true
    assert.equal(bind(),false)
    root[property] = false
  }
  doc.hasFocus = () => false
  assert.equal(bind(),false)
  doc.hasFocus = () => true
  selection.isCollapsed = true
  assert.equal(bind(),false)
  selection.isCollapsed = false
  root.childNodes.push(Object.assign(element('hidden'),{private:true}))
  assert.equal(bind(),false)
  root.childNodes.pop()
  assert.equal(bind(),true)
  await until(()=>hub.messages.length)
  assert.equal(hub.messages[0].text,'Read me')
  page.feed = element('Other text. Read me now')
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length===2)
  assert.equal(hub.messages[1].text,'now')
  assert.doesNotMatch(JSON.stringify(writes),/Other text|Read me|feed/)
  selection = null
  assert.equal(bind(),false)
  state.key=''
  assert.equal(bind(),false)
})

test('panel pause and pick observe the active reading session', async()=>{
  const {tab,key} = fixture()
  const hub = tab(true,'https://hub.example',key), page=tab(false)
  const {paused,setPaused,pick} = page.sync
  assert.equal(pick(),false)
  assert.equal(setPaused(true),false)
  page.feed = element('Existing')
  hub.configure([rule])
  await until(()=>page.mutate)
  assert.equal(setPaused(true),true)
  assert.equal(paused(),true)
  assert.equal(page.mutate,null)
  assert.equal(setPaused(false),true)
  assert.equal(paused(),false)
  assert.ok(page.mutate)
  let tip
  page.document.createElement = ()=>({style:{},setAttribute(){},remove(){tip=null}})
  page.document.documentElement = {appendChild(el){tip=el}}
  assert.equal(pick(),true)
  assert.ok(tip)
  hub.configure([],false)
  await until(()=>!tip)
  assert.equal(pick(),false)
})
