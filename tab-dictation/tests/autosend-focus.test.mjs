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
function fixture() {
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
    part('function unsentOffset(', 'function render(group)')
  ].join('\n'),env)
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
