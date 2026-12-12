// Optional Workers AI suggestions. The microphone page alone owns this module.
// Never put a token, context, transcript or model response in manager storage.
(() => {
  'use strict'

  const privateText = /(?:@|https?:|www\.|\/\/|\p{Nd}{6}|[a-z0-9_-]{28}|(?:\d[ .-]?){9}|password|passcode|pin\s*code|one[- ]time|api[ _-]?key|access[ _-]?token|bearer\s|secret|密码|密碼|验证码|驗證碼|银行卡|銀行卡|信用卡|口令|パスワード|暗証番号)/iu
  const safe = (value, length) => typeof value === 'string' && !!value.trim() &&
    Array.from(value).length <= length && !privateText.test(value) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(value)

  function address(raw) {
    try {
      const u = new URL(raw.trim())
      if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash ||
        !/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname) ||
        !['/', '/polish'].includes(u.pathname)) return ''
      return u.origin + '/polish'
    } catch { return '' }
  }

  function publicTerms(value) {
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter(w => safe(w,24) && /^\p{L}[\p{L}\p{M}]{1,23}$/u.test(w)))].slice(0,16)
  }

  // Each live document and SPA route has a random ID. A page is its own
  // serialized queue, so a second sentence sees the first sentence's edit.
  // Independent pages can complete out of order. Nothing survives a stop.
  function conversations(endpoint, token, report) {
    const pages = new Map()
    const seen = new Map()
    const calls = new Map()
    const since = Date.now()
    let open = true

    function cancel(target) {
      const list = calls.get(target)
      if (list) for (const [controller,index] of list) {
        controller.abort()
        if (open) report(target,index,{note:'已取消润稿，保留原句'})
      }
      calls.delete(target)
    }

    function close() {
      open = false
      for (const key of calls.keys()) cancel(key)
      pages.clear()
      seen.clear()
      token = ''
    }

    async function submit(page, key, index, text, context, controller) {
      if (!open || controller.signal.aborted) return
      const history = page.history.slice(-6)
      let body = JSON.stringify({text, context, history})
      const bytes = new TextEncoder()
      while (history.length && bytes.encode(body).length > 32768) {
        history.shift()
        body = JSON.stringify({text, context, history})
      }
      const timer = setTimeout(() => controller.abort('timeout'), 20000)
      try {
        const response = await fetch(endpoint, {
          method:'POST', credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
          mode:'cors', cache:'no-store', signal:controller.signal,
          headers:{'Content-Type':'application/json', Authorization:'Bearer ' + token}, body
        })
        if (!open || controller.signal.aborted) return
        if (!response.ok) {
          const reason = response.status === 429 ? '请求较多，已保留原句' :
            response.status === 401 ? '服务口令无效' : '服务暂不可用，已保留原句'
          report(key,index,{note:reason})
          return
        }
        const result = await response.json()
        if (!open || controller.signal.aborted) return
        const edit = result?.text
        if (!safe(edit,Math.min(768,Array.from(text).length * 2 + 32)) ||
            /<\s*\/?\s*(?:think(?:ing)?|reasoning|analysis)\b/i.test(edit) ||
            edit.includes(token)) throw new Error('Unexpected suggestion')
        page.history.push({user:text, assistant:edit})
        if (page.history.length > 6) page.history.shift()
        report(key,index,{text:edit})
      } catch {
        if (open && (!controller.signal.aborted || controller.signal.reason === 'timeout'))
          report(key,index,{note:'润稿未完成，已保留原句'})
      } finally { clearTimeout(timer) }
    }

    function update(msg,key) {
      if (!open || !(msg.start >= since) || !/^[a-f0-9]{32}$/.test(msg.page) ||
          !/^[a-f0-9]{16}$/.test(msg.tab) || !['textarea','input','rich'].includes(msg.field)) return
      if (['edited','cancelled','sensitive','paused'].includes(msg.reason)) {
        cancel(key)
        return
      }
      if (msg.reason !== 'written' || typeof msg.text !== 'string' || !msg.text.trim() ||
          msg.text !== msg.delivered || !Array.isArray(msg.sentences)) return
      // A receipt must cover these sentences, in this order. The recognizer
      // may insert a single space at language-dependent boundaries.
      let at = 0
      for (const sentence of msg.sentences) {
        if (typeof sentence !== 'string') return
        if (!msg.text.startsWith(sentence,at) && msg.text[at] === ' ') at++
        if (!msg.text.startsWith(sentence,at)) return
        at += sentence.length
      }
      if (at !== msg.text.length) return
      const count = Number.isSafeInteger(msg.finalized) ? Math.min(msg.sentences.length,msg.finalized) :
        msg.done ? msg.sentences.length : 0
      const offset = seen.get(key) || 0
      if (count <= offset) return
      const name = msg.tab + '/' + msg.page
      let page = pages.get(name)
      if (!page) {
        if (pages.size >= 32) {
          const expired = [...pages].find(([,value]) => !value.pending)
          if (!expired) {
            report(key,offset,{note:'页面队列已满，已保留原句'})
            return
          }
          pages.delete(expired[0])
        }
        page = {history:[],pending:0,tail:Promise.resolve()}
      }
      pages.delete(name)
      pages.set(name,page)
      seen.set(key,count)
      const context = publicTerms(msg.context)
      for (let i=offset; i<count; i++) {
        const text = msg.sentences[i]
        if (!safe(text,512) || text.includes(token)) {
          if (text) report(key,i,{note:'可能含隐私信息或句子过长，仅本地保留'})
          continue
        }
        if (page.pending >= 8) {
          report(key,i,{note:'等待润稿的句子较多，已保留原句'})
          continue
        }
        const controller = new AbortController()
        if (!calls.has(key)) calls.set(key,new Map())
        calls.get(key).set(controller,i)
        page.pending++
        report(key,i,{note:'正在润稿…'})
        const next = () => submit(page,key,i,text,context,controller)
        page.tail = page.tail.then(next,next).finally(() => {
          page.pending--
          const jobs = calls.get(key)
          jobs?.delete(controller)
          if (jobs && !jobs.size) calls.delete(key)
        })
      }
    }

    return {update,close}
  }

  function mount({root,send,state}) {
    const lifetime = new AbortController()
    const slots = new Map()
    const entries = state.entries ??= new Map()
    const build = (tag,parent,css,text='') => {
      const el = document.createElement(tag)
      el.className = css
      el.textContent = text
      return parent.appendChild(el)
    }
    root.replaceChildren()
    root.className = 'try polish-panel'
    root.setAttribute('data-no-dictation','')
    const form = build('details',root,'')
    const header = build('summary',form,'polish-heading','DeepSeek 润稿')
    const status = build('span',header,'polish-mode','已关闭')
    const marker = build('span',document.querySelector('header .local'),'polish-live','云端润稿已开启')
    marker.hidden = true
    build('p',form,'polish-info','开启后，向你指定的 Workers AI 服务发送已写入的定稿、最多 16 个当前可见词和本页最近 6 轮对话。不同页面分别处理。生效前的语音、未投递的语音和自定义词表不会上传。')
    build('p',form,'polish-info','请使用自己的私有 Worker。服务可能按量计费。润稿只显示在听写记录里，可单独复制。')
    const fields = build('div',form,'polish-fields')
    const makeInput = (name,id,type,placeholder) => {
      const wrapper = build('label',fields,'',name)
      const el = build('input',wrapper,'')
      el.id = id
      el.type = type
      el.placeholder = placeholder
      el.autocomplete = 'off'
      el.spellcheck = false
      el.maxLength = type === 'password' ? 128 : 240
      el.setAttribute('data-no-dictation','')
      return el
    }
    const url = makeInput('私有 Worker 地址','polish-url','url','https://名称.账户.workers.dev/polish')
    const secret = makeInput('服务专用口令','polish-token','password','请勿输入 Cloudflare 账户密钥')
    const toggle = build('button',fields,'','开启润稿')
    toggle.id = 'polish-toggle'
    toggle.type = 'button'
    toggle.setAttribute('aria-pressed','false')
    const notice = build('p',form,'polish-info')
    notice.id = 'polish-notice'
    notice.setAttribute('role','status')
    let agent, endpoint, token, ready = false
    const clearPending = () => {
      agent?.close()
      agent = null
      for (const [key,rows] of entries) {
        for (const [index,result] of rows) if (result.note === '正在润稿…')
          report(key,index,{note:'已停止润稿，保留原句'})
      }
    }

    function render(section,index,result) {
      const row = section.querySelectorAll('.log-row')[index]
      if (!row) return
      let block = row.querySelector('.polish-result')
      block ??= build('div',row,'polish-result')
      block.replaceChildren()
      if (!result.text) {
        build('span',block,'',result.note)
        return
      }
      const content = build('div',block,'')
      build('span',content,'','DeepSeek 建议')
      build('p',content,'polish-text',result.text).dir = 'auto'
      const copy = build('button',block,'polish-copy','复制润稿')
      copy.type = 'button'
      copy.setAttribute('aria-label','复制第 ' + (index + 1) + ' 句润稿')
      copy.addEventListener('click',async event => {
        if (!event.isTrusted) return
        event.stopPropagation()
        try {
          await navigator.clipboard.writeText(result.text)
          copy.textContent = '已复制'
        } catch { copy.textContent = '请手动复制' }
      },{signal:lifetime.signal})
    }

    function report(key,index,result) {
      if (!entries.has(key)) entries.set(key,new Map())
      entries.get(key).set(index,result)
      const section = slots.get(key)
      if (section && !lifetime.signal.aborted) render(section,index,result)
    }

    function reflect() {
      const active = !!agent
      marker.hidden = !active
      status.textContent = active ? '已开启 · 每页独立' : '已关闭'
      url.disabled = secret.disabled = active
      toggle.textContent = active ? '关闭润稿' : '开启润稿'
      toggle.setAttribute('aria-pressed',String(active))
      notice.textContent = active ? '本次开启有效。停止听写时清除口令和对话上下文。' :
        '口令只用于连接你的 Worker。关闭后需要重新输入。'
    }

    function disable() {
      clearPending()
      endpoint = token = secret.value = ''
      if (ready) send({type:'polish',enabled:false})
      reflect()
    }

    toggle.addEventListener('click',event => {
      if (!event.isTrusted) return
      if (agent) return disable()
      const checked = address(url.value)
      if (!checked) {
        notice.textContent = '请填写完整的 HTTPS Worker 地址，使用 workers.dev 域名。'
        return
      }
      if (!/^[a-zA-Z0-9_-]{32,128}$/.test(secret.value)) {
        notice.textContent = '请提供 32 至 128 位服务专用口令。'
        return
      }
      endpoint = url.value = checked
      token = secret.value
      secret.value = ''
      agent = conversations(endpoint,token,report)
      if (ready) send({type:'polish',enabled:true})
      reflect()
    },{signal:lifetime.signal})
    reflect()

    return {
      ready() {
        ready = true
        if (agent) send({type:'polish',enabled:true})
      },
      update(msg,section,key) {
        if (!agent || !ready) return
        slots.set(key,section)
        agent.update(msg,key)
      },
      restore(_target,section,key) {
        slots.set(key,section)
        for (const [index,result] of entries.get(key) || []) render(section,index,result)
      },
      clear() {
        const enabled = !!agent
        clearPending()
        entries.clear()
        slots.clear()
        if (enabled) agent = conversations(endpoint,token,report)
      },
      stop() { ready = false; disable() },
      dispose() {
        ready = false
        disable()
        lifetime.abort()
        marker.remove()
        slots.clear()
      }
    }
  }

  window.TabDictationPolish = {mount}
})()
