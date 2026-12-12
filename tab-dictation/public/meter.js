// Convert arbitrary device rates to 16 kHz. Frame timestamps come from the
// audio clock, so a background tab's delayed message delivery cannot move a cut.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.left = sampleRate
    this.total = 0
    this.i = 0
    this.peak = 0
    this.bytes = new DataView(new ArrayBuffer(648))
  }
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (!mono) return true
    for (let i = 0; i < mono.length; i++) {
      const v = mono[i]
      let remaining = 16000
      while (remaining) {
        const used = Math.min(this.left, remaining)
        this.total += v * used
        this.left -= used
        remaining -= used
        if (this.left) continue
        const sample = Math.min(1, Math.max(-1, this.total / sampleRate))
        this.total = 0
        this.left = sampleRate
        this.peak = Math.max(this.peak, Math.abs(sample))
        this.bytes.setInt16(8 + 2 * this.i++, Math.round(sample * (sample < 0 ? 32768 : 32767)), true)
        if (this.i === 320) {
          const frame = this.bytes.buffer
          const start = (currentFrame + i + 1 - remaining / 16000) * 1000 / sampleRate - 20
          this.port.postMessage({ start, frame, peak: this.peak }, [frame])
          this.bytes = new DataView(new ArrayBuffer(648))
          this.i = this.peak = 0
        }
      }
    }
    return true
  }
}
registerProcessor('capture', Capture)
