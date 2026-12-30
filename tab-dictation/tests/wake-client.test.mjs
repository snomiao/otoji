import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {setTimeout as sleep} from 'node:timers/promises'

const source = readFileSync(new URL('../wake-client.js',import.meta.url),'utf8')
const client = readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
const soundsAlike=runInNewContext(client.slice(client.indexOf('  const nameSounds ='),client.indexOf('  let readings'))+';soundsAlike')
function fixture({idle,previewDraft,initialPath,sendFeedback,timers,commonWord,nameCatalog,collisions=false,wakeSend=false,onDecision,clearDraft,sendDraft,hotSwap=false,matchSound=soundsAlike}={}) {
  let i = 0, live = {wake:true,wakeSend,key:idle?'':'s',at:100}
  const store = new Map(), listeners = new Map(), boxes = new Map(), sent = []
  const id = ()=>String(++i)+(collisions?"0000":"")
  function make(local,tabId) {
    const doc = new EventTarget(), ui = {end:{value:'完毕'},bindings:{},status:{},clear:{}}
    doc.getElementById = name=>ui[name.startsWith('wake-') ? name.slice(5) : name]
    const win = new EventTarget()
    win.top = win
    doc.hasFocus = ()=>tabId==='first'
    ui.chat = {children:[],append(el){this.children.push(el)},replaceChildren(){this.children=[]}}
    doc.createElement = ()=>({append(...children){this.children=children}})
    ui.name = {value:'Otoji'}
    ui.send = {checked:wakeSend}
    ui.cues = []
    doc.addEventListener('tab-dictation:cue',e=>ui.cues.push(e.detail))
    const location = initialPath && !local ? new URL(initialPath,'https://chatgpt.com') : {href:'https://example.test/edit'}
    const dotPage=runInNewContext(client.slice(client.indexOf('  function dotPage('),client.indexOf('  function sendControl('))+';dotPage',{location})
    const el = {isConnected:true,tagName:'TEXTAREA',matches:()=>false,closest:()=>null,
      getAttribute:()=>null,value:'draft'}
    const slice = {id:'target',group:{el}}
    const data={}, release=[]
    let signal, guards, disposals
    const context = {
      document:doc,location,clearTimeout,CustomEvent,window:win,
      setTimeout(fn,ms) {
        if(timers && ms===12000){timers.push(fn);return}
        if (wakeSend && ms <= 180) return queueMicrotask(fn)
        const t=setTimeout(fn,ms); t.unref(); return t
      },
      GM_addValueChangeListener(k,fn) {
        if (!listeners.has(k)) listeners.set(k,[])
        listeners.get(k).push(fn)
        if(hotSwap)release.push(()=>listeners.set(k,listeners.get(k).filter(callback=>callback!==fn)))
      },
      GM_setValue(k,v) { sent.push(JSON.stringify(v)); store.set(k,v); for (const fn of listeners.get(k)||[]) fn(k,null,v) },
      GM_getValue:k=>k==='tab-dictation.live.v1'?live:store.get(k),
      GM_deleteValue:k=>store.delete(k)
    }
    if(idle && !local){
      ui.reads=ui.activations=0
      const tree=()=>Object.assign(new EventTarget(),{
        children:[],style:{setProperty(){}},setAttribute(){},
        append(...nodes){this.children.push(...nodes);nodes.forEach(n=>n.isConnected=true)},
        remove(){this.isConnected=false},
        attachShadow(){this.shadow=tree();return this.shadow}
      })
      doc.createElement=tree
      doc.documentElement=tree()
      doc.querySelectorAll=()=>[el]
      context.requestAnimationFrame=()=>1
      ui.find=id=>doc.documentElement.children.filter(node=>node.isConnected)
        .flatMap(node=>node.shadow.children.flatMap(child=>[child,...child.children])).find(child=>child.id===id)
    }
    const install=runInNewContext(source+'\ninstallWake',context)
    function mount(){
      signal=new AbortController(); guards=[]; disposals=[]
      const sync=install({
      hot:hotSwap?{data,signal:signal.signal,guard:fn=>guards.push(fn),dispose:fn=>disposals.push(fn)}:undefined,
      sendButton:()=>ui.button,
      bindSelection:()=>{ui.read=true;return true},
      idleNames:idle ? ()=>idle : undefined,idleEligible:el=>el.isConnected,
      activateMic:()=>ui.activations++,
      local,tabId,id,previewDraft,finalOnly:dotPage,sendFeedback,soundsAlike:matchSound,commonWord,nameCatalog,onDecision,clearDraft,sendDraft,on:(doc,event,fn)=>doc.addEventListener(event,fn,hotSwap?{signal:signal.signal}:undefined),
      keyFor:k=>k,seal:async(key,name,msg)=>{const iv=id(); boxes.set(iv,{key,name,msg}); return {iv}},
      openBox:async(key,name,{iv})=>{const box=boxes.get(iv); assert.equal(name,box.name); assert.equal(key,box.key); return box.msg},
      now:()=>100,session:()=>live.key,owner:()=>local ? 's' : '',active:()=>slice,
      pageId:()=>tabId+'page',deepFocus:()=>el,eligible:()=>true,privateEditor:e=>e.private,
      value:e=>{if(idle)ui.reads++;return e.value},insert(e,text){e.value+=text; return true}
    })
      sync()
      return sync
    }
    const target={ui,doc,location,el,slice,win,sync:mount(),
      canSwap:()=>guards.every(check=>check()),
      remount(){
        assert.equal(this.canSwap(),true)
        signal.abort()
        for(const dispose of disposals)dispose(data)
        for(const unsubscribe of release.splice(0))unsubscribe()
        this.sync=mount()
      }}
    return target
  }
  const hub=make(true,'hub'), first=make(false,'first'), second=make(false,'second')
  const log = (sentences,overrides={})=>hub.doc.dispatchEvent(new CustomEvent('tab-dictation:wake-log',
    {detail:JSON.stringify({target:'target',tab:'first',page:'firstpage',field:'textarea',start:1,
      sentences,finalized:sentences.length,...overrides})}))
  return {hub,first,second,log,sent,boxes,live,disable(){live.wake=false; [hub,first,second].forEach(tab=>tab.sync())}}
}

test('cross-tab wake phrases consume finalized sentences once, without plaintext storage or a send',async()=>{
  const {log,hub,first,second,sent}=fixture()
  const commands=['小音小音绑定唤醒词，小林立即执行。','小林，今天下午。','一起讨论，完毕。']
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
  log([...commands,'小音小音解绑唤醒词小林立即执行','小林不写完毕'])
  await sleep(5)
  assert.equal(first.el.value,'draft今天下午。一起讨论第二句')
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
})

