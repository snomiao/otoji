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
    contains(node){for(let p=node;p;p=p.parentElement)if(p===this)return true;return false},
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
    const page = {document,owner,menus:[],messages:[],scans:[],queries:0,location:{origin,href:origin+'/chat/1',pathname:'/chat/1'}}
    document.getSelection = ()=>null
    document.documentElement = {appendChild(el){page.picker=el}}
    document.createElement = tag=>{
      const listeners = {}
      return {tag,style:{},children:[],setAttribute(){},
        appendChild(el){this.children.push(el)},
        attachShadow(){return this},
        addEventListener(type,fn){listeners[type]=fn},
        click(){if(!this.disabled)listeners.click?.({isTrusted:true,stopPropagation(){}})},
        remove(){page.picker=null}}
    }
    page.buttons=()=>page.picker.children.at(-1).children.filter(el=>el.tag==='button')
    page.confirm=()=>page.buttons().find(el=>el.id==='td-confirm-reading').click()
    document.querySelectorAll = css => page.select?.(css) || []
    document.querySelector = css => { page.queries++; return css === '#feed' ? page.feed : null }
    document.addEventListener('tab-dictation:read',e=>page.messages.push(JSON.parse(e.detail)))
    const api = runInNewContext(cryptoHelpers + '\n' + src + '\n;({installReading,seal,keyFor,openBox})',{
      document,window,URL,AbortController,location:page.location,crypto:webcrypto,btoa,atob,TextDecoder,TextEncoder,
      encoder:new TextEncoder(),CustomEvent,clearTimeout:()=>{},
      setTimeout(fn,ms){ if(ms===450) page.scans.push(fn); if(ms===350)page.retry=fn; return 1 },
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
    page.configure = (rules,enabled=true,auto=false) => document.dispatchEvent(new CustomEvent('tab-dictation:reading-config',
      {detail:JSON.stringify({enabled,rules,auto})}))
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

test('binding highlights a public region but announces only changes after explicit confirmation', async()=>{
  const {tab,key,writes,state} = fixture()
  const hub = tab(true,'https://hub.example',key), page = tab(false)
  assert.equal(hub.sync.bindSelection, undefined)
  const bind = page.sync.bindSelection
  const doc = page.document
  doc.hasFocus = () => true
  const root = page.feed = Object.assign(element('Other text. Read me'),{id:'feed',
    getBoundingClientRect(){return {left:10,top:20,width:150,height:50,bottom:70}}})
  const text = root.childNodes[0]
  text.getRootNode=()=>doc
  const selection = {rangeCount:1,isCollapsed:true,getRangeAt:()=>( {
    commonAncestorContainer:text,startContainer:text,endContainer:text,startOffset:12,endOffset:19,
    intersectsNode:()=>true
  })}
  doc.getSelection = () => selection
  assert.equal(bind(),false)
  hub.configure([{...rule,selector:'#unmatched'}])
  await until(()=>page.mutate)
  doc.hasFocus = () => false
  assert.equal(bind(),false)
  doc.hasFocus = () => true
  assert.equal(bind(),true)
  assert.ok(page.picker)
  const disabled=()=>page.buttons().find(el=>el.id==='td-confirm-reading').disabled
  assert.ok(disabled())
  selection.isCollapsed=false
  for(const property of ['private','hidden','broad']){
    root[property]=true
    doc.dispatchEvent(new Event('selectionchange'))
    assert.ok(disabled())
    root[property]=false
  }
  doc.dispatchEvent(new Event('selectionchange'))
  assert.equal(disabled(),false)
  assert.equal(page.picker.children[0].style.width,'150px')
  const parent=Object.assign(element(root),{contains:n=>n===root||n===text,
    getBoundingClientRect(){return {left:0,top:20,width:350,height:50,bottom:70}}})
  root.parentNode=parent
  parent.contains=n=>n===parent||n===root||n===text
  text.parentNode=root
  root.contains=n=>n===root||n===text
  doc.dispatchEvent(new Event('selectionchange'))
  page.buttons().find(el=>el.textContent==='扩大').click()
  assert.equal(page.picker.children[0].style.width,'350px')
  page.buttons().find(el=>el.textContent==='缩小').click()
  assert.equal(page.picker.children[0].style.width,'150px')
  assert.equal(hub.messages.length,0)
  page.confirm()
  assert.equal(page.picker,null)
  assert.equal(hub.messages.length,0)
  page.feed = element('Other text. Read me now')
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length===1)
  assert.equal(hub.messages[0].text,'now')
  assert.doesNotMatch(JSON.stringify(writes),/Other text|Read me|feed/)
  state.key=''
  assert.equal(bind(),false)
})

test('old rows, my own recent messages and protected descendants stay silent', async()=>{
  const {tab,key,writes} = fixture()
  const hub=tab(true,'https://hub.example',key), page=tab(false)
  const row=t=>Object.assign(element(t),{localName:'div'})
  page.feed=element(row('Old.'),row('Visible.'))
  hub.configure([{...rule,initial:false}])
  await until(()=>page.mutate)
  page.sync.remember('My own words!')
  page.feed=element(row('Visible.'),row('My own words。'),row('Their reply!'),
    Object.assign(row('protected'),{private:true}))
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length===1)
  assert.equal(hub.messages[0].text,'Their reply!')
  assert.doesNotMatch(JSON.stringify(writes),/My own|Their reply|protected/)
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
  assert.equal(pick(),true)
  assert.ok(page.picker)
  hub.configure([],false)
  await until(()=>!page.picker)
  assert.equal(pick(),false)
})

