import test from 'node:test'
import assert from 'node:assert/strict'
import {openLocalDuplex} from '../public/duplex.mjs'

// Synthetic samples only. No microphone, real AudioContext, or network.
const audio = Buffer.from(new Float32Array([0.25,-0.5]).buffer).toString('base64')
const delta = (id, extra = {}) => ({type:'response.output.delta',kind:'audio',response_id:id,audio,...extra})
function harness(t, playback) {
  const sent = [], sources = [], states = [], captions = [], locks = []
  const controller = new AbortController()
  let clock = 0, socket
  class FakeSocket {
    constructor(url) {
      assert.equal(url, 'wss://127.0.0.1:17872/v1/realtime?mode=audio')
      this.readyState = 1
      this.bufferedAmount = 0
      socket = this
    }
    send(message) { sent.push(JSON.parse(message)) }
    close() { this.readyState = 3 }
  }
  const context = {
    state:'running',destination:{},
    createBuffer(channels,length,rate) {
      assert.equal(channels,1)
      assert.equal(rate,24000)
      return {copyToChannel(data,channel) {
        assert.equal(data.length,length)
        assert.equal(channel,0)
        this.pcm = [...data]
      }}
    },
    createBufferSource() {
      const source = {
        connect(target) { assert.equal(target,context.destination) },
        disconnect() { this.disconnected = true },
        start() { sources.push(this) },
        stop() { this.stopped = true }
      }
      return source
    }
  }
  const api = openLocalDuplex({
    enabled:true,signal:controller.signal,context,WebSocketImpl:FakeSocket,
    onState:(...args)=>states.push(args),onPlayback:playing=>{ locks.push(playing); playback?.(playing) },
    onCaption:text=>captions.push(text),now:()=>clock
  })
  t.after(()=>api.stop())
  const receive = msg => socket.onmessage?.({data:JSON.stringify(msg)})
  function ready() {
    receive({type:'session.queue_done',session_id:'abc'})
    receive({type:'session.created',mode:'full_duplex',session_id:'abc'})
    assert.equal(api.ready,true)
  }
  const capture = (extra = {}) => api.capture({source:'mic',pcm:new Int16Array(16000).fill(4096),...extra})
  const samples = () => Buffer.from(sent.at(-1).input.audio,'base64').length / 4
  const sample = index => Buffer.from(sent.at(-1).input.audio,'base64').readFloatLE(index * 4)
  return {api,socket,sent,sources,states,captions,locks,receive,ready,capture,context,controller,
    samples,sample,advance:ms=>{clock += ms}}
}

test('default off and aborted sessions never access a socket',()=>{
  let opened = 0
  class FakeSocket { constructor() { opened++ } }
  assert.equal(openLocalDuplex({WebSocketImpl:FakeSocket}),null)
  assert.equal(openLocalDuplex({enabled:'true',WebSocketImpl:FakeSocket}),null)
  assert.equal(openLocalDuplex({enabled:true,signal:AbortSignal.abort(),WebSocketImpl:FakeSocket}),null)
  assert.throws(()=>openLocalDuplex({enabled:true,context:{state:'suspended'},WebSocketImpl:FakeSocket}))
  assert.equal(opened,0)
})

test('handshake gates transmission and packs only new mic samples at 16 kHz',t=>{
  const h = harness(t)
  h.receive({type:'session.queued'})
  h.receive({type:'session.created'})
  assert.equal(h.capture(),true)
  assert.deepEqual(h.sent,[])
  h.ready()
  assert.deepEqual(h.sent,[{type:'session.init',payload:{}}])
  const a = new Int16Array(15360).fill(-32768)
  h.capture({pcm:a})
  assert.equal(h.sent.length,1)
  h.capture({pcm:new Int16Array(960).fill(16384)})
  assert.equal(h.sent[1].type,'input.append')
  assert.equal(h.sent[1].input.force_listen,false)
  assert.equal(h.samples(),16000)
  assert.equal(h.sample(0),-1)
  assert.equal(h.sample(15359),-1)
  assert.equal(h.sample(15360),0.5)
  h.capture({pcm:new Int16Array(15680)})
  assert.equal(h.sample(319),0.5)
  assert.equal(h.sample(320),0)
  assert.equal(a[0],-32768)
})

