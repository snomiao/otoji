import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {setTimeout as sleep} from 'node:timers/promises'

const source = readFileSync(new URL('../wake-client.js',import.meta.url),'utf8')
function fixture() {
  let i = 0, live = {wake:true,key:'s',at:100}
  const store = new Map(), listeners = new Map(), boxes = new Map(), sent = []
  const id = ()=>String(++i)
  function make(local,tabId) {
    const doc = new EventTarget(), ui = {end:{value:'完毕'},bindings:{},status:{},clear:{}}
    doc.getElementById = name=>ui[name.slice(5)]
    const location = {href:'https://example.test/edit'}
    const el = {isConnected:true,tagName:'TEXTAREA',matches:()=>false,closest:()=>null,
      getAttribute:()=>null,value:'draft'}
    const slice = {id:'target',group:{el}}
    const context = {
      document:doc,location,clearTimeout,
      setTimeout(fn,ms){ const t=setTimeout(fn,ms); t.unref(); return t },
      GM_addValueChangeListener(k,fn) {
        if (!listeners.has(k)) listeners.set(k,[])
        listeners.get(k).push(fn)
      },
      GM_setValue(k,v) { sent.push(JSON.stringify(v)); store.set(k,v); for (const fn of listeners.get(k)||[]) fn(k,null,v) },
      GM_getValue:k=>k==='tab-dictation.live.v1'?live:store.get(k),
      GM_deleteValue:k=>store.delete(k)
    }
    const sync = runInNewContext(source+'\ninstallWake',context)({
      local,tabId,id,on:(doc,event,fn)=>doc.addEventListener(event,fn),
      keyFor:k=>k,seal:async(key,name,msg)=>{const iv=id(); boxes.set(iv,{key,name,msg}); return {iv}},
      openBox:async(key,name,{iv})=>{const box=boxes.get(iv); assert.equal(name,box.name); assert.equal(key,box.key); return box.msg},
      now:()=>100,session:()=>live.key,owner:()=>local ? 's' : '',active:()=>slice,
      pageId:()=>tabId+'page',deepFocus:()=>el,eligible:()=>true,privateEditor:()=>el.private,
      value:e=>e.value,insert(e,text){e.value+=text; return true}
    })
    sync()
    return {ui,doc,location,el,slice,sync}
  }
  const hub=make(true,'hub'), first=make(false,'first'), second=make(false,'second')
  const log = (sentences,overrides={})=>hub.doc.dispatchEvent(new CustomEvent('tab-dictation:wake-log',
    {detail:JSON.stringify({target:'target',tab:'first',page:'firstpage',field:'textarea',start:1,
      sentences,finalized:sentences.length,...overrides})}))
  return {hub,first,second,log,sent,disable(){live.wake=false; [hub,first,second].forEach(tab=>tab.sync())}}
}

test('cross-tab wake phrases consume finalized sentences once, without plaintext storage or a send',async()=>{
  const {log,hub,first,second,sent}=fixture()
  const commands=['绑定唤醒词，小林。','小林，今天下午。','一起讨论，完毕。']
  log(commands,{finalized:1})
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'小林')
  assert.equal(first.el.value,'draft')
  log(commands,{finalized:2})
  await sleep(5)
  assert.equal(first.el.value,'draft')
  log(commands)
  log(commands)
  await sleep(10)
  assert.equal(first.el.value,'draft今天下午。一起讨论')
  assert.equal(second.el.value,'draft')
  assert.doesNotMatch(sent.join(''),/小林|一起讨论|draft/)
  log(['小林，第二句，完畢。'],{target:'gap',tab:'',field:'',reason:'no-target'})
  await sleep(10)
  assert.equal(first.el.value,'draft今天下午。一起讨论第二句')
  log([...commands,'解绑唤醒词小林','小林不写完毕'])
  await sleep(5)
  assert.equal(first.el.value,'draft今天下午。一起讨论第二句')
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
})

test('changed route, changed text, protected field, terminal and session stop prevent writes',async()=>{
  for(const kind of ['url','value','private','terminal','session']) {
    const {log,first,disable}=fixture()
    if(kind==='terminal') first.slice.group.terminal=true
    log(['绑定唤醒词小林'])
    await sleep(5)
    if(kind==='url') first.location.href += '/other'
    if(kind==='value') first.el.value='manual'
    if(kind==='private') first.el.private=true
    if(kind==='session') disable()
    log(['小林，取消写入，完毕'],{target:'other'})
    await sleep(5)
    assert.equal(first.el.value,kind==='value'?'manual':'draft',kind)
  }
})