test('hot swaps wait for a named sentence, preserve its binding and never replay a send',async()=>{
  const {log,hub,first}=fixture({hotSwap:true,wakeSend:true})
  first.el.value=''
  const sent=[]
  first.ui.button={click(){sent.push(first.el.value);first.el.value=''}}
  hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
  const lines=['小音小音绑定唤醒词小林立即执行','小林，第一条。','立即发送']
  log(lines,{finalized:2})
  await sleep(15)
  assert.equal(hub.canSwap(),false)
  assert.deepEqual(sent,[])
  log(lines)
  await sleep(15)
  assert.equal(hub.canSwap(),true)
  assert.deepEqual(sent,['第一条。'])
  hub.remount()
  first.remount()
  assert.equal(hub.ui.bindings.textContent,'小林')
  log(lines)
  log(['小林，下一条，立即发送'],{start:2})
  await sleep(15)
  assert.deepEqual(sent,['第一条。','下一条'])
})

test('changed route, changed text, protected field, terminal and session stop prevent writes',async()=>{
  for(const kind of ['url','value','private','terminal','session']) {
    const {log,first,disable}=fixture()
    if(kind==='terminal') first.slice.group.terminal=true
    log(['小音小音绑定唤醒词小林立即执行'])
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
  const lines=['小音，小音。','绑定輸入框tata立即执行。','Tata，明天见，完毕。','Otoji Otoji, list, over.']
  log(lines)
  log(lines)
  await sleep(15)
  assert.equal(first.el.value,'draft明天见')
  assert.equal(second.el.value,'draft')
  assert.deepEqual(hub.ui.cues,['command','route','named','command'])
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
  for (const [i,command] of ['小音小音绑定选区朗读立即执行','小音小音绑定选区朗读立即執行','Otoji Otoji 绑定选区朗读 over'].entries()) {
    first.ui.read=false
    log([command],{target:'gap',start:i+1,tab:'',field:'',reason:'no-target'})
    await sleep(10)
    assert.equal(first.ui.read,true)
  }
  assert.equal(second.ui.read,undefined)
  assert.equal(hub.ui.status.textContent,'请确认朗读区域')
})

test('unfinished, stale, unknown and private commands do not write or execute',async()=>{
  const {hub,first,log}=fixture()
  log(['Otoji Otoji bind Alpha'])
  log(['over'],{start:2})
  log(['Otoji Otoji send everything over'],{start:3})
  log(['小音小音绑定输入框秘立即执行'],{start:4,reason:'sensitive'})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  assert.equal(first.el.value,'draft')
  assert.match(hub.ui.status.textContent,/不支持/)
})

test('exact origin including port scopes aliases and the old shortcut is rejected',async()=>{
  const {log,hub}=fixture()
  const origin='https://demo.example:444'
  hub.ui.adapters={value:JSON.stringify({[origin]:{'记住':'bind','绑定':'help'}})}
  log(['小音小音记住海风立即执行'],{origin:'https://demo.example'})
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  log(['小音小音记住海风立即执行'],{origin,start:2})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'海风')
  log(['小音小輸入框绑定 工作'],{origin,start:3})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'海风')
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
  await assert.rejects(manage('bind','小花',first.el),/重名/)
  await manage('unbind','小花')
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

test('4a interrupts unfinished 4b messages even when ASR joins or splits the command head',async()=>{
  for (const lines of [
    ['小林，未说完','小音小音，列表，立即执行'],
    ['小林，未说完','还有内容，小音、小音，列表，立即執行'],
    ['小林，未说完，小音小音，列表，立即执行'],
    ['小林，未说完，小音。','小音，列表，立即执行'],
    ['小林 unfinished','Otoji Otoji list over'],
    ['小林 unfinished','more text. Otoji Otoji list over'],
    ['小林 unfinished Otoji,','Otoji list','over'],
    ['小林，小林，未说完','Buddy Buddy list over']
  ]) {
    const {hub,first,log}=fixture()
    hub.ui.name.value='Buddy'
    await first.sync.manage('bind','小林',first.el)
    log([...lines,'over','完毕'])
    await sleep(5)
    assert.equal(first.el.value,'draft',lines.join('/'))
    assert.equal(hub.ui.chat.children.length,1)
    assert.match(hub.ui.status.textContent,/已绑定：小林/)
    assert.equal(hub.ui.cues.at(-1),'command')
    // The interrupted draft is discarded. A genuinely new route still works.
    log(['小林，新的消息完毕'],{start:2})
    await sleep(5)
    assert.equal(first.el.value,'draft新的消息')
  }
})

test('a split command cannot cross focus intervals or fall back to named delivery',async()=>{
  const {hub,first,log}=fixture()
  await first.sync.manage('bind','小林',first.el)
  log(['小林，未说完，小音'])
  log(['小音，解绑小林立即执行','完毕'],{start:2})
  await sleep(5)
  assert.equal(first.el.value,'draft')
  assert.equal(hub.ui.bindings.textContent,'小林')
  assert.match(hub.ui.status.textContent,/已取消命令/)
})

test('an unrecognized command consumes the named draft, a single quoted wake word remains content',async()=>{
  const {hub,first,log}=fixture()
  await first.sync.manage('bind','小林',first.el)
  log(['小林 未说完','更多 Otoji Otoji unknown over','完毕'])
  await sleep(5)
  assert.equal(first.el.value,'draft')
  assert.match(hub.ui.status.textContent,/不支持/)
  log(['小林 Otoji is here over'],{start:2})
  await sleep(5)
  assert.equal(first.el.value,'draftOtoji is here')
})

test('named cues distinguish a confirmed send from a draft, uncertain click or refused delivery',async()=>{
  for (const outcome of ['sent','draft','uncertain','refused']) {
    const {hub,first,log}=fixture({wakeSend:true})
    first.el.value=''
    await first.sync.manage('bind','工作',first.el)
    hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
    if (outcome==='refused') first.el.private=true
    if (outcome!=='draft') first.ui.button={click(){
      if (outcome==='sent') first.el.value=''
    }}
    log(['工作 工作 明天见 over'])
    log(['工作 工作 明天见 over'])
    await new Promise(resolve=>setImmediate(resolve))
    const completed=outcome==='sent'?['named','send']:outcome==='draft'?['named']:['disconnect']
    assert.deepEqual(hub.ui.cues,['route',...completed],outcome)
    assert.equal(first.el.value,['sent','refused'].includes(outcome)?'':'明天见',outcome)
  }
})

test('4a feedback is independent, fixed and never repeats a private command', async()=>{
  const {hub,log}=fixture()
  const feedback=[]
  hub.doc.addEventListener('tab-dictation:command-confirm',e=>feedback.push(e.detail))
  hub.ui['command-input']={checked:true}
  hub.ui['command-echo']={checked:false}
  hub.ui['command-speak']={checked:true}
  log(['小音小音绑定输入框海风'])
  await sleep(5)
  assert.deepEqual(feedback,[])
  log(['小音小音绑定输入框海风','立即执行'])
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'海风')
  assert.deepEqual(feedback,['指令已处理'])
  assert.equal(hub.ui.chat.children.length,0)
  hub.ui['command-echo'].checked=true
  hub.ui['command-speak'].checked=false
  log(['Otoji Otoji list over'],{start:2})
  await sleep(5)
  assert.equal(hub.ui.chat.children.length,1)
  assert.deepEqual(feedback,['指令已处理'])
})

