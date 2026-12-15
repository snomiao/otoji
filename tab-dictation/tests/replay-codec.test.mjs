import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {crc32} from 'node:zlib'

const window = {}
runInNewContext(readFileSync(new URL('../public/replay-codec.js',import.meta.url),'utf8'),
  {window,Blob,Int16Array,Float32Array,Uint8Array,TextEncoder})
const {encode,decode,zip,archive} = window.OtojiReplayCodec
const tone = count => Int16Array.from({length:count},(_,i)=>Math.round(18000*Math.sin(2*Math.PI*440*i/16000)))
const bytes = async blob => Buffer.from(await blob.arrayBuffer())

test('compressed 16 kHz mono WAV declares exact samples including incomplete final blocks',async()=>{
  for (const count of [0,1,2,3,320,504,505,506,1010,16001]) {
    const pcm = tone(count)
    const wav = encode(pcm)
    assert.equal(wav.type,'audio/wav')
    const b = await bytes(wav)
    assert.equal(b.toString('ascii',0,4),'RIFF')
    assert.equal(b.readUInt32LE(4),b.length-8)
    assert.equal(b.toString('ascii',8,16),'WAVEfmt ')
    assert.equal(b.readUInt16LE(20),17)
    assert.equal(b.readUInt16LE(22),1)
    assert.equal(b.readUInt32LE(24),16000)
    assert.equal(b.readUInt16LE(32),256)
    assert.equal(b.readUInt16LE(34),4)
    assert.equal(b.readUInt16LE(38),505)
    assert.equal(b.toString('ascii',40,44),'fact')
    assert.equal(b.readUInt32LE(48),count)
    assert.equal(b.toString('ascii',52,56),'data')
    assert.equal(b.readUInt32LE(56),256 * Math.ceil(count / 505))
    const decoded = await decode(wav)
    assert.ok(decoded instanceof Float32Array)
    assert.equal(decoded.length,count)
    assert.ok(decoded.every(value=>value >= -1 && value < 1))
    for (let i = 0; i < count; i += 505) assert.equal(decoded[i],pcm[i]/32768)
  }
})

test('30 second clip stays near 4:1 with useful signal fidelity and untouched input',async()=>{
  const pcm = tone(30*16000), before = pcm.slice()
  const wav = encode(pcm)
  assert.ok(wav.size < pcm.byteLength * 0.26)
  assert.deepEqual(pcm,before)
  const samples = await decode(wav)
  let signal = 0, error = 0
  for (let i=0;i<samples.length;i++) {
    signal += pcm[i]**2
    error += (pcm[i] - samples[i]*32768)**2
  }
  assert.ok(10*Math.log10(signal/error) > 32)
})

test('standard low nibble first and rejected invalid persisted audio',async()=>{
  const b = await bytes(encode(new Int16Array(3)))
  b[64] = 0xf7
  assert.deepEqual(Array.from(await decode(new Blob([b])),x=>x*32768),[0,11,-19])
  await assert.rejects(decode(new Blob([b.subarray(1)])),/Invalid replay WAV/)
  b[62] = 89
  await assert.rejects(decode(new Blob([b])),/Invalid replay step/)
  b.writeUInt32LE(0xffffffff,48)
  await assert.rejects(decode(new Blob([b])),/Invalid replay WAV/)
  assert.throws(()=>encode(new Float32Array(3)),/Int16Array/)
})

function unzip(data) {
  const end = data.length - 22
  assert.equal(data.readUInt32LE(end),0x06054b50)
  const count = data.readUInt16LE(end+10)
  let offset = data.readUInt32LE(end+16)
  assert.equal(offset + data.readUInt32LE(end+12),end)
  const result = new Map()
  for (let i=0;i<count;i++) {
    assert.equal(data.readUInt32LE(offset),0x02014b50)
    assert.equal(data.readUInt16LE(offset+10),0)
    const local = data.readUInt32LE(offset+42)
    assert.equal(data.readUInt32LE(local),0x04034b50)
    const size = data.readUInt32LE(offset+24)
    const nameSize = data.readUInt16LE(offset+28)
    const name = data.toString('utf8',offset+46,offset+46+nameSize)
    assert.equal(data.toString('utf8',local+30,local+30+nameSize),name)
    const start = local+30+nameSize
    const payload = data.subarray(start,start+size)
    assert.equal(payload.length,size)
    assert.equal(data.readUInt32LE(local+14),crc32(payload))
    assert.equal(data.readUInt32LE(offset+16),crc32(payload))
    assert.ok(!result.has(name))
    result.set(name,payload)
    offset += 46+nameSize
  }
  assert.equal(offset,end)
  return result
}

test('sparse UTC day download stores actual clips, no inserted silence or arbitrary metadata',async()=>{
  const start = Date.UTC(2026,9,18), end = start + 86400000
  const clips = [
    {start:start+0.0625,blob:encode(tone(320)),title:'private'},
    {start:end-1000,blob:encode(tone(501))},
    {start:end-1000,blob:encode(tone(123))}
  ]
  const download = await archive(clips,{start,end})
  assert.equal(download.type,'application/zip')
  assert.ok(download.size < 4096)
  const entries = unzip(await bytes(download))
  assert.equal(entries.size,4)
  const manifest = JSON.parse(entries.get('manifest.json'))
  assert.equal(manifest.start,start)
  assert.equal(manifest.end,end)
  assert.equal(manifest.sampleRate,16000)
  assert.equal(manifest.files.length,3)
  assert.deepEqual(manifest.files.map(f=>f.samples),[320,501,123])
  assert.deepEqual(manifest.files.map(f=>f.offsetSamples),[1,1382384000,1382384000])
  assert.ok(!JSON.stringify(manifest).includes('private'))
  for (const [i,file] of manifest.files.entries()) {
    assert.match(file.name,/^clips\/2026-10-18T[\d-]+\.\d{3}Z-\d+\.wav$/)
    assert.equal(file.start,clips[i].start)
    assert.deepEqual(entries.get(file.name),await bytes(clips[i].blob))
  }
})

test('streaming export is pull-driven and closes the producer on cancellation',async()=>{
  let pulled = 0, closed = false
  async function* clips() {
    try {
      for (let start=0;start<1000;start+=20) {
        pulled++
        yield {start,blob:encode(tone(320))}
      }
    } finally { closed = true }
  }
  const stream = zip(clips(),{start:0,end:3600000})
  const first = await stream.next()
  assert.ok(first.value instanceof Uint8Array)
  assert.equal(pulled,1)
  await stream.return()
  assert.ok(closed)
  assert.equal(pulled,1)
  assert.equal(unzip(await bytes(await archive([],{start:0,end:1}))).size,1)
  await assert.rejects(archive([],{start:100,end:10}),/Invalid replay interval/)
})
