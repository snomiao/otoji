import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const code = readFileSync(new URL('../public/speaker-api.js',import.meta.url),'utf8')
const options = {type:'warm',endpoint:'https://api.example.com/v1/embed',
  token:'mock-token',model:'vendor/model-v2'}
const vector = (a,b=0) => [a,b,...Array(30).fill(0)]
const samples = seconds => Float32Array.from({length:seconds*16000},
  (_,i)=>Math.sin(i*.07)*(.12+.08*Math.sin(i*.001)))
const enroll = () => ({type:'enroll',samples:samples(6)})
const verify = (id=1) => ({type:'verify',id,samples:samples(1)})

function worker(...replies) {
  const messages = [], calls = []
  const self = {postMessage:msg=>messages.push(JSON.parse(JSON.stringify(msg)))}
  runInNewContext(code,{self,URL,Float32Array,TextDecoder,AbortController,setTimeout,clearTimeout,
    async fetch(url,init) {
      calls.push({url,...init,body:Buffer.from(init.body)})
      const reply = replies.shift()
      if (reply instanceof Error) throw reply
      if (reply instanceof Response) return reply
      return Response.json({embedding:reply})
    }})
  const send = async data => {
    self.onmessage({data})
    const limit = Date.now()+1000
    while (!messages.length && Date.now()<limit) await new Promise(resolve=>setImmediate(resolve))
    assert.ok(messages.length,'worker response')
    return messages.shift()
  }
  return {send,calls,self,messages}
}

test('warm validates locally, verification requires explicit enrollment and resets on reconfiguration',async()=>{
  const {send,calls} = worker(vector(1))
  assert.deepEqual(await send(options),{type:'ready'})
  assert.deepEqual(await send(verify()),{type:'verified',id:1,ok:false})
  assert.equal(calls.length,0)
  assert.deepEqual(await send(enroll()),{type:'enrolled'})
  await send({...options,token:'new-key'})
  assert.deepEqual(await send(verify()),{type:'verified',id:1,ok:false})
  assert.equal(calls.length,1)
})

test('rejects unsafe destinations, blank credentials and invalid header values without a request',async()=>{
  const invalid = ['http://api.example.com','https://user:pw@api.example.com','https://@api.example.com',
    'https://api.example.com/?secret','https://api.example.com/#','https://api.example.com?',
    'https://localhost','https://office.local','https://app.internal','https://server',
    'https://10.0.0.1','https://192.168.1.1','https://172.16.1.4','https://169.254.169.254',
    'https://[::1]','https://[::ffff:127.0.0.1]','https://0x7f000001','https://127.1',
    'https://localhost.','https://127.0.0.1.nip.io'].map(endpoint=>({endpoint}))
  for (const extra of [...invalid,{token:''},{token:'x\nInjected: yes'},{model:'\r'},{model:''}]) {
    const {send,calls} = worker()
    assert.deepEqual(await send({...options,...extra}),{type:'error'})
    assert.equal(calls.length,0)
  }
})

test('sends only WAV to chosen endpoint and compares unit vectors locally',async()=>{
  const {send,calls} = worker(vector(5),vector(3,4),vector(2,4))
  await send(options)
  const data = enroll(), sample = Math.round(data.samples[4]*32768)
  assert.deepEqual(await send(data),{type:'enrolled'})
  assert.ok(data.samples.every(x=>x===0))
  assert.deepEqual(await send(verify(77)),{type:'verified',id:77,ok:true})
  assert.deepEqual(await send(verify(78)),{type:'verified',id:78,ok:false})
  assert.equal(calls.length,3)
  for (const call of calls) {
    assert.equal(call.url,options.endpoint)
    assert.equal(call.method,'POST')
    assert.equal(call.credentials,'omit')
    assert.equal(call.redirect,'error')
    assert.equal(call.cache,'no-store')
    assert.equal(call.referrerPolicy,'no-referrer')
    assert.equal(call.headers.Authorization,'Bearer mock-token')
    assert.equal(call.headers['X-Otoji-Model'],options.model)
    assert.equal(call.headers['Content-Type'],'audio/wav')
    const b = call.body
    assert.equal(b.toString('ascii',0,4),'RIFF')
    assert.equal(b.readUInt32LE(4),b.length-8)
    assert.equal(b.toString('ascii',8,16),'WAVEfmt ')
    assert.equal(b.readUInt16LE(20),1)
    assert.equal(b.readUInt16LE(22),1)
    assert.equal(b.readUInt32LE(24),16000)
    assert.equal(b.readUInt16LE(34),16)
    assert.equal(b.toString('ascii',36,40),'data')
    assert.equal(b.readUInt32LE(40),b.length-44)
    assert.equal(b.readInt16LE(52),sample)
  }
})

test('discard invalid, short, clipped or quiet PCM before upload',async()=>{
  const {send,calls}=worker(vector(1))
  await send(options)
  await send(enroll())
  for (const pcm of [samples(.5),samples(31),samples(1).fill(NaN,0,1),
    samples(1).fill(1),new Float32Array(16000),samples(1).map(x=>x*.001)]) {
    assert.deepEqual(await send({type:'verify',id:8,samples:pcm}),{type:'verified',id:8,ok:false})
  }
  assert.deepEqual(await send({type:'enroll',samples:samples(5)}),{type:'error'})
  assert.equal(calls.length,1)
})

test('malformed embeddings, mismatched dimensions and provider errors fail closed',async()=>{
  for (const reply of [[],Array(31).fill(1),Array(2049).fill(1),vector(0),vector('1'),
    vector(null),new Response(' '.repeat(131072)+JSON.stringify({embedding:vector(1)})),
    new Response('error',{status:503}),new Error('never expose credentials')]) {
    const {send,calls}=worker(reply)
    await send(options)
    assert.deepEqual(await send(enroll()),{type:'error'})
    assert.equal(calls.length,1)
  }
  const {send}=worker(vector(1),[...vector(1),0])
  await send(options)
  await send(enroll())
  assert.deepEqual(await send(verify()),{type:'error'})
})