test('automatic replies require a receipt and matching new bubbles, then skip self and private text',async()=>{
  const {key,tab,writes}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false)
  const feed=element()
  feed.querySelector=()=>null
  feed.contains=node=>node.parentElement===feed
  function append(text) {
    const item=Object.assign(element(text),{parentElement:feed,localName:'div',textContent:text,
      childElementCount:0,contains:n=>n===item})
    if(feed.childNodes.length)feed.childNodes.at(-1).nextElementSibling=item
    feed.childNodes.push(item)
    return item
  }
  append('Historic')
  hub.configure([],true,true)
  let confirm
  await until(()=>{confirm=page.sync.beforeSend('First voice');return !!confirm})
  const first=append('First voice')
  page.mutate([{addedNodes:[first]}])
  confirm()
  assert.equal(page.sync.monitoring(),false)
  confirm=page.sync.beforeSend('Second voice')
  confirm()
  page.mutate([{addedNodes:[append('Second voice')]}])
  assert.equal(page.sync.monitoring(),true)
  assert.equal(hub.messages.length,0)
  page.sync.beforeSend('Third voice')
  append('Third voice')
  append('Sensitive reply').private=true
  append('New answer')
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length===1)
  assert.equal(hub.messages[0].text,'New answer')
  assert.match(hub.messages[0].id,/^auto-/)
  assert.doesNotMatch(JSON.stringify(writes),/First voice|New answer|Third voice/)
  hub.configure([],true,false)
  await until(()=>!page.sync.monitoring())
  assert.equal(page.sync.beforeSend('Ignored'),undefined)
})

test('a reply inserted before the send receipt is read once, without reading the existing tail',async()=>{
  const {key,tab}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false)
  const feed=element()
  feed.querySelector=()=>null
  const row=text=>Object.assign(element(text),{parentElement:feed,localName:'div',textContent:text,
    childElementCount:0,closest(selector){return selector.startsWith('[role="log"]') ? feed : null}})
  feed.contains=node=>node.parentElement===feed
  const first=row('First voice message')
  const sent=row('New voice message')
  first.nextElementSibling=sent
  const old=row('Existing content below the new row')
  const fast=row('Fast assistant reply')
  sent.nextElementSibling=old
  old.nextElementSibling=fast

  hub.configure([],true,true)
  let confirm
  await until(()=>{confirm=page.sync.beforeSend('First voice message');return !!confirm})
  page.mutate([{addedNodes:[first]}])
  confirm()
  assert.equal(page.sync.monitoring(),false)
  confirm=page.sync.beforeSend('New voice message')
  page.mutate([{addedNodes:[sent]}])
  page.mutate([{addedNodes:[fast]}])
  assert.equal(hub.messages.length,0)
  confirm()
  await until(()=>hub.messages.length===1)
  page.mutate()
  page.scans.shift()()
  assert.deepEqual(hub.messages.map(m=>m.text),['Fast assistant reply'])
})

function conversation(page, seen=[], dot=false) {
  const feed=Object.assign(element(),{localName:'section',querySelector:()=>null})
  page.select=css=>{seen.push(css);return css==='section'?[feed]:[]}
  function append(text,who='你') {
    const heading=element(who)
    heading.textContent=who
    const el=Object.assign(element(text),{localName:'div',textContent:text,childElementCount:0,querySelector:()=>null})
    const item=Object.assign(dot?element(heading,el):element(el),{querySelector:()=>dot?heading:null,
      textContent:who+text,localName:'div',parentElement:feed})
    if(feed.childNodes.length)feed.childNodes.at(-1).nextElementSibling=item
    feed.childNodes.push(item)
    return el
  }
  function send(text,visible=true) {
    const confirm=page.sync.beforeSend(text)
    const el=append(text)
    el.hidden=!visible
    page.mutate([{addedNodes:[el]}])
    confirm()
    return el
  }
  return {feed,append,send}
}

