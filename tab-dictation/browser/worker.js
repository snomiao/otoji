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

let recognize, lastProgress
// A separate instance shares the ASR worker URL and local WASM runtime.
// Do not decode the bundled weights or initialize ORT on the ASR path.
const query = self.location?.search
if (query === '?mode=vad' || query === '?mode=vad-webrtc') {
  const worker = query === '?mode=vad' ? import('./vad.ts') : import('./vad-webrtc.ts')
  worker.then(({startVad}) => startVad()).catch(() =>
    self.postMessage({type:'error',message:'本地语音检测模型加载失败。'}))
} else self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'prepare') {
      if (data.mode === 'qwen') {
        recognize = await prepareQwen(message => self.postMessage({type:'progress', message}))
      } else if (['whisper-tiny','whisper-base','whisper-tiny-gpu'].includes(data.mode)) {
        const { prepareWhisper } = await import('./whisper.js')
        recognize = await prepareWhisper(data.mode,message => self.postMessage({type:'progress', message}))
      } else await warmSenseVoice(undefined, progress)
      self.postMessage({ type:'ready' })
    } else if (data.type === 'decode') {
      // Silence around a clipped utterance helps recognize its edge sounds.
      // Never pad with samples from an adjacent focus interval.
      const pad = data.final ? 2560 : 0
      const samples = new Float32Array(data.samples.length + 2 * pad)
      samples.set(data.samples, pad)
      const { text, event } = recognize ? {text:await recognize(samples,data.names)} : await sttRecognize(samples)
      const speech = (!event || event === 'Speech') && /[\p{L}\p{N}]/u.test(text)
      self.postMessage({ type:'result', id:data.id, text:speech ? text.trim() : '' })
    }
  } catch {
    self.postMessage({ type:'error', message:data.type === 'prepare'
      ? '本地模型加载失败，请检查网络和可用内存。' : '本地识别中断，请重新开启麦克风。' })
  }
}
