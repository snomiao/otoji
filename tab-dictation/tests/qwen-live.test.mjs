import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {webcrypto} from 'node:crypto'

const source=readFileSync(new URL('../browser/qwen-live.js',import.meta.url),'utf8')
const stream='qwen-audio-3.1-asr-flash-streaming'
const message='qwen-audio-3.1-asr-flash-message'
const live35='qwen3.5-livetranslate-flash-realtime'
const live38='qwen3.8-livetranslate-flash-realtime'
const token='mock-bearer'
const defaults={model:stream,region:'cn-beijing',workspace:'ws-mock',consent:true,token}
function fixture(){
  const window={},sockets=[],timeouts=new Map(),events=[]
  class FakeSocket{
    bufferedAmount=0
    sent=[]
    constructor(url){this.url=url;sockets.push(this)}
    send(msg){this.sent.push(typeof msg==='string'?JSON.parse(msg):msg)}
    close(){this.closed=true}
    receive(data){this.onmessage?.({data:JSON.stringify(data)})}
  }
  runInNewContext(source,{window,WebSocket:FakeSocket,crypto:webcrypto,
    setTimeout(fn,ms){timeouts.set(fn,ms);return fn},clearTimeout(fn){timeouts.delete(fn)},
    Int16Array,ArrayBuffer,DataView,DOMException,btoa})
  const open=opts=>window.OtojiQwenLive.open({...defaults,
    onPartial:text=>events.push(['preview',text]),
    onFinal:text=>events.push(['final',text]),
    onTranslation:(text,{final})=>events.push([final?'translated':'translating',text]),
    onError:error=>events.push(['error',error.message]),
    ...opts})
  function connect(opts){
    const promise=open(opts)
    const socket=sockets.at(-1)
    assert.equal(socket.url,'ws://127.0.0.1:17873/stream')
    socket.onopen()
    assert.equal(socket.sent.length,1)
    const {workspace,region,model}={...defaults,...opts}
    assert.deepEqual(socket.sent[0],{type:'connect',model,region,workspace,token})
    socket.receive({type:'connected'})
    return {promise,socket}
  }
  async function recognition(model=stream,opts={}){
    const {promise,socket}=connect({model,...opts})
    const {header,payload}=socket.sent[1]
    assert.match(header.task_id,/^[a-f0-9-]{36}$/)
    assert.equal(header.action,'run-task')
    assert.equal(header.streaming,'duplex')
    assert.equal(payload.model,model)
    assert.deepEqual(payload.parameters,{format:'pcm',sample_rate:16000,...(model===message?{intermediate_result_enabled:true}:{})})
    const emit=(event,sentence)=>socket.receive({header:{task_id:header.task_id,event},payload:{output:{sentence}}})
    emit('task-started')
    return {session:await promise,socket,emit}
  }
  async function translate(model){
    const {socket,promise}=connect({model,source:model===live35?'zh':'auto',target:'ja',region:'ap-southeast-1'})
    assert.equal(socket.sent.length,1)
    socket.receive({type:'session.created'})
    const config=socket.sent[1].session
    assert.equal(socket.sent[1].type,'session.update')
    assert.deepEqual(config.translation,{language:'ja'})
    if(model===live35){
      assert.deepEqual(config.modalities,['text'])
      assert.equal(config.input_audio_transcription.language,'zh')
      assert.equal(config.sample_rate,16000)
    }else{
      assert.deepEqual(config.output_modalities,['text'])
      assert.equal(config.input_audio_transcription,undefined)
      assert.deepEqual(config.audio.input.format,{type:'pcm',sample_rate:16000})
    }
    socket.receive({type:'session.updated'})
    return {session:await promise,socket}
  }
  return {events,sockets,open,connect,recognition,translate,timeouts}
}

