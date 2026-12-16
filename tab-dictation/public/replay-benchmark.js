// Explicitly consented PCM only, one sample or a stream of recording segments. No mic, delivery, vocabulary or notes.
;(() => {
  const rate = 16000
  const tails = new Map()
  const modes = new Set(['browser-native-qwen','browser-native-qwen-q4','browser-native-qwen-17-q4','browser-native','byok','lite','qwen','browser-lite','browser-qwen',
    'browser-whisper-tiny','browser-whisper-base','browser-whisper-tiny-gpu'])

  function localURL(file) {
    const url = new URL(file, document.baseURI)
    if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol) ||
        url.username || url.password) throw Error('测试地址必须同源')
    return url
  }

  function wave(sample) {
    const buffer = new ArrayBuffer(44 + sample.byteLength)
    const view = new DataView(buffer)
    for (const [offset, text] of [[0,'RIFF'], [8,'WAVEfmt '], [36,'data']]) {
      new Uint8Array(buffer, offset, text.length).set(new TextEncoder().encode(text))
    }
    for (const [offset, value] of [[4,buffer.byteLength - 8], [16,16], [24,rate], [28,rate * 2],
      [40,sample.byteLength]]) view.setUint32(offset, value, true)
    for (const [offset, value] of [[20,1], [22,1], [32,2], [34,16]]) view.setUint16(offset, value, true)
    sample.forEach((value, i) => view.setInt16(44 + i * 2, value, true))
    return new Blob([buffer], { type:'audio/wav' })
  }

  async function byok(sample, signal, api, onDecode) {
    const { endpoint, token, model } = api || {}
    let url
    try { url = new URL(endpoint) } catch {}
    if (typeof endpoint !== 'string' || !/^https:\/\/[^/?#@]+(?:\/[^?#]*)?$/i.test(endpoint) ||
        /[\s\\\u0000-\u001f]/u.test(endpoint) || url?.protocol !== 'https:' || url.username ||
        url.password || !url.pathname.endsWith('/audio/transcriptions') ||
        typeof token !== 'string' || !/^[!-~]{1,4096}$/.test(token) ||
        typeof model !== 'string' || !/^[!-~]{1,256}$/.test(model)) {
      throw Error('请确认 API 测试授权及 HTTPS 转写配置')
    }
    const body = new FormData()
    body.append('model', model)
    body.append('file', wave(sample), 'sample.wav')
    try {
      onDecode?.()
      const response = await fetch(url.href, {
        method:'POST', body, signal, headers:{ Authorization:'Bearer ' + token },
        mode:'cors', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', cache:'no-store',
      })
      if (!response.ok) throw Error()
      const result = await response.json()
      if (typeof result?.text !== 'string') throw Error()
      return { text:result.text.trim() }
    } catch {
      signal.throwIfAborted()
      throw Error('转写 API 测试失败')
    }
  }

  // Cleanup is synchronous on every completion path, including user cancellation.
  function session(signal, source, receive, dispose) {
    return new Promise((resolve, reject) => {
      let done = false
      function finish(result, error) {
        if (done) return
        done = true
        signal.removeEventListener('abort', cancel)
        source.onmessage = source.onerror = source.onmessageerror = source.onclose = null
        try { dispose(result) } finally { error ? reject(error) : resolve(result) }
      }
      const fail = () => finish(null, Error('识别测试中断'))
      const cancel = () => finish(null, signal.reason)
      source.onmessage = ({ data }) => {
        try { receive(data, finish) } catch { fail() }
      }
      source.onerror = source.onmessageerror = source.onclose = fail
      if (signal.aborted) cancel()
      else signal.addEventListener('abort', cancel, { once:true })
    })
  }

  async function openBrowser(mode, signal, { cacheBrowserModel, engine, managed }) {
    if(mode==='native' || mode.startsWith('native-'))return engine.nativeDecoder(mode)
    const heap = performance.memory
    const gb = navigator.deviceMemory
    if ((gb > 0 && gb <= (mode === 'qwen' ? 4 : 1)) ||
        (heap?.jsHeapSizeLimit > 0 && heap.usedJSHeapSize >= heap.jsHeapSizeLimit * .85)) {
      throw Error('可用内存不足，跳过浏览器测试')
    }
    if (mode === 'qwen' || mode === 'whisper-tiny-gpu') {
      const adapter = await interruptible(navigator.gpu?.requestAdapter(),signal)
      signal.throwIfAborted()
      if (!adapter?.features.has('shader-f16') || typeof Float16Array === 'undefined') {
        throw Error('此设备不支持 WebGPU FP16')
      }
    }
    const source = localURL('./worker.js')
    const models = await interruptible(engine?.modelStatus?.(),signal)
    signal.throwIfAborted()
    if (!models?.[mode]?.downloaded) {
      if (!cacheBrowserModel || (!managed && navigator.onLine === false)) throw Error('浏览器模型尚未下载')
      await interruptible(cacheBrowserModel(signal, () => {}, mode),signal)
      signal.throwIfAborted()
    }
    return new Worker(source, { type:'module' })
  }

  async function browser(mode, sample, signal, options, batch) {
    const warm = batch?.worker
    const worker = warm || await openBrowser(mode, signal, options)
    if (signal.aborted) {
      if (!warm) worker.terminate()
      signal.throwIfAborted()
    }
    const id = batch ? ++batch.id : 1
    const measureGpu=!batch && !options.offer && (mode==='qwen' || mode==='whisper-tiny-gpu')
    if (batch) batch.worker = worker
    let decoding = false, submitted
    function decode() {
      decoding = true
      const samples = Float32Array.from(sample, value => value / 32768)
      options.onDecode?.()
      signal.throwIfAborted()
      submitted = performance.now()
      worker.postMessage({ type:'decode', id, samples, final:true }, [samples.buffer])
    }
    const pending = session(signal, worker, (msg, finish) => {
      if (msg.type === 'ready' && !decoding) decode()
      else if (msg.type === 'result' && decoding && msg.id === id && typeof msg.text === 'string') {
        const result={ latencyMs:performance.now()-submitted, text:msg.text.trim() }
        if(measureGpu && Number.isSafeInteger(msg.gpuBufferPeakBytes) && msg.gpuBufferPeakBytes>0)
          result.gpuBufferPeakBytes=msg.gpuBufferPeakBytes
        finish(result)
      } else if (msg.type === 'error') finish(null, Error('浏览器模型测试失败'))
    }, result => {
      if (batch) return // review owns the worker until the stream ends.
      if (result && !signal.aborted && options.offer) {
        // session() already detached every benchmark handler. Ownership
        // transfers synchronously unless the recipient declines or throws.
        try { if (!mode.startsWith('native') && options.offer(worker) !== false) return } catch {}
      }
      worker.terminate()
    })
    try {
      if (warm) decode()
      else worker.postMessage(measureGpu ? {type:'prepare',mode,measureGpu:true} : {type:'prepare',mode})
    } catch { worker.onerror?.() }
    return pending
  }

  function remote(mode, sample, signal, onDecode) {
    const url = localURL('live')
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set('model', mode)
    const ws = new WebSocket(url)
    const frames = Math.ceil(sample.length / 320)
    let submitted, timer, ready = false, stamp = Date.now(), n = 0, memoryBytes
    function memory(resources) {
      if (Number.isSafeInteger(resources?.memoryBytes) && resources.memoryBytes > 0)
        memoryBytes = Math.max(memoryBytes || 0, resources.memoryBytes)
    }
    // Unclaimed audio is routed to a private no-target log. A discontinuity after
    // trailing silence seals that log. Silence probes let the server report async jobs.
    function pump() {
      try {
        for (let i = 0; i < 10 && ws.bufferedAmount < 65536; i++, n++) {
          if (n === frames + 30) stamp += 40
          const packet = new ArrayBuffer(648)
          const view = new DataView(packet)
          view.setFloat64(0, stamp, true)
          if (n < frames) {
            sample.subarray(n * 320, n * 320 + 320).forEach((v, j) => view.setInt16(8 + j * 2, v, true))
          }
          ws.send(packet)
          stamp += 20
        }
        timer = setTimeout(pump, n < frames + 110 ? 20 : 200)
      } catch { ws.onerror?.() }
    }
    return session(signal, ws, (data, finish) => {
      const msg = JSON.parse(data)
      if (msg.type === 'model-error') return finish(null, Error('服务端模型不可用'))
      if (msg.type === 'resources') memory(msg)
      if (msg.type === 'ready' && !ready) {
        if (msg.resources?.model && msg.resources.model !== mode) return finish(null, Error('服务端模型不匹配'))
        memory(msg.resources)
        ready = true
        onDecode?.()
        signal.throwIfAborted()
        submitted = performance.now()
        pump()
      }
      if (msg.type === 'log' && msg.reason === 'no-target' && msg.done && typeof msg.text === 'string') {
        finish({ latencyMs:performance.now()-submitted, text:msg.text.trim(), ...(memoryBytes ? { memoryBytes, memoryKind:'服务进程' } : {}) })
      }
    }, () => {
      clearTimeout(timer)
      ws.close()
    })
  }

  async function execute(mode, sample, parent, options, batch) {
    parent?.throwIfAborted()
    const controller = new AbortController()
    const signal = controller.signal
    const cancel = () => controller.abort(parent.reason)
    parent?.addEventListener('abort', cancel, { once:true })
    const timer = setTimeout(() => controller.abort(Error('识别测试超时')), 120000)
    const start = performance.now()
    try {
      let result
      if (mode === 'byok') result = await byok(sample, signal, options.api, options.onDecode)
      else if (options.inBrowser || mode.startsWith('browser-'))
        result = await browser(mode.replace(/^browser-/, ''), sample, signal, options, batch)
      else result = await remote(mode, sample, signal, options.onDecode)
      signal.throwIfAborted()
      const elapsedMs=performance.now()-start
      return { ...result, elapsedMs, latencyMs:result.latencyMs ?? elapsedMs }
    } finally {
      clearTimeout(timer)
      parent?.removeEventListener('abort', cancel)
    }
  }

  function enqueue(path, mode, options, signal, task) {
    const device = path.device || (mode === 'byok' ? 'api' : options.inBrowser || mode.startsWith('browser-') ? 'browser' : 'server')
    return queueDevice(path.peerId || (device==='native'?'browser':device),signal,task)
  }
  function queueDevice(device,signal,task) {
    const tail = tails.get(device) || Promise.resolve()
    const job = interruptible(tail, signal).then(task)
    // A cancelled waiter must not remove an earlier active device owner.
    const next = Promise.allSettled([tail, job]).finally(() => {
      if (tails.get(device) === next) tails.delete(device)
    })
    tails.set(device, next)
    return job
  }
  function checkedMode(path, sample) {
    const mode = path?.mode
    if (!modes.has(mode) || !(sample instanceof Int16Array) || !sample.length || sample.length > 15 * rate) {
      throw Error('请选择识别路径和最长 15 秒的测试录音')
    }
    return mode
  }
  async function run(path, sample, signal, options = {}) {
    const mode = checkedMode(path, sample)
    return enqueue(path, mode, options, signal, () => execute(mode, sample, signal, options))
  }

  // Keep only one decoder, never the recording, API credentials or a live
  // remote socket. Rejoin the normal device queue for each utterance.
  function createReviewer() {
    let batch, idle, lifetime = new AbortController(), tail = Promise.resolve()
    function release() {
      clearTimeout(idle)
      const worker = batch?.worker
      batch = null
      if (worker) {
        worker.onerror = worker.onmessageerror = null
        worker.terminate()
      }
    }
    function park(current) {
      // Keep only the batch in this closure, not the previous run's arguments.
      const retire = () => { if (batch === current) release() }
      current.worker.onerror = current.worker.onmessageerror = retire
      idle = setTimeout(retire, 30000)
    }
    function close() {
      lifetime.abort()
      lifetime = new AbortController()
      release()
    }
    async function run(path, sample, parent, options = {}) {
      const mode = checkedMode(path, sample)
      const settings = { ...options, api:options.api && { ...options.api }, offer:undefined }
      const device = path.device
      const signal = parent ? AbortSignal.any([lifetime.signal,parent]) : lifetime.signal
      signal.throwIfAborted()
      const reusable = mode !== 'byok' && (settings.inBrowser || mode.startsWith('browser-'))
      const job = tail.then(() => {
        signal.throwIfAborted()
        if (!reusable || batch?.mode !== mode || batch?.device !== device) release()
        return enqueue({device}, mode, settings, signal, async () => {
          signal.throwIfAborted()
          clearTimeout(idle)
          const current = reusable ? batch ??= {worker:null, id:0, mode, device} : undefined
          try {
            const result = await execute(mode, sample, signal, settings, current)
            signal.throwIfAborted()
            if (current?.worker) park(current)
            return result
          } catch (error) {
            if (batch === current) release()
            throw error
          }
        })
      })
      // A cancelled waiter returns promptly but cannot overtake its predecessor.
      tail = job.then(() => {}, () => {})
      return interruptible(job, signal)
    }
    return {run,close}
  }

  // Disk reads and output callbacks may stall. Cancellation must still free
  // the decoder and device queue without waiting for another input segment.
  async function interruptible(promise, signal) {
    if (!signal) return promise
    let cancel
    const aborted = new Promise((_, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once:true })
      if (signal.aborted) cancel()
    })
    try { return await Promise.race([promise, aborted]) }
    finally { signal.removeEventListener('abort', cancel) }
  }

  async function review(path, chunks, signal, options = {}, onChunk) {
    const mode = path?.mode
    if (!modes.has(mode) || typeof onChunk !== 'function') throw Error('请选择重识别路径和输出位置')
    signal?.throwIfAborted()
    // Bind the exact consented configuration before waiting for the device.
    const settings = { ...options, api:options.api && { ...options.api } }
    return enqueue(path, mode, settings, signal, async () => {
      signal?.throwIfAborted()
      const batch = { worker:null, id:0 }
      async function consume() {
        for await (const sample of chunks) {
          signal?.throwIfAborted()
          if (!(sample instanceof Int16Array) || !sample.length || sample.length > 14 * rate)
            throw Error('重识别每段应为不超过 14 秒的 16 kHz 单声道录音')
          const result = await execute(mode, sample, signal, settings, batch)
          signal?.throwIfAborted()
          await onChunk(result.text)
          signal?.throwIfAborted()
        }
      }
      try { await interruptible(consume(), signal) }
      finally { batch.worker?.terminate() }
    })
  }
  window.OtojiBenchmark = { run, review, createReviewer }
})()
