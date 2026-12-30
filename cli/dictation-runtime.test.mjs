import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInThisContext} from 'node:vm'
import OtojiDictation from 'otoji/dictation'
import {createDictation} from './dictation-runtime.mjs'

const config={schema:'otoji.chain.v1',part:'dictation',settings:{'asr-model':'browser-lite','endpoint-ms':320}}
const onText=()=>{}

test('rejects unsupported preferences before loading anything',()=>{
  for (const settings of [{'asr-model':'byok'},{'endpoint-ms':105},{'sleep-enabled':true},{'polish-model':'browser'}]) {
    assert.throws(()=>createDictation({...config,settings},{onText}),TypeError)
  }
})

test('real browser timeline with synthetic capture and a stub decoder',async t=>{
  const mock=(key,value)=>{
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
    t.after(()=>old?Object.defineProperty(globalThis,key,old):delete globalThis[key])
  }
  const origin='https://example.org'
  let context,port,closed=0,stopped=0,terminated=0,permission
  const urls=[],events=[]
  mock('location',{origin})
  mock('TabDictationBrowser',undefined)
  mock('document',{
    baseURI:origin+'/host/',createElement:()=>({remove(){}}),removeEventListener(){},
    head:{append(script){
      urls.push(script.src)
      document.currentScript=script
      runInThisContext(readFileSync(new URL('../tab-dictation/browser/engine.js',import.meta.url),'utf8'))
      document.currentScript=null
      script.onload()
    }}
  })
  mock('AudioContext',class {
    constructor(){context=this;this.currentTime=0}
    audioWorklet={addModule(url){urls.push(url)}}
    resume(){}
    createMediaStreamSource(){return {connect(){},disconnect(){}}}
    async close(){closed++}
  })
  mock('AudioWorkletNode',class {
    constructor(){this.port=port={close(){}}}
    connect(){}
    disconnect(){}
  })
  const track=Object.assign(new EventTarget(),{stop(){stopped++}})
  const stream={getTracks:()=>[track]}
  mock('navigator',{mediaDevices:{async getUserMedia(){return permission ?? stream}}})
  mock('Worker',class {
    constructor(url){assert.equal(url.href,origin+'/voice/worker.js')}
    postMessage(packet){
      if (packet.type==='prepare') {
        assert.equal(packet.mode,'lite')
        queueMicrotask(()=>this.onmessage({data:{type:'ready'}}))
      } else {
        const text=packet.final?'Complete sentence.':'Complete'
        setTimeout(()=>this.onmessage?.({data:{type:'result',id:packet.id,text}}),5)
      }
    }
    terminate(){terminated++}
  })
  assert.throws(()=>createDictation(config,{baseURL:'https://elsewhere.test/',onText}),TypeError)
  const controller=new AbortController()
  const runtime=await OtojiDictation(config,{baseURL:origin+'/voice/'}).create({onText:(text,info)=>events.push({text,...info}),signal:controller.signal})
  assert.deepEqual(urls,[])
  await runtime.start()
  assert.deepEqual(urls.sort(),[origin+'/voice/engine.js',origin+'/voice/meter.js'])
  await assert.rejects(runtime.start(),/already active/)
  let epoch=Date.now()
  t.mock.method(Date,'now',()=>epoch)
  // Advance the audio clock and wall clock in lockstep past the focus window.

  for (let i=0;i<140;i++) {
    const frame=new ArrayBuffer(648)
    new Int16Array(frame,8).fill(8000)
    epoch+=20
    context.currentTime=i*.02
    port.onmessage({data:{start:i*20,frame}})
  }
  await new Promise(resolve=>setTimeout(resolve,25))
  await runtime.stop()
  assert.ok(events.some(e=>!e.final && e.text==='Complete'))
  assert.deepEqual(events.filter(e=>e.final).map(e=>e.text),['Complete sentence.'])
  assert.equal(port.onmessage,null)
  assert.deepEqual([closed,stopped,terminated],[1,1,1])
  const pending=Promise.withResolvers()
  permission=pending.promise
  const waiting=runtime.start()
  await new Promise(resolve=>setImmediate(resolve))
  controller.abort()
  await assert.rejects(waiting,{name:'AbortError'})
  pending.resolve(stream)
  await new Promise(resolve=>setImmediate(resolve))
  await runtime.stop()
  assert.deepEqual([closed,stopped,terminated],[2,2,2])
})
