// Browser-only backend for the same 20 ms capture and focus protocol as server.py.
// All session state lives in this document. Audio is transferred only to its worker.
(() => {
  'use strict'
  const RATE = 16000
  const PER_MS = RATE / 1000
  const GAP = 1200, RETAIN = 1800, TTL = 45000
  const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)),
    b => b.toString(16).padStart(2, '0')).join('')

  function vocabulary(input) {
    const terms = [], seen = new Set()
    let remaining = 256
    if (!Array.isArray(input)) return terms
    for (const candidate of input) {
      if (typeof candidate !== 'string') continue
      const term = candidate.trim(), key = term.toLowerCase()
      if (!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .+#-]{0,23}$/u.test(term) || !/\p{L}/u.test(term)) continue
      const length = Array.from(term).length
      if (length > remaining || seen.has(key)) continue
      seen.add(key)
      terms.push(term)
      remaining -= length + 1
      if (terms.length === 48) break
    }
    return terms
  }

  function readWords(data) {
    if (typeof data !== 'string' || data.length > 2400) return []
    try {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
      return vocabulary(JSON.parse(new TextDecoder().decode(bytes)))
    } catch { return [] }
  }

  // Browser SenseVoice has no prompt input. Restore the spelling of recognized
  // terms conservatively, including split letters, without fuzzy substitutions.
  function restore(text, terms) {
    for (const term of terms) {
      const letters = Array.from(term)
      const escape = char => char.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
      const pattern = /^[\p{L}\p{M}]{3,}$/u.test(term) ? letters.join('[ \\t]*') : letters.map(escape).join('')
      const latin = /^[a-z0-9]/i.test(term)
      const re = new RegExp((latin ? '(?<![a-z0-9])' : '') + pattern +
        (latin ? '(?![a-z0-9])' : ''), 'giu')
      text = text.replace(re, () => term)
    }
    return text
  }

  function join(parts) {
    return parts.reduce((full, part) => {
      const space = /[A-Za-z0-9.,!?:;%)\]]$/.test(full) && /^[A-Za-z0-9(\[]/.test(part)
      return full + (space ? ' ' : '') + part
    }, '')
  }

  class Target {
    constructor(start, cursor) {
      this.start = this.at = start
      this.cursor = cursor
      this.limit = Infinity
      this.released = this.closed = false
      this.version = this.jobs = 0
      this.results = []
      this.page = this.words = []
      this.manual = 0
      this.live = false
      this.chunks = []
      this.length = this.voiced = this.silent = 0
    }

    // Each detector starts empty. No pre-roll can come from any other field.
    feed(samples, queue) {
      let energy = 0
      for (const v of samples) energy += v * v
      const voiced = energy > .012 ** 2 * samples.length
      this.chunks.push(samples)
      this.length += samples.length
      if (!this.live) {
        while (this.length > RATE * .30) this.length -= this.chunks.shift().length
        this.voiced = voiced ? this.voiced + samples.length : 0
        if (this.voiced < RATE * .04) return
        this.live = true
        this.results.push('')
        this.nextDraft = this.length + RATE * .28
      }
      this.silent = voiced ? 0 : this.silent + samples.length
      if (this.silent >= RATE * .48 || this.length >= RATE * 12) {
        this.finish(queue)
      } else if (this.length >= this.nextDraft && !this.jobs && !queue.busy) {
        this.nextDraft = this.length + RATE * .6
        queue.push(this, false)
      }
    }

    finish(queue) {
      if (this.live) queue.push(this, true)
      this.live = false
      this.chunks = []
      this.length = this.voiced = this.silent = 0
    }

    snapshot(since) {
      return { version:this.version, text:this.version > since ? join(this.results) : null,
        done:this.closed && !this.jobs, closed:this.closed, failed:false,
        hotwords:this.words, manual:this.manual, speech:this.live, refining:this.jobs > 0 && !this.live }
    }
  }

  // Only a single decoding job is in flight. Final jobs survive a tab switch,
  // and interim jobs are skipped whenever the worker is already busy.
  class Queue {
    constructor(worker) {
      this.worker = worker
      this.waiting = []
      this.busy = null
      this.id = 0
    }

    push(target, final) {
      if (this.waiting.length >= 8) throw new Error('本地识别队列已满，请重新开启麦克风。')
      const samples = new Float32Array(target.length)
      let offset = 0
      for (const chunk of target.chunks) {
        samples.set(chunk, offset)
        offset += chunk.length
      }
      target.jobs++
      this.waiting.push({ target, index:target.results.length - 1, samples, final, words:target.words })
      this.next()
    }

    next() {
      if (this.busy || !this.waiting.length) return
      this.busy = this.waiting.shift()
      const { samples, final } = this.busy
      this.worker.postMessage({ type:'decode', id:++this.id, samples, final }, [samples.buffer])
    }

    result({ id, text }) {
      if (!this.busy || id !== this.id) return
      const { target, index, words } = this.busy
      this.busy = null
      target.jobs--
      if (text && !target.discarded) {
        const next = restore(text, words)
        if (next !== target.results[index]) {
          target.results[index] = next
          target.version++
        }
      }
      this.next()
    }
  }

  class Timeline {
    constructor(queue) {
      this.queue = queue
      this.frames = []
      this.targets = new Map()
      this.lastFrame = this.lastStart = 0
      this.manual = []
      this.context = false
    }

    configure({ manual, context }) {
      this.manual = vocabulary(manual)
      this.context = context === true
      for (const t of this.targets.values()) {
        if (!this.context) t.page = []
        if (!t.released && !t.closed) {
          t.words = vocabulary([...this.manual, ...t.page])
          t.manual = this.manual.length
        }
      }
    }

    query(path, headers, now) {
      if (path !== '/tick' && path !== '/release') return { status:404 }
      const key = headers?.['X-TD-Target']
      if (!/^[0-9a-f]{32}$/.test(key)) return { status:400 }
      const [start, at, since] = ['Start','At','Version'].map(name => Number(headers['X-TD-' + name]))
      if (![start, at, since].every(Number.isSafeInteger) || start < 0 || since < 0 ||
          start > at || at > now + 60) return { status:410 }
      this.expire(now)
      let target = this.targets.get(key)
      if (!target) {
        if (this.targets.size >= 80) {
          for (const [id, t] of this.targets)
            if (t.closed && !t.jobs && !t.version) this.targets.delete(id)
        }
        if (this.targets.size >= 80 || start < this.lastStart || now - start > GAP) return { status:410 }
        let cursor = start * PER_MS
        for (const old of this.targets.values()) {
          // Never replay samples consumed before a delayed focus event arrived.
          cursor = Math.max(cursor, old.cursor)
          old.limit = Math.min(old.limit, start)
          old.at = Math.min(old.at, start)
        }
        this.lastStart = start
        target = new Target(start, cursor)
        this.targets.set(key, target)
      }
      if (target.start !== start) return { status:410 }
      if (!target.released && !target.closed) {
        const raw = headers['X-TD-Words']
        if (this.context && raw) target.page = readWords(raw)
        target.words = vocabulary([...this.manual, ...target.page])
        target.manual = this.manual.length
        const end = Math.min(at, target.limit)
        if (end - target.at > GAP) target.released = true
        else {
          target.at = Math.max(target.at, end)
          target.released = path === '/release' || end === target.limit
        }
        this.deliver(target)
      }
      return { status:200, body:target.snapshot(since) }
    }

    frame(packet, now) {
      if (packet?.byteLength !== 648) return
      const view = new DataView(packet)
      const stamp = view.getFloat64(0, true)
      if (!Number.isFinite(stamp) || now - stamp > RETAIN || stamp > now + 80) return
      const start = Math.round(stamp * PER_MS)
      const skip = Math.max(0, this.lastFrame - start)
      if (skip >= 320) return
      const samples = new Float32Array(320 - skip)
      for (let i = skip; i < 320; i++) samples[i - skip] = view.getInt16(8 + 2 * i, true) / 32768
      this.lastFrame = start + 320
      this.frames.push({ lo:start + skip, hi:this.lastFrame, samples })
      while (this.frames.length > 91 || this.frames[0]?.hi < (now - RETAIN) * PER_MS) this.frames.shift()
      this.expire(now)
      for (const t of this.targets.values()) {
        if (!t.closed && t.released) this.deliver(t)
      }
    }

    deliver(target, close = false) {
      const until = target.at * PER_MS
      for (const { lo, hi, samples } of this.frames) {
        const left = Math.max(target.cursor, lo)
        const right = Math.min(hi, until)
        if (right > left) {
          target.feed(samples.subarray(left - lo, right - lo), this.queue)
          target.cursor = right
        }
        if (hi >= until) break
      }
      if (close || (target.released && this.lastFrame >= until)) {
        target.finish(this.queue)
        target.closed = true
      }
    }

    expire(now) {
      for (const [id, t] of this.targets) {
        const age = now - t.at
        if (!t.closed && (age > GAP || (t.released && age > 300))) this.deliver(t, true)
        if (age > TTL) {
          t.discarded = true
          this.targets.delete(id)
        }
      }
    }

    status(now) {
      const active = Array.from(this.targets.values()).find(t =>
        !t.closed && !t.released && t.limit === Infinity && now - t.at < 600)
      return { type:'status', target:!!active, speech:!!active?.live }
    }
  }

  function prepare(progress = () => {}, signal) {
    return new Promise((resolve, reject) => {
      const aborted = () => new DOMException('录音已取消', 'AbortError')
      if (signal?.aborted) return reject(aborted())
      const worker = new Worker(new URL('./worker.js', document.baseURI), { type:'module' })
      let ready = false, stopped = false, socket, timeline, lastStatus = 0

      function close(error) {
        if (stopped) return
        stopped = true
        document.removeEventListener('tab-dictation:request', request)
        signal?.removeEventListener('abort', abort)
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        worker.terminate()
        timeline = null
        if (!ready) reject(error || aborted())
        if (socket) {
          socket.readyState = 3
          if (error) socket.onerror?.(error)
          socket.onclose?.()
        }
      }

      function abort() { close() }
      const emit = data => socket?.onmessage?.({ data:JSON.stringify(data) })

      function request(event) {
        let input
        try { input = JSON.parse(event.detail) } catch { return }
        if (!timeline || !/^[0-9a-f]{32}$/.test(input?.ticket)) return
        try {
          const response = timeline.query(input.path, input.headers, Date.now())
          document.dispatchEvent(new CustomEvent('tab-dictation.reply.' + input.ticket,
            { detail:JSON.stringify(response) }))
        } catch (error) { close(error) }
      }

      function send(packet) {
        if (stopped) return
        if (packet === 'stop') return close()
        try {
          if (typeof packet === 'string') {
            const settings = JSON.parse(packet)
            if (settings.type === 'vocabulary') timeline.configure(settings)
            return
          }
          const now = Date.now()
          timeline.frame(packet, now)
          if (now - lastStatus >= 200) {
            lastStatus = now
            emit(timeline.status(now))
          }
        } catch (error) { close(error) }
      }

      function connect() {
        if (stopped || socket) throw new Error('识别会话已结束或正在使用。')
        timeline = new Timeline(new Queue(worker))
        socket = { readyState:1, bufferedAmount:0, send, close:abort }
        document.addEventListener('tab-dictation:request', request)
        queueMicrotask(() => {
          if (!stopped) emit({ type:'ready', key:randomKey(), vocabulary:true })
        })
        return socket
      }

      signal?.addEventListener('abort', abort, { once:true })
      worker.onerror = worker.onmessageerror = () => close(new Error('无法启动本地识别。'))
      worker.onmessage = ({ data }) => {
        if (stopped) return
        if (data.type === 'error') return close(new Error(data.message))
        if (data.type === 'progress') progress(data.message)
        if (data.type === 'ready' && !ready) {
          ready = true
          resolve({ connect, close:abort })
        }
        if (data.type === 'result') timeline?.queue.result(data)
      }
      worker.postMessage({ type:'prepare' })
    })
  }

  globalThis.TabDictationBrowser = { prepare }
})()
