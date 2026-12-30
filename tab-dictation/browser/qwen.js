// Qwen3-ASR-0.6B, Kaption's layout-v2 WebGPU export (Apache-2.0).
// Pin the conversion and verify every binary before passing it to the runtime.
const root = 'https://huggingface.co/kaptionai/qwen3-asr-web/resolve/bdd2056418e91a341c4a4915472e1aafc8e09ede/'
const hashes = {
  'decoder_weights.q4f16.data':'898d0c82aad4cae494a4241639c73f9c8e79486fea3b4bac918883397b8f0bcc',
  'embed_scales.f32.bin':'acce138a5f06f1233faa4a8a359903b3c303efc0ce37818ad8cf0f9be11fc9b3',
  'embed_tokens.int8.bin':'9ec07c97a15cb9defb675656edeed0370bc3e7b2c478d1eefe6f948fc6516513',
  'mel_filters.json':'dcdaf139353616855b4f85e304c075f5f3442573d40637ae0f031db705626181',
  'prompt_config.json':'282e0cba43d48f0799c665e2687bea950cbb090bc1def85578d6cdf369c08970',
  'tokenizer.json':'bd2a97b55c8f7f9c328c73ee9b9178771037e9f566dfca8e238a063d41cbac92',
  'decoder.gqa-q4f16.onnx':'f6c367fcc529fc0442c9ac5e28bc127c260c5da8ad001ec180552dd1c744e9b9',
  'encoder.int4f16.onnx':'e232d09d20982c6d450d08dfd1182b968104927937e55b008d04447a9968d579',
}

async function asset(name) {
  const url = root + name
  let cache
  try { cache = await globalThis.caches?.open('otoji-qwen3-asr-v1') } catch { /* storage disabled */ }
  const hit = await cache?.match(url).catch(() => null)
  const response = hit || await fetch(url, { credentials:'omit', referrerPolicy:'no-referrer' })
  if (!response.ok) throw Error('Model download failed')
  const bytes = await response.arrayBuffer()
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
  if (hex !== hashes[name]) {
    await cache?.delete(url)
    throw Error('Invalid model checksum')
  }
  if (!hit) await cache?.put(url, new Response(bytes)).catch(() => {})
  return bytes
}

// Whisper log-mel: centered 400-sample periodic Hann, reflect padding,
// 160-sample hop. Compute the 201 nonnegative DFT bins only.
const cos = new Float32Array(201 * 400)
const sin = new Float32Array(cos.length)
function spectrumTables() {
  for (let k = 0; k <= 200; k++) {
    for (let i = 0; i < 400; i++) {
      const phase = 2 * Math.PI * i / 400
      const window = .5 - .5 * Math.cos(phase)
      cos[k * 400 + i] = window * Math.cos(k * phase)
      sin[k * 400 + i] = window * Math.sin(k * phase)
    }
  }
}

export function logMel(samples, filters) {
  const frames = Math.floor(samples.length / 160)
  const values = new Float32Array(filters.length * frames)
  const power = new Float32Array(201)
  const frame = new Float32Array(400)
  let peak = -10
  if (!cos[200]) spectrumTables()
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < 400; i++) {
      const j = Math.abs(t * 160 + i - 200)
      frame[i] = samples[j < samples.length ? j : 2 * samples.length - 2 - j]
    }
    for (let k = 0; k <= 200; k++) {
      let real = 0, imag = 0
      for (let i = 0; i < 400; i++) {
        real += frame[i] * cos[k * 400 + i]
        imag += frame[i] * sin[k * 400 + i]
      }
      power[k] = real * real + imag * imag
    }
    for (let m = 0; m < filters.length; m++) {
      let sum = 0
      for (let k = 0; k <= 200; k++) sum += power[k] * filters[m][k]
      const value = Math.log10(Math.max(1e-10, sum))
      peak = Math.max(peak, value)
      values[m * frames + t] = value
    }
  }
  return values.map(v => (Math.max(v, peak - 8) + 4) / 4)
}