test('disabled 4a still preempts 4b without executing or exposing the reserved phrase', async()=>{
  const {hub,log,first}=fixture()
  await first.sync.manage('bind','工作',first.el)
  hub.ui['command-input']={checked:false}
  hub.ui['named-input']={checked:true}
  log(['工作未说完','小音小音解绑工作立即执行','完毕','解绑唤醒词工作'])
  await sleep(5)
  assert.equal(hub.ui.chat.children.length,0)
  assert.equal(hub.ui.bindings.textContent,'工作')
  assert.equal(first.el.value,'draft')
  log(['工作明天见完毕'],{start:2})
  await sleep(5)
  assert.equal(first.el.value,'draft明天见')
})

test('4b delivery and sending switches cannot be bypassed by a bound name',async()=>{
  const {hub,log,first}=fixture({wakeSend:true})
  first.el.value=''
  first.ui.button={click(){assert.fail('send is disabled')}}
  hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
  hub.ui['named-input']={checked:false}
  hub.ui['named-send']={checked:false}
  log(['小音小音绑定工作立即执行','工作单句完毕'])
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'工作')
  assert.equal(first.el.value,'')
  hub.ui['named-input'].checked=true
  log(['工作 工作 双呼 over'],{start:2})
  await sleep(5)
  assert.equal(first.el.value,'')
  log(['工作允许写入完毕'],{start:3})
  await sleep(5)
  assert.equal(first.el.value,'允许写入')
})

test('badge management requires the exact binding reference and cannot overwrite another name',async()=>{
  const {first,second,log,boxes,sent}=fixture()
  const manage=first.sync.manage
  const refFor=name=>[...boxes.values()].find(({msg})=>msg.ref&&msg.name===name).msg.ref
  log(['Otoji Otoji bind Rio over'])
  await sleep(10)
  const original=refFor('Rio')
  await manage('bind','Snow',first.el)
  await assert.rejects(manage('rename','snow',first.el,original),/不可用/)
  await assert.rejects(manage('rename','over',first.el,original),/命令/)
  await assert.rejects(second.sync.manage('rename','Sky',second.el,original),/改变/)
  assert.deepEqual([...await manage('rename','Sky',first.el,original)],['Snow','Sky'])
  await assert.rejects(manage('unbind','Sky',first.el,original),/改变/)
  log(['Sky hello over'],{start:2})
  await sleep(10)
  assert.equal(first.el.value,'drafthello')
  assert.deepEqual([...await manage('unbind','Sky',first.el,refFor('Sky'))],['Snow'])
  assert.doesNotMatch(sent.join(''),/Rio|Snow|Sky|draft|hello/)
})

test('partial routing is reversible and has no side effects',async()=>{
  const {hub,first,log,sent}=fixture()
  log(['小音小音绑定唤醒词，小林立即执行。'])
  await sleep(10)
  const preview=text=>hub.sync.preview({text,target:'target',start:1})
  const count=sent.length, cues=hub.ui.cues.length
  assert.equal(preview('小林，今天'),'指名投送 · 小林')
  assert.equal(preview('小音小音 绑'),'语音指令')
  assert.equal(preview('Otoji Otoji bind'),'语音指令')
  assert.equal(preview('普通听写'),'')
  assert.equal(preview('小林 小林 发出去 完毕'),'指名投送 · 小林')
  assert.equal(first.el.value,'draft')
  assert.equal(sent.length,count)
  assert.equal(hub.ui.cues.length,cues)
  assert.equal(hub.ui.bindings.textContent,'小林')
})

test('page exit, replaced element and manual unbind revoke exactly once',async()=>{
  for(const cause of ['exit','replace','manual']){
    const {hub,first,second}=fixture()
    await first.sync.manage('bind','工作',first.el)
    await second.sync.manage('bind','其他',second.el)
    if(cause==='replace'){first.el.isConnected=false;first.sync()}
    if(cause==='manual')await first.sync.manage('unbind','工作')
    first.win.dispatchEvent(new Event('pagehide'))
    first.win.dispatchEvent(new Event('pagehide'))
    await sleep(5)
    assert.deepEqual(hub.ui.cues,['disconnect'],cause)
    assert.equal(hub.ui.bindings.textContent,'其他')
  }
})

test('named routing assigns four Han characters per eligible editor and respects removal',async()=>{
  const {first,hub,live,log}=fixture()
  const another={...first.el}, secret={...first.el,private:true}
  first.doc.querySelectorAll=()=>[first.el,another,secret]
  first.sync()
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
  live.autoNames=true
  first.sync()
  await sleep(15)
  const names=hub.ui.bindings.textContent.split('、')
  assert.equal(new Set(names).size,2)
  for(const name of names)assert.match(name,/^\p{Script=Han}{4}$/u)
  log([names[1]+'，你好，完毕。'])
  await sleep(10)
  assert.equal(another.value,'draft你好')
  assert.equal(first.el.value,'draft')
  await first.sync.manage('unbind',names[0])
  first.sync()
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,names[1])
})

for(const mode of ['kana','en']) test(mode+' generated names support preview, double calls and dashboard rename',async()=>{
  const {first,hub,live,log}=fixture({wakeSend:true})
  first.el.value=''
  first.doc.querySelectorAll=()=>[first.el]
  live.autoNames=true
  live.nameStyle=mode
  first.sync()
  await sleep(10)
  const name=hub.ui.bindings.textContent
  assert.match(name,mode==='kana'?/^[ア-ン]{6}$/u:/^[a-z]+ [a-z]+ [a-z]+$/)
  const spoken=mode==='kana'?Array.from(name,c=>String.fromCharCode(c.charCodeAt(0)-96)).join(''):name.toUpperCase().replaceAll(' ',', ')
  assert.equal(hub.sync.preview({text:spoken+' hello'}),'指名投送 · '+name)
  let sent
  first.ui.button={click(){sent=first.el.value;first.el.value=''}}
  hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
  log([spoken+' '+spoken+' hello over'])
  await sleep(10)
  assert.equal(sent,'hello')
  hub.sync.rename(name,'my new name')
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'my new name')
  live.nameStyle='zh'
  first.sync()
  log(['my new name another draft over'],{start:9})
  await sleep(10)
  assert.equal(first.el.value,'another draft')
  await first.sync.manage('unbind','my new name')
  assert.equal(hub.ui.bindings.textContent,'暂无绑定')
})

