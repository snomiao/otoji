/// <reference lib="webworker" />
declare const __LIBFVAD_BASE64__: string

type Fvad = {
  memory: WebAssembly.Memory
  malloc(bytes: number): number
  fvad_new(): number
  fvad_reset(handle: number): void
  fvad_set_mode(handle: number, mode: number): number
  fvad_set_sample_rate(handle: number, rate: number): number
  fvad_process(handle: number, buffer: number, samples: number): number
}

// Directly instantiate the pinned, import-free module. A worker owns one
// session and a single reusable frame until its caller terminates it.
export async function startVad() {
  const bytes = Uint8Array.from(atob(__LIBFVAD_BASE64__), c => c.charCodeAt(0))
  const { instance } = await WebAssembly.instantiate(bytes)
  const vad = instance.exports as Fvad
  const handle = vad.fvad_new()
  const ptr = vad.malloc(320 * 2)
  if (!handle || !ptr) throw Error("WebRTC VAD allocation failed")
  const pcm = new Int16Array(vad.memory.buffer, ptr, 320)
  let last = NaN
  function reset() {
    last = NaN
    vad.fvad_reset(handle)
    // Aggressiveness 2 reduces background false positives.
    if (vad.fvad_set_sample_rate(handle, 16000) || vad.fvad_set_mode(handle, 2))
      throw Error("WebRTC VAD initialization failed")
  }
  reset()
  self.onmessage = ({data}) => {
    try {
      if (data.type === "reset") return reset()
      const { samples, stamp } = data
      if (data.type !== "frame" || !(samples instanceof Float32Array) ||
          samples.length !== 320 || !Number.isFinite(stamp)) throw Error("Invalid VAD frame")
      if (stamp <= last || stamp - last > 30) reset()
      last = stamp
      for (let i = 0; i < 320; i++) {
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)))
      }
      const prob = vad.fvad_process(handle, ptr, 320)
      if (prob !== 0 && prob !== 1) throw Error("WebRTC VAD failed")
      self.postMessage({ type: "vad", stamp, prob })
    } catch {
      self.onmessage = null
      self.postMessage({ type: "error", message: "WebRTC 语音检测已中断。" })
    }
  }
  self.postMessage({ type: "ready" })
}
