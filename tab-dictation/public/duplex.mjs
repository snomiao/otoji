// Optional OpenBMB Realtime audio gateway. No capture, storage, speech recognition
// or dispatch here. Only the caller can authorize a session and supply mic PCM.
const url = 'wss://127.0.0.1:17872/v1/realtime?mode=audio'
const inputRate = 16000, outputRate = 24000
const maxFrame = 1024 * 1024

function encode(samples) {
  const view = new DataView(new ArrayBuffer(samples.length * 4))
  for (let i = 0; i < samples.length; i++) view.setFloat32(i * 4, samples[i] / 32768, true)
  const bytes = new Uint8Array(view.buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 4096) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
  }
  return btoa(binary)
}

function decode(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length > outputRate * 4 * 4) throw Error()
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
  if (!bytes.length || bytes.length % 4) throw Error()
  const view = new DataView(bytes.buffer)
  const samples = new Float32Array(bytes.length / 4)
  for (let i = 0; i < samples.length; i++) {
    const n = view.getFloat32(i * 4, true)
    if (!Number.isFinite(n)) throw Error()
    samples[i] = Math.max(-1, Math.min(1, n))
  }
  return samples
}

export function openLocalDuplex({
  enabled, context, signal, onPlayback = () => {}, onCaption = () => {}, onState = () => {},
  WebSocketImpl = globalThis.WebSocket, now = () => performance.now()
} = {}) {
  if (enabled !== true || signal?.aborted) return null
  if (!signal || context?.state !== 'running') throw Error('Duplex needs a live session and running AudioContext')
  const socket = new WebSocketImpl(url)
  const input = new Int16Array(inputRate)
  const queue = [], turn = new Set(), retired = new Set()
  let phase = 'connecting', sessionId, active, used = 0, forceListen = false
  let speaking = false, interrupted = false, echoUntil = -Infinity
  let timer = setTimeout(() => close('startup-timeout'), 30000)

  function send(message) {
    if (socket.readyState !== 1 || socket.bufferedAmount > 256 * 1024) throw Error()
    socket.send(JSON.stringify(message))
  }

  function cancelPlayback() {
    queue.length = 0
    if (!active) return
    const source = active
    active = null
    source.onended = null
    try { source.stop() } catch {}
    source.disconnect()
    echoUntil = now() + 250
    onPlayback(false)
  }

  function close(reason) {
    if (phase === 'closed') return
    phase = 'closed'
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    socket.onmessage = socket.onclose = socket.onerror = null
    if (reason === 'stopped') {
      try { send({type:'session.close', reason:'user_stop'}) } catch {}
    }
    socket.close()
    input.fill(0)
    turn.clear()
    retired.clear()
    cancelPlayback()
    onState(phase, reason)
  }
  function stop() { close('stopped') }

  function playNext() {
    if (active || !queue.length || speaking || phase !== 'ready') return
    if (context.state !== 'running') return close('audio-unavailable')
    const samples = queue.shift()
    const buffer = context.createBuffer(1, samples.length, outputRate)
    buffer.copyToChannel(samples, 0)
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    active = source
    source.onended = () => {
      if (active !== source) return
      source.disconnect()
      active = null
      echoUntil = now() + 250
      if (!queue.length) onPlayback(false)
      else {
        try { playNext() } catch { close('audio-unavailable') }
      }
    }
    source.start()
  }

  // A barge-in cancels the assistant turn. Pause/resume the separate reading
  // queue via onPlayback plus caller VAD, never replay an interrupted answer.
  function activity(nearEnd) {
    if (phase === 'closed' || speaking === (nearEnd === true)) return
    speaking = nearEnd === true
    if (!speaking || (!active && !turn.size)) return
    for (const id of turn) retired.add(id)
    turn.clear()
    forceListen = interrupted = true
    cancelPlayback()
  }

  function capture({source, pcm, nearEnd, reading} = {}) {
    if (source !== 'mic' || !(pcm instanceof Int16Array) || !pcm.length || pcm.length > inputRate) return false
    if (typeof nearEnd === 'boolean') activity(nearEnd)
    if (reading) echoUntil = now() + 250
    // Keep the duplex model clock moving without feeding its playback into it.
    const pass = speaking || (!active && !reading && now() >= echoUntil)
    if (phase !== 'ready') return pass
    for (let i = 0; i < pcm.length; i++) {
      input[used++] = pass ? pcm[i] : 0
      if (used === input.length) {
        try {
          send({type:'input.append',input:{audio:encode(input),force_listen:forceListen || speaking}})
        } catch { close('transport'); return pass }
        input.fill(0)
        used = 0
        forceListen = false
      }
    }
    return pass
  }

  function receive(event) {
    if (phase === 'closed') return
    if (typeof event.data !== 'string' || event.data.length > maxFrame) throw Error()
    const msg = JSON.parse(event.data)
    if (msg.session_id != null) {
      if (typeof msg.session_id !== 'string' || msg.session_id.length > 256) throw Error()
      if (sessionId && msg.session_id !== sessionId) return
      sessionId = msg.session_id
    }
    if (msg.type === 'error' || msg.type === 'session.closed') return close('gateway')
    if (phase === 'connecting' && msg.type === 'session.queue_done') {
      phase = 'initializing'
      send({type:'session.init',payload:{}})
      onState(phase)
      return
    }
    if (phase === 'initializing' && msg.type === 'session.created') {
      if (msg.mode && msg.mode !== 'full_duplex') throw Error()
      clearTimeout(timer)
      timer = setTimeout(() => close('timeout'), 600000)
      phase = 'ready'
      onState(phase)
      return
    }
    if (phase !== 'ready' || msg.type !== 'response.output.delta') return
    if (msg.kind === 'listen') {
      if (!forceListen) interrupted = false
      if (!active) turn.clear()
      return
    }
    if (msg.kind !== 'audio' && msg.kind !== 'text') return
    const id = msg.response_id
    if (typeof id !== 'string' || !id || id.length > 256 || retired.size + turn.size > 2048) throw Error()
    if (retired.has(id)) return
    if (speaking || interrupted) {
      retired.add(id)
      return
    }
    turn.add(id)
    if (msg.kind === 'text') {
      if (typeof msg.text !== 'string' || msg.text.length > 8192) throw Error()
      onCaption(msg.text)
      return
    }
    if (queue.length >= 10) return close('playback-overflow')
    queue.push(decode(msg.audio))
    if (!active) {
      playNext()
      if (active) onPlayback(true)
    }
  }

  socket.onmessage = event => {
    try { receive(event) } catch { close('protocol') }
  }
  socket.onclose = socket.onerror = () => close('transport')
  signal.addEventListener('abort', stop, {once:true})
  onState(phase)
  return {capture,activity,stop,get ready() { return phase === 'ready' },get playing() { return !!active }}
}
