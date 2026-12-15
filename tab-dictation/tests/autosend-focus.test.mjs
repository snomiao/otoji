import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../client.user.js',import.meta.url),'utf8').replaceAll('\r\n','\n')
function part(from,to) {
  const start=source.indexOf(from), end=source.indexOf(to,start)
  assert.ok(start>=0 && end>start,from)
  return source.slice(start,end)
}
function fixture({phrase=false,deferred=false}={}) {
  const key = 'a'.repeat(48), target = 'b'.repeat(32)
  const live = {autoInput:true,focusSend:true,focusSince:10,key,at:10000,sendMode:'local',level:0}
  const sent=[], cues=[], data=new Map([['state',live]])
  const document = new EventTarget(), window = {}, el={value:'',getAttribute:()=>null,maxLength:-1}
  window.top=window
  document.addEventListener('tab-dictation:cue',event=>cues.push(event.detail))
  let clock=10000, listener
  const button = {click(){sent.push(el.value); el.value=''}}
  const env={document,window,CustomEvent,crypto:{subtle:{}},local:false,micOwner:key,
    session:key,autoInput:true,inputSince:0,sendMode:'local',wakeMode:false,cancelledFocus:null,
    foreground:()=>true,terminalScreen:()=>null,deepFocus:()=>el,eligible:()=>true,
    sendControl:()=>button,currentLock:()=>null,samePage:()=>true,composing:false,rendering:false,
    STATE:'state',RECEIPT:'receipt',REWRITE:'rewrite',hot:null,pageId:'page',tabId:'tab',
    now:()=>clock,sendDelay:1500,inScope:()=>true,
    GM_addValueChangeListener(k,fn){listener=fn},
    GM_getValue:k=>data.get(k),GM_deleteValue:k=>data.delete(k),
    GM_setValue(k,v){
      if(k==='receipt'){ listener(k,null,v); listener(k,null,v) }
      else data.set(k,v)
    },
    setTimeout(){},clearTimeout(){},displayLock(){},render(){},autoSend:false,
    value:()=>el.value,replaceDraft(g,v){g.expected=el.value=v},
    envelope:(nonce,index)=>nonce+'/'+index,stopLock(){env.active.group.lock=null},
    on(node,name,cb){env.candidate=cb},
    keyFor:async()=>1,seal:async(k,n,v)=>({iv:'iv',v}),openBox:async(k,n,packet)=>packet.v}
  runInNewContext([
    part('function inputAllowed(', 'function onWake('),
    part('const sounded = new Set()', '  }\n\n  // Session-only snapshots'),
    part('function focusControl(', 'function newGroup('),
    part('function locked(slice,l)', 'function toggleLock(event)'),
    part('function receipt(', 'function writeLease('),
    part('function unsentOffset(', 'async function refineDraft(')
  ].join('\n'),env)
  if(phrase){
    const status={key,at:clock,autoInput:true,wake:true,ordinary:true,level:1,phraseSend:true,sendPhrase:'立即发送',focusSend:false,sendMode:'local'}
    Object.assign(live,status,env.inputSettings(status,null))
    Object.assign(env,{wakeMode:true,ordinary:true,intervals:new Map(),level:1})
  }
  if(deferred){
    el.closest=selector=>selector.includes('form')?{}:null
    env.sendControl=()=>el.value?button:null
  }
  const group = {el,slices:[],expected:'',label:null,focusControl:env.focusControl(el,'')}
  const slice=env.active={id:target,group,page:'page',key,text:'hi',transcript:'hi',
    info:{version:1,finalLength:2,speech:false,refining:false},version:1,written:1,length:2}
  runInNewContext('const {group}=active, el=group.el, slice=active;'+
    part('group.slices.push(slice)','    showBadge(true)'),env)
  el.value=group.expected='hi'
  async function tick(ms=0){
    clock+=ms
    slice.confirmedAt=clock
    await env.drain(slice)
  }
  async function stage(){
    await env.candidate({detail:JSON.stringify({target,tab:'tab',page:'page',index:0,mode:'local',raw:'hi',text:'hi.'})})
    await tick()
    await tick()
  }
  return {el,env,button,group,tick,stage,sent,cues,live,data}
}

test('explicit opt-in only, empty focused chat required and no global lease',async()=>{
  const {env,el,live,group,data,stage,sent,cues,tick}=fixture()
  assert.equal(group.lock.focusOnly,true)
  assert.equal(env.inputSettings({key:live.key,autoSend:true},live).focusSend,false)
  assert.equal(env.focusControl(el,'draft'),undefined)
  live.focusSend=false
  assert.equal(env.focusControl(el,''),undefined)
  live.focusSend=true
  await stage()
  assert.equal(el.value,'hi.')
  assert.deepEqual([...data.keys()],['state'])
  await tick(1499)
  assert.deepEqual(sent,[])
  assert.deepEqual(cues,[])
  await tick(1)
  await tick(800)
  assert.deepEqual(sent,['hi.'])
  assert.deepEqual(cues,['send'])
})

