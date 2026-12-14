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
    const win = {}
    win.top = win
    doc.hasFocus = ()=>tabId==='first'
    ui.chat = {children:[],append(el){this.children.push(el)},replaceChildren(){this.children=[]}}
    doc.createElement = ()=>({append(...children){this.children=children}})
    ui.name = {value:'Otoji'}
    ui.cues = []
    doc.addEventListener('tab-dictation:cue',e=>ui.cues.push(e.detail))
    const location = {href:'https://example.test/edit'}
    const el = {isConnected:true,tagName:'TEXTAREA',matches:()=>false,closest:()=>null,
      getAttribute:()=>null,value:'draft'}
    const slice = {id:'target',group:{el}}
    const context = {
      document:doc,location,clearTimeout,CustomEvent,window:win,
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
      bindSelection:()=>{ui.read=true;return true},
      local,tabId,id,on:(doc,event,fn)=>doc.addEventListener(event,fn),
      keyFor:k=>k,seal:async(key,name,msg)=>{const iv=id(); boxes.set(iv,{key,name,msg}); return {iv}},
      openBox:async(key,name,{iv})=>{const box=boxes.get(iv); assert.equal(name,box.name); assert.equal(key,box.key); return box.msg},
      now:()=>100,session:()=>live.key,owner:()=>local ? 's' : '',active:()=>slice,
      pageId:()=>tabId+'page',deepFocus:()=>el,eligible:()=>true,privateEditor:e=>e.private,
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

test('framed commands bind the focused field, report in chat and route a draft once',async()=>{
  const {hub,first,second,log,disable,sent}=fixture()
  const lines=['小音，小音。','绑定輸入框tata完毕。','Tata，明天见，完毕。','Otoji Otoji, list, over.']
  log(lines)
  log(lines)
  await sleep(15)
  assert.equal(first.el.value,'draft明天见')
  assert.equal(second.el.value,'draft')
  assert.deepEqual(hub.ui.cues,['command','route','command'])
  assert.equal(hub.ui.chat.children.length,2)
  assert.match(hub.ui.chat.children[1].children[1].textContent,/tata/)
  assert.doesNotMatch(sent.join(''),/tata|明天见/i)
  hub.ui.name.value='Buddy'
  log([...lines,'Buddy Buddy unbind tata over','Buddy Buddy bind input box Delta over'])
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'Delta')
  disable()
  assert.equal(hub.ui.chat.children.length,0)
})

test('selection command reaches only the focused document and handles no editor',async()=>{
  const {hub,first,second,log}=fixture()
  for (const [i,command] of ['小音小音绑定选区朗读完毕','小音小音绑定选区朗读完畢','Otoji Otoji 绑定选区朗读 over'].entries()) {
    first.ui.read=false
    log([command],{target:'gap',start:i+1,tab:'',field:'',reason:'no-target'})
    await sleep(10)
    assert.equal(first.ui.read,true)
  }
  assert.equal(second.ui.read,undefined)
  assert.equal(hub.ui.status.textContent,'已绑定选区朗读')
})

test('unfinished, stale, unknown and private commands do not write or execute',async()=>{
  const {hub,first,log}=fixture()
  log(['Otoji Otoji bind Alpha'])
  log(['over'],{start:2})
  log(['Otoji Otoji send everything Otoji'],{start:3})
  log(['小音小音绑定输入框秘完毕'],{start:4,reason:'sensitive'})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  assert.equal(first.el.value,'draft')
  assert.match(hub.ui.status.textContent,/不支持/)
})

test('exact origin including port scopes aliases and the short binding form only binds',async()=>{
  const {log,hub}=fixture()
  const origin='https://demo.example:444'
  hub.ui.adapters={value:JSON.stringify({[origin]:{'记住':'bind','绑定':'help'}})}
  log(['小音小音记住海风完毕'],{origin:'https://demo.example'})
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  log(['小音小音记住海风完毕'],{origin,start:2})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'海风')
  log(['小音小輸入框绑定 工作'],{origin,start:3})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'海风、工作')
})

test('panel routes to captured editor without focus and isolates names by document',async()=>{
  const {first,second,hub,sent,log}=fixture()
  const manage = first.sync.manage
  const other = {...first.el,value:''}
  first.slice.group.el = null
  assert.deepEqual([...await manage('bind','小花',other)],['小花'])
  assert.deepEqual([...await second.sync.manage('list')],[])
  await assert.rejects(second.sync.manage('bind','小花',second.el),/不可用/)
  await assert.rejects(second.sync.manage('unbind','小花'),/不可用/)
  log(['小花，测试完毕'])
  await sleep(10)
  assert.equal(other.value,'测试')
  assert.equal(first.el.value,'draft')
  await manage('bind','小花',first.el)
  log(['小花，下一次完毕'],{start:2})
  await sleep(10)
  assert.equal(first.el.value,'draft下一次')
  assert.equal(other.value,'测试')
  assert.deepEqual([...await manage('unbind','小花')],[])
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  assert.doesNotMatch(sent.join(''),/小花|测试|draft/)
})

test('panel rejects unsafe or changed targets, pending commands and inactive sessions',async()=>{
  const {first,log,disable}=fixture()
  const manage = first.sync.manage
  await assert.rejects(manage('bind','小花',{...first.el,private:true}),/普通输入框/)
  await assert.rejects(manage('bind','小花',{...first.el,closest:()=>true}),/普通输入框/)
  await assert.rejects(manage('bind','Otoji',first.el),/命令/)
  const pending = manage('bind','小花',first.el)
  first.el.value='manual'
  await assert.rejects(pending,/改变/)
  assert.deepEqual([...await manage('list')],[])
  await manage('bind','小花',first.el)
  log(['小花，测试'])
  await assert.rejects(manage('unbind','小花'),/其他命令/)
  disable()
  assert.deepEqual([...await manage('list')],[])
  await assert.rejects(manage('bind','小花',first.el),/开启/)
})