// Reverse the byte-level BPE alphabet before decoding UTF-8 across tokens.
export function detokenizer(vocab) {
  const tokens = []
  for (const [text, id] of Object.entries(vocab)) tokens[id] = text
  const bytes = new Map()
  let next = 256
  for (let b = 0; b < 256; b++) {
    const visible = b >= 33 && b <= 126 || b >= 161 && b <= 172 || b >= 174
    bytes.set(String.fromCharCode(visible ? b : next++), b)
  }
  return ids => {
    const text = ids.map(id => tokens[id]).join('')
    return new TextDecoder().decode(Uint8Array.from(text, c => bytes.get(c))).trim()
  }
}

// Only validated, session-local binding names enter the empty system turn.
// The pinned tokenizer assigns each merge the ID 256 + its BPE rank.
export function namePrompt({vocab,splits},prefix,names) {
  if(!names?.length || prefix[1]!==9125 || prefix[2]!==198 || prefix[3]!==151645)return prefix
  const alphabet=[]
  let next=256
  for(let b=0;b<256;b++)alphabet.push(String.fromCharCode(
    b>=33 && b<=126 || b>=161 && b<=172 || b>=174 ? b : next++))
  const encoder=new TextEncoder(), ids=[]
  for(const name of names.slice(0,16)){
    if(typeof name!=='string' || name.length>24 || !/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+){0,2}$/u.test(name))continue
    const term=[]
    for(const part of ((ids.length?', ':'')+name).match(/ ?\p{L}+|[\p{N}]|./gu)){
      const units=Array.from(encoder.encode(part),b=>alphabet[b])
      while(units.length>1){
        let best=Infinity, at=-1
        for(let i=0;i+1<units.length;i++){
          const id=vocab[units[i]+units[i+1]]
          if(id<best && splits[id-256]===units[i].length){best=id;at=i}
        }
        if(at<0)break
        units.splice(at,2,units[at]+units[at+1])
      }
      for(const piece of units)term.push(vocab[piece])
    }
    if(ids.length+term.length>96)break
    ids.push(...term)
  }
  return [...prefix.slice(0,3),...ids,...prefix.slice(3)]
}

// Binding names reflect the user's pages, not the language of the audio.
// Let every utterance (and every draft) identify its own language first.
// Only retry a unique, nearly exact address. A retry must agree on both
// language and the entire remainder, including punctuation and code switches.
export async function recognizeAddress(transcribe,names) {
  const first=await transcribe()
  if(!first.text || !first.language || !names?.length)return first.text
  let candidate
  for(const name of names.slice(0,16)){
    if(typeof name!=='string' || name.length<4 || name.length>24 || name.length>first.text.length)continue
    const prefix=first.text.slice(0,name.length)
    if(prefix===name)return first.text
    if(!/^[\p{L}\p{N} ]+$/u.test(prefix))continue
    // Avoid interpreting shared Kanji at the start of Japanese speech as
    // a near miss on an automatically generated Chinese address.
    if(/^\p{Script=Han}+$/u.test(name) &&
       (/Japanese/i.test(first.language) || /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(first.text)))continue
    const chars=Array.from(name)
    if(chars.length<4 || Array.from(prefix).filter((c,i)=>chars[i]!==c).length!==1)continue
    if(candidate)return first.text
    candidate=name
  }
  if(!candidate)return first.text
  const retry=await transcribe([candidate])
  return retry.language===first.language && retry.text===candidate+first.text.slice(candidate.length)
    ? retry.text : first.text
}

export async function webGpuRuntime() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter?.features.has('shader-f16') || typeof Float16Array === 'undefined') throw Error('WebGPU FP16 unavailable')
  const ort = await import('ort-qwen/webgpu')
  ort.env.wasm.numThreads = 1
  const runtime = new URL('./',self.location.href)
  ort.env.wasm.wasmPaths = runtime.href
  const archive = await fetch(new URL('qwen-runtime.bin',runtime))
  if (!archive.ok || !archive.body) throw Error('WebGPU runtime unavailable')
  ort.env.wasm.wasmBinary = await new Response(
    archive.body.pipeThrough(new DecompressionStream('gzip'))
  ).arrayBuffer()
  return ort
}

