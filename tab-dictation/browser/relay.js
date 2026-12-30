// Included only in the browser-only installer. No cross-origin HTTP grant.
// Requests share an encrypted mailbox. Each reply uses a fresh, one-use name.
// Only the microphone tab bridges requests into its own trusted document.
function createRelay(local, current, id) {
  const focus = 'tab-dictation.focus'
  const release = 'tab-dictation.release'
  let cached, imported
  function getKey(session) {
    if (cached !== session) {
      cached = session
      imported = keyFor(session)
    }
    return imported
  }

  // Split the active interval and old finalizations so batched manager writes
  // can't replace a new focus confirmation with a delayed release. Requests
  // are idempotent, including retransmissions of the same confirmation.
  if (local) {
    for (const box of [focus, release]) {
      GM_addValueChangeListener(box, async (_name, _old, packet) => {
        const session = current()
        if (!session || !packet || !/^[a-f0-9]{32}$/.test(packet.ticket)) return
        const {ticket} = packet
        try {
          const key = await getKey(session)
          const request = await openBox(key, 'request:' + ticket, packet)
          if (current() !== session || Math.abs(Date.now() - request.sent) > 2500) return
          const reply = 'tab-dictation.reply.' + ticket
          let result
          const listen = event => { result = JSON.parse(event.detail) }
          document.addEventListener(reply, listen, {once:true})
          try {
            document.dispatchEvent(new CustomEvent('tab-dictation:request', {
              detail:JSON.stringify({ticket, path:request.path, headers:request.headers})
            }))
          } finally { document.removeEventListener(reply, listen) }
          if (!result || session !== current()) return
          const message = await seal(key, reply, result)
          if (session !== current()) return
          GM_setValue(reply, message)
          // Only delete an orphaned reply if its tab navigated away.
          setTimeout(() => { if (GM_getValue(reply,null)) GM_deleteValue(reply) }, 5000)
        } catch { /* Expired capability or interrupted navigation. */ }
      })
    }
  }

  async function send(path, session, headers, complete, currentRound = () => true) {
    if (path === '/stop') return complete(200, {stopped:true})
    const ticket = id()
    const box = path === '/release' ? release : focus
    const reply = 'tab-dictation.reply.' + ticket
    let listener, finished = false, decoding = false, consume
    // A suspended event loop can service a timeout before the already stored
    // reply's change listener. Check the mailbox before giving up the ticket.
    const recover = () => {
      if (finished || decoding) return true
      const saved = GM_getValue(reply, null)
      if (saved && consume) {
        void consume(saved)
        return true
      }
      return false
    }
    const timers = [setTimeout(() => {
      if (finished) return
      if (!recover()) return finish(0)
      timers.push(setTimeout(() => finish(0), 900))
    }, 3000)]
    function finish(status, body) {
      if (finished) return
      finished = true
      timers.forEach(clearTimeout)
      if (listener !== undefined) GM_removeValueChangeListener(listener)
      if (GM_getValue(reply, null)) GM_deleteValue(reply)
      complete(status, body)
    }
    try {
      const key = await getKey(session)
      const packet = await seal(key, 'request:' + ticket, {path, headers, sent:Date.now()})
      if (finished || current() !== session || !currentRound()) return finish(0)
      consume = async message => {
        if (!message || finished || decoding) return
        decoding = true
        try {
          const result = await openBox(key, reply, message)
          if (current() === session) finish(result.status, result.body)
          else finish(0)
        } catch { finish(0) }
      }
      listener = GM_addValueChangeListener(reply, (_name, _old, message) => consume(message))
      const submit = attempt => {
        if (finished) return
        if (current() !== session || !currentRound()) return finish(0)
        if (!attempt || !recover())
          GM_setValue(box, {ticket, attempt, ...packet})
      }
      submit(0)
      timers.push(setTimeout(() => submit(1), 360), setTimeout(() => submit(2), 850))
    } catch { finish(0) }
  }
  send.reset = () => {
    cached = imported = null
    if (local) {
      GM_deleteValue(focus)
      GM_deleteValue(release)
    }
  }
  return send
}
