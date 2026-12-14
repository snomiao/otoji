function installWake({local,on,hot,now,id,session,owner,tabId,pageId,active,deepFocus,
    eligible,value,privateEditor,insert,seal,openBox,keyFor}) {
  const bus = 'tab-dictation.wake.v1'
  const ack = bus + '.ack'
  const fields = new Map(), bindings = new Map(), seen = new Map(), received = new Set()
  const node = name => document.getElementById?.('wake-' + name)
  let key = '', epoch = 0, pending, composing, writing, disposed = false
  let sequence = Promise.resolve()
  const status = message => {
    if (local && node('status')) node('status').textContent = message
  }
  function current() {
    if (disposed || hot?.signal.aborted || !session() || (local && owner() !== session())) return ''
    const live = GM_getValue('tab-dictation.live.v1',null)
    return live?.wake === true && live.key === session() && Math.abs(now()-live.at) < 15000 ? live.key : ''
  }
  function draw() {
    if (!local || !node('bindings')) return
    node('bindings').textContent = bindings.size ? [...bindings.keys()].join('、') : '暂无绑定'
  }
  function reset(keepCursor = false) {
    epoch++
    pending?.finish(false)
    sequence = Promise.resolve()
    composing = null
    fields.clear()
    bindings.clear()
    if (!keepCursor) seen.clear()
    received.clear()
    draw()
  }
  function sync() {
    const next = current()
    if (key === next) return
    reset()
    key = next
    if (local) status(key ? '唤醒词模式已开启。只按唤醒词写入，不自动发送。' : '唤醒词模式已关闭')
  }
  const valid = n => !!key && epoch === n && current() === key
  async function publish(channel,msg,n) {
    const box = await seal(await keyFor(key),channel,{...msg,at:now()})
    if (!valid(n)) return
    GM_setValue(channel,box)
    setTimeout(() => {
      if (GM_getValue(channel,null)?.iv === box.iv) GM_deleteValue(channel)
    },8000)
  }
  function listen(channel,handle) {
    GM_addValueChangeListener(channel,async (_name,_old,box) => {
      const n = epoch
      if (!box || !valid(n)) return
      try {
        const msg = await openBox(await keyFor(key),channel,box)
        if (valid(n) && Math.abs(now()-msg.at) < 5000) handle(msg,n)
      } catch { /* unrelated ciphertext or expired session */ }
    })
  }
  // Only the target document knows the editor, URL and previous value.
  function safe(el) {
    return el?.isConnected && !el.readOnly && !el.matches(':disabled') &&
      !el.closest('.xterm,.xterm-helper-textarea,[data-private],[data-no-dictation]') &&
      !privateEditor(el) && (el.tagName === 'TEXTAREA' || el.isContentEditable ||
        (el.tagName === 'INPUT' && el.type === 'text'))
  }
  function apply(msg) {
    if (msg.action === 'forget') return fields.delete(msg.ref)
    if (msg.page !== pageId()) return false
    if (msg.action === 'bind') {
      const slice = active(), el = slice?.group?.el
      if (!slice || slice.id !== msg.target || slice.mode || slice.until || slice.group.dead ||
          slice.group.terminal || !safe(el) || deepFocus() !== el || !eligible(el)) return false
      fields.set(msg.ref,{el,previous:value(el),href:location.href,parent:el.parentElement,
        form:el.form,label:el.getAttribute('aria-label')})
      if (fields.size > 64) fields.delete(fields.keys().next().value)
      return true
    }
    const dest = fields.get(msg.ref)
    if (!dest || msg.action !== 'write' || typeof msg.text !== 'string' || !msg.text.trim() ||
        msg.text.length > 2048) return false
    const {el} = dest
    if (dest.href !== location.href || !safe(el) || el.parentElement !== dest.parent ||
        el.form !== dest.form || el.getAttribute('aria-label') !== dest.label ||
        value(el) !== dest.previous) return false
    writing = el
    try {
      if (!insert(el,msg.text)) return false
      for (const item of fields.values()) if (item.el === el) item.previous = value(el)
      return true
    } finally { writing = null }
  }
  if (!local) {
    listen(bus + '.' + tabId,(msg,n) => {
      if (msg.tab !== tabId || received.has(msg.ticket)) return
      received.add(msg.ticket)
      if (received.size > 256) received.delete(received.values().next().value)
      let ok = false
      try { ok = apply(msg) } catch { /* instructions never retry a write */ }
      if (msg.action !== 'forget') void publish(ack,{ticket:msg.ticket,ok},n).catch(()=>{})
    })
    on(document,'input',event => {
      for (const [ref,dest] of fields) {
        if (dest.el !== writing && event.composedPath().includes(dest.el)) fields.delete(ref)
      }
    },true)
  } else {
    listen(ack,msg => {
      if (pending && pending.ticket === msg.ticket) pending.finish(msg.ok === true)
    })
  }
  function call(msg,n) {
    return new Promise(resolve => {
      const ticket = id()
      const finish = ok => {
        clearTimeout(timer)
        if (pending?.ticket === ticket) pending = null
        resolve(ok)
      }
      const timer = setTimeout(()=>finish(false),5000)
      pending = {ticket,finish}
      void publish(bus + '.' + msg.tab,{...msg,ticket},n).catch(()=>finish(false))
    })
  }
  const forget = dest => {
    if (dest) void publish(bus + '.' + dest.tab,{...dest,action:'forget',ticket:id()},epoch).catch(()=>{})
  }
  const trim = text => text.replace(/^[\s，。！？、,.!?:：；;]+|[\s，。！？、,.!?:：；;]+$/gu,'')
  const command = /^(绑定|綁定|解绑|解綁)\s*[唤喚]醒[词詞][\s，,:：]*([\p{L}\p{N}]{1,24})$/u
  async function route(raw,msg,n) {
    if (!valid(n)) return
    const line = trim(raw)
    if (!line) return
    const end = trim(node('end')?.value || '') || '完毕'
    if (end.length > 24) return status('结束词过长，请使用 24 个字符以内的词')
    const op = command.exec(line)
    if (op) {
      composing = null
      const name = op[2]
      if (op[1].startsWith('解')) {
        const dest = bindings.get(name)
        if (!dest) return status('未找到此唤醒词')
        bindings.delete(name)
        forget(dest)
        draw()
        return status('已解绑 ' + name)
      }
      if (name === end || (!bindings.has(name) && bindings.size >= 32))
        return status('唤醒词与结束词重复，或已达到 32 个绑定上限')
      if (!msg.tab || !msg.page || !msg.target || !['input','textarea','rich'].includes(msg.field))
        return status('请先聚焦要绑定的普通输入框')
      const dest = {ref:id(),tab:msg.tab,page:msg.page}
      const ok = await call({...dest,target:msg.target,action:'bind'},n)
      if (!valid(n)) return
      if (!ok) return status('未绑定，请确认焦点和输入框没有变化')
      forget(bindings.get(name))
      bindings.set(name,dest)
      draw()
      return status('已绑定 ' + name)
    }
    if (composing && now()-composing.at > 30000) composing = null
    let body = raw.trim()
    if (!composing) {
      const name = [...bindings.keys()].sort((a,b)=>b.length-a.length).find(w=>line.startsWith(w))
      if (!name) return
      composing = {name,at:now(),text:'',end}
      body = body.slice(body.indexOf(name)+name.length).replace(/^[\s，。！？、,.!?:：；;]+/u,'')
    }
    const task = composing
    task.text += (/[a-z0-9]$/i.test(task.text) && /^[a-z0-9]/i.test(body) ? ' ' : '') + body
    if (task.text.length > 2048) {
      composing = null
      return status('内容过长，已取消写入')
    }
    const normalized = trim(task.text)
    const suffix = task.end === '完毕' && normalized.endsWith('完畢') ? '完畢' : task.end
    if (!normalized.endsWith(suffix)) return status('正在听取 ' + task.name + '，说「' + task.end + '」结束')
    composing = null
    const text = normalized.slice(0,-suffix.length).replace(/[\s，,、]+$/u,'').trim()
    const dest = bindings.get(task.name)
    if (!dest || !text) return status('没有需要写入的内容')
    const ok = await call({...dest,action:'write',text},n)
    if (!valid(n)) return
    if (!ok) {
      bindings.delete(task.name)
      forget(dest)
      draw()
    }
    status(ok ? '已写入 ' + task.name + '，未发送' : '未确认写入，不会重试。请核对目标后重新绑定')
  }
  if (local) {
    on(document,'tab-dictation:ready',() => { sync(); draw() })
    on(document,'tab-dictation:wake-log',event => {
      const n = epoch
      if (!valid(n)) return
      let msg
      try { msg = JSON.parse(event.detail) } catch { return }
      if (!Array.isArray(msg?.sentences) || !Number.isSafeInteger(msg.finalized) ||
          msg.finalized > msg.sentences.length || ['sensitive','paused','edited','cancelled'].includes(msg.reason)) return
      const token = msg.target + '/' + msg.start
      const from = seen.get(token) || 0
      if (msg.finalized <= from) return
      seen.set(token,msg.finalized)
      if (seen.size > 1024) seen.delete(seen.keys().next().value)
      for (const raw of msg.sentences.slice(from,msg.finalized)) {
        if (typeof raw !== 'string' || !raw || raw.length > 2048) continue
        sequence = sequence.then(()=>route(raw,msg,n)).catch(()=>{ if (valid(n)) status('无法写入，请重新绑定') })
      }
    })
    on(document,'click',event => {
      if (!event.isTrusted || event.target !== node('clear') || !valid(epoch)) return
      const all = [...bindings.values()]
      reset(true)
      all.forEach(forget)
      status('已清除全部唤醒词')
    },true)
  }
  hot?.dispose(()=>{ disposed = true; sync() })
  return sync
}