export async function prepareQwen(progress) {
  const ort = await webGpuRuntime()
  const session = (graph, options = {}) => ort.InferenceSession.create(new Uint8Array(graph), {
    executionProviders:['webgpu'], ...options
  })
  const json = async name => JSON.parse(new TextDecoder().decode(await asset(name)))
  progress('Qwen3-ASR · 1/3 · 编码器')
  const filters = (await json('mel_filters.json')).data
  const encoder = await session(await asset('encoder.int4f16.onnx'))
  delete ort.env.wasm.wasmBinary
  progress('Qwen3-ASR · 2/3 · 解码器')
  const path = 'decoder_weights.q4f16.data'
  const decoder = await session(await asset('decoder.gqa-q4f16.onnx'), {
    externalData:[{path, data:new Uint8Array(await asset(path))}],
    preferredOutputLocation:Object.fromEntries(Array.from({length:56}, (_, i) =>
      ['present.' + (i >> 1) + (i % 2 ? '.value' : '.key'), 'gpu-buffer']))
  })
  progress('Qwen3-ASR · 3/3 · 词表')
  const weights = new Int8Array(await asset('embed_tokens.int8.bin'))
  const scales = new Float32Array(await asset('embed_scales.f32.bin'))
  // Retain only the split position per merge, not 151k arrays of strings.
  const tokenizer = (await json('tokenizer.json')).model
  tokenizer.splits = Uint16Array.from(tokenizer.merges, pair=>pair[0].length)
  delete tokenizer.merges
  const decode = detokenizer(tokenizer.vocab)
  const { prompt } = await json('prompt_config.json')
  const embed = ids => {
    const data = new Float16Array(ids.length * 1024)
    ids.forEach((id, row) => {
      for (let i = 0; i < 1024; i++) data[row * 1024 + i] = weights[id * 1024 + i] * scales[id]
    })
    return data
  }
  const empty = embed(prompt.prefix_ids), after = embed(prompt.suffix_ids)
  return async (samples,names,final) => {
    const mel = logMel(samples, filters)
    const {audio_features} = await encoder.run({mel:new ort.Tensor('float32', mel, [1, 128, mel.length / 128])})
    try {
      return await recognizeAddress(hints=>transcribe(audio_features.data,hints),final ? names : null)
    } finally {
      audio_features.dispose()
    }
  }
  async function transcribe(features,names) {
    const before=names?.length ? embed(namePrompt(tokenizer,prompt.prefix_ids,names)) : empty
    let input = new Float16Array(before.length + features.length + after.length)
    input.set(before)
    input.set(features, before.length)
    input.set(after, input.length - after.length)
    let length = 0
    const ids = []
    const cache = {}
    const keys = decoder.inputNames.filter(k => k.startsWith('past_key_values.'))
    for (const k of keys) cache[k] = new ort.Tensor('float16', new Float16Array(0), [1, 8, 0, 128])
    try {
      for (let i = 0; i < prompt.max_new_tokens; i++) {
        length += input.length / 1024
        const outputs = await decoder.run({
          ...cache,
          inputs_embeds:new ort.Tensor('float16', input, [1, input.length / 1024, 1024]),
          attention_mask:new ort.Tensor('int64', new BigInt64Array(length).fill(1n), [1, length])
        })
        for (const k of keys) {
          cache[k].dispose()
          cache[k] = outputs[k.replace('past_key_values.', 'present.')]
        }
        const id = Number(outputs.next_token.data[0])
        outputs.next_token.dispose()
        if (prompt.eos_ids.includes(id)) {
          const start = ids.indexOf(prompt.asr_text_id)
          return start < 0 ? {text:''} : {language:decode(ids.slice(0,start)),text:decode(ids.slice(start + 1))}
        }
        ids.push(id)
        input = embed([id])
      }
      return {text:''}
    } finally {
      for (const tensor of Object.values(cache)) tensor.dispose()
    }
  }
}
