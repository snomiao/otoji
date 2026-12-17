// Xenova multilingual Whisper INT8 / FP16 (Apache-2.0). Only model files leave
// the same-origin runtime boundary, never microphone frames or transcripts.
import { detokenizer, logMel, webGpuRuntime } from './qwen.js'

const variants = {
  'whisper-tiny-gpu': {
    revision:'5332fcc35e32a33b86612b9a57a89be7906102b1',
    encoder:'975ccfeb5cb2096ef3ca858cf4e62473aac515a2af115413910a87be4d3e3886',
    decoder:'b5b6e3f37071723df3f47cf1b448a9672780b015846886336a5e712f02813541'
  },
  'whisper-tiny': {
    revision:'5332fcc35e32a33b86612b9a57a89be7906102b1',
    encoder:'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
    decoder:'6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0'
  },
  'whisper-base': {
    revision:'64da57285918e20ea79ea5c88eed7197933abaa8',
    encoder:'3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9',
    decoder:'a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861'
  }
}
const tokenizer='27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'

async function asset(cache, url, digest) {
  const hit=await cache?.match(url)
  const response=hit || await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'})
  if (!response.ok) throw Error('Whisper download')
  const data=await response.arrayBuffer()
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
  if (Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('')!==digest) {
    if (hit) await cache.delete(url)
    throw Error('Whisper checksum')
  }
  if (!hit && cache) {
    try { await cache.put(url,new Response(data)) }
    catch { /* Allow recognition without persistence. */ }
  }
  return new Uint8Array(data)
}

// Slaney-normalized triangular mel filters for 16 kHz, 400-sample FFT.
export function melFilters() {
  const maxMel=15+Math.log(8)*27/Math.log(6.4)
  const edges=Array.from({length:82},(_,i)=>{
    const m=i*maxMel/81
    return m<15 ? m*200/3 : 1000*Math.exp((m-15)*Math.log(6.4)/27)
  })
  return Array.from({length:80},(_,i)=>{
    const a=edges[i], b=edges[i+1], c=edges[i+2]
    return Float32Array.from({length:201},(_,k)=>
      2*Math.max(0,Math.min((k*40-a)/(b-a),(c-k*40)/(c-b)))/(c-a))
  })
}

// Pad in feature space after the last overlapping window, avoiding a
// full 30 seconds of DFT work on each short partial.
function features(samples, filters) {
  const count=Math.min(3000,Math.ceil(samples.length/160)+3)
  const padded=new Float32Array(count*160)
  padded.set(samples.subarray(0,padded.length))
  const result=logMel(padded,filters)
  const output=new Float32Array(80*3000).fill(result[count-1])
  for (let i=0;i<80;i++) output.set(result.subarray(i*count,(i+1)*count),i*3000)
  return output
}

// Multilingual Whisper generation_config suppresses non-speech tokens.
// Language, task and timestamp IDs are outside the sampled range already.
const suppress = [
  1,2,7,8,9,10,14,25,26,27,28,29,31,58,59,60,61,62,63,90,91,92,93,359,503,522,542,873,893,
  902,918,922,931,1350,1853,1982,2460,2627,3246,3253,3268,3536,3846,3961,4183,4667,6585,
  6647,7273,9061,9383,10428,10929,11938,12033,12331,12562,13793,14157,14635,15265,15618,
  16553,16604,18362,18956,20075,21675,22520,26130,26161,26435,28279,29464,31650,32302,
  32470,36865,42863,47425,49870,50254
]

function maxToken(logits,start,end) {
  let best=start
  for (let i=start+1;i<=end;i++) if (logits[i]>logits[best]) best=i
  return best
}

export async function prepareWhisper(mode,progress) {
  const spec=variants[mode]
  const gpu=mode.endsWith('-gpu')
  const precision=gpu?'fp16':'quantized'
  const base='https://huggingface.co/Xenova/'+mode.replace(/-gpu$/,'')+'/resolve/'+spec.revision+'/'
  let cache
  try { cache=await caches.open('otoji-'+mode+'-v1') } catch { /* private browsing */ }
  const files=[
    ['tokenizer.json',tokenizer],
    ['onnx/encoder_model_'+precision+'.onnx',spec.encoder],
    ['onnx/decoder_model_merged_'+precision+'.onnx',spec.decoder]
  ]
  const ort=gpu?await webGpuRuntime():await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads=1
  ort.env.wasm.wasmPaths=new URL('./',self.location.href).href
  const sessions=[]
  let decode
  for (const [i,[name,digest]] of files.entries()) {
    progress('正在准备 '+mode+' · '+(i+1)+' / 3')
    const bytes=await asset(cache,base+name,digest)
    if (!i) decode=detokenizer(JSON.parse(new TextDecoder().decode(bytes)).model.vocab)
    else {
      sessions.push(await ort.InferenceSession.create(bytes,{executionProviders:[gpu?'webgpu':'wasm']}))
      if(gpu && i===1)delete ort.env.wasm.wasmBinary
    }
  }
  const [encoder,decoder]=sessions
  const filters=melFilters()
  const tensor=(type,data,shape)=>new ort.Tensor(type,data,shape)
  const past=decoder.inputMetadata.filter(x=>x.name.startsWith('past_key_values.'))
  const outputs=decoder.outputNames.filter(name=>name==='logits'||name.startsWith('present.'))
  const cachedOutputs=outputs.filter(name=>!name.includes('.encoder.'))

  return async samples=>{
    const input_features=tensor('float32',features(samples,filters),[1,80,3000])
    const {last_hidden_state}=await encoder.run({input_features},['last_hidden_state'])
    const feeds={encoder_hidden_states:last_hidden_state}
    for (const {name,shape} of past) feeds[name]=tensor('float32',new Float32Array(0),[1,shape[1],0,64])
    async function step(ids,cached=true) {
      feeds.input_ids=tensor('int64',BigInt64Array.from(ids,BigInt),[1,ids.length])
      feeds.use_cache_branch=tensor('bool',Uint8Array.of(Number(cached)),[1])
      const result=await decoder.run(feeds,cached?cachedOutputs:outputs)
      for (const {name} of past) {
        if (cached && name.includes('.encoder.')) continue
        feeds[name]=result[name.replace('past_key_values.','present.')]
      }
      return result.logits.data.subarray(-51865)
    }
    // Detect one of the 99 language tokens, then force transcribe/no-timestamps.
    const language=maxToken(await step([50258],false),50259,50357)
    let logits=await step([language,50359,50363])
    const tokens=[]
    const limit=Math.min(440,Math.ceil(samples.length/16000*12)+16)
    for (let i=0;i<limit;i++) {
      for (const id of suppress) logits[id]=-Infinity
      if (!i) logits[220]=-Infinity
      const id=maxToken(logits,0,50257)
      if (id===50257) break
      tokens.push(id)
      logits=await step([id])
    }
    return decode(tokens)
  }
}
