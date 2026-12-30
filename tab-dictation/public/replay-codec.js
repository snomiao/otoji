// Local 16 kHz mono replay. Microsoft WAV IMA ADPCM, little-endian, one
// independent predictor per block. The fact chunk excludes the final padding.
(() => {
  'use strict'
  const RATE = 16000, BLOCK = 256, PER_BLOCK = 1 + (BLOCK - 4) * 2
  const steps = [
    7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,50,55,60,66,73,80,
    88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,371,408,449,494,
    544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,1878,2066,2272,
    2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,7845,8630,
    9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,27086,
    29794,32767
  ]
  const adjust = [-1,-1,-1,-1,2,4,6,8]
  const nextIndex = (index,code) => Math.max(0,Math.min(88,index + adjust[code & 7]))
  function predict(sample,step,code) {
    const delta = (step >> 3) + (code & 1 ? step >> 2 : 0) +
      (code & 2 ? step >> 1 : 0) + (code & 4 ? step : 0)
    return Math.max(-32768,Math.min(32767,sample + (code & 8 ? -delta : delta)))
  }

  function encode(pcm) {
    if (!(pcm instanceof Int16Array)) throw new TypeError('Expected mono Int16Array')
    const size = Math.ceil(pcm.length / PER_BLOCK) * BLOCK
    const bytes = new Uint8Array(60 + size), view = new DataView(bytes.buffer)
    const u16 = (offset,n) => view.setUint16(offset,n,true)
    const u32 = (offset,n) => view.setUint32(offset,n,true)
    const tag = (offset,text) => bytes.set(new TextEncoder().encode(text),offset)
    tag(0,'RIFF')
    u32(4,bytes.length - 8)
    tag(8,'WAVEfmt ')
    u32(16,20)
    u16(20,0x11)
    u16(22,1)
    u32(24,RATE)
    u32(28,Math.round(RATE * BLOCK / PER_BLOCK))
    u16(32,BLOCK)
    u16(34,4)
    u16(36,2)
    u16(38,PER_BLOCK)
    tag(40,'fact')
    u32(44,4)
    u32(48,pcm.length)
    tag(52,'data')
    u32(56,size)
    let index = 0
    if (pcm.length > 1) while (index < 88 && steps[index] < Math.abs(pcm[1] - pcm[0])) index++
    for (let start = 0, pos = 60; start < pcm.length; start += PER_BLOCK, pos += BLOCK) {
      let sample = pcm[start]
      view.setInt16(pos,sample,true)
      bytes[pos + 2] = index
      // Some external players decode the entire last block despite fact.
      // Encode silence in that tail instead of repeating the last predictor.
      const end = start + PER_BLOCK
      for (let i = start + 1; i < end; i++) {
        const step = steps[index]
        let error = (i < pcm.length ? pcm[i] : 0) - sample
        let code = error < 0 ? 8 : 0
        error = Math.abs(error)
        if (error >= step) { code |= 4; error -= step }
        if (error >= step >> 1) { code |= 2; error -= step >> 1 }
        if (error >= step >> 2) code |= 1
        sample = predict(sample,step,code)
        index = nextIndex(index,code)
        const n = i - start - 1
        bytes[pos + 4 + (n >> 1)] |= code << (4 * (n & 1))
      }
    }
    return new Blob([bytes],{type:'audio/wav'})
  }

  // Validate our own format before using any count from persisted data.
  function inspect(bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    const u16 = offset => view.getUint16(offset,true)
    const u32 = offset => view.getUint32(offset,true)
    const is = (offset,tag) => [...tag].every((c,i)=>bytes[offset+i] === c.charCodeAt(0))
    if (bytes.length < 60 || !is(0,'RIFF') || u32(4) !== bytes.length - 8 || !is(8,'WAVEfmt ') ||
        u32(16) !== 20 || u16(20) !== 0x11 || u16(22) !== 1 || u32(24) !== RATE ||
        u16(32) !== BLOCK || u16(34) !== 4 || u16(36) !== 2 || u16(38) !== PER_BLOCK ||
        !is(40,'fact') || u32(44) !== 4 || !is(52,'data') || u32(56) !== bytes.length - 60 ||
        Math.ceil(u32(48)/PER_BLOCK) * BLOCK !== u32(56)) throw new Error('Invalid replay WAV')
    for (let pos = 60; pos < bytes.length; pos += BLOCK)
      if (bytes[pos + 2] > 88) throw new Error('Invalid replay step')
    return {view,count:u32(48)}
  }

  async function decode(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const {view,count} = inspect(bytes)
    const pcm = new Float32Array(count)
    for (let pos = 60, out = 0; pos < bytes.length; pos += BLOCK) {
      let sample = view.getInt16(pos,true), index = bytes[pos + 2]
      pcm[out++] = sample / 32768
      for (let n = 0; n < PER_BLOCK - 1 && out < count; n++) {
        const code = bytes[pos + 4 + (n >> 1)] >> (4 * (n & 1)) & 15
        sample = predict(sample,steps[index],code)
        index = nextIndex(index,code)
        pcm[out++] = sample / 32768
      }
    }
    return pcm
  }

  // ZIP method 0 (store) keeps each precompressed WAV intact. Only the current
  // clip, its small directory record and timeline metadata need to be read.
  const crcTable = Uint32Array.from({length:256},(_,i)=>{
    for (let n = 0; n < 8; n++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1
    return i
  })
  function crc32(bytes) {
    let crc = -1
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
    return ~crc >>> 0
  }

  // Even a full 24 hours of IMA audio fits below 4 GiB. For many short
  // recordings the entry count can exceed the classic ZIP 16-bit limit.
  async function* zip(clips,{start,end}) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      throw new RangeError('Invalid replay interval')
    const utf8 = new TextEncoder()
    const directory = [], files = []
    let offset = 0
    function* store(name,bytes,time) {
      const path = utf8.encode(name)
      const date = new Date(time)
      const day = (Math.max(1980,Math.min(2107,date.getUTCFullYear())) - 1980) << 9 |
        (date.getUTCMonth()+1) << 5 | date.getUTCDate()
      const clock = date.getUTCHours() << 11 | date.getUTCMinutes() << 5 | date.getUTCSeconds() >> 1
      const header = new Uint8Array(30 + path.length)
      const local = new DataView(header.buffer)
      local.setUint32(0,0x04034b50,true)
      local.setUint16(4,20,true)
      local.setUint16(10,clock,true)
      local.setUint16(12,day,true)
      local.setUint32(14,crc32(bytes),true)
      local.setUint32(18,bytes.length,true)
      local.setUint32(22,bytes.length,true)
      local.setUint16(26,path.length,true)
      header.set(path,30)
      const record = new Uint8Array(46 + path.length)
      const central = new DataView(record.buffer)
      central.setUint32(0,0x02014b50,true)
      central.setUint16(4,20,true)
      record.set(header.subarray(4,30),6)
      central.setUint32(42,offset,true)
      record.set(path,46)
      directory.push(record)
      offset += header.length + bytes.length
      if (offset >= 0xffffffff) throw new RangeError('Replay archive exceeds 4 GiB')
      yield header
      yield bytes
    }
    for await (const clip of clips) {
      if (!Number.isFinite(clip.start)) throw new RangeError('Invalid clip timestamp')
      const bytes = new Uint8Array(await clip.blob.arrayBuffer())
      const {count} = inspect(bytes)
      const stamp = new Date(clip.start).toISOString().replaceAll(':','-')
      const name = 'clips/' + stamp + '-' + String(files.length + 1).padStart(5,'0') + '.wav'
      files.push({name,start:clip.start,offsetSamples:Math.round((clip.start - start) * RATE / 1000),samples:count})
      yield* store(name,bytes,clip.start)
    }
    const manifest = {version:1,start,end,timeUnit:'epoch-ms',sampleRate:RATE,channels:1,codec:'ima-adpcm',files}
    yield* store('manifest.json',utf8.encode(JSON.stringify(manifest)),start)
    const base = offset
    for (const record of directory) {
      offset += record.length
      yield record
    }
    const size = offset - base, count = directory.length
    if (size >= 0xffffffff) throw new RangeError('Replay directory too large')
    if (count >= 65535) {
      const large = new DataView(new ArrayBuffer(76))
      large.setUint32(0,0x06064b50,true)
      large.setBigUint64(4,44n,true)
      large.setUint16(12,45,true)
      large.setUint16(14,45,true)
      large.setBigUint64(24,BigInt(count),true)
      large.setBigUint64(32,BigInt(count),true)
      large.setBigUint64(40,BigInt(size),true)
      large.setBigUint64(48,BigInt(base),true)
      large.setUint32(56,0x07064b50,true)
      large.setBigUint64(64,BigInt(offset),true)
      large.setUint32(72,1,true)
      yield new Uint8Array(large.buffer)
    }
    const finish = new DataView(new ArrayBuffer(22))
    finish.setUint32(0,0x06054b50,true)
    finish.setUint16(8,Math.min(65535,count),true)
    finish.setUint16(10,Math.min(65535,count),true)
    finish.setUint32(12,size,true)
    finish.setUint32(16,base,true)
    yield new Uint8Array(finish.buffer)
  }

  async function archive(clips,interval) {
    // Bound transient JS buffers for the Blob download fallback. Streaming
    // callers can write each zip() chunk directly to a file instead.
    const parts = []
    let pending = [], length = 0
    for await (const bytes of zip(clips,interval)) {
      pending.push(bytes)
      length += bytes.length
      if (length >= 4194304) {
        parts.push(new Blob(pending))
        pending = []
        length = 0
      }
    }
    if (pending.length) parts.push(new Blob(pending))
    return new Blob(parts,{type:'application/zip'})
  }

  window.OtojiReplayCodec = Object.freeze({encode,decode,zip,archive})
})()