test('expand only after two distinct confirmed messages; persist a scoped selector, not content',async()=>{
  const {key,tab,cache,writes}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false)
  const selected=[]
  const {send,append}=conversation(page,selected)
  hub.configure([],true,true)
  await until(()=>page.sync.beforeSend('Startup'))
  const invisible=send('First message',false)
  invisible.hidden=false
  page.retry()
  send('FIRST, message!')
  assert.equal(page.sync.monitoring(),false)
  append('Do not read this old response','Other')
  send('Second message')
  assert.equal(page.sync.monitoring(),true)
  assert.deepEqual(selected,['section'])
  await until(()=>cache.has('tab-dictation.reading.v1.automatic'))
  assert.doesNotMatch(JSON.stringify(writes),/First message|Second message|old response|section|news\.example|chat\/1/)
  const another=tab(false)
  const fresh=conversation(another)
  another.location.href+='/another'
  await until(()=>another.sync.beforeSend('Only here'))
  fresh.send('Different route')
  assert.equal(another.sync.monitoring(),false)

  const reopened=tab(false)
  const same=conversation(reopened)
  await until(()=>reopened.sync.beforeSend('Fresh test'))
  assert.equal(reopened.sync.monitoring(),false)
  same.send('Reopened reply')
  same.append('Only new text','Other')
  reopened.mutate([{addedNodes:[same.feed.childNodes.at(-1)]}])
  await until(()=>reopened.sync.monitoring())
  await until(()=>hub.messages.length===1)
  assert.equal(hub.messages[0].text,'Only new text')
  reopened.select=()=>[same.feed,element()]
  reopened.mutate()
  reopened.scans.shift()()
  assert.equal(reopened.sync.monitoring(),false)
  same.send('Start discovery again')
  assert.equal(reopened.sync.monitoring(),false)
})

test('inferred feeds require distinct confirmed text and stop if a composer appears',async()=>{
  const {key,tab}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false)
  const {feed,send,append}=conversation(page)
  hub.configure([],true,true)
  await until(()=>page.sync.beforeSend('Setup'))
  send('First message')
  send('FIRST, message!')
  assert.equal(page.sync.monitoring(),false)
  append('Prior reply','Assistant')
  send('Second message')
  assert.equal(page.sync.monitoring(),true)
  feed.querySelector=()=>element('composer')
  append('Must stay silent','Assistant')
  page.mutate()
  page.scans.shift()()
  assert.equal(page.sync.monitoring(),false)
  assert.equal(hub.messages.length,0)
})

test('a bubble changed before the receipt cannot count as a discovery anchor',async()=>{
  const {tab,key}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false)
  const {send,append}=conversation(page)
  hub.configure([],true,true)
  let confirm
  await until(()=>{confirm=page.sync.beforeSend('First');return !!confirm})
  const changed=append('First')
  page.mutate([{addedNodes:[changed]}])
  changed.textContent='Different text'
  confirm()
  send('Second')
  assert.equal(page.sync.monitoring(),false)
  send('Third')
  assert.equal(page.sync.monitoring(),true)
})

test('Dot expands from two nested outgoing bubbles and excludes author headings and other user rows',async()=>{
  const {tab,key}=fixture()
  const hub=tab(true,'https://hub.example',key),page=tab(false,'https://chatgpt.com')
  page.location.pathname='/dots/01234567-89ab-cdef-1234-56789abcdef0~0123456789abcdef0123456789abcdef'
  page.location.href=page.location.origin+page.location.pathname
  const {send,append}=conversation(page,[],true)
  hub.configure([],true,true)
  await until(()=>page.sync.beforeSend('Setup'))
  send('First')
  append('Prior reply','Assistant')
  send('Next')
  assert.equal(page.sync.monitoring(),true)
  append('Same account, from phone')
  append('Here is the reply','Assistant')
  page.mutate()
  page.scans.shift()()
  await until(()=>hub.messages.length===1)
  assert.deepEqual(hub.messages.map(m=>m.text),['Here is the reply'])
})

test('unsafe common ancestors and explicit manual rules cannot be auto-expanded',async()=>{
  for(const guard of ['broad','composer','manual']){
    const {tab,key}=fixture()
    const hub=tab(true,'https://hub.example',key),page=tab(false)
    const {feed,send}=conversation(page)
    hub.configure([],true,true)
    await until(()=>page.sync.beforeSend('Setup'))
    send('One')
    if(guard==='manual'){
      hub.configure([{...rule,initial:false}],true,true)
      await until(()=>page.sync.monitoring())
      assert.equal(page.sync.beforeSend('Two'),undefined)
    }else{
      if(guard==='broad')feed.broad=true
      else feed.querySelector=()=>element('composer')
      send('Two')
      assert.equal(page.sync.monitoring(),false)
    }
  }
})