test('hub decides once per final in order across binds, named fragments, commands and focus',async()=>{
  const decisions=[]
  const {hub,first,log}=fixture({onDecision:(msg,i,suppress)=>decisions.push([i,suppress])})
  const lines=['普通听写','小音小音绑定唤醒词，小林立即执行。','小林，今天下午。','一起讨论，完毕。',
    '普通听写','Otoji Otoji unknown','over','普通听写']
  log(lines)
  log(lines)
  assert.equal(hub.sync.shouldSuppress({text:'pending'}),true)
  await sleep(10)
  assert.deepEqual(decisions,[false,true,true,true,false,true,true,false].map((x,i)=>[i,x]))
  assert.equal(first.el.value,'draft今天下午。一起讨论')
  assert.equal(hub.sync.shouldSuppress({text:'普通听写'}),false)
  assert.equal(hub.sync.shouldSuppress({text:'小林，下午'}),true)
  assert.equal(hub.sync.shouldSuppress({text:'小音小音，帮助'}),true)
})

test('radio retains receipt order without executing a local command or losing the next sentence',async()=>{
  const decisions=[]
  const {first,log}=fixture({onDecision:(msg,i,suppress)=>decisions.push([i,suppress])})
  const lines=['小音小音绑定唤醒词，小林立即执行。','小林，今天下午，完毕。']
  log(lines,{radioIndices:[0]})
  log(lines,{radioIndices:[0]})
  await sleep(10)
  assert.deepEqual(decisions,[[0,true],[1,false]])
  assert.equal(first.el.value,'draft')
})

test('failed routes never fall back to focus and invalid sessions issue no decisions',async()=>{
  const decisions=[]
  const {hub,first,log,disable}=fixture({onDecision:(msg,i,suppress)=>decisions.push(suppress)})
  await first.sync.manage('bind','小林',first.el)
  first.el.value='manual change'
  log(['小林，晚上好完毕','小音小音，未知指令'])
  await sleep(10)
  assert.equal(hub.sync.shouldSuppress({text:'完毕',target:'other',start:2}),true)
  log(['完毕','普通听写'],{start:2})
  log(['private'],{start:3,reason:'sensitive'})
  await sleep(5)
  assert.deepEqual(decisions,[true,true,true,false])
  log(['late'],{start:4})
  disable()
  await sleep(5)
  assert.equal(decisions.length,4)
})

test('a double wake word split by ASR never types either half into the focused field',async()=>{
  const decisions=[]
  const {hub,log}=fixture({onDecision:(msg,i,suppress)=>decisions.push(suppress)})
  log(['小音。','小音，列表，立即执行。','Otoji','Otoji list over','Otoji','ordinary'])
  await sleep(5)
  assert.deepEqual(decisions,[true,true,true,true,true,false])
  assert.equal(hub.ui.chat.children.length,2)
})

test('only full command pairs execute, including custom environment aliases',async()=>{
  const {hub,log}=fixture()
  const origin='https://demo.example'
  hub.ui.adapters={value:JSON.stringify({[origin]:{'原神啓動':'bind game'}})}
  log(['绑定唤醒词测试','小音小音绑定测试完毕','Otoji Otoji bind test Otoji'])
  await sleep(5)
  assert.equal(hub.ui.chat.children.length,0)
  log(['小音小音 原神啓動 立即执行'],{origin,start:2})
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'game')
  hub.ui['command-prefix']={value:'开始指令'}
  hub.ui['command-end']={value:'确认操作'}
  log(['开始指令 绑定工作 确认操作'],{start:3})
  await sleep(5)
  assert.equal(hub.ui.bindings.textContent,'game、工作')
  for(const [i,start,end] of [[4,'开始','确认操作'],[5,'开始指令','确认'],[6,'a  b','确认操作']]){
    hub.ui['command-prefix'].value=start
    hub.ui['command-end'].value=end
    log([start+' 解绑工作 '+end],{start:i})
    await sleep(5)
  }
  assert.equal(hub.ui.bindings.textContent,'game、工作')
})

test('draft commands require both guards and a current safe target, explicit names isolate pages',async()=>{
  const calls=[]
  const {first,second,log}=fixture({
    clearDraft:el=>{calls.push(['clear',el]);return true},
    sendDraft:el=>{calls.push(['send',el]);return true}
  })
  await second.sync.manage('bind','青山月光',second.el)
  first.doc.title='聊天页面'
  log(['小音小音 聊天页面 清除草稿 立即执行','小音小音 青山月光 发送草稿 立即执行',
    'Otoji Otoji clear draft over','Otoji Otoji send draft over',
    '小音小音发送立即执行','Otoji Otoji send over','小音小音发送草稿完毕'],{title:first.doc.title})
  await sleep(10)
  assert.deepEqual(calls,[['clear',first.el],['send',second.el],['clear',first.el],['send',first.el]])
  second.el.value='manual'
  log(['小音小音 青山月光 清除草稿 立即执行'],{start:2})
  log(['小音小音 聊天页面 发送草稿 立即执行'],{start:3,title:'different'})
  log(['Otoji Otoji send draft over'],{target:'not-current',start:4})
  await sleep(10)
  first.el.private=true
  log(['小音小音发送草稿立即执行'],{start:5})
  await sleep(10)
  assert.equal(calls.length,4)
})

test('postfix confirmation waits for the exact final word and commits once',async()=>{
  const calls=[]
  const {hub,log}=fixture({sendDraft:el=>{calls.push(el);return true}})
  const words=['小音小音','发送草稿']
  log(words)
  await sleep(8)
  assert.equal(calls.length,0)
  const confirmed=[...words,'立即执行']
  log(confirmed)
  log(confirmed)
  await sleep(10)
  assert.equal(calls.length,1)
  log(['小音小音 小云 绑定输入框 立即执行'],{start:8})
  await sleep(10)
  assert.equal(hub.ui.bindings.textContent,'小云')
})

