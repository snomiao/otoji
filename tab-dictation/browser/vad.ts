/// <reference lib="webworker" />
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm"

declare const __SILERO_V4_BASE64__: string
type Frame = { type: "frame"; samples: Float32Array; stamp: number }
type Packet = Frame | { type: "reset" }

// Silero v4 16 kHz uses fixed 512-sample windows with two recurrent
// states. The capture worklet emits 320 samples every 20 ms.
export async function startVad() {
  env.wasm.numThreads = 1
  env.wasm.wasmPaths = new URL("./", self.location.href).href
  const model = Uint8Array.from(atob(__SILERO_V4_BASE64__), c => c.charCodeAt(0))
  const session = await InferenceSession.create(model, { executionProviders: ["wasm"] })
  const pcm = new Float32Array(512)
  const x = new Tensor("float32", pcm, [1, 512])
  const empty = () => new Tensor("float32", new Float32Array(128), [2, 1, 64])
  let h: Tensor = empty(), c: Tensor = empty()
  let fill = 0, last = NaN, prob = 0

  function reset() {
    h = empty()
    c = empty()
    fill = prob = 0
    last = NaN
  }

  async function score(packet: Packet) {
    if (packet.type === "reset") return reset()
    const { samples, stamp } = packet
    if (packet.type !== "frame" || !(samples instanceof Float32Array) ||
        samples.length !== 320 || !Number.isFinite(stamp)) throw Error("Invalid VAD frame")
    if (stamp <= last || stamp - last > 30) reset()
    last = stamp
    const count = Math.min(samples.length, pcm.length - fill)
    pcm.set(samples.subarray(0, count), fill)
    fill += count
    if (fill === pcm.length) {
      const out = await session.run({ x, h, c })
      prob = Number(out.prob.data[0])
      if (!Number.isFinite(prob)) throw Error("Invalid VAD score")
      h = out.new_h
      c = out.new_c
      pcm.set(samples.subarray(count))
      fill = samples.length - count
    }
    self.postMessage({ type: "vad", stamp, prob })
  }

  // Serialize every recurrent step. Drop the session on sustained overload
  // instead of retaining microphone frames or returning stale scores.
  let queue = Promise.resolve(), pending = 0, failed = false
  function fail() {
    if (failed) return
    failed = true
    self.postMessage({ type: "error", message: "本地语音检测已中断。" })
  }
  self.onmessage = ({data}: MessageEvent<Packet>) => {
    if (failed || pending >= 50) return fail()
    pending++
    queue = queue.then(() => failed ? undefined : score(data)).catch(fail).finally(() => { pending-- })
  }
  self.postMessage({ type: "ready" })
}