test('opt-in and origin-safe routing are validated before creating a socket',async()=>{
  const h=fixture()
  for(const options of [{consent:false},{consent:1},{region:'example.net'},{token:''},{token:'bad\r\nheader'},
    {workspace:'bad.example'},{workspace:'bad/'},{workspace:'-bad'},{model:'unknown'},{model:live35,source:'zh'},
    {model:live35,target:'en'},{model:live38,source:'zh',target:'en'},{model:live38,source:'auto',target:'bad'}])
    await assert.rejects(h.open(options))
  await assert.rejects(h.open({signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(h.sockets.length,0)
})

for(const model of [stream,message])test(model+' uses PCM16 binary slices and replaces drafts until the final task event',async()=>{
  const h=fixture()
  const {session,socket,emit}=await h.recognition(model)
  const a=new Int16Array(1601)
  a[0]=0x1234
  a[1600]=-1
  assert.equal(session.push(a),true)
  a.fill(0)
  assert.equal(socket.sent[2].byteLength,3200)
  assert.deepEqual([...new Uint8Array(socket.sent[2],0,2)],[0x34,0x12])
  emit('result-generated',{heartbeat:true,sentence_id:0,text:'irrelevant'})
  emit('result-generated',{sentence_id:1,text:'hello'})
  emit('result-generated',{sentence_id:1,text:'hi'})
  emit('result-generated',{sentence_id:1,text:'Hi. ',sentence_end:true})
  emit('result-generated',{sentence_id:1,text:'late'})
  const done=session.finish()
  assert.strictEqual(session.finish(),done)
  assert.equal(session.push(a),false)
  assert.deepEqual([...new Uint8Array(socket.sent[3])],[255,255])
  assert.equal(socket.sent[4].header.action,'finish-task')
  assert.equal(socket.sent[4].header.task_id,socket.sent[1].header.task_id)
  assert.equal(socket.closed,undefined)
  emit('result-generated',{sentence_id:2,text:'Goodbye.',sentence_end:true})
  emit('task-finished')
  assert.equal((await done).text,'Hi. Goodbye.')
  assert.deepEqual(h.events,[['preview','hello'],['preview','hi'],['final','Hi. '],['final','Hi. Goodbye.']])
  assert.equal(socket.closed,true)
  assert.equal(h.timeouts.size,0)
  assert.equal(JSON.stringify(socket.sent.slice(1)).includes(token),false)
})

test('3.5 updates stash previews without appending old drafts; translations never become source finals',async()=>{
  const h=fixture()
  const {socket,session}=await h.translate(live35)
  session.push(new Int16Array([-1,0]))
  const emit=(type,payload)=>socket.receive({type,item_id:'item',...payload})
  const asr='conversation.item.input_audio_transcription.'
  emit(asr+'text',{text:'我',stash:'得'})
  emit(asr+'text',{text:'我',stash:'的'})
  emit(asr+'completed',{transcript:'我的。'})
  emit('response.text.text',{text:'私',stash:'が'})
  emit('response.text.text',{text:'私',stash:'の'})
  const done=session.finish()
  assert.deepEqual(socket.sent.at(-2),{type:'input_audio_buffer.append',audio:'//8AAA=='})
  assert.equal(socket.sent.at(-1).type,'session.finish')
  emit('response.text.done',{text:'私の。'})
  emit('session.finished')
  const result=await done
  assert.equal(result.text,'我的。')
  assert.equal(result.translation,'私の。')
  assert.deepEqual(h.events,[['preview','我得'],['preview','我的'],['final','我的。'],
    ['translating','私が'],['translating','私の'],['translated','私の。']])
})

test('3.8 appends deltas once, applies final replacement and accepts translation-only results',async()=>{
  for(const source of [true,false]){
    const h=fixture()
    const {socket,session}=await h.translate(live38)
    session.push(new Int16Array(1600))
    const done=session.finish()
    const emit=(type,fields)=>socket.receive({type,item_id:'item',...fields})
    if(source){
      emit('conversation.item.input_audio_transcription.delta',{delta:'one'})
      emit('conversation.item.input_audio_transcription.completed',{transcript:'One!'})
    }
    emit('response.text.delta',{event_id:'a',delta:'一'})
    emit('response.text.delta',{event_id:'a',delta:'一'})
    emit('response.text.delta',{event_id:'b',delta:'二'})
    emit('response.text.done',{text:'一つ。'})
    emit('session.finished')
    const final=await done
    assert.equal(final.text,source?'One!':'')
    assert.equal(final.translation,'一つ。')
    assert.deepEqual(h.events.slice(-3),[['translating','一'],['translating','一二'],['translated','一つ。']])
    assert.equal(h.events.filter(([kind])=>kind==='final').length,source?1:0)
  }
})

test('abort, timeout and malformed provider events release the socket and do not expose payloads',async()=>{
  const h=fixture()
  const opening=h.open()
  const socket=h.sockets[0]
  ;[...h.timeouts.keys()][0]()
  await assert.rejects(opening,/超时/)
  assert.equal(socket.closed,true)
  const abort=new AbortController()
  const {session,emit,socket:active}=await h.recognition(stream,{signal:abort.signal})
  const done=session.finish()
  abort.abort()
  emit('result-generated',{sentence_id:1,text:'late',sentence_end:true})
  await assert.rejects(done,{name:'AbortError'})
  assert.deepEqual(h.events,[])
  assert.equal(active.closed,true)
  const test=await h.recognition()
  test.socket.receive({type:'error',message:token})
  await assert.rejects(test.session.finish(),/连接失败/)
  assert.equal(JSON.stringify(h.events).includes(token),false)
  const bad=await h.recognition()
  bad.socket.receive({header:{task_id:'wrong',event:'task-finished'}})
  assert.equal(bad.socket.closed,true)
  const overflow=await h.recognition()
  overflow.socket.bufferedAmount=2**21
  assert.equal(overflow.session.push(new Int16Array(1600)),false)
  assert.equal(overflow.socket.closed,true)
  assert.equal(h.timeouts.size,0)
})
