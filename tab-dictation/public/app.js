(() => {
  'use strict'

  // Loading a replacement script registers a factory on that exact script
  // element. The running dashboard stays mounted through loading and parsing.
  const register = Symbol.for('tab-dictation:mount')
  const base = new URL('./', location.href)
  const inBrowser = document.documentElement.dataset.browser === 'true'
  const dev = () => document.documentElement.dataset.dev === 'true' ||
    document.documentElement.dataset.tabDictationDev === '1'
  const $ = id => document.getElementById(id)
  const draftIds = ['words', 'test', 'scope', 'top', 'context']
  const inputs = /[\n,，、;；]+/
  const validTerm = term => /^[\p{L}\p{N}_][\p{L}\p{N}_ .+#-]{0,23}$/u.test(term) && /\p{L}/u.test(term)

  function asset(name, revision = '') {
    const url = new URL(name, base)
    if (url.origin !== location.origin) throw new Error('Unexpected asset origin')
    if (revision) url.searchParams.set('v', revision)
    return url
  }

  function releaseStream(session) {
    for (const track of session?.stream?.getTracks() || []) track.stop()
    session?.release?.()
  }

  function waitForClose(socket, signal) {
    if (!socket?.addEventListener || socket.readyState === WebSocket.CLOSED || signal.aborted) return
    return new Promise(resolve => {
      function done() {
        clearTimeout(timer)
        socket.removeEventListener('close', done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, 1500)
      socket.addEventListener('close', done, {once:true})
      signal.addEventListener('abort', done, {once:true})
    })
  }

  function mount(carry, revision = '') {
    const ui = new AbortController()
    try { activate(ui, carry, revision) }
    catch (error) { ui.abort(); throw error }
  }

  function activate(ui, carry, revision) {
    const listen = (target, name, handler) => target.addEventListener(name, handler, {signal:ui.signal})
    const engine = globalThis.TabDictationBrowser
    const toggle = $('toggle')
    const limit = () => Math.min(48, Math.max(1, Number.parseInt($('top').value, 10) || 48))
    const wsUrl = new URL('live', base)
    wsUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const scriptReady = () => document.documentElement.dataset.tabDictation === '1'
    const bars = Array.from({ length: 34 }, () => $('wave').appendChild(document.createElement('i')))
    const peaks = bars.map(() => 0)
    let current = null

    function announce(key, old = '') {
      document.dispatchEvent(new CustomEvent('tab-dictation:state', {
        detail: JSON.stringify({ key, old, at: Date.now(),
          echo: $('echo').textContent, scope:$('scope').value, topK:limit(),
          context: !!(current?.vocabulary && $('context').checked) })
      }))
    }

    function preferences() {
      const list = $('words').value.split(inputs).map(v => v.trim()).filter(Boolean)
      const manual = []
      const seen = new Set()
      for (const term of list) {
        if (!validTerm(term)) continue
        if (seen.has(term.toLowerCase()) || manual.length >= 48) continue
        seen.add(term.toLowerCase())
        manual.push(term)
      }
      $('count').textContent = manual.length + ' 个自定义词' + (manual.length < list.length ? ' · 已过滤重复或无效项' : '')
      $('choices').hidden = !$('context').checked
      $('scope-info').textContent = {
        viewport:'只统计当前屏幕内可见的文字与控件标签，滚动时自动更新。',
        page:'统计当前页面，包括屏幕外的文字。跳过隐藏内容和输入值。',
        site:'本次听写期间，同协议、域名和端口共享最近 12 个使用过的页面。不会抓取其他页面。'
      }[$('scope').value]
      if (current?.vocabulary && current.ws.readyState === WebSocket.OPEN) {
        current.ws.send(JSON.stringify({type:'vocabulary', context:$('context').checked, manual}))
        announce(current.key)
      }
    }

    function loadPersonal(event) {
      if (document.documentElement.dataset.tabDictationDev !== '1') return
      let list
      try { list = JSON.parse(event.detail) } catch { return }
      if (!Array.isArray(list)) return
      const field = $('words')
      const names = field.value.split(inputs).map(term => term.trim()).filter(validTerm)
      const seen = new Set(names.map(term => term.toLowerCase()))
      let value = field.value
      for (const item of list.slice(0, 48)) {
        if (seen.size >= 48) break
        const term = typeof item === 'string' ? item.trim() : ''
        if (!validTerm(term) || seen.has(term.toLowerCase())) continue
        const next = value + (value.trim() && !/[\n,，、;；]\s*$/.test(value) ? ',' : '') + term
        if (next.length > 256) continue
        value = next
        seen.add(term.toLowerCase())
      }
      if (value === field.value) return
      const {selectionStart, selectionEnd, selectionDirection} = field
      field.value = value
      field.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      preferences()
    }

    listen(document, 'tab-dictation:personal', loadPersonal)
    listen($('words'), 'input', preferences)
    listen($('context'), 'change', preferences)
    listen($('scope'), 'change', preferences)
    listen($('top'), 'change', () => { $('top').value = limit(); preferences() })
    preferences()
    function reflectInstallation() {
      const ready = scriptReady()
      $('installed').textContent = ready ? '脚本已连接' : '等待安装'
      $('installed').dataset.ready = String(ready)
      $('install').textContent = ready ? '重新安装脚本' : '安装用户脚本'
      $('test').disabled = !ready
      if (!current) toggle.disabled = !ready
      if (ready && !current && document.body.dataset.mode === 'off')
        $('detail').textContent = '脚本已就绪。开启后，切到需要听写的输入框。'
    }

    function setMode(mode, title, tip) {
      document.body.dataset.mode = mode
      $('state').textContent = title
      $('detail').textContent = tip
      $('action').textContent = current ? '关闭麦克风' : '开启麦克风'
      toggle.setAttribute('aria-pressed', String(!!current))
      toggle.disabled = !current && !scriptReady()
    }

    function stop(reason = '', transfer = false) {
      const s = current
      if (!s) return
      current = null
      const track = s.stream?.getAudioTracks()[0]
      // Transfer only a running, explicitly enabled microphone. A cancelled start,
      // a disabled track or revoked permission never causes another media request.
      const keep = transfer && s.key && scriptReady() && track?.readyState === 'live' &&
        track.enabled !== false && (!s.permission || s.permission.state === 'granted')
      if (keep) track.enabled = false
      clearTimeout(s.timeout)
      clearInterval(s.keepAlive)
      if (s.node) {
        s.node.onprocessorerror = s.node.port.onmessage = null
        s.node.disconnect()
        s.node.port.close()
      }
      s.source?.disconnect()
      if (!keep) releaseStream(s)
      void s.ctx?.close().catch(() => {})
      if (s.key) announce('', s.key)
      if (s.ws) {
        s.ws.onclose = s.ws.onerror = s.ws.onmessage = null
        if (s.ws.readyState === WebSocket.OPEN) s.ws.send('stop')
        s.ws.close()
      }
      s.abort.abort()
      s.engine?.close()
      bars.forEach(el => { el.style.height = '' })
      peaks.fill(0)
      $('echo').textContent = '回声消除待检测'
      setMode(reason ? 'error' : 'off', reason ? '听写已停止' : '麦克风已关闭',
        reason || '再次开启后，切换到任意网页的输入框。')
      if (keep) return {stream:s.stream, release:s.release, permission:s.permission, previous:s.ws}
    }

    function protect(s, track, fail) {
      if (!track || track.readyState !== 'live') throw new Error('no microphone')
      const signal = s.abort.signal
      track.addEventListener('ended', () => fail('麦克风已断开或权限已撤销。'), {signal})
      const watch = permission => {
        if (current !== s) return
        s.permission = permission
        const check = () => {
          if (permission.state !== 'granted') fail('麦克风权限已撤销。')
        }
        permission.addEventListener('change', check, {signal})
        if (permission.state === 'denied') check()
      }
      if (s.permission) watch(s.permission)
      else navigator.permissions?.query?.({name:'microphone'}).then(watch).catch(() => {})
    }

    async function checkEcho(track) {
      const modes = track.getCapabilities?.().echoCancellation || []
      const read = () => track.getSettings?.().echoCancellation
      const constraints = track.getConstraints?.() || {}
      if (modes.includes('all')) {
        try { await track.applyConstraints({...constraints, echoCancellation: {exact: 'all'}}) }
        catch { /* Browser-managed cancellation is the fallback. */ }
      }
      if (read() === false || read() === 'remote-only') {
        try { await track.applyConstraints({...constraints, echoCancellation: {exact: true}}) }
        catch { /* Report the mode actually granted below. */ }
      }
      const mode = read()
      return mode === 'all' ? '回声消除 · 全部输出'
        : mode === true ? '回声消除 · 已开启'
        : mode === 'remote-only' ? '回声消除 · 仅通话'
        : mode === false ? '回声消除未开启' : '设备未报告回声消除'
    }

    async function start(resume) {
      if (current || !scriptReady() || ui.signal.aborted) {
        releaseStream(resume)
        return
      }
      const s = current = { key:'', ws:null, abort:new AbortController(),
        stream:resume?.stream, release:resume?.release, permission:resume?.permission }
      setMode('starting', '正在开启麦克风', '如有提示，请允许此页面使用麦克风。')
      const fail = message => { if (current === s) stop(message) }
      try {
        if (resume) {
          protect(s, s.stream.getAudioTracks()[0], fail)
          await waitForClose(resume.previous, s.abort.signal)
          if (current !== s) return
        } else if (navigator.locks) {
          // Both editions served on the same origin share one microphone.
          const acquired = await new Promise((resolve, reject) => {
            navigator.locks.request('tab-dictation.microphone', {ifAvailable:true}, lock => {
              if (!lock || s !== current) return resolve(false)
              return new Promise(release => { s.release = release; resolve(true) })
            }).catch(reject)
          })
          if (s !== current) return
          if (!acquired) return fail('另一常驻页正在听写，请先关闭那里的麦克风。')
        }
        const ctx = s.ctx = new AudioContext({ latencyHint: 'interactive' })
        if (inBrowser) {
          const progress = detail => {
            if (s !== current) return
            setMode('starting', '正在准备浏览器模型', detail)
            $('action').textContent = '取消准备'
          }
          progress('首次使用约需下载 228 MiB，准备完成后再请求麦克风权限。')
          try {
            await ctx.resume()
            if (s !== current) return
            const prepared = await engine.prepare(progress, s.abort.signal)
            if (s !== current) { prepared.close(); return }
            s.engine = prepared
          } catch {
            return fail('浏览器模型加载失败，请检查网络、浏览器存储空间和 WebAssembly 支持。')
          }
          setMode('starting', '正在开启麦克风', '请允许此页面使用麦克风。')
        }
        const mic = resume ? s.stream : navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        }).then(stream => {
          if (current !== s) stream.getTracks().forEach(t => t.stop())
          else {
            s.stream = stream
            protect(s, stream.getAudioTracks()[0], fail)
          }
          return stream
        })
        const [stream] = await Promise.all([mic, ctx.resume(), ctx.audioWorklet.addModule(asset('meter.js', revision))])
        if (current !== s) return
        const track = stream.getAudioTracks()[0]
        const echo = await checkEcho(track)
        if (s !== current) return
        $('echo').textContent = echo
        const ws = s.ws = inBrowser ? s.engine.connect() : new WebSocket(wsUrl)
        s.timeout = setTimeout(() => fail('连接超时，请确认本机服务正在运行。'), 6000)
        ws.onclose = ws.onerror = () => fail(inBrowser ? '浏览器识别已停止，请重新开启。' :
          '连接已关闭。请检查本机服务，或确认没有其他常驻页正在听写。')
        ws.onmessage = e => {
          if (s !== current) return
          const msg = JSON.parse(e.data)
          if (!inBrowser && msg.type === 'loading' && !s.key) {
            clearTimeout(s.timeout)
            s.timeout = setTimeout(() => fail('本机识别模型加载超时，请检查服务与可用内存。'), 120000)
            setMode('starting', '正在加载本机识别模型', '首次启动可能需要一段时间。')
            return
          }
          if (msg.type === 'status') {
            if (s.target === msg.target && s.speech === msg.speech) return
            s.target = msg.target
            s.speech = msg.speech
            if (!msg.target) setMode('waiting', '正在等待输入框', '切换到其他网页并点入输入框，或在下方试写。')
            else if (msg.speech) setMode('speaking', '正在听写', '文字只写入说话时选中的输入框。')
            else setMode('listening', '输入框已连接', '开始说话，文字会在光标处出现。')
            return
          }
          if (msg.type !== 'ready' || s.key) return
          clearTimeout(s.timeout)
          s.key = msg.key
          const heartbeat = () => {
            if (current !== s || ws.readyState !== WebSocket.OPEN) return
            if (msg.timing) ws.send(JSON.stringify({ type:'clock', at:Date.now() }))
            announce(s.key)
          }
          try {
            const node = s.node = new AudioWorkletNode(ctx, 'capture', {
              channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
            })
            node.onprocessorerror = () => fail('音频处理已停止，请重新开启。')
            let origin = performance.timeOrigin + performance.now() - ctx.currentTime * 1000
            let last = 0
            node.port.onmessage = ({ data }) => {
              if (current !== s || ws.readyState !== WebSocket.OPEN) return
              if (ws.bufferedAmount > 64000) return fail('连接拥堵，已关闭麦克风。')
              // A suspended audio clock must never credit old audio to a new field.
              const now = performance.timeOrigin + performance.now()
              if (Math.abs(now - ctx.currentTime * 1000 - origin) > 90) {
                origin = now - ctx.currentTime * 1000
              }
              const stamp = origin + data.start
              if (now - stamp > 1000) return
              new DataView(data.frame).setFloat64(0, stamp, true)
              ws.send(data.frame)
              if (now - last >= 50 && !document.hidden) {
                last = now
                peaks.shift()
                peaks.push(Math.min(1, Math.sqrt(data.peak * 2)))
                bars.forEach((bar, i) => {
                  bar.style.height = (5 + 40 * peaks[i]) + 'px'
                })
              }
            }
            if (track.readyState !== 'live' || s.permission?.state === 'denied') return fail('麦克风权限已撤销。')
            if (resume) track.enabled = true
            s.source = ctx.createMediaStreamSource(stream)
            s.source.connect(node)
            node.connect(ctx.destination)
            s.vocabulary = !!msg.vocabulary
            if (s.vocabulary) preferences()
            heartbeat()
            s.keepAlive = setInterval(heartbeat, 5000)
            setMode('waiting', '正在等待输入框', '保持此页打开，然后切到需要听写的网页。')
          } catch { fail('无法启动音频处理，请检查浏览器权限。') }
        }
      } catch (e) {
        fail(e.name === 'NotAllowedError' ? '请允许本机页面使用麦克风，然后重试。'
          : '无法开启麦克风，请检查设备或浏览器的录音权限。')
      }
    }

    listen(toggle, 'click', event => {
      if (event.isTrusted) current ? stop() : void start()
    })
    listen(window, 'pagehide', () => stop())
    listen(document, 'tab-dictation:installed', reflectInstallation)
    listen(document, 'tab-dictation:stop', () => stop())
    reflectInstallation()
    if (inBrowser) {
      $('model').textContent = 'SenseVoice Small · 浏览器本地识别'
      $('intro').textContent = '保持此页打开，在其他网页点入输入框即可说话。首次开启下载约 228 MiB，录音留在浏览器。'
      $('vocabulary').hidden = false
      $('budget').textContent = '热词用于校正专名的大小写与断词。自定义词优先，合计最多 48 个词、256 个字符。'
      $('dev').hidden = $('edition').hidden = document.documentElement.dataset.dev !== 'true'
    } else {
      const options = {cache:'no-store', signal:ui.signal}
      fetch(asset('health'), options).then(r => r.json()).then(async health => {
        const devReady = health.loader ?? await fetch(asset('tab-dictation.dev.user.js'), options)
          .then(r => r.ok).catch(() => false)
        if (ui.signal.aborted) return
        $('model').textContent = health.model
        $('vocabulary').hidden = !(health.vocabulary ?? (devReady && health.model.includes('Qwen3')))
        $('dev').hidden = $('edition').hidden = !devReady
        if (health.active && !current) setMode('off', '另一页面已开启麦克风', '请使用之前的常驻页，或先在那一页关闭听写。')
      }).catch(() => { if (!ui.signal.aborted) $('model').textContent = '本机服务未连接' })
    }

    listen(document, 'tab-dictation:update', updates(revision, ui.signal, () => {
      ui.abort()
      const next = stop('', true)
      bars.forEach(el => el.remove())
      return next
    }))
    document.dispatchEvent(new Event('tab-dictation:ready'))
    if (carry) void start(carry)
  }

  // Only fixed, same-origin assets can be loaded. A revision is an opaque
  // cache key, never a path or code supplied through the event.
  function stage(name, revision, signal) {
    return new Promise((resolve, reject) => {
      const css = name === 'style.css'
      const tag = document.createElement(css ? 'link' : 'script')
      let factory
      function done(error) {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        tag.onload = tag.onerror = null
        // A detached, timed-out script can still finish executing. Keep a
        // no-op registration so that it can never mount a second dashboard.
        if (!css) tag[register] = () => {}
        if (!css || error) tag.remove()
        if (error) reject(error)
        else resolve(factory)
      }
      function cancel() { done(new Error('Update cancelled')) }
      const timeout = setTimeout(cancel, 15000)
      signal.addEventListener('abort', cancel, {once:true})
      tag.onerror = cancel
      const url = asset(name, revision)
      if (css) {
        tag.rel = 'stylesheet'
        tag.media = 'not all'
        tag.href = url.href
      } else {
        tag[register] = next => { factory = next }
        tag.src = url.href
      }
      tag.onload = () => {
        if (!dev() || (name === 'app.js' && typeof factory !== 'function')) return cancel()
        if (css) {
          tag.media = 'all'
          for (const old of document.querySelectorAll('link[rel="stylesheet"]')) {
            const href = new URL(old.href, base)
            if (old !== tag && href.origin === url.origin && href.pathname === url.pathname) old.remove()
          }
        }
        done()
      }
      document.head.append(tag)
    })
  }

  async function fetchSource(name, revision, signal) {
    const response = await fetch(asset(name, revision), {signal, cache:'no-store', redirect:'error'})
    if (!response.ok || response.redirected) throw new Error('Update unavailable')
    return response.text()
  }

  async function markup(revision, signal) {
    const source = await fetchSource('./', revision, signal)
    const page = new DOMParser().parseFromString(source, 'text/html')
    const ids = [...draftIds, 'toggle','action','echo','intro','count','scope-info','choices','model',
      'installed','install','dev','edition','vocabulary','budget','wave','state','detail']
    if (ids.some(id => !page.getElementById(id)) || page.body.querySelector('script,iframe,object,embed'))
      throw new Error('Incomplete dashboard markup')
    return page.body
  }

  function replaceMarkup(body) {
    const active = document.activeElement
    const drafts = draftIds.map(id => {
      const field = $(id)
      return {id, focus:field === active, value:field.value, checked:field.checked,
        start:field.selectionStart, end:field.selectionEnd, direction:field.selectionDirection,
        top:field.scrollTop, left:field.scrollLeft}
    })
    document.body.replaceChildren(...body.childNodes)
    for (const draft of drafts) {
      const field = $(draft.id)
      field.value = draft.value
      if (draft.id === 'context') field.checked = draft.checked
      if (draft.start != null) field.setSelectionRange(draft.start, draft.end, draft.direction)
      field.scrollTop = draft.top
      field.scrollLeft = draft.left
    }
    return () => {
      const focused = drafts.find(draft => draft.focus)
      if (focused && document.hasFocus()) $(focused.id).focus({preventScroll:true})
    }
  }

  function updates(revision, signal, dispose) {
    const known = new Set(['public/style.css','public/index.html','public/app.js','public/meter.js'])
    if (inBrowser) { known.add('browser/engine.js'); known.add('browser/worker.js') }
    const pending = new Set()
    let latest = revision, busy = false
    async function flush() {
      busy = true
      while (pending.size && dev() && !signal.aborted) {
        const files = new Set(pending)
        const next = latest
        pending.clear()
        const previousEngine = globalThis.TabDictationBrowser
        try {
          if (files.has('public/style.css')) await stage('style.css', next, signal)
          const remount = [...files].some(file => file !== 'public/style.css')
          if (remount) {
            const body = files.has('public/index.html') ? await markup(next, signal) : null
            const factory = files.has('public/app.js') ? await stage('app.js', next, signal) : mount
            if (files.has('public/meter.js')) await fetchSource('meter.js', next, signal)
            if (files.has('browser/worker.js')) await fetchSource('worker.js', next, signal)
            if (files.has('browser/engine.js')) {
              await stage('engine.js', next, signal)
              if (globalThis.TabDictationBrowser === previousEngine ||
                  typeof globalThis.TabDictationBrowser?.prepare !== 'function') throw new Error('Invalid engine')
            }
            if (!dev() || signal.aborted) return
            if (pending.size) {
              for (const file of files) pending.add(file)
              continue
            }
            const carry = dispose()
            const old = body && Array.from(document.body.childNodes)
            let restore
            try {
              restore = body && replaceMarkup(body)
              factory(carry, next)
            } catch (error) {
              releaseStream(carry)
              if (old) document.body.replaceChildren(...old)
              if (inBrowser) globalThis.TabDictationBrowser = previousEngine
              mount()
              throw error
            }
            restore?.()
          }
          document.dispatchEvent(new CustomEvent('tab-dictation:updated', {
            detail:JSON.stringify({revision:next, files:[...files]})
          }))
        } catch {
          if (inBrowser) globalThis.TabDictationBrowser = previousEngine
          if (!signal.aborted) $('detail').textContent = '更新暂时不可用，已保留当前版本。'
        }
      }
      busy = false
    }
    return event => {
      if (!dev()) return
      let update
      try { update = JSON.parse(event.detail) } catch { return }
      if (typeof update?.revision !== 'string' || !update.revision || update.revision.length > 128 ||
          update.revision === revision || !Array.isArray(update.files)) return
      const files = update.files.filter(name => known.has(name))
      if (!files.length) return
      latest = update.revision
      for (const file of files) pending.add(file)
      if (!busy) void flush()
    }
  }

  const staged = document.currentScript?.[register]
  if (staged) staged(mount)
  else mount()
})()
