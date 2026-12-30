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
  runInNewContext(code,{window,document,AbortController,Option:class{},ResizeObserver:class{observe(){} disconnect(){}},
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
  return {archive,events,requests,panel,window,el,controller,async open(){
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


const replaySource=readFileSync(new URL('../public/replay.js',import.meta.url),'utf8')
function replayFixture(rows=[],data=new Map(),settings=new Map()){
  const reads=[],window={}
  const localStorage={getItem:key=>settings.get(key),setItem:(key,value)=>settings.set(key,value)}
  runInNewContext(replaySource,{window,localStorage,Int16Array})
  const store={list:async()=>rows,read:async id=>{reads.push(id);return data.get(id)},remove:async id=>data.delete(id)}
  const archive=window.OtojiReplay.create(store,{decode:async arr=>arr},()=>{})
  return {archive,reads,settings}
}

test('stream review PCM bounded to 14s with no lost samples, overlap duplicates or fabricated gaps',async()=>{
  const rate=16000
  const original=new Int16Array(27*rate).fill(1250)
  // A quiet point spanning two physical clips should be preferred as a cut.
  original.fill(0,12*rate-1600,12*rate+1600)
  const float=arr=>Float32Array.from(arr,n=>n/32768)
  const rows=[
    {id:'b',start:11900,end:27000},
    {id:'a',start:0,end:12000},
    {id:'c',start:31000,end:33000}
  ]
  const {archive,reads}=replayFixture(rows,new Map([
    ['a',float(original.subarray(0,12*rate))],
    ['b',float(original.subarray(11900*16))],
    ['c',new Float32Array(rate*2).fill(-1)]
  ]))
  const abort=new AbortController()
  const stream=archive.chunks(1000,32000,abort.signal)
  const parts=[]
  for await(const pcm of stream){
    assert.ok(pcm instanceof Int16Array && pcm.length<=14*rate)
    if(parts.length===0)assert.deepEqual(reads,['a','b'])
    parts.push(pcm)
  }
  assert.ok(Math.abs(parts[0].length-11*rate)<1600)
  assert.deepEqual(parts.pop(),new Int16Array(rate).fill(-32768))
  const result=new Int16Array(26*rate)
  let n=0
  for(const pcm of parts){result.set(pcm,n);n+=pcm.length}
  assert.equal(n,result.length)
  assert.deepEqual(result,original.subarray(rate))
  const next=archive.chunks(0,33000,abort.signal,rows)
  await next.next()
  abort.abort()
  await assert.rejects(next.next(),{name:'AbortError'})
  assert.deepEqual(reads,['a','b','c','a','b'])
})

test('manual review defaults local, sends only after fresh scope confirmation, cancels on close',async()=>{
  const {archive,el,open,window,panel}=fixture()
  const runs=[],ranges=[]
  const trusted={isTrusted:true},untrusted={isTrusted:false}
  const remote={id:'r',label:'recognizer.test',remote:true}
  archive.chunks=(from,to,signal,items)=>{ranges.push({from,to,signal,items});return []}
  window.OtojiReview={
    models:()=>[remote,{id:'l',label:'local',remote:false}],
    async run(opts){
      runs.push(opts)
      opts.onText('draft')
      return {text:'sentence',summary:'summary',method:'local'}
    }
  }
  await open()
  assert.equal(runs.length,0)
  el('hours').children[1].onclick()
  const start=+new Date(el('date').value+'T00:00:00')+3600000
  await el('run').onclick(untrusted)
  assert.equal(runs.length,0)
  await el('run').onclick(trusted)
  assert.equal(runs[0].id,'l')
  assert.equal(runs[0].consent,false)
  assert.equal(ranges[0].from,start)
  assert.equal(ranges[0].to,start+3600000)
  assert.equal(ranges[0].items.length,2)
  assert.equal(el('text').textContent,'sentence')
  assert.equal(el('abstract').textContent,'summary')
  el('model').value='r'
  el('model').onchange()
  assert.match(el('recipient').textContent,/recognizer.test/)
  const allow=()=>{el('consent').checked=true;el('consent').onchange(trusted)}
  allow()
  el('from').value='01:00:02'
  el('from').oninput()
  await el('run').onclick(trusted)
  assert.equal(runs.length,1)
  allow()
  remote.label='changed.test'
  await el('run').onclick(trusted)
  assert.equal(runs.length,1)
  el('model').value='r'
  el('model').onchange()
  allow()
  await el('run').onclick(trusted)
  assert.equal(runs.length,2)
  assert.equal(runs[1].consent,true)
  await el('run').onclick(trusted)
  assert.equal(runs.length,2)
  const deferred=Promise.withResolvers()
  window.OtojiReview.run=opts=>{runs.push(opts);return deferred.promise}
  el('model').value=''
  el('model').onchange()
  const done=el('run').onclick(trusted)
  panel.close()
  assert.equal(runs[2].signal.aborted,true)
  runs[2].onText('stale')
  deferred.resolve({text:'late',summary:'late'})
  await done
  assert.equal(el('text').textContent,'')
  assert.equal(el('abstract').textContent,'')
})

test('automatic review respects history, pause preference and deletion notifications',async()=>{
  const rows=[{id:'a',start:1000,end:3000}]
  const {archive,settings}=replayFixture(rows)
  const changes=[]
  const unsubscribe=archive.onReview(change=>changes.push(change))
  assert.equal(archive.autoReview(),true)
  archive.setEnabled(false)
  assert.equal(archive.autoReview(),false)
  archive.setEnabled(true)
  archive.setAutoReview(false)
  assert.equal(replayFixture([],new Map(),settings).archive.autoReview(),false)
  archive.setAutoReview(true)
  await archive.remove(0,5000)
  assert.equal(changes.at(-1).removed.start,0)
  assert.equal(changes.at(-1).removed.end,5000)
  unsubscribe()
  archive.setEnabled(false)
  assert.equal(changes.at(-1).enabled,true)
})
