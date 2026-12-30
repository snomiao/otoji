import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../public/vad-compare.js', import.meta.url),'utf8')
class Node {
  constructor(tag){this.tag=tag;this.children=[];this.events={}}
  appendChild(el){this.children.push(el)}
  replaceChildren(){this.children=[]}
  setAttribute(k,v){this[k]=v}
  addEventListener(name,fn,{signal}={}){
    this.events[name]=fn
    signal?.addEventListener('abort',()=>{delete this.events[name]},{once:true})
  }
  fire(name,isTrusted=true){this.events[name]?.({isTrusted})}
}

function setup({existing=true,workerFailure=false,pending}={}){
  const controller=new AbortController()
  const root=new Node(),dialog=new Node(),document=new Node(),window=new Node()
  const nodes={'vad-compare':root,'sleep-dialog':dialog,'sleep-threshold':{value:'.65'}}
  document.getElementById=id=>nodes[id]
  document.createElement=tag=>new Node(tag)
  dialog.open=true
  const workers=[]
  let input,closed=0,requested=0
  class Worker {
    constructor(url){
      this.url=url
      this.frames=0
      workers.push(this)
      queueMicrotask(()=>workerFailure && url.endsWith('=vad')?this.onerror():this.onmessage({data:{type:'ready'}}))
    }
    postMessage({samples,stamp}){
      assert.equal(samples.length,320)
      const n=this.frames++
      const prob=this.url.endsWith('webrtc') ? (n>=150?1:0) :
        n<3 || (n>=100 && n<=101) || (n>=105 && n<=107) ? .7:.6
      queueMicrotask(()=>this.onmessage({data:{type:'vad',stamp,prob}}))
    }
    terminate(){this.closed=true}
  }
  class MediaStream {
    constructor(tracks){this.getAudioTracks=this.getTracks=()=>tracks}
  }
  class AudioContext {
    audioWorklet={addModule:path=>assert.equal(path,'meter.js')}
    async resume(){}
    async close(){closed++}
    createMediaStreamSource(){return {connect(){},disconnect(){}}}
  }
  class AudioWorkletNode {
    constructor(){input=this.port={}}
    disconnect(){}
    connect(){}
  }
  const mic=Object.assign(new Node(),{stopped:false,stop(){this.stopped=true}})
  const live={readyState:'live',enabled:true,stop(){assert.fail('stopped primary mic')},clone:()=>mic}
  const navigator={mediaDevices:{getUserMedia:async()=>{
    requested++
    if(pending)await pending
    return new MediaStream([mic])
  }}}
  runInNewContext(source,{window,document,Worker,MediaStream,AudioContext,navigator,
    AudioWorkletNode,setTimeout,clearTimeout,performance:{now:()=>0}})
  window.OtojiVadCompare.mount({signal:controller.signal,track:()=>existing?live:null,asset:p=>p})
  const [button,status]=root.children[0].children
  const rows=()=>root.children[1].children[1].children.map(row=>row.children.map(el=>el.textContent))
  return {controller,dialog,document,workers,mic,live,button,status,rows,closed:()=>closed,requested:()=>requested,
    async start(){button.fire('click');await new Promise(setImmediate)},
    async frame(n,volume=0){
      const frame=new ArrayBuffer(648),pcm=new Int16Array(frame,8)
      for(let i=0;i<320;i++)pcm[i]=i%2?volume:-volume
      input.onmessage({data:{start:n*20,frame}})
      assert.ok(pcm.every(v=>v===0))
      await Promise.resolve()
    }}
}

test('explicit local wake comparison shares frames, respects threshold and releases only the clone',async()=>{
  const h=setup()
  h.button.fire('click',false)
  assert.equal(h.workers.length,0)
  await h.start()
  assert.equal(h.requested(),0)
  for(let n=0;n<300;n++){
    if(n===100)assert.match(h.status.textContent,/现在轻声/)
    // RMS 0.01 fails the selected .65 threshold but would pass at .5.
    await h.frame(n,n<100 ? 0:330)
  }
  assert.deepEqual(h.rows().map(row=>row.slice(1,3)),[
    ['有','160 ms'],['无','1060 ms'],['无','未唤醒'],['无','未唤醒']])
  assert.equal(h.closed(),1)
  assert.ok(h.workers.every(w=>w.frames===300 && w.closed))
  assert.ok(h.mic.stopped)
  assert.match(h.status.textContent,/完成/)
})

test('failed model stays unavailable while others still compare with temporary capture',async()=>{
  const h=setup({existing:false,workerFailure:true})
  await h.start()
  assert.equal(h.requested(),1)
  for(let n=0;n<300;n++)await h.frame(n,n<100?0:500)
  assert.deepEqual(h.rows().map(row=>row[2]),['不可用','1060 ms','40 ms','40 ms'])
  assert.ok(h.mic.stopped)
})

test('dialog close, page hide, mic mute and hot disposal terminate workers and audio',async()=>{
  for(const end of [h=>h.dialog.fire('close'),h=>{h.document.hidden=true;h.document.fire('visibilitychange')},
      h=>h.mic.fire('mute'),h=>h.controller.abort(),h=>h.button.fire('click')]){
    const h=setup()
    await h.start()
    end(h)
    assert.ok(h.mic.stopped)
    assert.ok(h.workers.every(w=>w.closed))
    assert.equal(h.closed(),1)
  }
})

test('a late permission grant cannot reopen a closed test',async()=>{
  const gate=Promise.withResolvers()
  const h=setup({existing:false,pending:gate.promise})
  await h.start()
  h.dialog.fire('close')
  gate.resolve()
  await new Promise(setImmediate)
  assert.ok(h.mic.stopped)
  assert.ok(h.workers.every(w=>w.closed))
  assert.equal(h.closed(),1)
})
