import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {execFileSync} from 'node:child_process'

const code=readFileSync(new URL('../public/replay-ui.js',import.meta.url),'utf8')
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function fixture() {
  const elements=new Map(), events=[], requests=[]
  class Element extends EventTarget {
    dataset={}
    children=[]
    clientWidth=300
    setAttribute(k,v){this[k]=v}
    append(...c){this.children.push(...c)}
    replaceChildren(...c){this.children=c}
    querySelector(k){
      if (!elements.has(k)) elements.set(k,new Element())
      return elements.get(k)
    }
    add(o){this.append(o)}
    getContext(){return {fillRect(){}}}
    showModal(){this.open=true}
    close(){this.open=false; this.onclose()}
    remove(){this.removed=true}
  }
  const document={body:new Element(),createElement:()=>new Element()}
  const window={}
  runInNewContext(code,{window,document,Option:class{},ResizeObserver:class{observe(){} disconnect(){}},
    confirm:()=>!!window.confirmed})
  const controller=new AbortController(), button=new Element()
  const archive={
    days:async (from,to)=>{requests.push([from,to]);return []},
    status:async()=>({supported:true,folder:'',recording:true}),
    list:async from=>[
      {start:from-500,end:from+2500,size:3000,external:true},
      {start:from+3601000,end:from+3605000,size:4000}],
    stop:()=>events.push(['stop']),
    play:(...args)=>new Promise(resolve=>events.push(['play',...args,resolve])),
    remove:async (...args)=>events.push(['remove',...args]),
    download:async (...args)=>events.push(['download',...args]),
    bind:async (...args)=>events.push(['bind',...args])
  }
  window.OtojiReplayUI.mount(button,archive,controller.signal)
  const panel=document.body.children[0]
  const el=id=>panel.querySelector('#rp-'+id)
  return {events,requests,panel,window,el,controller,async open(){
    button.dispatchEvent(new Event('click'))
    await tick()
  }}
}

test('hour selection scopes playback, ZIP and confirmed deletion to the same boundaries',async()=>{
  const h=fixture()
  await h.open()
  const {el,events}=h
  assert.ok(el('calendar').children.length<=26*8)
  assert.equal(events.length,0)
  const day=+new Date(el('date').value+'T00:00:00')
  el('hours').children[1].onclick()
  const start=day+3600000,end=start+3600000
  el('seek').value='2'
  el('seek').oninput()
  el('play').onclick()
  assert.deepEqual(events[0].slice(0,3),['play',start+2000,end])
  events[0][3](start+3000)
  assert.equal(el('seek').value,3)
  el('play').onclick()
  events[0][3](start+4000)
  events[0][4]()
  await tick()
  assert.equal(el('seek').value,3)
  await el('download').onclick()
  el('delete').onclick()
  assert.deepEqual(events.slice(1),[['stop'],['download',start,end]])
  h.window.confirmed=true
  el('delete').onclick()
  await tick()
  assert.deepEqual(events.at(-1),['remove',start,end])
})

test('day tiles preserve calendar, gaps are visible, close stops and disposal removes the dialog',async()=>{
  const h=fixture()
  await h.open()
  const {el,panel}=h
  await el('calendar').children[2].onclick()
  assert.deepEqual(h.requests[1],h.requests[0])
  el('seek').value='20'
  el('seek').oninput()
  assert.match(el('gap').textContent,/空白/)
  el('skip').onclick()
  assert.equal(el('seek').value,3601)
  el('play').onclick()
  panel.close()
  assert.equal(h.events.at(-1)[0],'stop')
  el('bind').onclick()
  assert.equal(h.events.length,2)
  h.window.confirmed=true
  el('bind').onclick()
  await tick()
  assert.equal(h.events.at(-1)[0],'bind')
  h.controller.abort()
  assert.equal(panel.removed,true)
})

test('DST calendar has 23 or 25 distinct hourly ranges with no holes',()=>{
  const script=code.replace('window.OtojiReplayUI={mount}',`
    for(const [d,count] of [['2026-03-08',23],['2026-11-01',25]]) {
      const day=+new Date(d+'T00:00:00'), rows=hours(day)
      if (rows.length!==count || rows[0].start!==day || rows.at(-1).end!==dayAt(day,1) ||
        rows.some((row,i)=>i && rows[i-1].end!==row.start) ||
        new Set(rows.map(r=>r.label)).size!==count) throw Error('DST hour boundaries')
    }`)
  execFileSync(process.execPath,['-'],{input:script,env:{...process.env,TZ:'America/New_York'}})
})

