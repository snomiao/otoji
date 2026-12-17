import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../public/live-panel.js',import.meta.url),'utf8')
const live35='qwen3.5-livetranslate-flash-realtime'
const live38='qwen3.8-livetranslate-flash-realtime'
function fixture(){
  const nodes=new Map(),requests=[],copied=[]
  let now=1000,enabled=true
  class Node {
    value=''
    children=[]
    handlers=new Map()
    set id(v){nodes.set(v,this)}
    append(child){this.children.push(child)}
    setAttribute(key,value){this[key]=value}
    addEventListener(key,fn,options={}){
      this.handlers.set(key,fn)
      options.signal?.addEventListener('abort',()=>this.handlers.delete(key))
    }
    fire(name='click',trusted=true){return this.handlers.get(name)?.({isTrusted:trusted})}
    showModal(){this.open=true}
    close(){this.open=false;this.fire('close')}
    remove(){this.removed=true}
  }
  const document={body:new Node(),createElement:()=>new Node(),getElementById:id=>nodes.get(id)}
  const get=id=>nodes.get('live-'+id)
  nodes.set('live-open',new Node())
  const window={OtojiQwenLive:{open(opts){
    const request={opts,audio:[],cancelled:0,finishCalls:0}
    requests.push(request)
    const session={
      push(samples){request.audio.push([...samples]);return true},
      finish(){
        request.finishCalls++
        return new Promise(resolve=>{request.complete=resolve})
      },
      cancel(){request.cancelled++}
    }
    return new Promise((resolve,reject)=>{
      request.ready=()=>resolve(session)
      request.fail=reject
    })
  }}}
  const controller=new AbortController()
  runInNewContext(source,{window,document,AbortController,Float32Array,Int16Array,Date:{now:()=>now},
    location:new URL('https://otoji.org/'),navigator:{clipboard:{writeText:text=>copied.push(text)}}})
  const panel=window.otojiMountLive({signal:controller.signal,canStart:()=>enabled})
  const setup=()=>{
    get('open').fire()
    get('workspace').value='ws-test'
    get('token').value='temporary-test'
    get('token').fire('input')
  }
  const consent=(trusted=true)=>{
    get('consent').checked=true
    get('consent').fire('change',trusted)
  }
  const begin=async()=>{
    consent()
    const opened=get('start').fire()
    const r=requests.at(-1)
    r.ready()
    await opened
    return r
  }
  return {get,requests,copied,controller,panel,consent,setup,begin,
    tick:ms=>{now+=ms},disable:()=>{enabled=false},feed:(a,stamp)=>panel.feed(Float32Array.from(a),stamp)}
}
test('only trusted fresh consent in a local mic session opens a connection',async()=>{
  const h=fixture()
  const {get}=h
  get('open').fire('click',false)
  assert.ok(!get('dialog').open)
  h.setup()
  assert.equal(get('token').type,'password')
  assert.equal(get('dialog')['data-no-dictation'],'')
  assert.equal(get('dialog')['data-no-reading'],'')
  h.consent(false)
  await get('start').fire()
  h.consent()
  await get('start').fire('click',false)
  get('region').fire('change')
  assert.equal(get('consent').checked,false)
  await get('start').fire()
  h.disable()
  h.consent()
  await get('start').fire()
  assert.equal(h.requests.length,0)
  assert.equal(get('token').value,'')
})
test('feed accepts only fresh samples after readiness, trims overlap and never mutates the capture',async()=>{
  const h=fixture()
  h.setup()
  h.feed([1],16000)
  h.consent()
  const opened=h.get('start').fire()
  const r=h.requests[0]
  assert.equal(h.get('token').value,'')
  assert.equal(r.opts.consent,true)
  h.feed([1,2],16000)
  h.tick(20)
  r.ready()
  await opened
  h.feed([1],16002)
  const pcm=new Float32Array([.2,.1,-2,.5,1.3,NaN])
  h.panel.feed(pcm,16318)
  assert.ok(pcm[1]>.09)
  h.feed([1,2,3],16320)
  h.feed([1,.25],16323)
  h.feed([1],9999999)
  h.tick(3000)
  h.feed([1],16327)
  assert.deepEqual(r.audio,[[-32768,16384,32767,0],[8192]])
  h.disable()
  h.feed([1],64320)
  assert.ok(r.opts.signal.aborted)
  assert.ok(!h.get('dialog').open)
  assert.equal(r.audio.length,2)
})
test('translation remains an isolated preview and only confirmed text can be copied',async()=>{
  const h=fixture()
  const {get}=h
  h.setup()
  get('model').value=live38
  get('model').fire('change')
  assert.equal(get('source').disabled,true)
  assert.equal(get('target').disabled,false)
  get('model').value=live35
  get('model').fire('change')
  get('source').value='zh'
  get('target').value='ja'
  const r=await h.begin()
  assert.equal(r.opts.source,'zh')
  assert.equal(r.opts.target,'ja')
  r.opts.onPartial('<b>draft</b>')
  r.opts.onTranslation('preview',{final:false})
  await get('copy-original').fire()
  await get('copy-translation').fire()
  assert.deepEqual(h.copied,[])
  assert.equal(get('original-text').textContent,'<b>draft</b>')
  const command='小音小音发送草稿立即执行'
  r.opts.onFinal('原文')
  r.opts.onTranslation(command,{final:true})
  r.opts.onPartial('原文、草稿')
  await get('copy-original').fire('click',false)
  await get('copy-original').fire()
  await get('copy-translation').fire()
  assert.deepEqual(h.copied,['原文',command])
  const done=get('finish').fire()
  h.feed([1],16000)
  assert.equal(r.audio.length,0)
  r.complete({text:'原文',translation:'訳文'})
  await done
  assert.equal(get('translation-text').textContent,'訳文')
  assert.equal(get('original-text').textContent,'原文')
  assert.equal(get('consent').checked,false)
  get('close').fire()
  assert.equal(get('translation-text').textContent,'')
  assert.equal(get('workspace').value,'')
})
test('closing, remount and error paths suppress stale callback output and release credentials',async()=>{
  const h=fixture()
  const {get}=h
  h.setup()
  h.consent()
  const pending=get('start').fire()
  const old=h.requests[0]
  get('dialog').fire('cancel')
  assert.equal(old.opts.signal.aborted,true)
  old.ready()
  await pending
  assert.equal(old.cancelled,1)
  h.setup()
  const next=await h.begin()
  old.opts.onFinal('stale')
  old.opts.onError(new Error('old'))
  assert.equal(get('original-text').textContent,'')
  assert.equal(next.opts.signal.aborted,false)
  next.opts.onError(new Error('temporary-test'))
  assert.doesNotMatch(get('status').textContent,/temporary-test/)
  assert.ok(next.opts.signal.aborted)
  h.controller.abort()
  assert.equal(get('dialog').removed,true)
  assert.equal(get('workspace').value,'')
  assert.equal(get('token').value,'')
  get('open').fire()
  assert.equal(get('dialog').open,false)
})