test('owner ranks bound hotwords by focus and viewport, emits changes only, clears on stop',async()=>{
  const {hub,first,second,boxes,sent,disable}=fixture()
  const changes=[]
  hub.doc.addEventListener('tab-dictation:binding-words',event=>changes.push(JSON.parse(event.detail)))
  const request=()=>hub.doc.dispatchEvent(new Event('tab-dictation:request-binding-words'))
  for (const page of [first,second]) {
    page.win.innerHeight=500
    page.win.innerWidth=800
  }
  const rect=()=>({top:10,left:20,right:220,bottom:60,width:200,height:50})
  const offscreen={...first.el,getBoundingClientRect:()=>({...rect(),top:600,bottom:650})}
  const visible={...first.el,getBoundingClientRect:rect}
  second.el.getBoundingClientRect=rect
  await first.sync.manage('bind','远方',offscreen)
  await second.sync.manage('bind','侧屏',second.el)
  await first.sync.manage('bind','前景',visible)
  await first.sync.manage('bind','焦点',first.el)
  await sleep(5)
  assert.deepEqual(changes.at(-1),['焦点','前景','侧屏','远方'])
  const count=changes.length
  first.win.dispatchEvent(new Event('resize'))
  first.doc.dispatchEvent(new Event('focusin'))
  await sleep(5)
  assert.equal(changes.length,count)
  request()
  assert.equal(changes.length,count+1)
  second.doc.hidden=true
  second.doc.dispatchEvent(new Event('visibilitychange'))
  await sleep(5)
  assert.deepEqual(changes.at(-1),['焦点','前景','远方','侧屏'])
  offscreen.getBoundingClientRect=rect
  first.doc.dispatchEvent(new Event('scroll'))
  await sleep(5)
  assert.deepEqual(changes.at(-1),['焦点','远方','前景','侧屏'])
  await first.sync.manage('unbind','前景')
  assert.deepEqual(changes.at(-1),['焦点','远方','侧屏'])
  const reports=[...boxes.values()].filter(box=>box.name.includes('.visibility.'))
  assert.ok(reports.length>=4)
  for (const {msg} of reports) assert.deepEqual(Object.keys(msg).sort(),['at','ranks','version'])
  assert.doesNotMatch(JSON.stringify(sent),/焦点|远方|侧屏|前景|draft|example.test/)
  disable()
  assert.deepEqual(changes.at(-1),[])
})

test('identical random seeds give every public editor a unique name without moving focus',async()=>{
  const {first,hub,live,log}=fixture({collisions:true})
  const input=type=>({...first.el,tagName:'INPUT',type})
  const editors=['text','search','url','email','tel'].map(input)
  const secret={...input('text'),private:true}
  const disabled={...input('text'),readOnly:true}
  const nested={...first.el}
  const host={shadowRoot:{querySelectorAll:()=>[nested]}}
  const page=[first.el,...editors,host,secret,disabled,input('password')]
  first.doc.querySelectorAll=()=>page
  await first.sync.manage('bind','松林月光',first.el)
  live.autoNames=true
  first.sync()
  await sleep(15)
  const names=Array.from(await first.sync.manage('list'))
  assert.equal(new Set(names).size,7)
  assert.equal(names[0],'松林月光')
  assert.equal(first.sync.focusName(first.el),names[0])
  log(names.slice(1).map((name,i)=>name+'，内容'+i+'完毕'))
  await sleep(15)
  assert.deepEqual([...editors,nested].map(el=>el.value),names.slice(1).map((_,i)=>'draft内容'+i))
  assert.equal(secret.value,'draft')
  assert.equal(disabled.value,'draft')
  assert.equal(first.el.value,'draft')
  assert.equal(hub.ui.bindings.textContent,names.join('、'))
  for (let i=0;i<32;i++) page.push(input('text'))
  first.doc.dispatchEvent(new Event('toggle'))
  for (let n=0;n<100 && hub.ui.bindings.textContent.split('、').length<39;n++) await sleep(10)
  assert.equal(new Set(await first.sync.manage('list')).size,39)
})

test('a homophone cannot steal a name across pages, including polyphonic Han and kana',async()=>{
  const {first,second,hub,log}=fixture()
  assert.ok(soundsAlike('重庆','崇庆'))
  assert.ok(soundsAlike('橋','桥'))
  assert.ok(soundsAlike('ジカン','ぢかん'))
  await first.sync.manage('bind','小林',first.el)
  await assert.rejects(second.sync.manage('bind','晓琳',second.el),/同音/)
  log(['小音小音绑定晓琳立即执行'])
  await sleep(8)
  assert.equal(hub.ui.bindings.textContent,'小林')
})

test('a uniquely matching Han transcription variation writes a draft, never clicks Send',async()=>{
  const {hub,first,second,log}=fixture({wakeSend:true})
  first.el.value=''
  hub.ui.end={value:'完毕完毕'}
  let clicks=0
  first.ui.button={click(){clicks++}}
  hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
  await first.sync.manage('bind','青杉白云',first.el)
  await second.sync.manage('bind','远海灯塔',second.el)
  log(['青山白云，测试指名投送。','完毕。','完毕。'],{target:'gap',tab:'',field:'',reason:'no-target'})
  await sleep(15)
  assert.equal(first.el.value,'测试指名投送。')
  assert.equal(second.el.value,'draft')
  assert.equal(clicks,0)
  assert.equal(hub.ui.status.textContent,'已写入 青杉白云，未发送')
})

test('a similar Han prefix in ordinary speech does not select a named target',async()=>{
  const {first,log}=fixture()
  await first.sync.manage('bind','青杉白云',first.el)
  log(['青山白云是读音测试，不是指令。','完毕。'])
  await sleep(10)
  assert.equal(first.el.value,'draft')
})

test('an ambiguous transcription does not select either bound target',async()=>{
  const matchSound=(a,b)=>a==='青山白云' && ['青杉白云','清汕白云'].includes(b) || a===b
  const {first,second,log}=fixture({matchSound})
  await first.sync.manage('bind','青杉白云',first.el)
  await second.sync.manage('bind','清汕白云',second.el)
  log(['青山白云，测试投送，完毕完毕'])
  await sleep(10)
  assert.equal(first.el.value,'draft')
  assert.equal(second.el.value,'draft')
})

test('telegram cues once during preview and sends across final boundaries',async()=>{
  for(const end of [['完畢。','完毕。'],['OVER','over'],['overover'],['立即發送']]){
    const {hub,first,log}=fixture({wakeSend:true})
    first.el.value=''
    hub.ui.end={value:'完毕完毕'}
    await first.sync.manage('bind','青山白云',first.el)
    const sent=[]
    first.ui.button={click(){sent.push(first.el.value);first.el.value=''}}
    hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
    const msg={target:'target',start:1,text:'青山，白云'}
    hub.sync.preview(msg,true)
    hub.sync.preview(msg,true)
    assert.deepEqual(hub.ui.cues,['route'])
    const lines=[msg.text,'第一句。','第二句',...end]
    log(lines.slice(0,-1))
    await sleep(10)
    assert.deepEqual(sent,[])
    log(lines)
    await sleep(10)
    assert.deepEqual(sent,['第一句。第二句'])
    assert.deepEqual(hub.ui.cues,['route','named','send'])
  }
})