test('ordered playback holds reading until drain, rejects foreign output and suppresses feedback',t=>{
  const h = harness(t)
  h.ready()
  h.receive(delta('wrong',{session_id:'another'}))
  assert.equal(h.sources.length,0)
  h.receive(delta('one',{kind:'text',text:'caption only'}))
  assert.deepEqual(h.captions,['caption only'])
  assert.equal(h.sent.length,1)
  h.receive(delta('one'))
  h.receive(delta('two'))
  assert.deepEqual(h.sources[0].buffer.pcm,[0.25,-0.5])
  assert.equal(h.sources.length,1)
  assert.equal(h.capture({source:'assistant'}),false)
  assert.equal(h.sent.length,1)
  assert.equal(h.capture(),false)
  assert.equal(h.sample(0),0)
  h.sources[0].onended()
  assert.equal(h.sources.length,2)
  assert.deepEqual(h.locks,[true])
  h.sources[1].onended()
  assert.deepEqual(h.locks,[true,false])
  assert.equal(h.capture(),false)
  h.advance(251)
  assert.equal(h.capture({reading:true}),false)
  assert.equal(h.sample(0),0)
  h.advance(251)
  assert.equal(h.capture(),true)
  assert.equal(h.sample(0),0.125)
})

test('barge-in stops audio, drops the interrupted answer and resumes only fresh playback',t=>{
  const h = harness(t)
  h.ready()
  h.receive(delta('a'))
  h.receive(delta('b'))
  const lateEnd = h.sources[0].onended
  h.api.activity(true)
  assert.ok(h.sources[0].stopped && h.sources[0].disconnected)
  assert.equal(h.api.playing,false)
  assert.equal(h.capture({nearEnd:true}),true)
  assert.equal(h.sample(0),0.125)
  assert.equal(h.sent.at(-1).input.force_listen,true)
  h.receive(delta('c'))
  h.api.activity(false)
  h.receive(delta('late'))
  assert.equal(h.sources.length,1)
  h.receive({type:'response.output.delta',kind:'listen'})
  for (const id of ['a','b','c','late']) h.receive(delta(id))
  assert.equal(h.sources.length,1)
  h.receive(delta('next'))
  lateEnd()
  assert.equal(h.api.playing,true)
  assert.deepEqual(h.locks,[true,false,true])
  h.sources[1].onended()
  assert.deepEqual(h.locks,[true,false,true,false])
})

test('abort and repeated close reject retained socket and audio callbacks',t=>{
  const h = harness(t)
  h.ready()
  h.receive(delta('one'))
  h.receive(delta('waiting'))
  const late = h.socket.onmessage, end = h.sources[0].onended
  h.controller.abort()
  h.api.stop()
  end()
  late({data:JSON.stringify(delta('stale'))})
  h.capture()
  assert.deepEqual(h.sent.slice(1),[{type:'session.close',reason:'user_stop'}])
  assert.equal(h.sources.length,1)
  assert.equal(h.api.ready,false)
  assert.deepEqual(h.locks,[true,false])
  assert.equal(h.socket.readyState,3)
})

test('activity and playback holds resume an existing reader once, without requeuing its prefix',t=>{
  const reader = {position:17,paused:false,pauseCount:0,resumeCount:0}
  let speaking = false,playing = false
  const update = () => {
    const hold = speaking || playing
    if (hold !== reader.paused) {
      reader.paused = hold
      reader[hold?'pauseCount':'resumeCount']++
    }
  }
  const h = harness(t, value=>{ playing=value; update() })
  h.ready()
  h.receive(delta('first'))
  assert.ok(reader.paused)
  speaking = true
  h.api.activity(speaking)
  update()
  assert.ok(reader.paused)
  h.capture()
  h.receive({type:'response.output.delta',kind:'listen'})
  speaking = false
  h.api.activity(speaking)
  update()
  assert.deepEqual(reader,{position:17,paused:false,pauseCount:1,resumeCount:1})
})

test('queue overflow, malformed output, gateway timeout and a stalled transport release reading',t=>{
  for (const trigger of [
    h=>{for(let i=0;i<11;i++)h.receive(delta('queued'))},
    h=>h.receive(delta('bad',{audio:'AAAA'})),
    h=>h.receive({type:'session.closed',reason:'timeout'}),
    h=>{h.socket.bufferedAmount=300000;h.capture()},
    h=>h.socket.onerror()
  ]) {
    const h = harness(t)
    h.ready()
    h.receive(delta('playing'))
    trigger(h)
    assert.equal(h.api.ready,false)
    assert.equal(h.socket.readyState,3)
    assert.deepEqual(h.locks,[true,false])
    assert.equal(h.states.at(-1)[0],'closed')
  }
})
