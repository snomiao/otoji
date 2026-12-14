// Dedicated classic Worker. Only use with an explicitly trusted provider.
// Audio goes to that provider. The similarity check and reference stay here.
// This is an advisory filter, not authentication. No retries or redirects.
'use strict'

const RATE = 16000
const MAX_RESPONSE = 128 * 1024
let config, reference, failed = false, pending = Promise.resolve()

function settings({endpoint, token, model}) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048 ||
      !/^https:\/\/[^/@\\]+(?:\/|$)/i.test(endpoint) || /[\\?#\s\u0000-\u001f\u007f]/.test(endpoint) ||
      typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) ||
      typeof model !== 'string' || !/^[!-~]{1,128}$/.test(model)) throw new Error()
  const url = new URL(endpoint)
  // The browser cannot check a host's resolved IP. Require a public-style
  // DNS name, rejecting all address literals (including normalized IPv4).
  const host = url.hostname
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      host.length > 253 || !/\.[a-z][a-z0-9-]+$/.test(host) ||
      host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|local|localdomain|lan|corp|home|internal|intranet|private|onion|arpa|invalid|test|example|ts\.net|nip\.io|sslip\.io|localtest\.me)$/.test(host))
    throw new Error()
  return {endpoint:url.href, token, model}
}

function audible(pcm, enroll) {
  // Never authorize the tail of a long utterance using only its prefix.
  if (pcm.length < RATE * (enroll ? 6 : 1) || pcm.length > RATE * 30) return false;
  // Match the private service's coarse quality checks on 20 ms frames.
  // Reject clipping, stationary noise and high zero-crossing rates before DSP.
  let clipped = 0;
  for (const x of pcm) {
    if (!Number.isFinite(x) || Math.abs(x) > 1) return false;
    if (Math.abs(x) >= 0.999) clipped++;
  }
  if (clipped > pcm.length * 0.01) return false;
  const rms = [], lowCrossings = [];
  for (let i = 0; i + 320 <= pcm.length; i += 320) {
    let sum = 0, power = 0, crossings = 0;
    for (let j = i; j < i + 320; j++) {
      const x = pcm[j];
      sum += x;
      power += x * x;
      if (j > i && (x < 0) !== (pcm[j-1] < 0)) crossings++;
    }
    const level = Math.sqrt(Math.max(0, power / 320 - (sum / 320) ** 2));
    rms.push(level);
    if (crossings / 319 < 0.32) lowCrossings.push(level);
  }
  rms.sort((a, b) => a - b);
  const lo = rms[Math.floor(rms.length * 0.1)], hi = rms[Math.floor(rms.length * 0.9)];
  if (hi <= 2 * lo) return false;
  const threshold = Math.max(0.004, hi * 0.1);
  return lowCrossings.filter(r => r >= threshold).length >= (enroll ? 150 : 25);
}

function wav(samples) {
  const bytes = samples.length * 2
  const data = new DataView(new ArrayBuffer(44 + bytes))
  function ascii(offset, text) {
    for (let i=0; i<text.length; i++) data.setUint8(offset+i, text.charCodeAt(i))
  }
  ascii(0,'RIFF')
  data.setUint32(4,36+bytes,true)
  ascii(8,'WAVEfmt ')
  data.setUint32(16,16,true)
  data.setUint16(20,1,true)
  data.setUint16(22,1,true)
  data.setUint32(24,RATE,true)
  data.setUint32(28,2*RATE,true)
  data.setUint16(32,2,true)
  data.setUint16(34,16,true)
  ascii(36,'data')
  data.setUint32(40,bytes,true)
  for (let i=0; i<samples.length; i++)
    data.setInt16(44+2*i, Math.min(32767, Math.round(samples[i]*32768)), true)
  return new Uint8Array(data.buffer)
}

async function vector(response) {
  if (!response.ok || response.redirected || !response.body ||
      Number(response.headers.get('content-length')) > MAX_RESPONSE) throw new Error()
  const reader = response.body.getReader()
  const bytes = new Uint8Array(MAX_RESPONSE)
  let size = 0
  try {
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      if (value.length > bytes.length-size) throw new Error()
      bytes.set(value,size)
      size += value.length
    }
    const {embedding} = JSON.parse(new TextDecoder().decode(bytes.subarray(0,size)))
    if (!Array.isArray(embedding) || embedding.length < 32 || embedding.length > 2048 ||
        !embedding.every(Number.isFinite)) throw new Error()
    const norm = Math.hypot(...embedding)
    if (!Number.isFinite(norm) || norm <= 1e-12) throw new Error()
    return Float64Array.from(embedding, x => x/norm)
  } finally {
    bytes.fill(0)
    reader.releaseLock()
  }
}

async function extract(pcm) {
  const body = wav(pcm)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await fetch(config.endpoint, {
      method:'POST', body, mode:'cors', credentials:'omit', redirect:'error',
      cache:'no-store', referrerPolicy:'no-referrer', signal:controller.signal,
      headers:{'Content-Type':'audio/wav', Authorization:'Bearer '+config.token,
        'X-Otoji-Model':config.model}
    })
    return await vector(response)
  } finally {
    controller.abort()
    clearTimeout(timer)
    body.fill(0)
  }
}

function reset() {
  reference?.fill(0)
  reference = config = undefined
}

async function handle(data) {
  if (failed) return
  if (data.type === 'warm') {
    reset()
    config = settings(data)
    self.postMessage({type:'ready'})
    return
  }
  const pcm = data.samples
  if (!config || !(pcm instanceof Float32Array)) throw new Error()
  if (data.type === 'enroll') {
    if (!audible(pcm,true)) throw new Error()
    reference?.fill(0)
    reference = await extract(pcm)
    self.postMessage({type:'enrolled'})
    return
  }
  if (data.type !== 'verify' || !Number.isSafeInteger(data.id)) throw new Error()
  let ok = false
  if (reference && audible(pcm,false)) {
    const candidate = await extract(pcm)
    try {
      if (candidate.length !== reference.length) throw new Error()
      let score = 0
      for (let i=0; i<candidate.length; i++) score += candidate[i]*reference[i]
      ok = score >= 0.6
    } finally {
      candidate.fill(0)
    }
  }
  self.postMessage({type:'verified', id:data.id, ok})
}

self.onmessage = ({data}) => {
  pending = pending.then(() => handle(data)).catch(() => {
    failed = true
    reset()
    self.postMessage({type:'error'})
  }).finally(() => {
    if (data?.samples instanceof Float32Array) data.samples.fill(0)
  })
}