test('a hydrated composer is relabeled, manual edits block delivery',async()=>{
  const {first,hub,live,log}=fixture()
  first.el.id='mobile-composer-prompt'
  first.el.value=''
  first.doc.querySelectorAll=()=>[first.el]
  live.autoNames=true
  first.sync()
  await sleep(15)
  const before=hub.ui.bindings.textContent
  first.el.parentElement={}
  first.sync()
  await sleep(15)
  const after=hub.ui.bindings.textContent
  assert.notEqual(after,before)
  assert.match(after,/^\p{Script=Han}{4}$/u)
  first.el.value='manual'
  const event=new Event('input')
  event.composedPath=()=>[first.el]
  first.doc.dispatchEvent(event)
  assert.equal(hub.ui.bindings.textContent,after)
  log([after+' hello over'])
  await sleep(15)
  assert.equal(first.el.value,'manual')
})

test('automatic names skip common words, recent notes and hotwords without changing manual choices',async()=>{
  for(const [mode,seed] of [['zh','竹猫星桥'],['en','peach tiger bell'],['kana','ソラネコカギ']]){
    for(const source of ['common','notes','words','catalog']){
      const {first,hub,live,sent}=fixture({collisions:true,
        commonWord:name=>source==='common'&&name===seed,
        nameCatalog:()=>source==='catalog'?[new Map([[seed,3]])]:[]})
      live.nameStyle=mode
      hub.ui[source]={value:'Private '+seed.toUpperCase().split('').join('，')+' text'}
      first.doc.querySelectorAll=()=>[first.el]
      live.autoNames=true
      first.sync()
      await sleep(12)
      const names=Array.from(await first.sync.manage('list'))
      assert.equal(names.length,1)
      assert.notEqual(names[0],seed)
      assert.doesNotMatch(sent.join(''),/Private/)
      await first.sync.manage('bind',seed,{...first.el})
      assert.ok((await first.sync.manage('list')).includes(seed))
    }
  }
})

test('flat feedback grammar parses revisions, submits only the confirmed literal, never repeats',async()=>{
  const received=[]
  const {hub,first,log}=fixture({sendFeedback:async text=>{received.push(text);return true}})
  hub.ui['command-state']={dataset:{}}
  const preview=text=>hub.sync.preview({text,start:1,target:'target'},true)
  assert.equal(preview('小音小音，发送反馈'),'发送反馈 · 听取内容')
  assert.equal(preview('小音小音发送反馈按钮颜色立即执行'),'发送反馈 · 等待定稿')
  assert.equal(hub.ui['command-state'].dataset.phase,'confirmed')
  assert.equal(received.length,0)
  const list=['小音小音，發送反饋，按钮','小音小音发送草稿','需要改色，立即','執行。']
  log(list.slice(0,3))
  await sleep(5)
  assert.equal(received.length,0)
  log(list)
  log(list)
  await sleep(5)
  assert.deepEqual(received,['按钮小音小音发送草稿需要改色'])
  assert.equal(first.el.value,'draft')
  assert.match(hub.ui.status.textContent,/送达/)
  assert.equal(hub.ui['command-state'].dataset.phase,'idle')
})
test('timeout unwinds the command to idle and stale callbacks cannot cancel a later command',async()=>{
  const received=[],timers=[],events=[]
  const {hub,log}=fixture({timers,sendFeedback:async text=>{received.push(text);return true}})
  hub.doc.addEventListener('tab-dictation:command-panic',e=>events.push(e.detail))
  log(['小音小音发送反馈不要发'])
  await sleep(5)
  timers[0]()
  assert.deepEqual(events,['timeout'])
  assert.equal(hub.sync.shouldSuppress({text:'普通听写'}),false)
  log(['小音小音发送反馈不要发','立即执行','小音小音发送反馈重新开始'])
  await sleep(5)
  timers[0]()
  log(['小音小音发送反馈不要发','立即执行','小音小音发送反馈重新开始','立即执行'])
  await sleep(5)
  assert.deepEqual(received,['重新开始'])
  assert.deepEqual(events,['timeout'])
})
test('feedback never dispatches empty, oversized, masked or unconfirmed content',async()=>{
  const sent=[]
  const {log}=fixture({sendFeedback:async t=>sent.push(t)})
  log(['小音小音发送反馈立即执行'])
  log(['小音小音发送反馈'+'a'.repeat(1001)+'立即执行'],{start:2})
  log(['小音小音发送反馈内容立即执行'],{start:3,reason:'sensitive'})
  log(['小音小音发送反馈内容立即执行'],{start:4,finalized:0})
  await sleep(10)
  assert.deepEqual(sent,[])
})

test('network timeout reaches parent once and never retries or writes the command',async()=>{
  const events=[]
  let count=0
  const {hub,log,first}=fixture({sendFeedback:async()=>{count++;throw new DOMException('timeout','TimeoutError')}})
  hub.doc.addEventListener('tab-dictation:command-panic',event=>events.push(event.detail))
  const lines=['小音小音发送反馈桌面太大立即执行']
  log(lines);log(lines)
  await sleep(10)
  assert.deepEqual(events,['feedback-timeout'])
  assert.equal(count,1)
  assert.equal(first.el.value,'draft')
  assert.match(hub.ui.status.textContent,/未自动重试/)
})

test('only feedback may cross distinct unfocused ASR segments',async()=>{
  const sent=[]
  const {log,hub}=fixture({sendFeedback:async text=>{sent.push(text);return true}})
  const say=(i,text)=>log([text],{start:i*500,reason:'no-target',target:'no-target-'+i,tab:'',field:''})
  ;['小音小音。','发送反馈。','这是一条语音测试。','请忽略。','立即执行。'].forEach((s,i)=>say(i+1,s))
  await sleep(10)
  assert.deepEqual(sent,['这是一条语音测试请忽略'])
  say(6,'小音小音发送反馈')
  log(['不能发送立即执行'],{start:3600})
  await sleep(10)
  assert.match(hub.ui.status.textContent,/目标已变更/)
  say(9,'小音小音')
  say(10,'发送草稿立即执行')
  await sleep(10)
  assert.match(hub.ui.status.textContent,/目标已变更/)
  assert.equal(sent.length,1)
})

function streamingFixture(options={}){
  const receipts=[], drafts=new WeakMap()
  const h=fixture({...options,previewDraft(el,token,text,final,sending){
    const prior=drafts.get(el)
    if(prior && (prior.token!==token || prior.expected!==el.value))return false
    const before=prior?.before??el.value
    receipts.push({token,text,final,sending})
    el.value=before+text
    if(final)drafts.delete(el)
    else drafts.set(el,{token,before,expected:el.value})
    return true
  }})
  const preview=async(text,index=0,extra={})=>{
    h.hub.sync.preview({text,index,target:'target',start:1,...extra},true)
    await sleep(6)
  }
  return {...h,receipts,preview}
}