test('focus, opt-in, control and content changes cancel even after the delay',async()=>{
  for(const change of [
    f=>f.env.deepFocus=()=>({}),f=>f.env.foreground=()=>false,f=>f.env.samePage=()=>false,
    f=>f.env.sendControl=()=>null,f=>f.env.sendControl=()=>({...f.button}),
    f=>f.live.focusSend=false,f=>f.live.focusSince++,f=>f.live.wake=true,
    f=>f.env.currentLock=()=>({nonce:'other'}),f=>f.el.value='manual',
    f=>f.el.parentElement={},f=>f.el.getAttribute=()=>'new destination'
  ]){
    const f=fixture()
    await f.stage()
    assert.equal(f.el.value,'hi.')
    change(f)
    await f.tick(1500)
    assert.deepEqual(f.sent,[],String(change))
    assert.deepEqual(f.cues,[])
  }
})

test('no send cue on a click without editor acknowledgement',async()=>{
  const f=fixture()
  f.button.click=()=>f.sent.push('uncertain')
  await f.stage()
  await f.tick(1500)
  await f.tick(2000)
  assert.deepEqual(f.sent,['uncertain'])
  assert.deepEqual(f.cues,[])
})

test('an explicitly locked send uses the same deduplicated success cue',async()=>{
  const f=fixture()
  await f.stage()
  const lock=f.group.lock
  Object.assign(lock,{focusOnly:false,until:90000})
  Object.assign(f.env,{autoSend:true,level:2,currentLock:()=>lock})
  Object.assign(f.live,{autoSend:true,level:2,focusSend:false})
  await f.tick(1500)
  assert.deepEqual(f.sent,['hi.'])
  assert.deepEqual(f.cues,['send'])
})

async function marker(f,raw='立即發送。'){
  const {group,env,tick}=f
  const slice=env.active
  slice.text=slice.transcript='hi'+raw
  slice.length=slice.info.finalLength=slice.text.length
  slice.written=slice.info.version=slice.version=2
  await env.candidate({detail:JSON.stringify({target:slice.id,tab:'tab',page:'page',index:1,mode:'local',raw,text:raw})})
  await tick()
  await tick()
}

test('default phrase-only wake mode sends an existing spoken draft once when Send mounts after typing',async()=>{
  const f=fixture({phrase:true,deferred:true})
  assert.equal(f.group.lock.phraseOnly,true)
  assert.equal(f.group.lock.button,null)
  await f.stage()
  await f.tick(2500)
  assert.deepEqual(f.sent,[])
  await marker(f)
  await f.tick(20)
  await f.tick(3000)
  assert.deepEqual(f.sent,['hi.'])
  assert.deepEqual(f.cues,['send'])
  assert.equal(f.env.focusControl(f.el,'manual text'),undefined)
  assert.equal(fixture({deferred:true}).group.lock,undefined)
})

test('phrase-only preview still requires the same button, voice ownership and authorization',async()=>{
  for(const invalidate of [f=>f.env.sendControl=()=>({...f.button}),f=>f.el.value='manual',f=>f.live.focusSince++]){
    const f=fixture({phrase:true,deferred:true})
    await f.stage()
    await marker(f)
    invalidate(f)
    await f.tick(20)
    assert.deepEqual(f.sent,[])
  }
})

test('double-click lock accepts explicit send phrases even with timer disabled and wake enabled',async()=>{
  const f=fixture({phrase:true})
  const {env,el,group,data}=f
  runInNewContext(part('function toggleLock(event)','function beginLease(l)')+
    part('function writeLease(l)','function endLock('),env)
  Object.assign(env,{LOCK:'lock',id:()=>'session-lock',currentLock:()=>data.get('lock'),
    release(){},reconcile(){},slackEditor:()=>false,beginLease:l=>env.writeLease(l)})
  env.document.title='chat'
  el.closest=el.querySelector=()=>null
  group.expected=el.value=''
  env.toggleLock({isTrusted:true,type:'dblclick',button:0,composedPath:()=>[el],preventDefault(){},stopImmediatePropagation(){}})
  assert.equal(data.get('lock').draft,false)
  assert.equal(data.get('lock').phraseOnly,true)
  group.expected=el.value='hi'
  await f.stage()
  await f.tick(2100)
  assert.deepEqual(f.sent,[])
  await marker(f,'立即发送')
  await f.tick(20)
  assert.deepEqual(f.sent,['hi.'])
})

test('trailing whitespace cannot masquerade as an explicit send phrase',()=>{
  const {env,group}=fixture({phrase:true})
  assert.equal(env.withoutPhrase('hi ',group.lock),'hi ')
  assert.equal(env.withoutPhrase('你好，立即发送。',group.lock),'你好')
  assert.equal(env.withoutPhrase('立即发送，不行。',group.lock),'立即发送，不行。')
})
