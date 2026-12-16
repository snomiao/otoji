const models = new Set(['browser-lite','browser-qwen','browser-whisper-tiny','browser-whisper-base','browser-whisper-tiny-gpu'])
const loaders = new Map()

function loadEngine(url) {
  if (!loaders.has(url)) {
    const script = document.createElement('script')
    const loaded = new Promise((resolve,reject) => {
      script.src = url
      script.onload = () => globalThis.TabDictationBrowser?.prepare
        ? resolve(globalThis.TabDictationBrowser)
        : reject(new Error('Invalid Otoji browser engine'))
      script.onerror = () => reject(new Error('Could not load Otoji engine.js'))
      document.head.append(script)
    }).finally(() => script.remove())
    loaders.set(url,loaded)
    loaded.catch(() => loaders.delete(url))
  }
  return loaders.get(url)
}

function checkRecord(value,keys) {
  if (!value || ![Object.prototype,null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(k => !keys.includes(k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),'value'))) {
    throw new TypeError('Only browser asr-model and endpoint-ms settings are supported by the embedded runtime')
  }
}

// Only same-origin scripts may execute. Model weights are fetched by the
// standard browser worker, and microphone frames never leave this page.
export function createDictation(config,{baseURL,onText,onProgress,onError,signal}={}) {
  checkRecord(config,['schema','part','settings'])
  if (config.schema!=='otoji.chain.v1' || config.part!=='dictation') throw new TypeError('Expected dictation chain')
  checkRecord(config.settings,['asr-model','endpoint-ms'])
  const model=Object.hasOwn(config.settings,'asr-model') ? config.settings['asr-model'] : 'browser-lite'
  const ms=Object.hasOwn(config.settings,'endpoint-ms') ? config.settings['endpoint-ms'] : 200
  if (!models.has(model) || !Number.isInteger(ms) || ms<100 || ms>1500 || ms%20) throw new TypeError('Invalid browser model or endpoint-ms')
  if (typeof onText!=='function' || [onProgress,onError].some(fn=>fn!==undefined && typeof fn!=='function')) throw new TypeError('Expected onText and valid callbacks')
  const base=new URL(baseURL ?? document.baseURI,document.baseURI)
  if (base.origin!==location.origin || base.username || base.password ||
      !(base.protocol==='https:' || (base.protocol==='http:' && /^(localhost|127(?:\.\d+){3}|\[::1\])$/.test(base.hostname)))) {
    throw new TypeError('Expected same-origin HTTPS or loopback assets')
  }
  let session

  function releaseMic(s) {
    if (s.node) {
      s.node.port.onmessage=null
      s.node.onprocessorerror=null
      s.node.disconnect()
      s.node.port.close()
    }
    s.source?.disconnect()
    for (const track of s.stream?.getTracks() ?? []) {
      track.removeEventListener('ended',s.ended)
      track.stop()
    }
    if (s.ctx) s.closed=s.ctx.close().catch(()=>{})
    s.node=s.source=s.stream=s.ctx=null
  }

  function dispose(s,reason) {
    if (session!==s) return
    session=null
    signal?.removeEventListener('abort',s.cancel)
    releaseMic(s)
    if (s.socket) s.socket.onerror=s.socket.onmessage=s.socket.onclose=null
    s.controller.abort(reason)
    s.socket?.close()
    s.engine?.close()
  }

  async function start() {
    if (session) throw new Error('Dictation already active')
    signal?.throwIfAborted()
    const s=session={controller:new AbortController()}
    const abort=s.controller.signal
    s.cancel=()=>dispose(s,signal.reason)
    signal?.addEventListener('abort',s.cancel,{once:true})
    const failed=error=>{
      if (session!==s) return
      dispose(s,error)
      onError?.(error)
    }
    s.ended=()=>failed(new Error('Microphone disconnected'))
    const cancelled=new Promise((_,reject)=>abort.addEventListener('abort',()=>reject(abort.reason),{once:true}))
    try {
      s.ctx=new AudioContext()
      const [browser]=await Promise.race([cancelled,Promise.all([
        loadEngine(new URL('engine.js',base).href),
        s.ctx.audioWorklet.addModule(new URL('meter.js',base).href),
        s.ctx.resume()
      ])])
      abort.throwIfAborted()
      s.engine=await browser.prepare(onProgress,abort,model.slice(8))
      abort.throwIfAborted()
      const ws=s.socket=s.engine.connect({standalone:true})
      ws.onerror=failed
      ws.onclose=()=>failed(new Error('Browser recognition stopped'))
      const versions=new Map()
      ws.onmessage=({data})=>{
        const event=JSON.parse(data)
        if (event.type!=='log') return
        const {text,target,version,done:final}=event
        const previous=versions.get(target)
        if (previous===version && !final) return
        if (final) versions.delete(target)
        else versions.set(target,version)
        onText(text,{target,version,final})
      }
      ws.send(JSON.stringify({type:'endpoint',ms}))
      const mic=navigator.mediaDevices.getUserMedia({audio:true}).then(stream=>{
        if (abort.aborted) for (const t of stream.getTracks()) t.stop()
        else s.stream=stream
      })
      await Promise.race([mic,cancelled])
      abort.throwIfAborted()
      const ctx=s.ctx
      const source=s.source=ctx.createMediaStreamSource(s.stream)
      for (const track of s.stream.getTracks()) track.addEventListener('ended',s.ended)
      const node=s.node=new AudioWorkletNode(ctx,'capture',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]})
      node.onprocessorerror=()=>failed(new Error('Audio capture failed'))
      let origin=Date.now()-ctx.currentTime*1000
      node.port.onmessage=({data:{frame,start}})=>{
        const current=Date.now()-ctx.currentTime*1000
        if (Math.abs(current-origin)>90) origin=current
        new DataView(frame).setFloat64(0,origin+start,true)
        ws.send(frame)
      }
      source.connect(node)
      node.connect(ctx.destination)
    } catch (error) {
      dispose(s,error)
      throw error
    }
  }

  async function stop() {
    const s=session
    if (!s) return
    if (s.draining) return s.draining
    const active=!!s.node
    releaseMic(s)
    if (!active) dispose(s)
    else s.draining=(async()=>{
      try {
        const deadline=performance.now()+60000
        s.socket.finishCapture()
        while (!s.socket.settled()) {
          s.controller.signal.throwIfAborted()
          if (performance.now()>deadline) throw new Error('Timed out waiting for final dictation')
          await new Promise(resolve=>setTimeout(resolve,20))
        }
        s.controller.signal.throwIfAborted()
      } finally {
        dispose(s)
        await s.closed
      }
    })()
    return s.draining ?? s.closed
  }
  return Object.freeze({start,stop})
}