const dotPath='/dots/01234567-89ab-cdef-1234-56789abcdef0~0123456789abcdef0123456789abcdef'
test('routed block retracts an open composer; dictate bypasses commands, names and radio',async()=>{
  const decisions=[]
  const {first,preview,log,sent}=streamingFixture({wakeSend:true,onDecision:(_,i,v)=>decisions.push([i,v])})
  let sends=0
  first.ui.button={click(){sends++}}
  first.el.value=''
  await first.sync.manage('bind','小林',first.el)
  await preview('小林，明天')
  assert.equal(first.el.value,'明天')
  const sentences=['','小林，马上立即发送','小音小音发送草稿立即执行','普通内容']
  const flags={voiceFlags:['block','dictate','dictate',''],radioIndices:[1]}
  log(sentences,flags)
  log(sentences,flags)
  await sleep(30)
  assert.deepEqual(decisions,[[0,true],[1,false],[2,false],[3,false]])
  assert.equal(first.el.value,'')
  assert.equal(sends,0)
  assert.doesNotMatch(sent.join(''),/小林|明天|草稿/)
})
test('leaving Dot in the same tab restores live named previews without remounting',async()=>{
  const {first,preview}=streamingFixture({initialPath:dotPath})
  first.location.pathname='/'
  first.el.value=''
  await first.sync.manage('bind','小林',first.el)
  await preview('小林，明天')
  assert.equal(first.el.value,'明天')
})

test('a final-only named editor skips partial writes and sends exactly once unless edited',async()=>{
  for(const edited of [false,true]){
    const {first,hub,receipts,preview,log}=streamingFixture({wakeSend:true,initialPath:'/'})
    first.location.pathname=dotPath
    first.el.value=''
    await first.sync.manage('bind','小林',first.el)
    const clicks=[]
    first.ui.button={click(){clicks.push(first.el.value);first.el.value=''}}
    hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
    await preview('小林，明天')
    await preview('小林，明天见')
    assert.equal(first.el.value,'')
    if(edited)first.el.value='mine'
    log(['小林，明天见。','立即发送'])
    log(['小林，明天见。','立即发送'])
    await sleep(15)
    assert.deepEqual(receipts,[])
    assert.deepEqual(clicks,edited?[]:['明天见。'])
    assert.equal(first.el.value,edited?'mine':'')
  }
})

test('live named speech replaces revisions and never inserts the prefix, repeated name or ending',async()=>{
  const {first,hub,receipts,preview,log,sent}=streamingFixture({wakeSend:true})
  first.el.value=''
  hub.ui.end.value='完毕完毕'
  await first.sync.manage('bind','小林',first.el)
  const clicks=[]
  first.ui.button={click(){clicks.push(first.el.value);first.el.value=''}}
  hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
  await preview('小林，小')
  await preview('小林，小林，明天')
  assert.equal(first.el.value,'明天')
  await preview('小林，小林，后天')
  assert.equal(first.el.value,'后天')
  log(['小林，小林，后天。'])
  await sleep(6)
  await preview('一起走立即发',1)
  assert.equal(first.el.value,'后天。一起走')
  await preview('一起走立即发送',1)
  assert.deepEqual(clicks,[])
  log(['小林，小林，后天。','一起走立即发送'])
  log(['小林，小林，后天。','一起走立即发送'])
  await sleep(12)
  assert.deepEqual(clicks,['后天。一起走'])
  assert.equal(receipts.at(-1).final,true)
  assert.equal(new Set(receipts.map(r=>r.token)).size,1)
  assert.doesNotMatch(JSON.stringify(receipts),/小林|立即/)
  assert.doesNotMatch(sent.join(''),/小林|后天|一起走/)
})

test('named live edits retract on ASR correction, changed focus, command interruption and radio claims',async()=>{
  for(const next of ['ordinary','focus','command','radio','sensitive']){
    const {first,preview,log}=streamingFixture()
    await first.sync.manage('bind','青山',first.el)
    await preview('青山，小路')
    assert.equal(first.el.value,'draft小路')
    if(next==='ordinary')await preview('另一条普通消息')
    if(next==='focus')await preview('不同的目标',0,{start:2})
    if(next==='command')await preview('青山，小路。小音小音清除草稿')
    if(next==='sensitive'){
      log(['青山，小路完毕'],{reason:'sensitive'})
      log(['青山，小路完毕'])
    }
    if(next==='radio')log(['青山，小路完毕'],{radioIndices:[0]})
    await sleep(8)
    assert.equal(first.el.value,'draft',next)
  }
})

test('named live edits cannot overwrite manual edits or transition into a private editor',async()=>{
  for(const protect of [false,true]){
    const {first,preview,log}=streamingFixture()
    await first.sync.manage('bind','青山',first.el)
    await preview('青山，小路')
    if(protect)first.el.private=true
    else first.el.value='manual'
    await preview('青山，风景')
    log(['青山，风景完毕'])
    await sleep(8)
    assert.equal(first.el.value,protect?'draft小路':'manual')
  }
})

test('late partial after a final cannot append a second draft, split ending stays out of the field',async()=>{
  const {first,hub,preview,log}=streamingFixture()
  hub.ui.end.value='完毕完毕'
  await first.sync.manage('bind','青山',first.el)
  log(['青山，灯塔。','完毕。'])
  await sleep(12)
  assert.equal(first.el.value,'draft灯塔。')
  await preview('完畢。',2)
  log(['青山，灯塔。','完毕。','完畢。'])
  await sleep(8)
  await preview('青山，灯塔。',0)
  assert.equal(first.el.value,'draft灯塔。')
})

test('manual commands require full framing and cannot complete an ongoing spoken route',async()=>{
  const {hub,first,log}=fixture()
  hub.ui['typed-targets']={}
  const replies=[]
  hub.doc.addEventListener('tab-dictation:typed-status',e=>replies.push(e.detail))
  await first.sync.manage('bind','青山',first.el)
  assert.equal(hub.ui['typed-targets'].textContent,'青山')
  await hub.sync.typed('小音小音解绑青山')
  assert.equal(hub.ui.bindings.textContent,'青山')
  assert.match(replies.at(-1),/执行口令/)
  await hub.sync.typed('小音小音列表立即执行')
  assert.equal(replies.at(-1),'已绑定：青山')
  await hub.sync.typed('青山，缺少结束词')
  assert.equal(first.el.value,'draft')
  await hub.sync.typed('青山，写下完毕')
  assert.equal(first.el.value,'draft写下')
  log(['青山，未说完'])
  await sleep(8)
  await hub.sync.typed('青山，另一段完毕')
  assert.match(replies.at(-1),/先完成/)
  assert.equal(first.el.value,'draft写下')
})

