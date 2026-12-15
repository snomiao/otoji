import { prepareQwen } from './qwen.js'
// Bundled as an independent module worker in the Otoji web build.
// Each worker owns only one model for the entire recording session.
import { warmSenseVoice, sttRecognize } from '../../web/src/providers/stt/sensevoice'

function progress({ stage, received, total }) {
  let message = '正在准备本地识别模型…'
  if (stage === 'fetch-model') {
    const size = bytes => Math.round(bytes / 1048576)
    message = '正在加载模型 · ' + size(received) + (total ? ' / ' + size(total) : '') + ' MiB'
  }
  if (stage === 'fetch-tokens') message = '正在加载词表…'
  if (stage === 'init') message = '正在初始化本地识别…'
  if (stage === 'ready') message = '本地识别已就绪'
  // Avoid flooding the dashboard with one event per network chunk.
  if (message !== lastProgress) self.postMessage({ type:'progress', message })
  lastProgress = message
}

// Qwen has no non-speech event label. The upstream RMS onset can start a
// segment on two brief loud frames (including a DC offset). The decoder can
// then return a run of 嗯 for that segment. Require acoustic evidence only
// for that repeated-filler hypothesis.
function unsupportedQwenFiller(text, samples) {
  if (!/^嗯{2,}$/u.test(text.replace(/[\p{P}\p{Z}\s]/gu,''))) return false
  const block = 160 // 10 ms at 16 kHz
  const minVoiced = 8 // Count 80 ms in total, including across pauses.
  const minVariance = .012 ** 2 // Match the engine's RMS onset threshold.
  let voiced = 0
  for (let start = 0; start + block <= samples.length; start += block) {
    let sum = 0, power = 0
    for (let i = start; i < start + block; i++) {
      const value = samples[i]
      sum += value
      power += value * value
    }
    // Center each block: a microphone DC offset is not speech. Never count
    // synthetic boundary padding or the full duration of trailing silence.
    if (power / block - (sum / block) ** 2 > minVariance && ++voiced >= minVoiced)
      return false
  }
  return true
}

// One disposable ASR benchmark worker, from model preparation through decode.
// Account only for buffer sizes and explicit destroys. No buffer contents,
// adapter limits, driver allocations or other workers are observable here.
function measureBuffers() {
  const device=globalThis.GPUDevice?.prototype
  const buffer=globalThis.GPUBuffer?.prototype
  const create=device?.createBuffer,destroy=buffer?.destroy
  if(typeof create!=='function' || typeof destroy!=='function')return
  const sizes=new WeakMap()
  let bytes=0,peak=0
  function allocate(...args){
    const result=Reflect.apply(create,this,args)
    const size=result.size
    if(Number.isSafeInteger(size) && size>0){
      sizes.set(result,size)
      bytes+=size
      peak=Math.max(peak,bytes)
    }
    return result
  }
  function release(...args){
    const result=Reflect.apply(destroy,this,args)
    bytes-=sizes.get(this)||0
    sizes.delete(this)
    return result
  }
  function finish(){
    if(device.createBuffer===allocate)device.createBuffer=create
    if(buffer.destroy===release)buffer.destroy=destroy
    return peak||undefined
  }
  try{
    device.createBuffer=allocate
    buffer.destroy=release
    if(device.createBuffer!==allocate || buffer.destroy!==release){finish();return}
    return finish
  }catch{finish()} // Unpatchable WebGPU is still usable for recognition.
}
let recognize, lastProgress, finishBuffers, isQwen
// A separate instance shares the ASR worker URL and local WASM runtime.
// Do not decode the bundled weights or initialize ORT on the ASR path.
const query = self.location?.search
const privateOnly = query === '?mode=private'
if (privateOnly) {
  // Even if CacheStorage evicts a weight after the dashboard checked it,
  // never allow SenseVoice's normal network fallback in this dedicated worker.
  const wasm = new URL('./ort-wasm-simd-threaded.wasm', self.location.href).href
  const fetchAsset = self.fetch.bind(self)
  self.fetch = async input => {
    if (new URL(input?.url || input,self.location.href).href !== wasm) throw Error('Cache required')
    return fetchAsset(wasm,{mode:'same-origin',redirect:'error'})
  }
  // A stale worker that lacks this guard must not even receive prepare.
  self.postMessage({type:'private-ready'})
}
if (query === '?mode=smart-turn') {
  import('./smart-turn.js').then(({startTurn})=>startTurn()).catch(()=>self.postMessage({type:'error'}))
} else if (query === '?mode=vad' || query === '?mode=vad-webrtc') {
  const worker = query === '?mode=vad' ? import('./vad.ts') : import('./vad-webrtc.ts')
  worker.then(({startVad}) => startVad()).catch(() =>
    self.postMessage({type:'error',message:'本地语音检测模型加载失败。'}))
} else self.onmessage = async ({ data }) => {
  let privateSamples
  try {
    if (data.type === 'prepare') {
      if (privateOnly && data.mode !== 'lite') throw Error()
      if(data.measureGpu===true && (data.mode==='qwen' || data.mode==='whisper-tiny-gpu'))
        finishBuffers=measureBuffers()
      if (data.mode === 'qwen') {
        recognize = await prepareQwen(message => self.postMessage({type:'progress', message}))
      } else if (['whisper-tiny','whisper-base','whisper-tiny-gpu'].includes(data.mode)) {
        const { prepareWhisper } = await import('./whisper.js')
        recognize = await prepareWhisper(data.mode,message => self.postMessage({type:'progress', message}))
      } else await warmSenseVoice(undefined, progress)
      isQwen = data.mode === 'qwen'
      self.postMessage({ type:'ready' })
    } else if (data.type === 'decode') {
      // Silence around a clipped utterance helps recognize its edge sounds.
      // Never pad with samples from an adjacent focus interval.
      const pad = data.final ? 2560 : 0
      const samples = new Float32Array(data.samples.length + 2 * pad)
      if (privateOnly) privateSamples = samples
      samples.set(data.samples, pad)
      const { text, event, confidence } = recognize ? {text:await recognize(samples,data.names,data.final)} : await sttRecognize(samples)
      const speech = (!event || event === 'Speech') && /[\p{L}\p{N}]/u.test(text) &&
        (!isQwen || !unsupportedQwenFiller(text,data.samples))
      const result={ type:'result', id:data.id, text:speech ? text.trim() : '' }
      if(speech && Number.isFinite(confidence))result.confidence=confidence
      if(finishBuffers){
        result.gpuBufferPeakBytes=finishBuffers()
        finishBuffers=undefined
      }
      self.postMessage(result)
    }
  } catch {
    finishBuffers?.()
    finishBuffers=undefined
    self.postMessage({ type:'error', message:data.type === 'prepare'
      ? '本地模型加载失败，请检查网络和可用内存。' : '本地识别中断，请重新开启麦克风。' })
  } finally {
    if (privateOnly) {
      privateSamples?.fill(0)
      data.samples?.fill(0)
    }
  }
}
