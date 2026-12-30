// Browser-only backend for the same 20 ms capture and focus protocol as server.py.
// Sessions stay in this document. Only explicit API mode uploads eligible final audio.
(() => {
  'use strict'
  const engineURL=globalThis.document?.currentScript?.src || globalThis.document?.baseURI
  const RATE = 16000
  const PER_MS = RATE / 1000
  const GAP = 1200, RETAIN = 1800, TTL = 45000
  // Allow every on-time focus report to arrive before recycling unassigned PCM.
  const RECLAIM = GAP + 50
  const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)),
    b => b.toString(16).padStart(2, '0')).join('')

  function vocabulary(input) {
    const terms = [], seen = new Set()
    let remaining = 1024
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
      if (terms.length === 128) break
    }
    return terms
  }

  function hotwordSpans(text, words) {
    const pattern = words.slice().sort((a,b) => b.length-a.length).map(word =>
      (/^[a-z0-9]/i.test(word) ? '(?<![a-z0-9])' : '') +
      word.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') +
      (/[a-z0-9]$/i.test(word) ? '(?![a-z0-9])' : '')).join('|')
    const re = new RegExp(pattern, 'giu')
    re.lastIndex = Math.max(0,text.length-289)
    return Array.from(text.matchAll(re), m => [m.index,m.index+m[0].length])
  }

  function readList(data, limit) {
    if (typeof data !== 'string' || data.length > limit) return []
    try {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
      const items = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes))
      return Array.isArray(items) ? items : []
    } catch { return [] }
  }

  function publicContext(data, manual) {
    const privateTerms = new Set(manual.map(term => term.toLowerCase()))
    return readList(data, 1800).slice(0, 16).filter(term =>
      typeof term === 'string' && /^\p{L}[\p{L}_]{1,23}$/u.test(term) &&
      !privateTerms.has(term.toLowerCase()))
  }

  // Browser SenseVoice has no prompt input. Restore the spelling of recognized
  // terms conservatively, including split letters, without fuzzy substitutions.
  const spellingRules = new WeakMap()
  function compile(terms) {
    const rules = terms.map(term => {
      const letters = Array.from(term)
      const escape = char => char.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
      const pattern = /^[\p{L}\p{M}]{3,}$/u.test(term) ? letters.join('[ \\t]*') : letters.map(escape).join('')
      const latin = /^[a-z0-9]/i.test(term)
      const re = new RegExp((latin ? '(?<![a-z0-9])' : '') + pattern +
        (latin ? '(?![a-z0-9])' : ''), 'giu')
      return {re,term}
    })
    spellingRules.set(terms,rules)
    return rules
  }

  function restore(text, terms) {
    const rules = spellingRules.get(terms) || compile(terms)
    for (const {re,term} of rules) text = text.replace(re, () => term)
    return text
  }

  function join(parts) {
    return parts.reduce((full, part) => {
      const space = /[A-Za-z0-9.,!?:;%)\]]$/.test(full) && /^[A-Za-z0-9(\[]/.test(part)
      return full + (space ? ' ' : '') + part
    }, '')
  }

  function metadata(headers) {
    const tab = headers['X-TD-Tab'], page = headers['X-TD-Page']
    const site = headers['X-TD-Site'], field = headers['X-TD-Field']
    const info = {}
    const origin = headers['X-TD-Origin']
    if (typeof origin === 'string' && /^https?:\/\/(?:[a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])(?::[0-9]{1,5})?$/.test(origin))
      info.origin = origin
    if (typeof tab === 'string' && /^[0-9a-f]{16}$/.test(tab)) info.tab = tab
    if (typeof page === 'string' && /^[0-9a-f]{32}$/.test(page)) info.page = page
    if (typeof site === 'string' && /^(?:[a-z0-9.-]{1,253}|\[[a-f0-9:]{2,45}\])$/i.test(site)) info.site = site
    if (['input', 'textarea', 'rich'].includes(field)) info.field = field
    return info
  }

  function isVoiced(samples) {
    let energy = 0
    for (const v of samples) energy += v * v
    return energy > .012 ** 2 * samples.length
  }

  class Target {
    constructor(start, cursor, id, emit, headers) {
      this.id = id
      this.emit = emit
      this.orphan = !headers
      this.meta = headers ? metadata(headers) : {}
      this.blocked = !!headers?.['X-TD-Mode']
      this.history = new Map()
      this.written = this.finalized = 0
      this.delivered = ''
      this.reason = this.orphan ? 'no-target' : 'waiting'
      this.start = this.at = start
      this.cursor = cursor
      this.limit = Infinity
      this.privateUntil = 0
      this.released = this.closed = false
      this.version = this.jobs = 0
      this.results = []
      this.speechTimes = []
      this.page = this.words = []
      this.manual = 0
      this.live = false
      this.chunks = []
      this.length = this.voiced = this.silent = 0
    }

    // Only the trusted microphone page receives these snapshots. Never add
    // transcripts, context or destination metadata to another target's reply.
    report() {
      if (!this.version || this.blocked || this.discarded) return
      const text = join(this.results)
      const times = this.speechTimes.filter(Boolean)
      this.emit({ type:'log', target:this.id, start:this.start, version:this.version,
        focusStart:this.orphan ? undefined : this.start,
        focusEnd:!this.orphan && (this.released || this.closed) ? this.at : undefined,
        recognizedAt:this.recognizedAt, speechStart:times[0]?.start, speechEnd:times.at(-1)?.end,
        segments:times.map(({start,end,confidence})=>({start,end,confidence})),
        ...this.meta, sentences:this.results.filter(Boolean), text, delivered:this.delivered,
        reason:this.reason, done:this.closed && !this.jobs, context:this.context,
        homophones:this.context?.filter(w => this.phonetic?.includes(w)),
        finalized:this.results.slice(0, this.finalized).filter(Boolean).length })
    }

    acknowledge(headers) {
      if (this.blocked || this.orphan || ['edited','cancelled'].includes(this.reason)) return
      const reason = headers['X-TD-Reason']
      const raw = headers['X-TD-Written'], size = headers['X-TD-Length']
      const terminal = reason === 'edited' || reason === 'cancelled'
      const valid = n => typeof n === 'string' && /^[0-9]{1,10}$/.test(n)
      if (valid(raw) && Number(raw) < this.written) return
      if (valid(raw) && valid(size) && this.history.has(Number(raw))) {
        const version = Number(raw)
        // Never fabricate a receipt for a result the editor did not retrieve.
        // Lengths count UTF-16 code units, without an unmatched high surrogate.
        const delivered = this.history.get(version).slice(0, Number(size)).replace(/[\uD800-\uDBFF]$/, '')
        if (version > this.written || delivered.length > this.delivered.length) {
          this.written = version
          this.delivered = delivered
          this.reason = delivered ? 'written' : 'cancelled'
        } else if (!terminal) return
      } else if (!terminal) return
      if (terminal) this.reason = reason
      this.report()
    }

    // Each detector starts empty. No pre-roll can come from any other field.
    feed(samples, queue, left) {
      if (!queue.finishing && !queue.remote && !queue.speaker && !this.blocked &&
          !this.discarded && (this.orphan || (this.meta.field && this.meta.tab && this.meta.page))) {
        queue.caption?.(samples, left, this.orphan)
      }
      const voiced = isVoiced(samples)
      if (!this.length) this.sampleStart = left
      this.sampleEnd = left + samples.length
      this.chunks.push(samples)
      this.length += samples.length
      // Frame offsets are epoch sample positions, including a clipped first
      // or last frame. Exclude pre-roll, trailing silence and worker latency.
      if (voiced) {
        if (!this.live && !this.voiced) this.speechStart = Math.round(left / PER_MS)
        this.speechEnd = Math.round((left + samples.length) / PER_MS)
      }
      if (!this.live) {
        while (this.length > RATE * .30) {
          const removed = this.chunks.shift().length
          this.length -= removed
          this.sampleStart += removed
        }
        this.voiced = voiced ? this.voiced + samples.length : 0
        if (this.voiced < RATE * .04) return
        this.live = true
        this.results.push('')
        this.nextDraft = this.length + RATE * (queue.draftInterval || .28)
      }
      this.silent = voiced ? 0 : this.silent + samples.length
      const hold = !queue.finishing && !queue.remote && !queue.speaker &&
        globalThis.otojiTurn?.hold(this, queue.endpointSamples)
      if ((!hold && this.silent >= queue.endpointSamples) || this.length >= RATE * 12) {
        this.finish(queue)
      } else if (!queue.finishing && !queue.remote && !queue.speaker && this.length >= this.nextDraft && !this.jobs && !queue.busy) {
        this.nextDraft = this.length + RATE * (queue.draftInterval || .6)
        queue.push(this, false)
      }
    }

    finish(queue) {
      globalThis.otojiTurn?.reset(this)
      if (this.live) queue.push(this, true)
      this.live = false
      this.chunks = []
      this.length = this.voiced = this.silent = 0
    }

    snapshot(since) {
      const text = this.version > since ? join(this.results) : null
      if (text !== null) {
        this.history.set(this.version, text)
        if (this.history.size > 8) this.history.delete(this.history.keys().next().value)
      }
      return { version:this.version, text, finalLength:join(this.results.slice(0,this.finalized)).length,
        done:this.closed && !this.jobs, closed:this.closed, failed:false,
        hotwordSpans:text && this.words.length ? hotwordSpans(text,this.words) : undefined,
        hotwordCount:this.words.length, manual:this.manual, speech:this.live, refining:this.jobs > 0 && !this.live }
    }
  }

  const PREVIEW_SAMPLES = RATE * 4

  // A rolling window can open mid-word and revise the last few words of the
  // previous preview. Match whole words or individual CJK characters, retaining
  // the original punctuation and spelling outside the overlapping region.
  function previewTokens(text) {
    const tokens = []
    const parts = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{M}\p{N}])+/gu
    for (const part of text.matchAll(parts))
      tokens.push({key:part[0].normalize('NFKC').toLowerCase(), index:part.index})
    return tokens
  }

  function mergePreview(previous, tail) {
    if (!previous) return tail
    const left = previewTokens(previous).slice(-96)
    const right = previewTokens(tail).slice(0,96)
    let best = 0, merged = previous
    // Prefer the longest anchor and then the one nearest the old suffix.
    // Ignore up to two clipped tokens at the start of a moving window.
    for (let j = 0; j < Math.min(3,right.length); j++) {
      for (let i = left.length - 1; i >= 0; i--) {
        let n = 0
        while (i+n < left.length && j+n < right.length && left[i+n].key === right[j+n].key) n++
        if (n <= best || left.length - i - n > 2) continue
        if (n === 1 && (j || i + 1 !== left.length)) continue
        best = n
        merged = previous.slice(0,left[i].index) + tail.slice(right[j].index)
      }
    }
    // A weak alignment must not append a duplicate phrase or drop the prefix.
    // The authoritative job will still decode every sample of this utterance.
    return merged
  }

  // Only a single decoding job is in flight. Final jobs survive a tab switch,
  // and interim jobs are skipped whenever the worker is already busy.
  let verificationId = 0
  class Queue {
    constructor(worker, speaker, emit, caption) {
      this.caption = caption
      this.worker = worker
      this.remoteSpeaker = speaker?.remote === true
      this.remote = worker.remote === true || this.remoteSpeaker
      this.speaker = speaker
      this.emit = emit
      this.endpointSamples = 200 * PER_MS
      this.waiting = []
      this.busy = null
      this.id = 0
      if (speaker) {
        this.onVerification = ({data}) => {
          if (data?.type === 'verified') this.decide(data.id,data.ok === true)
          else if (data?.type === 'error') this.decide(data.id ?? this.busy?.verification,false)
        }
        this.onFailure = () => this.decide(this.busy?.verification,false)
        speaker.addEventListener('message',this.onVerification)
        speaker.addEventListener('error',this.onFailure)
        speaker.addEventListener('messageerror',this.onFailure)
      }
    }

    dispose() {
      if (this.remote) {
        clearTimeout(this.hold)
        this.busy = null
        this.waiting.length = 0
      }
      if (!this.speaker) return
      clearTimeout(this.timeout)
      this.speaker.removeEventListener('message',this.onVerification)
      this.speaker.removeEventListener('error',this.onFailure)
      this.speaker.removeEventListener('messageerror',this.onFailure)
      this.busy = null
      this.waiting.length = 0
    }

    push(target, final) {
      if (this.remote && (!final || target.orphan || target.blocked ||
          !target.meta.field || !target.meta.tab || !target.meta.page)) return
      // After capture ends only the bounded timeline tail remains. Never
      // discard already queued results to make room for its last finals.
      if (!this.finishing && this.waiting.length >= 8) throw new Error('识别队列已满，请重新开启麦克风。')
      // Keep the full target buffer intact for final correction. Copy from
      // the tail, including only the needed suffix of the boundary frame.
      const length = final ? target.length : Math.min(target.length, PREVIEW_SAMPLES)
      const rolling = length < target.length
      const samples = new Float32Array(length)
      let remaining = length
      for (let i = target.chunks.length - 1; remaining > 0; i--) {
        const chunk = target.chunks[i]
        const count = Math.min(chunk.length,remaining)
        remaining -= count
        samples.set(count === chunk.length ? chunk : chunk.subarray(-count),remaining)
      }
      target.jobs++
      // Freeze the voiced range with its PCM so a delayed result cannot
      // acquire timing from the following sentence on the same target.
      const speech = {start:target.speechStart, end:target.speechEnd}
      const index = target.results.length - 1
      this.waiting.push({ target, index, samples, final, rolling, speech, words:target.words, names:target.names, start:target.sampleStart, end:target.sampleEnd,
        // Only a negotiated incremental decoder learns the utterance range.
        ...(this.worker?.incremental === true && {stream:{key:target.id + ':' + index, start:target.sampleStart, end:target.sampleEnd}}) })
      this.next()
    }

    next() {
      if (!this.worker || this.busy || !this.waiting.length) return
      this.busy = this.waiting.shift()
      if (this.speaker && !this.remoteSpeaker) {
        this.verify()
        if (this.remote || !this.busy) return
      }
      this.decode()
    }

    verify() {
      // Both workers receive the same final utterance. Keep the original
      // available for ASR until the verifier has approved this exact job.
      const id = this.busy.verification = ++verificationId
      const copy = this.busy.samples.slice()
      this.timeout = setTimeout(() => this.decide(id,false),8000)
      try { this.speaker.postMessage({type:'verify',id,samples:copy},[copy.buffer]) }
      catch { this.decide(id,false) }
    }

    decode() {
      const job = this.busy
      const {samples,final,target,end} = job
      if (this.remote) {
        // A delayed focus change can shorten a previously confirmed interval.
        // Wait through the same grace period used for local gap recovery and
        // reject the whole job if its trailing samples lost assignment.
        const wait = Math.ceil(end / PER_MS) + RECLAIM - Date.now()
        if (wait > 0) {
          this.hold = setTimeout(() => { if (this.busy === job) this.decode() },wait)
          return
        }
        if (target.discarded || target.blocked || ['cancelled','edited'].includes(target.reason) ||
            job.start < target.privateUntil || end > Math.min(target.at,target.limit) * PER_MS) {
          samples.fill(0)
          target.jobs--
          this.busy = null
          return this.next()
        }
        // A remote verifier is itself an upload, even with local ASR. On
        // approval recheck masks against the same absolute deadline.
        if (this.remoteSpeaker && job.allowed !== true) return this.verify()
      }
      const packet={type:'decode',id:++this.id,samples,final}
      if(!this.remote && job.names?.length)packet.names=job.names
      if(job.stream && this.worker.incremental === true)packet.stream=job.stream
      job.decodeAt=globalThis.performance?.now()
      if(final)job.audioMs=samples.length/16
      this.worker.postMessage(packet,[samples.buffer])
    }

    decide(id,ok) {
      const job = this.busy
      if (!job || job.verification === undefined || id !== job.verification || job.allowed !== undefined) return
      clearTimeout(this.timeout)
      job.allowed = ok
      if (!ok) delete job.text
      this.emit({type:'speaker',ok})
      if (this.busy !== job) return
      if (this.remote) {
        if (ok) return this.decode()
        job.samples.fill(0)
        return this.complete()
      }
      if (job.decoded) this.complete()
    }

    result({ id, text, confidence, whole }) {
      const job = this.busy
      if (!job || id !== this.id || job.decoded) return
      // A streamed draft is the whole utterance so far, not a rolling tail.
      job.whole = whole === true
      job.elapsedMs=globalThis.performance?.now()-job.decodeAt
      // Include all draft work, even unchanged drafts. Measuring only the
      // incremental tail would credit the entire utterance to one short flush.
      if(Number.isFinite(job.elapsedMs)){
        const costs=job.target.decodeCosts ??= new Map()
        job.elapsedMs+=(costs.get(job.index) || 0)
        if(job.final)costs.delete(job.index)
        else costs.set(job.index,job.elapsedMs)
      }
      if(job.final && job.speech && Number.isFinite(confidence))job.speech.confidence=confidence
      job.decoded = true
      if (job.allowed !== false) job.text = text
      if (!this.speaker || job.allowed !== undefined) this.complete()
    }

    // Wall-clock timing of changed nonempty drafts per utterance. Numbers
    // only: no text, audio or destination leaves through this event.
    draft(target, index) {
      const now = Date.now()
      const drafts = target.drafts ??= new Map()
      const d = drafts.get(index)
      if (!d) {
        drafts.set(index, {first:now, last:now, gaps:[]})
        if (drafts.size > 16) drafts.delete(drafts.keys().next().value)
      } else {
        d.gaps.push(now - d.last)
        d.last = now
      }
    }

    timing(target, index, speech, audioMs, elapsedMs) {
      const d = target.drafts?.get(index)
      target.drafts?.delete(index)
      if (this.remote || !speech || !Number.isFinite(speech.start) || !Number.isFinite(speech.end)) return
      const now = Date.now()
      const gaps = d?.gaps.slice().sort((x,y) => x-y)
      const gap = gaps?.length ? gaps[gaps.length >> 1] : null
      this.emit({type:'stream-metrics', firstDraftMs:d ? Math.max(0,d.first - speech.start) : null,
        draftGapMs:gap, finalMs:Math.max(0,now - speech.end), drafts:d ? d.gaps.length + 1 : 0,
        audioMs:audioMs ?? null, elapsedMs:elapsedMs > 0 ? elapsedMs : null})
    }

    complete() {
      const { target, index, words, final, rolling, whole, speech, text, allowed, audioMs, elapsedMs } = this.busy
      this.busy = null
      target.jobs--
      // Drain both workers before advancing so even rapid failures cannot
      // build up unbounded decodes. Rejections must not repeat an earlier log.
      if (this.speaker && !allowed) return this.next()
      if ((text || final) && !target.discarded) {
        if(final && text && elapsedMs>0)this.emit({type:'local-speed',audioMs,elapsedMs})
        // Even an empty final supersedes the preview. Never promote draft
        // words rejected by the full decode into an automatic send.
        const recognized = restore(text || '', words)
        const next = rolling && !whole ? mergePreview(target.results[index], recognized) : recognized
        target.speechTimes[index] = next ? speech : undefined
        if (next !== target.results[index]) {
          if (!final && next) this.draft(target, index)
          target.results[index] = next
          target.version++
          if (target.reason === 'written') target.reason = 'waiting'
        }
      }
      if (final) this.timing(target, index, speech, audioMs, elapsedMs)
      // The serial worker finishes final jobs in utterance order.
      if (final) {
        target.finalized = index + 1
        target.recognizedAt = Date.now()
      }
      target.report()
      this.next()
    }
  }

  class Timeline {
    constructor(queue, emit) {
      this.queue = queue
      this.emit = emit
      this.polish = false
      this.orphan = null
      this.orphanId = 0
      this.frames = []
      this.targets = new Map()
      this.lateMasks = new Map()
      this.lastFrame = this.lastStart = 0
      this.manual = []
      this.names = []
      this.context = false
    }

    setPolish(enabled) {
      this.polish = enabled === true
      if (!this.polish) {
        for (const target of this.targets.values()) {
          if (target.context) {
            target.context = undefined
            target.report()
          }
        }
      }
    }

    configure({ manual, context, bindingCount }) {
      this.manual = vocabulary(manual)
      // Bound the name prefix before vocabulary filtering so a dropped name
      // cannot promote a custom term into the decoder prompt.
      this.names = Array.isArray(manual) && Number.isSafeInteger(bindingCount) && bindingCount>0
        ? vocabulary(manual.slice(0,Math.min(bindingCount,128))) : []
      // Retract names even from captured jobs that have not reached the
      // decoder yet. Never add a new binding to an older recording.
      const allowed=new Set(this.names)
      for(const job of this.queue.waiting)if(job.names)job.names=job.names.filter(name=>allowed.has(name))
      if(this.queue.busy?.names)this.queue.busy.names=this.queue.busy.names.filter(name=>allowed.has(name))
      if(this.orphan)this.applyNames(this.orphan)
      this.context = context === true
      for (const t of this.targets.values()) {
        if (t.blocked) continue
        if (!this.context) t.page = []
        if (t.context) {
          const manualTerms = new Set(this.manual.map(s => s.toLowerCase()))
          const filtered = this.context ? t.context.filter(s => !manualTerms.has(s.toLowerCase())) : undefined
          if (!filtered || filtered.length !== t.context.length) {
            t.context = filtered
            t.report()
          }
        }
        if (!t.released && !t.closed) {
          t.names = this.names
          t.words = vocabulary([...this.manual, ...t.page])
          t.manual = this.manual.length
        }
      }
    }

    query(path, headers, now) {
      if (path !== '/tick' && path !== '/release') return { status:404 }
      const key = headers?.['X-TD-Target']
      const mode = headers?.['X-TD-Mode']
      if (typeof key !== 'string' || !/^[0-9a-f]{32}$/.test(key) ||
          (mode && !['sensitive','paused'].includes(mode))) return { status:400 }
      const [start, at, since] = ['Start','At','Version'].map(name => Number(headers['X-TD-' + name]))
      if (![start, at, since].every(Number.isSafeInteger) || start < 0 || since < 0 ||
          start > at || at > now + 60) return { status:410 }
      this.expire(now)
      let target = this.targets.get(key)
      if (this.queue.remote && (mode || target?.blocked)) {
        // A protected release may overtake a regular target or arrive after
        // both adjacent destinations. Check the entire PCM, including pre-roll.
        for (const old of this.targets.values()) {
          if (old.blocked) continue
          if (old.start <= start) old.limit = Math.min(old.limit,start)
          else if (old.start < at) old.privateUntil = Math.max(old.privateUntil || 0,at * PER_MS)
        }
      }
      if (!target) {
        // A release can outrun the first heartbeat on the other mailbox. A
        // late protected interval still masks the pending log, never the new
        // editor. Don't give an obsolete request a destination or transcript.
        if (mode && start < this.lastStart) {
          const previous = this.lateMasks.get(key)
          if (previous && previous.lo !== start * PER_MS) return { status:410 }
          const limit = previous?.limit ??
            Array.from(this.targets.values()).find(t => t.start > start)?.start ?? this.lastStart
          // A release can trim a provisional mask, never a confirmed prefix.
          const confirmed = Math.max(previous?.confirmed ?? start, Math.min(at, limit))
          const released = previous?.released || path === '/release'
          const until = released ? confirmed : limit
          if (now - until > RETAIN) this.lateMasks.delete(key)
          else {
            if (!previous && this.lateMasks.size >= 80) throw new Error('保护区间过多，已关闭听写。')
            this.lateMasks.set(key, {lo:start * PER_MS, hi:until * PER_MS, limit, confirmed, released})
          }
          return { status:410 }
        }
        if (this.targets.size >= 80) {
          for (const [id, t] of this.targets)
            if (t.closed && !t.jobs && !t.version &&
                (t.at === t.start || now - t.at > RETAIN)) this.targets.delete(id)
        }
        if (mode && this.targets.size >= 80) throw new Error('保护区间过多，已关闭听写。')
        if (this.targets.size >= 80 || start < this.lastStart || (!mode && now - start > GAP)) return { status:410 }
        let cursor = start * PER_MS
        for (const old of this.targets.values()) {
          // Never replay samples consumed before a delayed focus event arrived.
          cursor = Math.max(cursor, old.cursor)
          old.limit = Math.min(old.limit, start)
          if (old.blocked && !old.closed) {
            old.at = start
            old.closed = old.released = old.clipped = true
          } else old.at = Math.min(old.at, start)
        }
        this.lastStart = start
        target = new Target(start, cursor, key, this.emit, headers)
        this.targets.set(key, target)
      }
      if (target.start !== start || (mode && !target.blocked)) return { status:410 }
      // A release may be repeated to acknowledge a late revision after the
      // recognizer has finished. It must never restart or extend that target.
      if (!target.blocked && this.polish && this.context && target.meta.page) {
        target.phonetic = publicContext(headers['X-TD-Hints'] || '', this.manual)
        if (headers['X-TD-Context'] !== undefined) {
          const terms = publicContext(headers['X-TD-Context'], this.manual)
          if (JSON.stringify(terms) !== JSON.stringify(target.context)) {
            target.context = terms
            target.report()
          }
        }
      }
      target.acknowledge(headers)
      if (target.blocked) {
        if (!target.closed) {
          target.at = Math.max(target.at, at)
          target.cursor = Math.max(target.cursor, target.at * PER_MS)
          if (path === '/release') target.closed = target.released = true
        } else if (target.clipped && path === '/release') {
          // Keep the confirmed prefix, but honour a delayed exact release.
          target.at = Math.min(target.at, at)
          target.clipped = false
        }
      } else if (!target.released && !target.closed) {
        const raw = headers['X-TD-Words']
        // Preserve the immutable list between heartbeats. An in-flight
        // decode keeps the exact spelling rules it started with.
        if (!target.configured || (this.context && raw)) {
          if (this.context && raw) target.page = vocabulary(readList(raw, 2400))
          target.names = this.names
          target.words = vocabulary([...this.manual, ...target.page])
          target.manual = this.manual.length
          target.configured = true
        }
        const end = Math.min(at, target.limit)
        if (end - target.at > GAP) target.released = true
        else {
          target.at = Math.max(target.at, end)
          target.released = path === '/release' || end === target.limit
        }
        this.deliver(target)
      }
      return { status:200, body:{...target.snapshot(since), polish:this.polish} }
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
      this.recover(now)
    }

    deliver(target, close = false) {
      const until = target.at * PER_MS
      for (const { lo, hi, samples } of this.frames) {
        const left = Math.max(target.cursor, lo)
        const right = Math.min(hi, until)
        if (right > left) {
          target.feed(samples.subarray(left - lo, right - lo), this.queue, left)
          target.cursor = right
        }
        if (hi >= until) break
      }
      if (close || (target.released && this.lastFrame >= until)) {
        target.finish(this.queue)
        target.closed = true
        target.report()
      }
    }

    // Retire frames only after the focus-report window. Regular targets own
    // their confirmed samples. A sensitive or paused target masks the whole
    // interval, even beyond its last heartbeat. Gaps never enter targets.
    recover(now) {
      const through = (now - RECLAIM) * PER_MS
      if (!this.frames.length || this.frames[0].hi > through) return
      const first = this.frames[0].lo
      const spans = []
      for (const [key, span] of this.lateMasks) {
        if (span.hi <= first) this.lateMasks.delete(key)
        else spans.push(span)
      }
      for (const target of this.targets.values()) {
        const lo = target.start * PER_MS
        if (lo >= through) break
        if (!target.blocked && !target.closed && target.cursor < through && target.at * PER_MS > first) {
          this.deliver(target)
        }
        const hi = target.blocked && !target.closed ? Infinity : Math.max(target.cursor, target.at * PER_MS)
        if (hi > first) spans.push({lo, hi})
      }
      spans.sort((a, b) => a.lo - b.lo)
      while (this.frames[0]?.hi <= through) {
        const frame = this.frames[0]
        let cursor = frame.lo
        for (const {lo:begin, hi:end} of spans) {
          if (begin >= frame.hi) break
          if (end <= cursor || end <= begin) continue
          if (cursor < begin) this.logOnly(frame, cursor, begin)
          this.closeOrphan()
          cursor = Math.min(frame.hi, end)
          if (cursor === frame.hi) break
        }
        if (cursor < frame.hi) this.logOnly(frame, cursor, frame.hi)
        this.frames.shift()
      }
    }

    applyNames(t) {
      // No focus tick ever arrives for an unassigned voice command.
      // Page terms from a previous destination must not follow it.
      t.names=this.names
      t.words=this.manual
      t.manual=this.manual.length
    }

    logOnly(frame, left, right) {
      if (this.queue.remote) return
      if (this.orphan && this.orphan.cursor !== left) this.closeOrphan()
      const t = this.orphan ??= new Target(Math.floor(left / PER_MS), left,
        'no-target-' + ++this.orphanId, this.emit)
      if(!t.names)this.applyNames(t)
      t.feed(frame.samples.subarray(left - frame.lo, right - frame.lo), this.queue, left)
      t.cursor = right
      if (!t.live && !t.results.length) t.start = Math.floor((right - t.length) / PER_MS)
      if (!t.live && t.results.length) this.closeOrphan()
    }

    closeOrphan() {
      const t = this.orphan
      if (!t) return
      this.orphan = null
      t.finish(this.queue)
      t.closed = true
      t.report()
    }

    expire(now) {
      for (const [id, t] of this.targets) {
        // A missing heartbeat may not turn a sensitive or paused interval
        // into loggable audio. Only a release or newer focus ends its mask.
        if (t.blocked && !t.closed) continue
        const age = now - t.at
        if (!t.closed && (age > GAP || (t.released && age > 300))) this.deliver(t, true)
        if (age > TTL) {
          t.discarded = true
          this.targets.delete(id)
        }
      }
    }

    finishCapture() {
      if (this.queue.finishing) return
      this.queue.finishing = true
      // Drain only confirmed intervals to editors. Keep protected intervals
      // masked and let the existing local-only gap policy handle the tail.
      for (const t of this.targets.values()) {
        if (!t.blocked && !t.closed) this.deliver(t, true)
      }
      this.recover(Infinity)
      this.closeOrphan()
    }

    settled() {
      return !this.queue.busy && !this.queue.waiting.length && !this.orphan?.live &&
        !Array.from(this.targets.values()).some(t => t.live || t.jobs)
    }

    // Reclaim unassigned speech even when the upstream silence gate has
    // stopped sending frames. Never unload a pending verification or decode.
    canSleep(now) {
      this.recover(now)
      if (this.frames.some(frame => isVoiced(frame.samples))) return false
      const idle = now * PER_MS - this.lastFrame
      if (idle > Math.max(RECLAIM * PER_MS, this.queue.endpointSamples)) {
        this.closeOrphan()
        for (const target of this.targets.values()) {
          // Clear pre-roll too, so wake cannot combine two isolated sounds.
          if (target.length) target.finish(this.queue)
        }
      }
      return this.settled()
    }

    status(now) {
      const active = Array.from(this.targets.values()).find(t =>
        !t.blocked && !t.closed && !t.released && t.limit === Infinity && now - t.at < 600)
      return { type:'status', target:!!active, route:active?.id || '', speech:!!active?.live }
    }
  }

  // deviceMemory is a rounded capacity hint, not free RAM. Measured browser
  // working set peaked above 2 GiB for Qwen. Leave room for the OS and tabs
  // on smaller devices. Chromium's optional JS heap counters don't include
  // all worker/GPU allocations, so only treat near exhaustion as pressure.
  function memoryConstrained() {
    try {
      const capacity = globalThis.navigator?.deviceMemory
      if (Number.isFinite(capacity) && capacity > 0 && capacity <= 4) return true
    } catch { /* device hints unavailable */ }
    try {
      const heap = globalThis.performance?.memory
      const limit = heap?.jsHeapSizeLimit, used = heap?.usedJSHeapSize
      return Number.isFinite(limit) && limit > 0 && Number.isFinite(used) &&
        used >= limit * .85 && limit - used < 512 * 1024 * 1024
    } catch { return false }
  }

  // Read keys only. Opening the menu must never download or deserialize
  // weights. Keep these exact paths in sync with the three worker loaders.
  const qwenRoot = 'https://huggingface.co/kaptionai/qwen3-asr-web/resolve/bdd2056418e91a341c4a4915472e1aafc8e09ede/'
  const senseRoot = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'
  const whisperSpec=(name,mb,revision,precision='quantized')=>({
    mb,cache:'otoji-'+name+'-v1',
    urls:['tokenizer.json','onnx/encoder_model_'+precision+'.onnx','onnx/decoder_model_merged_'+precision+'.onnx']
      .map(file=>'https://huggingface.co/Xenova/'+name.replace(/-gpu$/,'')+'/resolve/'+revision+'/'+file)
  })
  const models = {
    'whisper-tiny-gpu':whisperSpec('whisper-tiny-gpu',75,'5332fcc35e32a33b86612b9a57a89be7906102b1','fp16'),
    'whisper-tiny':whisperSpec('whisper-tiny',41,'5332fcc35e32a33b86612b9a57a89be7906102b1'),
    'whisper-base':whisperSpec('whisper-base',76,'64da57285918e20ea79ea5c88eed7197933abaa8'),
    qwen:{mb:624, cache:'otoji-qwen3-asr-v1', urls:[
      'decoder_weights.q4f16.data','embed_scales.f32.bin','embed_tokens.int8.bin',
      'mel_filters.json','prompt_config.json','tokenizer.json','decoder.gqa-q4f16.onnx','encoder.int4f16.onnx'
    ].map(file => qwenRoot+file)},
    lite:{mb:228, cache:'otoji-models-v1', urls:[senseRoot+'model.int8.onnx',senseRoot+'tokens.txt']},
    campp:{mb:28, cache:'otoji-campp-v1', urls:[
      'https://huggingface.co/Luigi/campplus-zh-en-onnx/resolve/aa79cf9b8628a46ca362bf9bf7cde226a470a282/campplus_zh_en_fp32.onnx'
    ]}
  }
  const decoders = new Map()
  const speakerOwner = {}
  function setSpeakerLoaded(state) {
    if (state === true || state === 'loading') decoders.set(speakerOwner,{mode:'campp',loaded:state===true})
    else decoders.delete(speakerOwner)
  }
  async function cacheEntries(model) {
    if (!await caches.has(model.cache)) return {urls:[]}
    const cache = await caches.open(model.cache)
    const keys = new Set((await cache.keys()).map(request=>request.url))
    return {cache, urls:model.urls.filter(url=>keys.has(url)), keys}
  }
  async function modelStatus() {
    const entries = await Promise.all(Object.entries(models).map(async ([mode,spec])=>{
      let downloaded = null, partial = false
      try {
        const {urls} = await cacheEntries(spec)
        downloaded = urls.length === spec.urls.length
        partial = !downloaded && urls.length>0 && (mode !== 'lite' || urls.includes(spec.urls[0]))
      } catch { /* disabled or unavailable storage */ }
      const owners = Array.from(decoders.values()).filter(row=>row.mode===mode)
      return [mode,{mb:spec.mb, downloaded, partial,
        loaded:owners.some(row=>row.loaded), loading:owners.some(row=>!row.loaded)}]
    }))
    return Object.fromEntries(entries)
  }
  async function deleteModel(mode) {
    if (typeof mode !== 'string' || !Object.hasOwn(models,mode)) return false
    const inUse = () => Array.from(decoders.values()).some(row=>row.mode===mode)
    if (inUse()) return false
    try {
      const {cache,urls,keys} = await cacheEntries(models[mode])
      if (inUse()) return false
      // Preserve the shared vocabulary if the graph's full-precision model is cached.
      const owned = urls.filter(url=>!(url===senseRoot+'tokens.txt' && keys.has(senseRoot+'model.onnx')))
      return (await Promise.all(owned.map(url=>cache.delete(url)))).every(Boolean)
    } catch { return false }
  }

  // Keep each model and precision pinned to its own loopback service.
  const nativeModels = new Map([
    ['native', {port:17866,model:'Whisper Small'}],
    ['native-qwen', {port:17869,model:'Qwen3-ASR 0.6B'}],
    ['native-qwen-q4', {port:17870,model:'Qwen3-ASR 0.6B Q4'}],
    ['native-qwen-17-q4', {port:17871,model:'Qwen3-ASR 1.7B Q4'}]
  ])
  // A local decoder has the worker interface but no provider URL, token or fallback.
  // With {incremental:true}, and only if /health advertises stream:1, drafts
  // and finals of one utterance share a /stream session that receives each
  // sample once (native-qwen/STREAMING.md). Any failure decodes the final
  // PCM once via /decode; every decode id gets exactly one reply.
  function nativeDecoder(mode='native', {incremental=false}={}) {
    if(!nativeModels.has(mode))throw Error('未知本机模型')
    const {port,model}=nativeModels.get(mode)
    const controller=new AbortController()
    const base='http://127.0.0.1:'+port
    const sessions=new Map()
    let ready=false, negotiated=false
    const options=(timeout,signal=controller.signal)=>({credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)])})
    const pcm16=samples=>Int16Array.from(samples,n=>Math.max(-32768,Math.min(32767,Math.round(n*32768))))
    const sessionId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
    function cancel(key){
      const session=sessions.get(key)
      sessions.delete(key)
      if(!session?.id)return
      // Best effort and independent of the aborted decoder signal. The
      // service also expires abandoned sessions.
      fetch(base+'/stream/cancel?session='+session.id,{...options(2000,new AbortController().signal),method:'POST',
        headers:{'Content-Type':'application/octet-stream'},body:new Uint8Array(0)}).catch(()=>{})
    }
    async function legacy(samples){
      const response=await fetch(base+'/decode',{...options(30000),method:'POST',
        headers:{'Content-Type':'application/octet-stream'},body:pcm16(samples)})
      const data=await response.json()
      if(!response.ok || typeof data?.text!=='string' || data.text.length>8192)throw Error()
      return data.text.trim()
    }
    // Returns the whole-utterance text, or undefined to use the legacy path.
    async function stream(samples,final,{key,start,end}){
      if(typeof key!=='string' || ![start,end].every(Number.isSafeInteger) || end-start<samples.length)return
      const from=end-samples.length
      let session=sessions.get(key)
      if(!session){
        // A session must begin at the first sample of the utterance. A final
        // without earlier drafts is a single complete decode.
        if(final || from!==start)return
        for(const old of sessions.keys())if(sessions.size>=8)cancel(old)
        session={id:sessionId(),seq:0,sent:start,text:''}
        sessions.set(key,session)
      }
      if(session.broken){
        if(final)sessions.delete(key)
        return
      }
      const offset=session.sent-from
      // A gap (skipped drafts beyond the window) or rewind cannot be streamed.
      if(offset<0 || session.sent>end || (final && from!==start)){
        cancel(key)
        if(!final)sessions.set(key,{broken:true})
        return
      }
      const fresh=samples.subarray(offset)
      if(!fresh.length && !final)return session.text
      try{
        const url=base+'/stream?session='+session.id+'&seq='+session.seq+'&offset='+(session.sent-start)+(final?'&final=1':'')
        const body=pcm16(fresh)
        session.seq++
        session.sent=end
        const response=await fetch(url,{...options(30000),method:'POST',headers:{'Content-Type':'application/octet-stream'},body})
        const data=await response.json()
        if(!response.ok || typeof data?.text!=='string' || data.text.length>8192 || data.final!==final)throw Error()
        session.text=data.text.trim()
        if(final)sessions.delete(key)
        return session.text
      }catch(error){
        if(controller.signal.aborted)throw error
        cancel(key)
        if(!final)sessions.set(key,{broken:true})
        // A failed draft changes nothing; the final still decodes every sample.
        return final?undefined:''
      }
    }
    return {
      get incremental(){return incremental===true && negotiated},
      terminate(){
        for(const key of [...sessions.keys()])cancel(key)
        controller.abort()
      },
      async postMessage({type,id,samples,final,stream:range}){
        if(controller.signal.aborted)return
        try{
          if(type==='prepare'){
            ready=negotiated=false
            const init=options(8000)
            const response=await fetch(base+'/health',init)
            const data=await response.json()
            if(!response.ok || data?.ok!==true || data.service!=='otoji-native' || data.gpu!=='Metal' ||
              data.model!==model)throw Error()
            if(mode!=='native' && data.prepare===true){
              const warm=await fetch(base+'/prepare',{...init,method:'POST',body:new Uint8Array(0),
                headers:{'Content-Type':'application/octet-stream'},
                signal:AbortSignal.any([controller.signal,AbortSignal.timeout(mode.endsWith("-q4")?90000:30000)])})
              if(!warm.ok || (await warm.json()).ok!==true)throw Error()
            }
            negotiated=data.stream===1
            ready=true
            if(!controller.signal.aborted)this.onmessage?.({data:{type:'ready'}})
          }else if(type==='decode' && ready){
            let text=this.incremental && range ? await stream(samples,final===true,range) : undefined
            const whole=text!==undefined
            if(!whole)text=await legacy(samples)
            samples.fill(0)
            if(!controller.signal.aborted)this.onmessage?.({data:{type:'result',id,text,...(whole&&{whole})}})
          }
        }catch{
          samples?.fill?.(0)
          if(!controller.signal.aborted)this.onmessage?.({data:{type:'error',message:'本机 Metal 识别不可用，请检查 Otoji 本机服务及浏览器本地网络权限。'}})
        }
      }
    }
  }

  async function prepare(progress = () => {}, signal, model = 'auto', options = {}) {
    if (nativeModels.has(model)) return startWorker(progress,signal,model,nativeDecoder(model,{incremental:options?.incremental===true}))
    if (typeof model==='string' && model.startsWith('native-')) throw Error('未知本机模型')
    if (model === 'qwen' || model === 'lite' || model === 'whisper-tiny' || model === 'whisper-base' || model === 'whisper-tiny-gpu') return startWorker(progress, signal, model)
    if (model === 'auto') {
      if (memoryConstrained()) {
        progress('可用内存可能不足，自动选择 SenseVoice 轻量模型…')
        return startWorker(progress, signal, 'lite')
      }
      try {
        return await startWorker(progress, signal, 'qwen')
      } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw error
        // The failed worker was terminated. Release its GPU and WASM allocations
        // before starting the fallback. Never retry once recording has begun.
        progress('Qwen3-ASR 不可用，正在切换到轻量模型…')
      }
    }
    return startWorker(progress, signal, 'lite')
  }

  function wave(samples) {
    const bytes = new ArrayBuffer(44 + samples.length * 2)
    const view = new DataView(bytes)
    const tag = (offset,text) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset+i,text.charCodeAt(i))
    }
    tag(0,'RIFF')
    view.setUint32(4,bytes.byteLength-8,true)
    tag(8,'WAVEfmt ')
    view.setUint32(16,16,true)
    view.setUint16(20,1,true) // PCM
    view.setUint16(22,1,true)
    view.setUint32(24,RATE,true)
    view.setUint32(28,RATE*2,true)
    view.setUint16(32,2,true)
    view.setUint16(34,16,true)
    tag(36,'data')
    view.setUint32(40,samples.length*2,true)
    // These samples came from signed 16-bit capture packets.
    for (let i=0; i<samples.length; i++) view.setInt16(44+i*2,samples[i]*32768,true)
    return new Blob([bytes],{type:'audio/wav'})
  }

  // Adapts only the decoder protocol. Credentials stay in this document.
  // No request is made during preparation, including provider discovery.
  async function prepareApi({endpoint,token,model} = {}, signal) {
    let url
    try { url = new URL(endpoint) } catch { /* report a fixed message below */ }
    if (typeof endpoint !== 'string' || !/^https:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(endpoint) ||
        /[\s\\\u0000-\u001f]/u.test(endpoint) || url?.protocol !== 'https:' || url.username ||
        url.password || !url.pathname.endsWith('/audio/transcriptions') ||
        typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) ||
        typeof model !== 'string' || !/^[!-~]{1,256}$/.test(model))
      throw new Error('请检查 HTTPS 转写地址、模型名称和密钥。')
    const controller = new AbortController()
    const api = {
      remote:true,
      terminate() {
        token = ''
        controller.abort()
      },
      async postMessage({type,id,samples,final}) {
        if (controller.signal.aborted) return
        if (type === 'prepare') return this.onmessage({data:{type:'ready'}})
        if (type !== 'decode' || !final) return
        try {
          const form = new FormData()
          form.append('model',model)
          form.append('file',wave(samples),'audio.wav')
          samples.fill(0)
          const response = await fetch(url.href,{
            method:'POST', body:form, headers:{Authorization:'Bearer '+token},
            mode:'cors', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
            cache:'no-store', signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])
          })
          if (!response.ok || response.redirected) throw new Error()
          const result = await response.json()
          if (typeof result?.text !== 'string' || result.text.length > 8192) throw new Error()
          if (!controller.signal.aborted)
            this.onmessage?.({data:{type:'result',id,text:result.text.trim()}})
        } catch {
          // A failed upload may still have been processed or billed. No retry
          // and no provider body, URL, thrown error or credential in diagnostics.
          if (!controller.signal.aborted)
            this.onmessage?.({data:{type:'error',message:'语音转写 API 请求失败，请检查授权、网络和跨域设置。'}})
        }
      }
    }
    return startWorker(()=>{},signal,'api',api)
  }

  function startWorker(progress, signal, mode, api) {
    return new Promise((resolve, reject) => {
      const aborted = () => new DOMException('录音已取消', 'AbortError')
      if (signal?.aborted) return reject(aborted())
      let worker, waking, finishWake
      let ready = false, stopped = false, socket, timeline, lastStatus = 0

      // Report pressure changes without interrupting an active recording.
      // Do not infer CPU load from core count, timer delays or ASR latency.
      let pressure, highCpu = false, lowMemory, nextCheck = 0
      function resources(now, force = false) {
        if (stopped || (!force && now < nextCheck)) return
        nextCheck = now + 5000
        const constrained = memoryConstrained()
        if (!force && constrained === lowMemory) return
        lowMemory = constrained
        emit({type:'resources', model:mode, lowMemory, highCpu})
      }
      function observeCpu() {
        try {
          if (!globalThis.PressureObserver) return
          pressure = new PressureObserver(records => {
            if (stopped || !records.length) return
            const state = records[records.length - 1].state
            const high = state === 'serious' || state === 'critical'
            if (high === highCpu) return
            highCpu = high
            resources(Date.now(), true)
          })
          pressure.observe('cpu', {sampleInterval:1000}).catch(() => pressure.disconnect())
        } catch { /* unsupported or denied by browser policy */ }
      }

      function close(error) {
        if (stopped) return
        stopped = true
        pressure?.disconnect()
        document.removeEventListener('tab-dictation:request', request)
        signal?.removeEventListener('abort', abort)
        releaseDecoder()
        finishWake?.(false)
        waking = finishWake = null
        timeline?.queue.dispose()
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

      let allowRequest=()=>true
      function request(event) {
        if (!allowRequest())return
        let input
        try { input = JSON.parse(event.detail) } catch { return }
        if (!timeline || !/^[0-9a-f]{32}$/.test(input?.ticket)) return
        try {
          const response = timeline.query(input.path, input.headers, Date.now())
          document.dispatchEvent(new CustomEvent('tab-dictation.reply.' + input.ticket,
            { detail:JSON.stringify(response) }))
        } catch (error) { close(error) }
      }

      function send(packet, replay = false) {
        if (stopped) return
        if (packet === 'stop') return close()
        try {
          if (typeof packet === 'string') {
            const settings = JSON.parse(packet)
            if (settings.type === 'endpoint' && Number.isInteger(settings.ms) &&
                settings.ms >= 100 && settings.ms <= 1500) timeline.queue.endpointSamples = settings.ms * PER_MS
            if (settings.type === 'vocabulary') timeline.configure(settings)
            if (settings.type === 'polish') timeline.setPolish(settings.enabled)
            return
          }
          if (timeline.queue.finishing) return
          // Replay advances the capture clock, never the wall clock of a later focus.
          const now = replay ? new DataView(packet).getFloat64(0,true)+20 : Date.now()
          timeline.frame(packet, now)
          if (now - lastStatus >= 200) {
            lastStatus = now
            resources(now)
            emit(timeline.status(now))
          }
        } catch (error) { close(error) }
      }

      // Release just the decoder. The timeline, key, vocabulary, speaker
      // enrollment and target receipts all belong to the microphone session.
      function releaseDecoder() {
        if (!worker) return
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        decoders.delete(worker)
        worker.terminate()
        worker = null
        if (timeline) timeline.queue.worker = null
      }

      async function sleep() {
        if (stopped || waking) return false
        if (!worker) return true
        if (!timeline.canSleep(Date.now())) return false
        releaseDecoder()
        return true
      }

      function wake() {
        if (stopped) return Promise.resolve(false)
        if (waking) return waking
        if (worker) return Promise.resolve(true)
        const pending = waking = new Promise(done => { finishWake = done })
        try { loadDecoder() } catch (error) { close(error) }
        return pending
      }

      function takeWorker(next, accept) {
        if (api || stopped || socket || !ready || !worker || next !== mode || !accept?.(next, worker)) return false
        // The receiving socket now owns the worker and its decoder registry
        // entry. Detach this preparation's abort listener without terminating it.
        worker = null
        close()
        return true
      }

      function connect({speaker,standalone=false,relayEnabled,caption} = {}) {
        if (relayEnabled) allowRequest=relayEnabled
        if (stopped || socket) throw new Error('识别会话已结束或正在使用。')
        timeline = new Timeline(new Queue(worker,speaker,emit,caption), emit)
        // Whisper encodes a full 30-second window even for a short draft.
        if (mode.startsWith('whisper-')) timeline.queue.draftInterval = 4
        socket = { readyState:1, bufferedAmount:0, send, close:abort,
          finishCapture(){
            if (stopped) return
            try {
              timeline.finishCapture()
              if (!worker && !timeline.settled()) void wake()
            } catch (error) { close(error) }
          },
          resumeCapture(){if(!stopped)timeline.queue.finishing=false},
          settled:()=>stopped || (timeline.settled() && !timeline.frames.some(f=>isVoiced(f.samples))),
          running:()=>!!timeline?.queue.busy, busy:()=>!worker || !!waking || timeline.queue.waiting.length>=5 }
        if (!api) Object.assign(socket,{sleep,wake})
        // Take ownership only after the probe finished and no live sentence,
        // queued decode or voiceprint could still depend on the old decoder.
        if (!api && !speaker) socket.adopt=(next,prepared)=>{
          if(stopped || waking || !worker || !prepared || next===mode || timeline.queue.finishing ||
            !Object.hasOwn(models,next) || next==='campp' || !timeline.canSleep(Date.now()))return false
          releaseDecoder()
          mode=next
          loadDecoder(prepared)
          timeline.queue.worker=prepared
          timeline.queue.draftInterval=mode.startsWith('whisper-')?4:0
          return true
        }
        if (socket.adopt) socket.adoptPrepared=(next,prepared)=>prepared?.takeWorker?.(next,socket.adopt) ?? false
        if (!standalone) document.addEventListener('tab-dictation:request', request)
        queueMicrotask(() => {
          if (stopped) return
          emit({ type:'ready', key:randomKey(), vocabulary:true, speaker:speaker ? true : undefined })
          resources(Date.now())
          if (!stopped) observeCpu()
        })
        return socket
      }

      function loadDecoder(prepared) {
        const source = worker = prepared || api || new Worker(new URL('./worker.js', engineURL || document.baseURI), { type:'module' })
        if (!api) decoders.set(source,{mode,loaded:!!prepared})
        source.onerror = source.onmessageerror = () => {
          if (source === worker) close(new Error('无法启动本地识别。'))
        }
        source.onmessage = ({ data }) => {
          if (stopped || source !== worker) return
          if (data.type === 'error') return close(new Error(data.message))
          if (data.type === 'progress') progress(data.message)
          if (data.type === 'ready') {
            if (!api) decoders.get(source).loaded = true
            if (!ready) {
              ready = true
              resolve({ connect, close:abort, model:mode, lowMemory:memoryConstrained(), ...(!api && {takeWorker}) })
            } else if (waking) {
              timeline.queue.worker = source
              finishWake(true)
              waking = finishWake = null
              timeline.queue.next()
            }
          }
          if (data.type === 'result') timeline?.queue.result(data)
        }
        if(!prepared)source.postMessage({ type:'prepare', mode })
      }
      signal?.addEventListener('abort', abort, { once:true })
      try { loadDecoder() } catch (error) { close(error) }
    })
  }

  globalThis.TabDictationBrowser = { prepare, prepareApi, nativeDecoder, modelStatus, deleteModel, setSpeakerLoaded }
})()