test('typed delivery sends only with an explicit send phrase, live authorization and enabled controls',async()=>{
  for(const end of ['完毕完毕','over over','立即发送']){
    const {first,hub}=fixture({wakeSend:true})
    const clicks=[]
    first.el.value=''
    first.ui.button={click(){clicks.push(first.el.value);first.el.value=''}}
    hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
    await first.sync.manage('bind','青山',first.el)
    hub.ui['named-input']={checked:false}
    await hub.sync.typed('青山，不能发送立即发送')
    assert.equal(first.el.value,'')
    hub.ui['named-input'].checked=true
    await hub.sync.typed('青山，青山，电报'+end)
    assert.deepEqual(clicks,end==='立即发送'?['电报']:[])
    assert.equal(first.el.value,end==='立即发送'?'':'电报')
  }
})

test('idle labels use no editor text, no manager messages and only trusted clicks request activation',async()=>{
  const idle={autoNames:true,nameStyle:'zh'}
  const {first,live,hub,sent}=fixture({idle})
  const label=()=>first.ui.find('td-bound-label')?.textContent
  const icon=()=>first.ui.find('td-bound-icon')
  const name=label()
  assert.match(name,/^\p{Script=Han}{4}$/u)
  assert.equal(first.sync.focusName(first.el),name)
  assert.equal(first.ui.reads,0)
  assert.equal(sent.length,0)
  icon().onclick({isTrusted:false})
  assert.equal(first.ui.activations,0)
  icon().onclick({isTrusted:true})
  assert.equal(first.ui.activations,1)
  assert.equal(first.ui.reads,0)
  // Opening the microphone tab may blur the originating tab.
  first.doc.hasFocus=()=>false
  Object.assign(live,{autoNames:true,key:'s',typed:true})
  hub.sync()
  first.sync()
  await sleep(15)
  assert.equal(hub.ui.bindings.textContent,name)
  assert.ok(first.ui.reads>0)
  icon().onclick({isTrusted:true})
  assert.equal(first.ui.activations,2)
  live.typed=false
  icon().onclick({isTrusted:true})
  assert.equal(first.ui.activations,2)
  live.key=''
  hub.sync()
  first.sync()
  assert.equal(label(),name)
})

test('idle names honor style changes, visibility exclusions and revoking automatic naming',()=>{
  const idle={autoNames:true,nameStyle:'kana'}
  const {first,sent}=fixture({idle})
  assert.match(first.ui.find('td-bound-label').textContent,/^\p{Script=Katakana}{6}$/u)
  const stale=first.ui.find('td-bound-icon')
  idle.nameStyle='en'
  first.sync()
  assert.match(first.ui.find('td-bound-label').textContent,/^[a-z]+ [a-z]+ [a-z]+$/)
  first.el.private=true
  first.ui.find('td-bound-icon').onclick({isTrusted:true})
  first.el.private=false
  idle.autoNames=false
  first.sync()
  stale.onclick({isTrusted:true})
  assert.equal(first.ui.activations,0)
  assert.equal(first.ui.find('td-bound-label'),undefined)
  assert.equal(first.ui.reads,0)
  assert.equal(sent.length,0)
})

test('name plus explicit send addresses an existing owned draft, near sounds only suggest',async()=>{
  const sent=[]
  const {hub,first,log}=fixture({wakeSend:true,sendDraft:el=>{sent.push(el);return true}})
  await first.sync.manage('bind','雪湖星河',first.el)
  log(['学福星河立即发送。'])
  await sleep(15)
  assert.match(hub.ui.status.textContent,/雪湖星河.*近音未发送/)
  assert.equal(sent.length,0)
  log(['雪湖星河立即发送。'],{start:2})
  await sleep(15)
  assert.deepEqual(sent,[first.el])
  first.el.value='edited'
  log(['雪湖星河立即发送。'],{start:3})
  await sleep(15)
  assert.equal(sent.length,1)
})

test('a single common fuzzy syllable routes only the body to the unique named draft',async()=>{
  for(const line of ['学府月饼，下午开会，立即发送。','学，府 月餅下午开会完毕完毕','雪虎，月丙下午开会立即发送','学府月饼，学府月饼，下午开会立即发送']){
    const {first,second,hub,log}=fixture({wakeSend:true})
    hub.ui.end={value:'完毕完毕'}
    first.el.value=''
    await first.sync.manage('bind','雪虎月饼',first.el)
    await second.sync.manage('bind','远海灯塔',second.el)
    let clicks=0
    first.ui.button={click(){clicks++}}
    hub.doc.addEventListener('tab-dictation:check-wake-send',e=>e.preventDefault())
    assert.match(hub.sync.preview({text:line,start:1,target:'fuzzy'},true),/雪虎月饼.*草稿/)
    log([line])
    await sleep(20)
    assert.equal(first.el.value,'下午开会',line)
    assert.equal(second.el.value,'draft')
    assert.equal(clicks,0)
  }
})

test('pinyin relaxation is limited to one confusion and never weakens name collision checks',()=>{
  for(const [a,b] of [['学府月饼','雪虎月饼'],['蓝山星河','南山星河'],['竹雨沙漏','足语沙漏'],['长安月饼','长昂月饼']]){
    assert.ok(soundsAlike.nearAddress(a,b),a)
    assert.equal(soundsAlike(a,b),false)
  }
  assert.equal(soundsAlike.nearAddress('雪兔月饼','雪虎月饼'),false)
  assert.equal(soundsAlike.nearAddress('蓝森星河','南生星河'),false)
  assert.equal(soundsAlike.nearAddress('府月饼','虎月饼'),false)
})

test('a full pinyin match wins over an initial confusion',async()=>{
  const {first,second,hub,log}=fixture()
  await first.sync.manage('bind','雪虎月饼',first.el)
  await second.sync.manage('bind','雪府月丙',second.el)
  const text='学府月饼，下午开会完毕完毕'
  // The second target has an exact phonetic reading and wins over fuzzy.
  assert.match(hub.sync.preview({text,start:1,target:'fuzzy'}),/雪府月丙/)
})

test('two equally close pinyin targets are suppressed without a route tone or write',async()=>{
  const {first,second,hub,log}=fixture()
  await first.sync.manage('bind','雪虎月饼',first.el)
  await second.sync.manage('bind','雪府月斌',second.el)
  const ambiguous='学府月饼，下午开会完毕完毕'
  assert.match(hub.sync.preview({text:ambiguous,start:2,target:'fuzzy'},true),/重名/)
  log([ambiguous])
  await sleep(20)
  assert.match(hub.ui.status.textContent,/多个近音/)
  assert.equal(first.el.value,'draft')
  assert.equal(second.el.value,'draft')
  assert.deepEqual(hub.ui.cues,[])
})
