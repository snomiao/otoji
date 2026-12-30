(() => {
  'use strict'

  // Loading a replacement script registers a factory on that exact script
  // element. The running dashboard stays mounted through loading and parsing.
  const register = Symbol.for('tab-dictation:mount')
  const base = new URL('./', document.baseURI || location.href)
  const offlineJR = document.documentElement.dataset.offlineJr === 'true'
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

  function localPolish(text) {
    // Check a folded copy only. Keep the speaker's names, spelling and script.
    if (typeof text !== 'string' || text.length > 480 || Array.from(text).length > 240) return ''
    const check = text.normalize('NFKC').toLowerCase().replace(/[\t\r\n]/g, ' ').replace(/\u200d/g, '')
    if (!/[\p{L}\p{N}]/u.test(check) || /[\p{Cc}\p{Cf}\p{Cs}\p{Sc}]/u.test(check)) return ''
    const compact = check.replace(/[\s\p{P}\p{S}]/gu, '')

    // Addresses, including spoken or spaced email, domains and IP literals.
    if (/@|:\s*\/\s*\/|\b(?:https?|www|mailto|otpauth|ftp|localhost)\b|(?:网址|網址|邮箱|郵箱|电邮|電郵)|\be[- ]?mail\b/u.test(check)) return ''
    if (/[\p{L}\p{N}]\.[\p{Script=Latin}\p{Script=Cyrillic}]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:\.|。|点|點|\bdot\b)\s*(?:com|cn|org|net|io|dev|app|co|me|jp|uk|edu|gov|xyz|ai|中国|中國|香港|公司)(?![a-z])/u.test(check)) return ''

    // Authentication, payment and personal identifiers. Err on the side of manual review.
    if (/(?:密[码碼钥鑰匙]|[秘私公][钥鑰]|口令|令牌|助[记記][词詞]|[验驗認认][证證][码碼]|动态码|動態碼|安全[码碼]|授[权權][码碼]|取件[码碼]|一次性[代密]?[码碼]|暗証番号|パスワード|認証コード|秘密鍵|비밀번호|인증번호)/u.test(compact)) return ''
    if (/(?:付款|支付|付[钱錢]|[转轉][帐账帳賬]|[汇匯]款|收款|打款|扣款|[银銀]行|信用卡|借[记記]卡|卡[号號]|[账帳帐賬][号號户戶]|身[份分]|[护護]照|[驾駕]照|社保|税[号號]|手机[号號]|手機號|電話番号|個人番号|マイナンバー|送金|振込|クレジットカード|주민등록번호|계좌번호|송금)/u.test(compact)) return ''
    if (/(?:password|passcode|passphrase|secret|apikey|accesskey|privatekey|signingkey|recoverykey|seedphrase|verificationcode|securitycode|onetimecode|authcode|credential|passport|socialsecurity|idnumber|nationalid|identity|taxid|driverlicen[cs]e|creditcard|debitcard|cardnumber|bankaccount|accountnumber|routingnumber|payment|paypal|transfer)/u.test(compact)) return ''
    if (/\b(?:pwd|p[ ._-]*i[ ._-]*n|otp|totp|2fa|mfa|token|bearer|cvv|cvc|iban|ssn|id|pay|bank|invoice|usd|cny|eur|jpy|btc|usdt)\b|\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|akia[a-z0-9])/u.test(check)) return ''

    // Separated digits, spoken codes, and unlabelled token-like strings.
    if (/[\p{N}零〇一二三四五六七八九幺两兩壹贰貳叁參肆伍陆陸柒捌玖]{6}|(?:zero|one|two|three|four|five|six|seven|eight|nine){6}/u.test(compact)) return ''
    if (/[\p{Script=Latin}\p{M}\p{N}_+\/=-]{24}|[a-f\d]{16}|(?=[a-z\d_-]*\d)[a-z\d_-]{16}/u.test(check)) return ''

    let out = text.trim().replace(/\s+/gu, ' ')
      .replace(/ +([，。！？、；：,.!?;:])/gu, '$1')
      .replace(/([,;!?])(?=\p{Script=Latin})/gu, '$1 ')
      .replace(/(\p{Script=Han})([,!?;.])(?= *\p{Script=Han}|$)/gu,
        (_, last, mark) => last + '，！？；。'[',!?;.'.indexOf(mark)])
      .replace(/([，。！？、；：]) +(?=\p{Script=Han})/gu, '$1')

    if (/[吗嗎]$/u.test(out)) return out + '？'
    // Some engines start a trailing match inside a supplementary Han character.
    if (/[\p{L}\p{N}\p{M}]/u.test(Array.from(out).at(-1) ?? '')) {
      const last = out.split(/[。！？!?]|\.(?=\s)/u).at(-1)
      if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(last)) out += '。'
      else if (/\p{Script=Latin}/u.test(last)) out += '.'
    }
    return out
  }

  // A verdict is only a candidate for the exact focused field. The isolated
  // manager verifies the lock and encrypts the result before routing it.
  function deliveryCandidate(message, mode) {
    const {target, tab, page, index, raw, text} = message
    if (!/^[0-9a-f]{32}$/.test(target) || !/^[0-9a-f]{16}$/.test(tab) ||
        !/^[0-9a-f]{32}$/.test(page) || !Number.isSafeInteger(index) || index < 0 ||
        !['local','cloud'].includes(mode) || typeof raw !== 'string') return
    const safe = !!(localPolish(raw) && localPolish(text))
    document.dispatchEvent(new CustomEvent('tab-dictation:candidate', {detail:JSON.stringify({
      target, tab, page, index, mode, ...(message.processed ? {processed:true,failed:!!message.failed} : {}), rewrite:!message.processed && mode === 'cloud' && !!document.getElementById('polish-rewrite')?.checked, raw:safe ? raw : '', text:safe ? text : ''
    })}))
  }

  function localSuggestions(msg, first, publish=deliveryCandidate) {
    // Reconstruct the receipt rather than trusting a possibly stale sentence
    // count. Blank or truncated editors are never acknowledged as complete.
    if (msg.reason !== 'written' || !msg.text || !msg.delivered || !msg.text.startsWith(msg.delivered) ||
        !Number.isSafeInteger(msg.finalized) || !Array.isArray(msg.sentences) ||
        msg.finalized > msg.sentences.length || msg.finalized <= first ||
        !['textarea','input','rich'].includes(msg.field)) return first
    let at = 0
    for (const [index,part] of msg.sentences.entries()) {
      if (typeof part !== 'string') return first
      if (!msg.text.startsWith(part,at) && msg.text[at] === ' ') at++
      if (!msg.text.startsWith(part,at)) return first
      at += part.length
      if (index < msg.finalized && at > msg.delivered.length) return first
    }
    if (at !== msg.text.length) return first
    for (let index=first; index<msg.finalized; ++index) {
      const raw = msg.sentences[index]
      publish({target:msg.target,tab:msg.tab,page:msg.page,index,raw,text:localPolish(raw)},'local')
    }
    return msg.finalized
  }

  function newJournal() {
    // Only plain snapshots are carried across code swaps. No session token,
    // DOM references, original editor contents or persistent browser storage.
    return {entries:new Map(), cleared:new Map(), session:0, sequence:0, pinned:true, top:0, polish:{}}
  }

  function destination({site, tab, field}) {
    let host = ''
    if (typeof site === 'string' && site) {
      try {
        const url = new URL(/^https?:\/\//i.test(site) ? site : 'https://' + site)
        host = url.hostname
        if (host.length > 48) host = '…' + host.slice(-47)
      } catch { /* Invalid locations never appear as text or links. */ }
    }
    const short = typeof tab === 'string' && /^[a-z0-9_-]+$/i.test(tab) ? 'Tab ' + tab.slice(0, 8) : ''
    const fields = {input:'输入框', text:'输入框', textarea:'多行文本框', search:'搜索框', email:'邮箱框',
      tel:'电话框', url:'网址栏', rich:'富文本', contenteditable:'富文本', '输入框':'输入框', '富文本':'富文本'}
    const name = typeof field === 'string' ? field.toLowerCase().replace(/^input[:/]/, '') : ''
    return [host, short, Object.hasOwn(fields, name) ? fields[name] : ''].filter(Boolean).join(' · ') || '无目标'
  }

  function bindJournal(history, listen, signal, polish, mode, activePage, translation, pipeline) {
    const box = $('log-list')
    if (!box) return null
    const notes=globalThis.otojiNotes?.mount(history,listen,signal)
    const clear = $('log-clear')
    const notice = $('log-notice')
    const statuses = {written:'已写入', waiting:'等待原框', 'no-target':'未投递', sensitive:'敏感跳过',
      paused:'暂停 · 未投递', edited:'手动编辑 · 已停止修订', cancelled:'已取消投递'}
    const views = new Map()
    // A title can arrive before or after the first log via the encrypted
    // userscript channel. Never attach it to messages forwarded to polish.
    const pendingTitles = history.pendingTitles ??= new Map()
    const canLabel = entry => entry.tab && entry.page &&
      !['sensitive','paused','no-target'].includes(entry.reason)
    function label(entry, snapshot) {
      if (!canLabel(entry)) entry.title = ''
      else if (!entry.title && snapshot && snapshot.tab === entry.tab && snapshot.page === entry.page)
        entry.title = snapshot.title
    }
    listen(document,'tab-dictation:title',event => {
      let snapshot
      try { snapshot = JSON.parse(event.detail) } catch { return }
      if (!snapshot || !/^[a-f0-9]{32}$/.test(snapshot.target) ||
          !/^[a-f0-9]{16}$/.test(snapshot.tab) || !/^[a-f0-9]{32}$/.test(snapshot.page) ||
          typeof snapshot.title !== 'string') return
      snapshot.title = snapshot.title.slice(0,180).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim()
      if (Number.isFinite(snapshot.at)) activePage?.(snapshot)
      if (!snapshot.title || snapshot.changed) return
      const key = history.session + '/' + snapshot.target
      const entry = history.entries.get(key)
      if (entry) {
        label(entry,snapshot)
        render(entry)
      } else {
        pendingTitles.set(key,snapshot)
        if (pendingTitles.size > 64) pendingTitles.delete(pendingTitles.keys().next().value)
      }
    })
    const buttons = new WeakMap()
    let count = 0
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text }
    const add = (parent, tag, name) => {
      const node = document.createElement(tag)
      node.className = 'log-' + name
      return parent.appendChild(node)
    }

    function sync() {
      box.hidden = !count
      clear.disabled = !notes?.hasOriginals?.() && !count && !history.notebook?.body.length
      $('log-empty').hidden = !!count
      set($('log-count'), count + ' 句')
      if (history.pinned) box.scrollTop = box.scrollHeight
    }

    function refreshNotes(){
      if(!notes)return
      const rows=notes.sync(Array.from(views.values(),v=>v.note))
      translation?.filter(rows)
    }
    if(notes)listen($('notes'),'input',()=>{clear.disabled=!notes?.hasOriginals?.() && !count && !$('notes').value})
    function render(entry) {
      let view = views.get(entry.key)
      if (!view) {
        const section = add(box, 'article', 'segment')
        const meta = add(section, 'div', 'meta')
        const time = new Date(entry.start).toLocaleTimeString('zh-CN', {hour12:false})
        set(add(meta, 'time', 'time'), time + ' · 第 ' + entry.number + ' 段')
        view = {section, start:entry.start, address:add(meta, 'span', 'destination'),
          status:add(meta, 'span', 'status'), version:add(meta, 'span', 'version'),
          body:add(section, 'div', 'sentences'), actual:add(section, 'p', 'delivered'), rows:[]}
        view.actual.setAttribute('aria-label', '本段实际写入')
        // A late first result can arrive after the next target's first draft.
        let after
        for (const other of views.values()) {
          if (other.start > entry.start && (!after || other.start < after.start)) after = other
        }
        if (after) box.insertBefore(section, after.section)
        views.set(entry.key, view)
      }
      set(view.address, entry.title || entry.destination)
      view.status.dataset.state = entry.reason
      set(view.status, statuses[entry.reason])
      const phase = entry.done ? '已定稿' : entry.stopped ? '已停止' : '识别中'
      set(view.version, phase + (entry.version > 1 ? ' · 第 ' + entry.version + ' 版' : ''))
      const times = (entry.timing || []).map((v,i)=>Number.isFinite(v)
        ? ['聚焦','失焦','开始说话','停止说话','识别完成'][i]+' '+new Date(v).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3}) : '')
      view.address.title = [entry.title, entry.destination, view.version.textContent, '第 ' + entry.number + ' 段', ...times].filter(Boolean).join(' · ')
      view.note={stopped:entry.stopped,speechStart:entry.timing?.[2],speechEnd:entry.timing?.[3],done:entry.done,skipped:!!history.cleared.get(entry.key),key:entry.key,start:entry.start,session:entry.session,sentences:entry.sentences,tip:view.address.title+' · '+view.status.textContent}
      refreshNotes()
      view.actual.hidden = entry.actual == null
      set(view.actual, entry.actual === '' ? '（未写入文字）' : entry.actual ?? '')
      count += entry.sentences.length - view.rows.length
      while (view.rows.length > entry.sentences.length) view.rows.pop().row.remove()
      entry.sentences.forEach((sentence, index) => {
        let line = view.rows[index]
        if (!line) {
          const row = add(view.body, 'div', 'row')
          const ordinal=add(row,'span','ordinal')
          const text = add(row, 'p', 'text')
          text.dir = 'auto'
          const copy = add(row, 'button', 'copy')
          copy.type = 'button'
          set(copy, '复制')
          copy.setAttribute('aria-label', '复制第 ' + entry.number + ' 段第 ' + (index + 1) + ' 句')
          buttons.set(copy, text)
          line = view.rows[index] = {row, text, copy, ordinal}
        }
        const floating=entry.reason==='no-target'
        line.ordinal.dataset.route=floating?'floating':'targeted'
        set(line.ordinal,floating?'悬浮':'已定向')
        if(index===entry.sentences.length-1 && entry.routeHint){
          line.hint??=add(line.row,'div','dispatch')
          set(line.hint,'预判 · '+entry.routeHint)
        }else if(line.hint){line.hint.remove();line.hint=null}
        set(line.text, sentence)
        line.copy.disabled = !sentence
        const dispatch = entry.dispatch?.get(index)
        if (dispatch) {
          line.receipt ??= add(line.row,'div','dispatch')
          set(line.receipt,dispatch)
        }
      })
    }

    const prepared=new Map()
    function processLine(msg,section,key,prep){
      const get=i=>pipeline?.refine(msg,i)
      polish?.update?.(msg,section,key,prep,get)
      if(polish?.isEnabled?.() && /^[a-f0-9]{32}$/.test(msg.target))return
      if(!pipeline?.listening() || !['waiting','written','no-target'].includes(msg.reason))return
      const entry=history.entries.get(key)
      const start=prep?.index??(entry.heard||0)
      const limit=prep?.index!=null?start+1:msg.finalized
      for(let i=start;i<limit;i++){
        const raw=msg.sentences[i],job=get(i)
        entry.heard=i+1
        const publish=text=>{
          const latest=history.entries.get(key)
          if(signal.aborted || latest?.session!==history.session || latest?.sentences[i]!==raw ||
             !['waiting','written','no-target'].includes(latest.reason))return
          if(job)translation?.polished(key,i,{text:text||raw})
          if(mode()==='cloud' && msg.reason!=='no-target')
            pipeline.publish({...msg,index:i,raw,text:job?text:raw},'cloud')
        }
        if(job){
          translation?.polished(key,i,{pending:true})
          job.then(publish)
        }else publish(raw)
      }
    }
    function record(msg) {
      if (typeof msg.target !== 'string' || !Number.isFinite(msg.start) ||
          !Number.isSafeInteger(msg.version) || msg.version < 0) return
      const key = history.session + '/' + (msg.target || 'gap-' + msg.start)
      const previous = history.entries.get(key)
      if (previous && msg.version < previous.version) return
      const all = Array.isArray(msg.sentences) && msg.sentences.every(s => typeof s === 'string')
        ? msg.sentences.slice() : []
      if (!all.length && typeof msg.text === 'string' && msg.text) all.push(msg.text)
      // After a clear, a full snapshot can contain old sentences again. Keep
      // only the count of cleared sentences for this open interval.
      const offset = history.cleared.get(key) || 0
      const sentences = all.slice(offset)
      while (sentences.at(-1) === '') sentences.pop()
      if (!sentences.length && !previous) return
      const reason = Object.hasOwn(statuses, msg.reason) ? msg.reason :
        previous?.reason ?? (msg.delivered ? 'written' : msg.tab ? 'waiting' : 'no-target')
      const entry = {
        key, routeHint:msg.routeHint, target:msg.target, number:previous?.number ?? ++history.sequence, start:msg.start,
        session:history.session, version:msg.version, sentences, through:offset + sentences.length,
        timing: ['focusStart','focusEnd','speechStart','speechEnd','recognizedAt']
          .map((k,i)=>msg[k] ?? previous?.timing?.[i] ?? null),
        tab:msg.tab ?? previous?.tab, page:msg.page ?? previous?.page, title:previous?.title,
        destination:msg.site || msg.tab || msg.field ? destination(msg) : previous?.destination || '无目标',
        dispatch:previous?.dispatch, localThrough:previous?.localThrough || 0, heard:previous?.heard || 0,
        reason, done:!!(msg.done || previous?.done), stopped:false
      }
      // Delivery is a target-wide snapshot, not necessarily split at sentence
      // boundaries. Display the difference once at the bottom of its segment.
      if (typeof msg.delivered === 'string' && msg.delivered !== msg.text) {
        if (!offset) entry.actual = msg.delivered
        else if (typeof msg.text === 'string') {
          let cut = 0
          for (const old of all.slice(0, offset)) {
            const index = msg.text.indexOf(old, cut)
            if (index < 0) { cut = -1; break }
            cut = index + old.length
          }
          if (cut > 0 && msg.delivered.startsWith(msg.text.slice(0, cut))) entry.actual = msg.delivered.slice(cut)
        }
      }
      label(entry,pendingTitles.get(key))
      pendingTitles.delete(key)
      history.entries.set(key, entry)
      render(entry)
      sync()
      const update = offset ? {...msg, sentences, text:sentences.join(' '),
        delivered:msg.text === msg.delivered ? sentences.join(' ') : entry.actual,
        finalized:Math.max(0,(msg.finalized || 0) - offset)} : msg
      translation?.record(key,update.voiceFlags?{...update,sentences:update.sentences.map((t,i)=>update.voiceFlags[i]==='block'?'':t)}:update)
      const prep=update.voiceFlags && !offset ? 'ordinary' : !offset && pipeline?.prepare()
      if(update.voiceFlags && (offset || update.reason==='no-target'))return
      if(prep==='ordinary' && update.reason!=='no-target'){
        prepared.set(key,update)
        if(prepared.size>64)prepared.delete(prepared.keys().next().value)
        if(['sensitive','paused','edited','cancelled'].includes(update.reason))polish?.update?.(update,views.get(key).section,key)
      }else processLine(update,views.get(key).section,key,prep==='hold')
      if (!offset && !update.voiceFlags && mode() === 'local') entry.localThrough = localSuggestions(msg,entry.localThrough,pipeline?.publish)
    }

    listen(document, 'tab-dictation:receipt', event => {
      let ack
      try { ack = JSON.parse(event.detail) } catch { return }
      if (!ack || !Number.isSafeInteger(ack.index) || ack.index < 0) return
      const entry = history.entries.get(history.session + '/' + ack.target)
      if (!entry || !entry.sentences[ack.index]) return
      const messages = {rewritten:'已回写，未发送', skipped:'未回写，保留建议', preview:'润稿预览中，按 Esc 取消', clicked:'已点击发送，送达状态以网站为准',
        interrupted:'焦点确认中断，已取消自动发送',
        stopped:'自动发送已取消', stalled:'发送后输入框未清空，已暂停且不会重试'}
      if (!Object.hasOwn(messages,ack.result)) return
      entry.dispatch ??= new Map()
      const extra = ack.mode === 'local' && ['clicked','stalled'].includes(ack.result)
        ? ' · ' + localPolish(entry.sentences[ack.index]) : ''
      entry.dispatch.set(ack.index,messages[ack.result]+extra)
      polish?.receipt?.(entry.key,ack.index,messages[ack.result])
      render(entry)
    })
    listen(box, 'scroll', () => {
      history.top = box.scrollTop
      history.pinned = box.scrollHeight - box.clientHeight - box.scrollTop < 24
    })
    listen(box, 'click', async event => {
      const text = buttons.get(event.target)
      if (!event.isTrusted || !text || !text.textContent) return
      event.stopPropagation?.()
      let message = '本句已复制。'
      try { await navigator.clipboard.writeText(text.textContent) }
      catch { message = '无法访问剪贴板，请选中文字手动复制。' }
      if (!signal.aborted && box.contains(text)) set(notice, message)
    })
    listen(clear, 'click', event => {
      if (!event.isTrusted) return
      for (const entry of history.entries.values()) {
        if (entry.session === history.session) history.cleared.set(entry.key, entry.through)
      }
      polish?.clear?.()
      prepared.clear()
      translation?.clear()
      notes?.clear()
      history.entries.clear()
      pendingTitles.clear()
      views.clear()
      history.top = history.sequence = count = 0
      history.pinned = true
      box.replaceChildren()
      set(notice, '')
      sync()
    })

    box.replaceChildren()
    for (const entry of history.entries.values()) {
      render(entry)
      polish?.restore?.(entry.target, views.get(entry.key).section, entry.key)
    }
    sync()
    if (!history.pinned) box.scrollTop = history.top
    return {
      patch:notes?.patch,originals:notes?.originals,showOriginals:notes?.showOriginals,
      begin() { history.session++; history.cleared.clear(); pendingTitles.clear() },
      record,
      ordinary(row){
        const key=history.session+'/'+row.target, msg=prepared.get(key)
        if(!msg || msg.voiceFlags?.[row.index]==='block' || !views.has(key) || !Number.isSafeInteger(row.index) || row.index<0 ||
           row.tab!==msg.tab || row.page!==msg.page || row.start!==msg.start ||
           msg.sentences?.[row.index]!==row.text || !(row.index<msg.finalized))return
        processLine(msg,views.get(key).section,key,{index:row.index})
      },
      end() {
        prepared.clear()
        pendingTitles.clear()
        for (const entry of history.entries.values()) {
          if (entry.session !== history.session) continue
          entry.stopped = true
          if (entry.reason === 'waiting') entry.reason = 'cancelled'
          render(entry)
        }
      }
    }
  }

  // The clock advances with captured PCM, including in throttled background tabs.
  // Keep model inference independent of the ASR decoder. Only normalized
  // samples cross the worker boundary. The original stamped frame stays here.
  function localVAD({create,status,deliver}) {
    let worker, timer, ready=false, failed=false, cfg, input=[], flight=0, limit=400
    function close(){
      clearTimeout(timer)
      worker?.terminate()
      worker=null
      ready=false
      flight=0
    }
    function fail(){
      close()
      failed=true
      const fallback=cfg.vad==='auto'
      status(fallback?'Silero 不可用，已回退到自适应音量检测':label()+' 不可用，识别已暂停。请切换检测方式。')
      const waiting=input
      input=[]
      if(fallback)for(const row of waiting)deliver(...row)
    }
    function pump(){
      if(!ready)return
      try{
        // Include the frames already posted in the queue bound. Feed a few
        // at a time so a slow worker cannot grow its own unbounded backlog.
        while(flight<input.length && flight<8){
          const [frame,stamp]=input[flight++]
          const pcm=new Int16Array(frame,8)
          const samples=Float32Array.from(pcm,n=>n/32768)
          worker.postMessage({type:'frame',stamp,samples},[samples.buffer])
        }
      }catch{fail()}
    }
    const label=()=>cfg.vad==='webrtc'?'WebRTC VAD':'Silero'
    function reset(settings){
      if(cfg && cfg.enabled===settings.enabled && cfg.mode===settings.mode && cfg.vad===settings.vad){
        cfg=settings
        return
      }
      close()
      limit=400
      input=[]
      failed=false
      cfg=settings
      if(!cfg.enabled || cfg.mode==='always')return status('—')
      if(!['auto','silero','webrtc'].includes(cfg.vad))
        return status(cfg.vad==='energy'?'音量阈值':'自适应音量')
      status(label()+' · 正在加载')
      try{
        const instance=worker=create(cfg.vad)
        timer=setTimeout(()=>{if(instance===worker)fail()},8000)
        instance.onerror=instance.onmessageerror=()=>{if(instance===worker)fail()}
        instance.onmessage=({data})=>{
          if(instance!==worker)return
          if(!ready && data?.type==='ready'){
            clearTimeout(timer)
            ready=true
            limit=Math.min(limit,60+input.length)
            status(label()+' · 浏览器')
            return pump()
          }
          if(!ready || !flight || data?.type!=='vad' || data.stamp!==input[0][1] ||
             !Number.isFinite(data.prob) || data.prob<0 || data.prob>1)return fail()
          flight--
          const row=input.shift()
          // Loading may have collected more than the steady-state budget.
          // Tighten the cap as those frames drain, never raise it during a stall.
          limit=Math.min(limit,60+input.length)
          deliver(...row,data.prob)
          pump()
        }
      }catch{fail()}
    }
    function tick(frame,stamp,rms){
      if(worker && input.length>=limit)fail()
      if(worker){
        input.push([frame,stamp,rms])
        pump()
      }else if(failed && cfg.vad!=='auto'){
        // Still advance privacy/auto-off timers. No audio or pre-roll can
        // escape a failed explicitly selected detector.
        deliver(null,stamp,0,0)
      }else deliver(frame,stamp,rms)
    }
    return {reset,tick,dispose(){close();input=[];status('—')}}
  }

  // Sleep has no access to page text and never changes a frame's capture time.
  function sleepGate({read,show,notify,stop,release,reload,send,pressure,vad,level,endpoint,native,activity}) {
    const detector=vad && localVAD({...vad,deliver:classify})
    let speechAt,lastPoll=0
    const levels=[]
    let cfg = read(), phase = '', last, latest, retry = 0, noise = .002, attack = 0
    let pending = false, disposed = false, recent = [], armed = false, wordSince = 0
    function set(next) {
      if (phase === next || disposed) return
      const before = phase
      phase = next
      show(next)
      notify(next,armed,!!before && cfg.tones && ((before==='on') !== (next==='on')))
    }
    function reset() {
      cfg = read()
      levels.length=0
      noise=.002
      detector?.reset(cfg)
      speechAt=undefined
      last = undefined
      recent = []
      attack = 0
      armed = cfg.enabled && cfg.mode==='wake'
      wordSince = Date.now()
      if (phase==='deep') return resume()
      const next=armed?'word':'on'
      if (!pending && phase!==next) set(next)
      else {
        show(phase)
        if (pending) notify(phase,armed,false)
      }
    }
    function resume() {
      if (disposed || pending || phase!=='deep') return
      pending = true
      set('loading')
      Promise.resolve(reload()).then(ok=>{
        if (disposed) return
        pending = false
        if (!ok) return stop('模型唤醒失败，请重新开启麦克风。')
        last = latest
        set(armed?'word':'on')
      }).catch(()=>{if(!disposed)stop('模型唤醒失败，请重新开启麦克风。')})
    }
    function wake(source) {
      if (disposed || !phase || (source==='focus' && (!cfg.focus || armed)) ||
          (source==='click' && !cfg.click)) return
      last = latest
      armed = false
      if (phase==='deep') resume()
      else if (phase!=='loading') set('on')
      const frames = recent
      recent = []
      if (source==='voice') for (const item of frames) send(item.frame)
    }
    function classify(frame,stamp,rms,prob) {
      if(disposed)return
      const neural=Number.isFinite(prob)
      if(frame)level?.(neural ? prob : Math.min(1,Math.max(0,Math.log10(rms/.003))))
      if(latest!==undefined && (stamp<latest || stamp-latest>100)){
        levels.length=0
        attack=0
        recent=[]
        speechAt=undefined
      }
      latest = stamp
      if ((!cfg.enabled || cfg.mode==='always') && phase!=='deep') {
        activity?.(stamp,!frame || rms>.009)
        if (rms>.009 || last===undefined) last=stamp
        return send(frame)
      }
      if (last===undefined || stamp<last) last=stamp
      const threshold = .003 * 10 ** cfg.threshold
      // A fan already above the startup threshold never enters the quiet
      // branch. Learn steady background independently of that decision.
      if(!neural && cfg.vad!=='energy'){
        levels.push(rms)
        if(levels.length===100){
          levels.sort((a,b)=>a-b)
          const floor=levels[10]
          // Ignore sparse clicks and reject the varying envelope of speech.
          if(levels[89]<=floor*1.5)noise=Math.min(.04,floor*.65)
          levels.length=0
        }
      }
      const loud = neural ? prob>=(cfg.vad==='webrtc' ? .5 : cfg.threshold) : rms >= (cfg.vad==='energy' ? threshold : Math.max(threshold,noise*2.6))
      activity?.(stamp,!frame || loud)
      if (!loud) noise = noise*.98 + Math.min(rms,.04)*.02
      const onset=neural?3:2
      attack = loud ? Math.min(onset,attack+1) : 0
      const activePhase=phase==='on'||phase==='word'||phase==='loading'
      const confirmed=attack>=onset || (loud && stamp-speechAt<=Math.max(60,cfg.post))
      if(activePhase && confirmed)last=stamp
      const idle = stamp-last
      if (cfg.enabled && cfg.mode!=='always' && cfg.mode!=='privacy' && cfg.off && idle>=cfg.off*1000) return stop('静音超时，麦克风已关闭。')
      const light = cfg.light && idle >= Math.max(3000,cfg.light*1000+cfg.post)
      const deep = release && cfg.mode!=='wake' && cfg.mode!=='privacy' &&
        ((cfg.deep && idle>=Math.max(3000,cfg.deep*1000)) || (cfg.memory && idle>=5000 && pressure()))
      if (phase==='on' && (light || deep)) {
        if (cfg.mode==='privacy') return stop('已进入隐私休眠，麦克风已关闭。')
        armed = cfg.mode==='wake'
        wordSince = Date.now()
        set(armed?'word':'light')
      }
      // A detector is optional for older embeddings. With it, even the
      // wake-phrase decoder only sees confirmed speech, pre-roll and hangover.
      const listening=phase==='on'||phase==='word'||phase==='loading'
      if(!detector && listening)return send(frame)
      if(!frame){
        recent=[]
        speechAt=undefined
        return
      }
      if (listening || cfg.voice || !cfg.enabled || cfg.mode==='always') {
        if(confirmed && listening){
          speechAt=stamp
          for(const item of recent)send(item.frame)
          recent=[]
          return send(frame)
        }
        if(listening && stamp-speechAt<=cfg.post)return send(frame)
        recent.push({frame,stamp})
        if(recent.length>Math.ceil(cfg.pre/20)+onset){
          const expired=recent.shift()
          // Reclaim unfocused audio after 1260ms. Pad only the end of
          // speech, never stream ambient audio while waiting for a final.
          const age=expired.stamp-speechAt-cfg.post
          if(detector && listening && age>0 && (age<=endpoint()+1460 ||
             (native && age<10000 && expired.stamp-lastPoll>=500))){
            const zero=new ArrayBuffer(648)
            new DataView(zero).setFloat64(0,expired.stamp,true)
            send(zero)
            lastPoll=expired.stamp
          }
        }
        if(confirmed && !listening){
          speechAt=stamp
          return wake('voice')
        }
      }
      if (deep && phase==='light' && release && !pending && stamp>=retry) {
        retry = stamp+1500
        pending = true
        Promise.resolve(release()).then(ok=>{
          if (disposed) return
          pending = false
          if (!ok) return
          const needed = phase!=='light'
          set('deep')
          if (needed) resume()
        }).catch(()=>{pending=false})
      }
    }
    function tick(frame,stamp,rms){
      if (!phase) reset()
      if(detector)detector.tick(frame,stamp,rms)
      else classify(frame,stamp,rms)
    }
    function match(msg) {
      if (!armed) return false
      const fold = word => word.toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'')
      if (!['paused','sensitive','edited','cancelled'].includes(msg.reason) && msg.finalized &&
          (msg.speechStart??msg.start)>=wordSince && msg.finalized===msg.sentences?.length) {
        const text = fold(String(msg.sentences.at(-1)))
        if (text && cfg.words.split(/[,，、\n]/).some(w=>fold(w)===text)) wake('word')
      }
      return true
    }
    async function unload() {
      if (!release || pending || disposed || armed || phase==='loading' || phase==='deep' ||
          latest===undefined || latest-last<3000 || attack) return false
      pending=true
      let ok
      try { ok=await release() } finally { pending=false }
      if (!ok || disposed) return false
      set('deep')
      return true
    }
    return {tick,wake,reset,match,unload,busy:()=>pending||phase==='loading',dispose(){disposed=true;recent=[];detector?.dispose()}}
  }

  // Deep links name a view only. Never serialize drafts, destinations, credentials
  // or room IDs, and never replay microphone, playback or authorization actions.
  function popupLinks(signal,locations) {
    if(typeof HTMLDialogElement==='undefined' || !window.history?.replaceState)return
    const views=new Map([
      ['chain-dialog',()=>$('chain-open')?.click()],
      ['asr-benchmark',()=>document.querySelector('#latency > button')?.click()],
      ['asr-online',()=>locations?.openPresets?.()],
      ['telegram-guide',()=>$('telegram-open')?.click()],
      ['install-help',()=>$('install-help')?.showModal()],
      ['replay-dialog',()=>$('replay-open')?.click()],
      ['radio-dialog',()=>$('radio-open')?.click()],
      ['about',()=>$('about')?.showPopover?.()],
      ['second-options',()=>$('second-options')?.showPopover?.()],
      ['translate-menu',()=>$('translate-menu')?.showPopover?.()],
      ['connect-popup',()=>$('connect-popup')?.showPopover?.()]
    ])
    for(const id of ['sleep','words','wake','adapter','reply'])
      views.set(id+'-dialog',()=>$(id+'-config')?.click())
    for(const id of ['app','extension','mcp','webhooks'])
      views.set('connector-'+id,()=>window.TabDictationScreen?.connect(id))
    function name(el){
      return el.id==='connector-guide'?'connector-'+el.querySelector('[data-guide]:not([hidden])')?.dataset.guide:el.id
    }
    const key=()=>location.hash.startsWith('#popup=')?location.hash.slice(7):''
    const active=()=>Array.from(document.querySelectorAll('dialog[open]')).find(el=>views.has(name(el))) ||
      [$('about'),$('connect-popup'),$('translate-menu'),$('second-options')].find(el=>el?.showPopover && el.matches(':popover-open'))
    function remember(changes){
      // Respect existing anchors, in particular one-shot userscript mic tickets.
      if(signal.aborted || (location.hash && !views.has(key())))return
      const popup=active()
      // A delayed close from a previous view must not erase a new fragment.
      if(!popup && !changes.some(el=>name(el)===key()))return
      const hash=popup?'#popup='+name(popup):''
      if(location.hash===hash)return
      try{window.history.replaceState(window.history.state,'',location.pathname+location.search+hash)}catch{}
    }
    function restore(){
      const route=key()
      const popup=active()
      if(popup){
        if(name(popup)===route)return
        if(popup.open)popup.close()
        else popup.hidePopover()
      }
      if(!document.querySelector('dialog[open]'))views.get(route)?.()
    }
    document.addEventListener('toggle',event=>{
      if(event.target.hasAttribute?.('popover') && views.has(name(event.target)))remember([event.target])
    },{signal,capture:true})
    // Older browsers support dialog.showModal() without dialog toggle events.
    const observer=new MutationObserver(records=>{
      const changed=records.map(r=>r.target).filter(el=>el.localName==='dialog' && views.has(name(el)))
      if(changed.length)remember(changed)
    })
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']})
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true})
    window.addEventListener('hashchange',restore,{signal})
    if(views.has(key()))restore()
  }

  function mount(carry, revision = '', history = newJournal()) {
    const ui = new AbortController()
    try { activate(ui, carry, revision, history) }
    catch (error) { ui.abort(); throw error }
  }

  function activate(ui, carry, revision, history) {
    const listen = (target, name, handler) => target.addEventListener(name, handler, {signal:ui.signal})
    const archive=window.OtojiReplay?.mount(ui.signal)
    const reading = $('reading-settings') && window.TabDictationReading?.mount({root:$('reading-settings'),signal:ui.signal})
    // The capture clock is independent of ASR, network latency and routing.
    // Web Speech exposes no reference PCM. Use the native playback edges
    // and a short-lived output envelope, not a claim of echo cancellation.
    function overlapsReading(s, msg, index) {
      const segment=msg.segments?.[index]
      const timed=Number.isFinite(segment?.start) && Number.isFinite(segment?.end) && segment.end>=segment.start
      const start=timed ? segment.start : msg.speechStart
      const end=timed ? segment.end : msg.speechEnd ?? start
      // Precise segments end just after the last voiced sample. Keep the
      // conservative inclusive boundary for older servers and point events.
      return Number.isFinite(start) && Number.isFinite(end) &&
        s.readingWindows?.some(window=>start<window.end &&
          (timed && end>start ? end>window.start : end>=window.start))
    }
    // Each target sends cumulative snapshots. A pause between sentences may
    // contain a whole reply. Keep sentence indices stable for wake and radio
    // receipts, without replaying text suppressed in an earlier snapshot.
    function guardReading(s,msg) {
      if (!overlapsReading(s,msg)) return msg
      if (!Array.isArray(msg.sentences) || !Array.isArray(msg.segments) ||
          msg.segments.length!==msg.sentences.length || overlapsReading(s,msg,msg.sentences.length-1)) return null
      const sentences=msg.sentences.map((text,i)=>overlapsReading(s,msg,i)?'':text)
      if (sentences.every((text,i)=>text===msg.sentences[i])) return msg
      return {...msg,sentences,text:sentences.filter(Boolean).join(' '),delivered:''}
    }
    function readingDetector(s) {
      let noise = .002, attack = 0, quiet = 0, speaking = false
      let onset=0,last=0
      let renderFrames=0, audible=0, envelope=0, tail=0
      return frame => {
        const pcm = new Int16Array(frame,8)
        let sum = 0, power = 0
        for (const n of pcm) { sum += n; power += n*n }
        const rms = Math.sqrt(Math.max(0,power/pcm.length-(sum/pcm.length)**2))/32768
        const rendering = reading?.playing?.() === true
        const overlap = rendering || tail > 0
        let loud = rms > Math.max(.009,noise * (speaking ? 2 : 3.5))
        if (rendering) {
          // 20 ms frames. Learn the first 160 ms of audible output (at
          // most 280 ms in headphones), then follow its decaying peaks.
          // Freeze on a possible near voice so it cannot raise its own bar.
          tail=10
          const learning=++renderFrames<=14 && audible<8
          if (loud) audible++
          const threshold=learning ? .22 : Math.min(.22,Math.max(.009,envelope*1.8))
          loud=loud && rms>threshold
          if (!loud) envelope=Math.max(envelope*.995,rms)
        } else {
          renderFrames=audible=envelope=0
          if (tail>0) {
            tail--
            if (!speaking) loud=false
          }
        }
        if(loud || rendering){
          s.idleWatch?.interrupt()
          s.probeQuiet=0
          latency?.interrupt?.()
          review?.interrupt?.()
        }else if(!s.probeQuiet)s.probeQuiet=performance.now()
        s.probeFrame=performance.now()
        if (!overlap && !speaking && !loud) noise = .96*noise + .04*Math.min(.015,rms)
        attack = loud ? attack+1 : 0
        quiet = loud ? 0 : quiet+1
        if (!speaking && attack >= (rendering ? 4 : 2)) {speaking=true; reading?.activity?.(true)}
        else if (speaking && quiet >= 18) {speaking=false; reading?.activity?.(false)}
        // The live mic and optional archive keep running. Send silence with
        // the original timestamp to every ASR path during overlap and for
        // 200 ms after output stops. A real interruption pauses native TTS;
        // subsequent speech passes normally once the speaker tail drains.
        if (overlap) {
          const stamp=new DataView(frame).getFloat64(0,true)
          const windows=s.readingWindows??=[]
          const lastWindow=windows.at(-1)
          if (lastWindow && stamp>=lastWindow.start && stamp<=lastWindow.end+1) {
            lastWindow.end=Math.max(lastWindow.end,stamp+20)
          } else {
            windows.push({start:stamp,end:stamp+20})
            if (windows.length>64) windows.shift()
          }
          pcm.fill(0)
          return 0
        }
        if (!current?.key || current.standalone || current.externalAudio || !writing() || !history.focusTime || wake?.checked) return rms
        const stamp=Math.round(new DataView(frame).getFloat64(0,true))
        if(!onset && attack>=2)onset=stamp-20
        if(onset && quiet>=6){
          onset=last=0
          document.dispatchEvent(new CustomEvent('tab-dictation:speech-window',{detail:0}))
        }else if(onset && loud && stamp-onset<=800 && stamp-last>=80){
          last=stamp
          document.dispatchEvent(new CustomEvent('tab-dictation:speech-window',{detail:onset}))
        }
        return rms
      }
    }
    let engine = globalThis.TabDictationBrowser
    async function browserRuntime() {
      if (!engine) {
        await import(asset('engine.js').href)
        engine=globalThis.TabDictationBrowser
      }
      if(!engine?.prepare)throw Error('Browser recognition unavailable')
      return engine
    }
    const whisperGPU='browser-whisper-tiny-gpu'
    const whisperNames={[whisperGPU]:'Whisper Tiny GPU','browser-whisper-tiny':'Whisper Tiny','browser-whisper-base':'Whisper Base'}
    const isWhisper=mode=>Object.hasOwn(whisperNames,mode)
    const metalNames={
      'browser-native':'Whisper Small · Metal',
      'browser-native-qwen-q4':'Qwen3-ASR 0.6B Q4 · Metal',
      'browser-native-qwen':'Qwen3-ASR 0.6B BF16 · Metal',
      'browser-native-qwen-17-q4':'Qwen3-ASR 1.7B Q4 · Metal'
    }
    const isMetal=mode=>Object.hasOwn(metalNames,mode)
    const browserASR = mode => isMetal(mode) || isWhisper(mode) || mode==='browser-lite' || mode==='browser-qwen'
    const decoderMode = mode => browserASR(mode) ? mode.slice(8) : mode
    const downloads=new Map()
    function cacheBrowserModel(signal,progress,mode) {
      return new Promise((resolve,reject)=>{
        const source=asset('offline-model.js',document.documentElement.dataset.managed==='true'?'mirror':'')
        if (mode!=='lite') source.searchParams.set('model',mode)
        const name=whisperNames['browser-'+mode] || (mode==='qwen' ? 'Qwen3-ASR' : 'SenseVoice')
        const worker=new Worker(source)
        downloads.set(mode,worker)
        const finish=ok=>{
          if(downloads.get(mode)===worker)downloads.delete(mode)
          worker.terminate()
          signal.removeEventListener('abort',cancel)
          if(ok) resolve()
          else reject(Error(name+' download failed'))
        }
        const cancel=()=>finish(false)
        worker.onerror=cancel
        worker.onmessage=({data})=>{
          if(data.done||data.failed)finish(!!data.done)
          else if(Number.isFinite(data.percent)) progress('正在下载 '+name+' · '+data.percent+'%')
        }
        if(signal.aborted)cancel()
        else signal.addEventListener('abort',cancel,{once:true})
      })
    }
    const toggle = $('toggle')
    const limit = () => Math.min(128, Math.max(1, Number.parseInt($('top').value, 10) || 128))
    const wsUrl = new URL('live', base)
    wsUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const scriptReady = () => !offlineJR && document.documentElement.dataset.tabDictation === '1' &&
      document.documentElement.dataset.tabDictationProtocol === '2'
    const bars = Array.from({ length: 34 }, () => $('wave').appendChild(document.createElement('i')))
    const peaks = bars.map(() => 0)
    let current = null
    const inputsUI=window.OtojiAudioInputs?.mount({signal:ui.signal,changed:()=>{
      if(current)return
      const capture=inputsUI.read()
      $('action').textContent=capture.display?'开始共享':'开启麦克风'
      $('detail').textContent=capture.display?'在浏览器选择来源并勾选共享音频。共享内容仅用于笔记和已启用的本地录音。':readyTip()
    }})
    const voiceRouter=window.OtojiVoiceRouter?.mount({
      signal:ui.signal,engine:browserRuntime,running:()=>!!current?.key,
      ready:()=>scriptReady()&&compareVersion(document.documentElement.dataset.tabDictationVersion,'1.19.64')>=0,
      changed(){
        if(current?.key)announce(current.key)
      }
    })
    const routing=()=>!!voiceRouter?.enabled()
    const classifyVoice=()=>wake?.checked||routing()
    window.OtojiVadCompare?.mount({signal:ui.signal,track:()=>current?.stream?.getAudioTracks()[0],asset})
    window.otojiMountTurn?.({signal:ui.signal,create:()=>new Worker(asset('worker.js?mode=smart-turn'),{type:'module'})})
    const streamBox=$('metal-stream')
    try{if(streamBox)streamBox.checked=localStorage.getItem('otoji.metal.stream')==='on'}catch{}
    streamBox?.addEventListener('change',()=>{
      try{localStorage.setItem('otoji.metal.stream',streamBox.checked?'on':'off')}catch{}
    },{signal:ui.signal})
    const streamOptions=()=>({incremental:!!streamBox?.checked})
    const live=window.otojiMountLive?.({signal:ui.signal,canStart:()=>{
      const s=current
      return !!(s?.ready && s.engine && s.key && !s.gated && !s.registering && !s.noASR &&
        !s.micOff && !s.externalAudio && !s.catching && !s.replaying && !s.sleeping &&
        !voiceRouter?.paused() && s.stream?.getAudioTracks().some(t=>t.enabled && t.readyState==='live'))
    }})
    let foregroundAt=Date.now()
    window.addEventListener('focus',()=>{foregroundAt=Date.now()},{signal:ui.signal})
    const sleepUI = window.mountSleep?.(document, (settings,action)=>{
      if (action==='wake') current?.gate?.wake('button')
      else if (current?.externalAudio && settings.enabled && settings.mode==='wake')
        stop('外部语音 API 不支持口令待机。')
      else current?.gate?.reset()
    })
    if (sleepUI) ui.signal.addEventListener('abort',()=>sleepUI.destroy())
    listen(document,'tab-dictation:resume-gate',event=>{
      if (['focus','click'].includes(event.detail)) current?.gate?.wake(event.detail)
    })
    if (window.TabDictationLocations) {
      window.TabDictationLocations.polishProvider=id=>polish?.provider?.(id)
      window.TabDictationLocations.configurePolish=id=>polish?.configure?.(id)
      window.TabDictationLocations.liveStage=stage=>{
        const s=current
        if(stage==='polish')return polish?.liveStage?.() ?? null
        if(stage==='wake')return null
        if(!s || s.sleeping || s.noASR)return null
        const gate=stage==='speaker'
        if(gate && !s.gated)return null
        const id=gate ? s.externalSpeaker?'byok':'campp' : s.actual || s.choice
        const state=downloads.has(decoderMode(id))?'downloading':!s.ready?'loading':window.TabDictationLocations.running(id) || (gate && s.recognizing)?'running':'ready'
        return {id,state}
      }
      window.TabDictationLocations.running=id=>{
        const s=current
        if(!s?.ready || s.sleeping || !(s.actual===id || (id==='campp' && s.gated)))return false
        return !!(s.ws.running?.() || s.recognizing || (id==='campp' && s.registering))
      }
      window.TabDictationLocations.inventory = async () => {
        const withDownloads=rows=>{
          const copy={...rows}
          for(const mode of downloads.keys())copy[mode]={...copy[mode],downloading:true}
          return copy
        }
        const whisperInventory=rows=>Object.fromEntries(Object.keys(whisperNames).map(id=>[id,rows?.[decoderMode(id)]]))
        if (inBrowser) {
          const rows=withDownloads(await engine?.modelStatus?.())
          return {...rows,...whisperInventory(rows)}
        }
        const s=current
        const row=(id,mb)=>({mb,shared:true, limited:id==='qwen' && serverLowMemory, loaded:s?.ready && (id==='campp' ? s.gated && !s.registering :
          s.actual===id || (id==='lite' && s.actual==='qwen'))})
        let cached
        try { cached=withDownloads(await (await browserRuntime()).modelStatus()) } catch {}
        return {...whisperInventory(cached),'browser-lite':cached?.lite || {mb:228}, 'browser-qwen':cached?.qwen || {mb:624},
          lite:row('lite',239), qwen:row('qwen',1235), campp:row('campp',28)}
      }
      window.TabDictationLocations.unload = async id => {
        const s=current
        if ((!inBrowser && !browserASR(id)) || !s || s.gated || s.actual!==id || s.catching || !s.ready) return false
        return !!(await s.gate?.unload())
      }
    }
    const wordWeights = Array.from('320210110', Number)
    // Only manually entered terms and rules belong to this browser profile.
    // Never save extracted page text, generated names or recognition context.
    const wordKey='otoji.wordSettings.v1'
    try {
      const saved=JSON.parse(localStorage.getItem(wordKey))
      if(saved){
        if(typeof saved.manual==='string')$('words').value=saved.manual.slice(0,1024)
        if(typeof saved.context==='boolean')$('context').checked=saved.context
        if(['site','page','viewport'].includes(saved.scope))$('scope').value=saved.scope
        if(Number.isInteger(saved.top)&&saved.top>0&&saved.top<=128)$('top').value=String(saved.top)
        if(typeof saved.weights==='string' && /^[0-3]{9}$/.test(saved.weights))
          wordWeights.splice(0,9,...Array.from(saved.weights,Number))
      }
    } catch {}
    function saveWords(){
      try {localStorage.setItem(wordKey,JSON.stringify({
        manual:$('words').value.slice(0,1024),context:$('context').checked,
        scope:$('scope').value,top:limit(),weights:wordWeights.join('')
      }))}catch{}
    }
    const ending=$('wake-end')
    if(ending){
      try {const v=localStorage.getItem('otoji.wakeEnd');if(v)ending.value=v.slice(0,12)}catch{}
      listen(ending,'input',()=>{try{localStorage.setItem('otoji.wakeEnd',ending.value.trim())}catch{}})
    }
    // A real reload consumes a single tab-local intent. No microphone preference
    // leaks to a fresh navigation, duplicated tab, BFCache return or HMR remount.
    const hintOnLoad = !revision && !carry && /^#otoji-mic-[a-f0-9]{32}$/.test(location.hash)
    const micKey='otoji.mic.reload.v1:'+location.pathname
    const audioKey=micKey+'.pending'
    function exchange(token,frames){
      const worker=navigator.serviceWorker?.controller
      if(!worker)return Promise.resolve(null)
      return new Promise(resolve=>{
        const channel=new MessageChannel()
        const finish=value=>{clearTimeout(timer);channel.port1.close();resolve(value)}
        const timer=setTimeout(()=>finish(null),1800)
        channel.port1.onmessage=e=>finish(e.data)
        try{worker.postMessage({type:'otoji:mic-handoff',token,frames},[channel.port2])}
        catch{finish(null)}
      })
    }
    let restore, restoreTimer, pendingAudio
    if (!revision && !carry) {
      try {
        const prior=sessionStorage.getItem(micKey)
        sessionStorage.removeItem(micKey)
        const item=sessionStorage.getItem(audioKey)
        sessionStorage.removeItem(audioKey)
        if (!hintOnLoad && performance.getEntriesByType('navigation')[0]?.type==='reload' &&
            ['live','journal','speaker','api'].includes(prior)) {
          restore=prior
          if(item && (prior==='live'||prior==='journal')){
            const {token,engine,at}=JSON.parse(item)
            if(Math.abs(Date.now()-at)<30000)pendingAudio={engine,frames:exchange(token)}
          }
        }
      } catch { /* storage may be disabled */ }
    }
    function cancelRestore() {
      restore=null
      pendingAudio=null
      clearTimeout(restoreTimer)
    }
    function restoreMic(waitForScript=true) {
      if (!restore || current || ui.signal.aborted) return
      if (restore==='live' && !scriptReady() && waitForScript) {
        clearTimeout(restoreTimer)
        restoreTimer=setTimeout(()=>restoreMic(false),1800)
        return
      }
      const prior=restore, audio=pendingAudio
      cancelRestore()
      if (prior==='speaker' || speaker?.checked) {
        if (speaker) {
          speaker.checked=true
          speaker.dispatchEvent(new Event('change'))
        }
        return setMode('off','需要重新登记声纹','刷新已清除声纹。点击开启麦克风重新登记。')
      }
      if (prior==='api' || resolveChoice()==='byok')
        return setMode('off','请确认识别服务','使用外部语音 API 前，请手动开启麦克风。')
      if (useScript() && scriptReady() && !document.dispatchEvent(new Event('tab-dictation:check-owner',{cancelable:true})))
        return setMode('off','另一标签页正在听写','点击开启麦克风可手动接管。')
      void start(undefined,true,audio)
    }
    const place = $('asr-location')
    if (place) {
      const host = location.hostname || ''
      const remote = host.endsWith('.ts.net') ? host.split('.')[0] : host
      place.textContent = inBrowser ? '浏览器' : !/^(localhost|127\.[\d.]+|\[::1\])$/.test(host)
        ? '远端 ' + remote + ' ' : '本机'
      if (!inBrowser) place.title = host
    }
    let latency, lowMemory = false, highCpu=false, ambient, lastMic
    let serverLowMemory=false, pressureRevision=0
    function environment(){
      return {mic:lastMic,noise:ambient,workload:lowMemory?'memory':highCpu?'cpu':'normal'}
    }
    const nativeName = place?.textContent || '本机'
    const locations = window.TabDictationLocations?.mount(ui.signal,()=>{updatePicker(); latency?.refresh()})
    const recognize=$('asr-enabled')
    if(recognize){
      recognize.checked=true
      try{recognize.checked=localStorage.getItem('otoji.asr.enabled')!=='off'}catch{}
      listen(recognize,'change',()=>{
        try{localStorage.setItem('otoji.asr.enabled',recognize.checked?'on':'off')}catch{}
        if(current){
          // Keep the live track but destroy the old recognizer and its audio queue.
          // Re-enrollment and external services still require explicit consent.
          const confirm=recognize.checked && (speaker?.checked || resolveChoice()==='byok')
          if(confirm)stop('请确认声纹或外部服务后重新开麦。')
          else switchCapture()
        }
        updatePicker()
      })
    }
    function switchCapture(){
      const saved=stop('','settings')
      if(saved)void start(saved)
    }
    const speaker = $('speaker-filter')
    const dialog = $('speaker-dialog'), record = $('speaker-record'), begin = $('speaker-start')
    const speakerModel = $('speaker-model'), step = $('speaker-step'), progress = $('speaker-progress')
    // Freeze delivery capability for the lifetime of a recording. A late
    // installer handshake must not turn an existing journal into a relay.
    const connectors = ['app','script','extension','mcp','webhooks'].map(key=>[key,$('capability-'+key)]).filter(([,el])=>el)
    const connectorKey='otoji.connectors.v1'
    let selected=['script']
    try {
      const saved=JSON.parse(localStorage.getItem(connectorKey))
      if(Array.isArray(saved))selected=saved
    } catch {}
    for(const [key,el] of connectors) el.checked=!el.disabled && selected.includes(key)
    const useScript = () => $('capability-script')?.checked!==false
    const standalone = () => current ? current.standalone : !useScript() || !scriptReady()
    const journalTip = () => offlineJR ? '离线 · 浏览器识别，仅在本页记录。联网后可手动更新。' : !useScript() ? '仅在本页记录。请在收发能力中选择 Userscript。' : '仅在本页记录。跨网页输入需安装或更新用户脚本。'
    const readyTip = () => standalone() ? journalTip() : '开启后，切到目标输入框。'
    const speakerPref = 'otoji.speaker.v1'
    try {
      const saved = localStorage.getItem(speakerPref)
      if (saved==='on' || saved==='off') history.speaker ??= saved==='on'
    } catch {}
    function rememberSpeaker(enabled) {
      speaker.checked = history.speaker = enabled
      try { localStorage.setItem(speakerPref,enabled?'on':'off') } catch {}
      speakerStatus('待登记')
    }
    function openEnrollment() {
      if (!dialog || current || dialog.open) return
      progress.value = 0
      step.textContent = '准备好后点击开始录音。'
      const remote = locations?.apiOnly('speaker')
      $('speaker-title').textContent = '录制声纹 · ' + (remote ? locations.config('speaker').model : 'CAM++')
      $('speaker-privacy').textContent = (remote ? '登记和验证音频将发送至 ' + new URL(locations.config('speaker').endpoint).host + '。' : inBrowser || browserASR(resolveChoice()) ? '录音仅在浏览器处理。' :
        '录音仅发送至当前听写服务 ' + location.hostname + '。') +
        (remote ? '' : '首次下载约 28 MB。') + '登记成功后自动开始听写，关麦即清除声纹。实验功能，重叠说话或回放可能误判。'
      begin.disabled = false
      dialog.showModal()
    }
    if (dialog && record && begin) {
      listen(record,'click',event=>{ if (event.isTrusted) openEnrollment() })
      listen(begin,'click',event=>{
        if (!event.isTrusted || !dialog.open || current || !['auto','campp','byok'].includes(speakerModel.value)) return
        rememberSpeaker(true)
        progress.value = 0
        begin.disabled = true
        void start()
      })
      const cancel = () => {
        if (dialog.open && current?.gated) stop()
        if (dialog.open) dialog.close()
      }
      listen($('speaker-cancel'),'click',cancel)
      listen(dialog,'cancel',event=>{ event.preventDefault(); cancel() })
    }
    const speakerStatus = detail => {
      const path=$('speaker-path')
      if (!path) return
      path.hidden = !speaker?.checked
      path.textContent = speaker?.checked
        ? (locations?.apiOnly('speaker') ? 'API 声纹 · '+locations.config('speaker').model : (browserASR(current?.choice) ? '浏览器' : place?.textContent?.trim() || nativeName.trim())+' 声纹 · CAM++') + ' · ' + detail : ''
    }
    if (speaker) {
      speaker.checked = history.speaker === true
      listen(speaker,'change',()=>{
        rememberSpeaker(speaker.checked)
        if(current?.gated && !speaker.checked)switchCapture()
      })
      speakerStatus('待登记')
    }
    const picker = $('asr-model')
    const pref = inBrowser ? 'otoji.asr.browser' : 'otoji.asr.native'
    let choice = history.asrChoice || 'auto'
    if (!history.asrChoice) {
      try {
        const saved = localStorage.getItem(pref)
        if (isMetal(saved) || ['auto','qwen','lite'].includes(saved) || isWhisper(saved) || (!inBrowser && browserASR(saved))) choice = saved
      } catch { /* private browsing */ }
    }
    // Server eligibility must not inherit a browser worker's memory warning.
    function serverPressure(state) {
      if(typeof state?.lowMemory!=='boolean')return
      pressureRevision++
      if(serverLowMemory===state.lowMemory)return
      serverLowMemory=state.lowMemory
      if($('asr-benchmark')?.open && !latency?.busy?.())latency?.refresh()
    }
    function watchBenchmarkPressure(panel) {
      if(inBrowser || offlineJR || !panel || typeof MutationObserver==='undefined')return
      let timer,request
      const visible=()=>panel.open && !document.hidden && !ui.signal.aborted
      function cancel(){
        clearTimeout(timer)
        request?.abort()
        request=null
      }
      async function check(){
        if(!visible())return
        if(!latency.busy?.()){
          const pending=request=new AbortController()
          const revision=pressureRevision
          const timeout=setTimeout(()=>pending.abort(),3000)
          try{
            const response=await fetch(asset('health'),{cache:'no-store',redirect:'error',signal:pending.signal})
            const state=response.ok && (await response.json()).resources
            if(visible() && !pending.signal.aborted && request===pending && revision===pressureRevision &&
               !latency.busy?.() && typeof state?.lowMemory==='boolean'){
              serverPressure(state)
              if(!current)showPressure(state)
            }
          }catch{ /* Keep the last server decision on timeout or disconnect. */ }
          finally{clearTimeout(timeout)}
          if(request!==pending)return
          request=null
        }
        if(visible())timer=setTimeout(check,5000)
      }
      function sync(){cancel();if(visible())void check()}
      const observer=new MutationObserver(sync)
      observer.observe(panel,{attributes:true,attributeFilter:['open']})
      listen(document,'visibilitychange',sync)
      ui.signal.addEventListener('abort',()=>{observer.disconnect();cancel()},{once:true})
      sync()
    }
    function showPressure(state) {
      const line = $('resource-note')
      if (!line) return
      highCpu=!!state?.highCpu
      lowMemory = !!state?.lowMemory
      const notes = []
      if (state?.lowMemory) {
        if (state.model === 'lite') notes.push('内存紧张，正在使用轻量模型 SenseVoice。')
        else if (state.model === 'qwen') notes.push('内存紧张。当前听写不中断，下次开启时自动模式会重新评估。')
        else notes.push('可用内存偏低，自动模式优先选择轻量模型。')
      }
      if (state?.highCpu) notes.push('CPU 繁忙，识别可能稍慢，模型保持不变。')
      const onBrowser=inBrowser || browserASR(current?.choice)
      const source=onBrowser?'当前浏览器':'识别服务器 '+location.hostname
      line.textContent = notes.length ? source+' · '+notes.join(' ') : ''
      line.hidden = !notes.length
    }
    function updatePicker() {
      if(!current)sleepUI?.setBrowser?.(inBrowser || browserASR(choice))
      refreshBadges()
      if (!picker) return
      picker.value = choice
      locations?.refresh()
      const remote = locations?.apiOnly('asr')
      const activeMode = current?.choice || resolveChoice()
      if (place) place.textContent = activeMode==='byok' ? 'API ' : isMetal(activeMode) ? '本机 App' : browserASR(activeMode) ? '浏览器' : nativeName
      if(recognize && !recognize.checked){
        $('asr-note').textContent='仅显示音量，录音由「本地录音」独立控制。'
        return
      }
      if(current?.fallback){
        $('asr-note').textContent='已自动切换至本机 '+current.fallback+'，下次开麦恢复原配置。'
        return
      }
      if (remote) {
        $('asr-note').textContent = '仅转写已聚焦的普通输入框。语音会发送至 '+new URL(locations.config('asr').endpoint).host
        if (!current) $('model').textContent = locations.config('asr').model
        return
      }
      $('asr-note').textContent = current && choice !== current.choice ? '下次开启生效。' : ''
      if (!current && !$('asr-picker').hidden) {
        $('model').textContent = isMetal(activeMode) ? metalNames[activeMode] : isWhisper(choice) ? whisperNames[choice] : decoderMode(choice)==='lite' ? 'SenseVoice Small'
          : decoderMode(choice)==='qwen' ? 'Qwen3-ASR 0.6B' : lowMemory && (!locations?.allowed?.('asr') || locations.allowed('asr').includes('lite'))
            ? '自动 · 优先 SenseVoice' : '自动 · 优先 Qwen3-ASR'
        $('vocabulary').hidden = !inBrowser && choice === 'lite'
      }
    }
    if (picker) listen(picker, 'change', () => {
      if (picker.value==='byok' && locations?.config('asr')) {
        choice='byok'
        updatePicker()
        return
      }
      if (!isMetal(picker.value) && !isWhisper(picker.value) && !['auto','qwen','lite'].includes(picker.value) && (inBrowser || !browserASR(picker.value))) return
      history.asrChoice = choice = picker.value
      try { localStorage.setItem(pref, choice) } catch { /* keep in this tab */ }
      updatePicker()
      if(current && !current.gated && !current.externalAudio && !current.noASR){
        current.requested=resolveChoice()
        current.replaceModel?.(current.requested)
      }
    })
    const recent = new Map()
    listen(document,'tab-dictation:delivered',e=>{
      let row
      try { row=JSON.parse(e.detail) } catch { return }
      if (!current?.key || !row?.origin) return
      if (row.clear) { recent.delete(row.origin); return }
      if (!polish?.isLocal?.() || typeof row.text !== 'string' || !$('polish-context')?.checked) return
      if (recent.size >= 64 && !recent.has(row.origin)) recent.delete(recent.keys().next().value)
      const words = Array.isArray(row.visible) ? row.visible.filter(w=>typeof w==='string' &&
        /^\p{L}[\p{L}\p{M}]{1,23}$/u.test(w) && localPolish(w)).slice(0,32) : []
      const entries = (recent.get(row.origin)||[]).filter(item=>item.target!==row.target)
      entries.push({target:row.target,page:row.page,text:localPolish(row.text) ? row.text.slice(0,256) : '',words})
      recent.set(row.origin,entries.slice(-6))
    })
    listen(document,'change',event=>{ if (['polish-context','polish-range'].includes(event.target?.id)) recent.clear() })
    listen($('log-clear'),'click',()=>recent.clear())
    let nextSuggestion = 0
    const suggestions = new Map()
    function localRequest(body,signal) {
      return new Promise((resolve,reject)=>{
        const s = current
        if (!s?.key || s.ws?.readyState !== WebSocket.OPEN || signal.aborted)
          return reject(new Error('Microphone unavailable'))
        if(inBrowser || browserASR(s.choice) || s.choice==='byok')return resolve({error:'no-native-connection'})
        const id = ++nextSuggestion
        const {origin,page,includeContext=true,...payload}=body
        const rows=includeContext && origin ? (recent.get(origin)||[]).filter(row=>
          page === undefined || (typeof page === 'string' && page.length === 32 && row.page === page)) : []
        const texts=rows.map(r=>r.text).filter(t=>t && !t.includes(body.text)).slice(-4)
        const context=includeContext ? [...new Set([...body.context,...(rows.at(-1)?.words||[])])].slice(0,32) : []
        const models=locations?.allowed?.('polish')
        if(payload.model==='auto' && models?.length>1)payload.models=models
        const packet={type:'local-polish',id,body:{...payload,context,recent:texts,history:includeContext ? body.history.slice(-2) : []}}
        const bytes = new TextEncoder()
        // Keep control messages within the same 4096-byte ceiling as audio.
        while (packet.body.history.length && bytes.encode(JSON.stringify(packet)).length > 4096)
          packet.body.history.shift()
        for (const list of [packet.body.recent,packet.body.context])
          while (list.length && bytes.encode(JSON.stringify(packet)).length > 4096) list.shift()
        const raw = JSON.stringify(packet)
        if (bytes.encode(raw).length > 4096) return reject(new Error('Suggestion too large'))
        const cancel = ()=>finish(null)
        function finish(reply) {
          signal.removeEventListener('abort',cancel)
          s.abort.signal.removeEventListener('abort',cancel)
          suggestions.delete(id)
          if (!reply) return reject(new Error('Cancelled'))
          resolve(reply)
        }
        signal.addEventListener('abort',cancel,{once:true})
        s.abort.signal.addEventListener('abort',cancel,{once:true})
        suggestions.set(id,finish)
        try { s.ws.send(raw) } catch { cancel() }
      })
    }
    const displayMode=$('polish-display')
    if(displayMode){
      try{displayMode.value=localStorage.getItem('otoji.polish.display')==='wait'?'wait':'live'}catch{}
      listen(displayMode,'change',()=>{
        try{localStorage.setItem('otoji.polish.display',displayMode.value)}catch{}
        if(current?.key)announce(current.key)
      })
    }
    const reviewer=window.OtojiBenchmark?.createReviewer?.()
    function autoPair(){
      return $('second-enable')?.checked && $('second-model')?.value==='auto' && !speaker?.checked
    }
    function pairRows(){
      return paths().filter(row=>row.enabled && row.safe && row.mode!=='byok' &&
        (!isMetal(row.mode)||locations?.nativeKnown?.has(row.mode)) &&
        (!row.remote || navigator.onLine!==false) &&
        !(lowMemory && row.browser && decoderMode(row.mode)==='qwen'))
        .map(row=>({...row,...latency?.profile?.(row)}))
    }
    function pairName(mode){return whisperNames[mode] || metalNames[mode] || asrNames[decoderMode(mode)] || mode}
    function showPair(){
      const label=$('second-plan')
      if(!label)return
      const mode=current?.actual || resolveChoice()
      label.textContent=autoPair()?pairName(mode)+' → 自动精听':$('second-enable')?.checked?'指定精听模型':'首遍低延迟 · 二遍高准确率'
    }
    const second=window.OtojiSecondPass?.mount(ui.signal,{
      config:()=>locations?.config('asr'),configure:cb=>{if(current){$('second-status').textContent='请在开麦前配置精听 API。';return}locations?.secondPresets?.(cb)},
      announce:()=>{if(current?.key)announce(current.key)},
      release:()=>reviewer?.close(),
      patch:(...args)=>journal.patch?.(...args),
      async run(mode,pcm,signal,api,onDecode,{plan,demand,backlog,active}){
        const s=current
        if(!s || s.gated || s.registering || s.sleeping || s.catching)throw Error()
        const primary=s.actual||s.choice
        const auto=mode==='auto'
        const rows=auto ? plan.candidates(pairRows().filter(r=>
          (!r.remote || !inBrowser && ['qwen','lite'].includes(primary)) &&
          !(r.browser && lowMemory)),primary,demand,backlog) : [path(mode)]
        for(const item of rows){
          if(item.mode!=='byok' && (!item.safe || isMetal(item.mode) && !locations?.nativeKnown?.has(item.mode)))continue
          const engine=item.browser?await browserRuntime():undefined
          if(engine && !isMetal(item.mode) && !(await engine.modelStatus())?.[decoderMode(item.mode)]?.downloaded)continue
          signal.throwIfAborted()
          if(current!==s || s.gated || s.sleeping || auto && (s.switching || s.externalAudio))break
          active(pairName(item.mode))
          if(auto)$('second-plan').textContent=pairName(primary)+' → '+pairName(item.mode)
          let start=performance.now()
          try{
            const result=await (reviewer||window.OtojiBenchmark).run(item,pcm,signal,{engine,api,inBrowser,
              onDecode(){start=performance.now();onDecode()}})
            if(auto && !signal.aborted)plan.measured(item.mode,pcm.length/16000,performance.now()-start)
            return result
          }catch(error){
            if(auto && !signal.aborted)plan.measured(item.mode,0,0)
            throw error
          }
        }
        if(auto)return {skip:'暂无能跟上的已选模型，保留首遍'}
        throw Error()
      }
    })
    for(const id of ['second-model','second-enable','asr-model']){
      if($(id))listen($(id),'change',()=>{
        showPair()
        const s=current
        if(id!=='asr-model' && s && !s.gated && !s.externalAudio && !s.noASR && choice==='auto' && autoPair()){
          const next=resolveChoice()
          if(next!=='byok' && next!==s.actual && next!==s.choice)s.replaceModel?.(s.requested=next)
        }
      })
    }
    const translation=window.OtojiTranslation?.mount(ui.signal,history)
    const polish = $('polish-settings') && window.TabDictationPolish?.mount({
      root:$('polish-settings'),allowedModels:()=>locations?.allowed?.('polish'),
      localModels:inBrowser ? undefined : async ()=>{
        const response=await fetch(asset('local-models'),{signal:ui.signal,cache:'no-store',headers:{'X-TD-Dashboard':'1'}})
        if (!response.ok) return []
        return (await response.json()).models || []
      },
      state:history.polish, localRequest:inBrowser ? undefined : localRequest,
      onOutput:target=>latency?.polished(target),
      delivery:true,onTranslation:translation?.polished,
      onPolish(message) {
        if (current?.key && sendMode() === 'cloud') return publishResult(message,'cloud')
      },
      send(payload) {
        if (!current?.key || current.ws?.readyState !== WebSocket.OPEN) return false
        try {
          current.ws.send(JSON.stringify(payload))
          if (payload.type === 'polish') {
            if (!payload.enabled) recent.clear()
            announce(current.key)
          }
          return true
        } catch { return false }
      }
    })
    const suggestionsOnly = () => !!polish?.suggestionsOnly?.()
    async function publishResult(message,mode) {
      const session=current?.key
      if(!session||sendMode()!==mode)return
      const {raw}=message
      let text=message.text
      const process=mode==='cloud'
      // A send command is control data. Do not translate its suffix.
      const marker=phrase?.checked && validPhrase(sendPhrase) && new RegExp(
        (/^[a-z0-9]/i.test(sendPhrase)?'(?<![a-z0-9])':'')+
        [...sendPhrase.replaceAll(' ','')].join('\\s*').replace(/[发發]/g,'[发發]')+'[\\s，。！？、,.!?]*$','iu')
      const explicit=marker && marker.test(raw)
      if(explicit && text){
        // Refuse altered control words instead of sending a translated command.
        if(!marker.test(text))text=''
        else text=text.replace(marker,'').trim()
      }
      const onlyMarker=explicit && !raw.replace(marker,'').trim()
      if(text && translation?.enabled()){
        try{text=await translation.translate(text)}catch{text=''}
      }
      if(current?.key!==session||ui.signal.aborted||sendMode()!==mode)return
      if(explicit && (text||onlyMarker))text=(text?text+' ':'')+sendPhrase
      if(!text && !process)return
      deliveryCandidate({...message,text:text||raw,processed:process,failed:!text},mode)
    }
    function mountAdapters() {
      const output = $('wake-adapters')
      if (!output) return
      const storageKey = 'otoji.wake-adapters.v1:' + (inBrowser ? base.pathname : location.pathname === '/otoji/' ? '/dictation/' : location.pathname)
      const site = $('adapter-origin'), phrase = $('adapter-alias'), action = $('adapter-action')
      const code = $('adapter-code'), trusted = $('adapter-enabled'), list = $('adapter-list')
      const note = $('adapter-status'), save = $('adapter-save'), cancel = $('adapter-cancel')
      const labels = new Map([['bind','绑定'], ['unbind','解绑'], ['list','列表'],
        ['cancel','取消'], ['help','帮助'], ['read selection','绑定选区朗读']])
      const aliasOf = value => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
      function validOrigin(value) {
        try {
          const url = new URL(value)
          return /^https?:$/.test(url.protocol) && url.origin === value && value.length <= 256
        } catch { return false }
      }
      function valid(alias, task) {
        if (!/^[\p{L}\p{N}][\p{L}\p{N} ]{0,31}$/u.test(alias) || aliasOf(alias) !== alias) return false
        return labels.has(task) || (typeof task?.code === 'string' && task.code.trim() &&
          task.code.length <= 4096 && typeof task.enabled === 'boolean')
      }
      function serialize(rows) {
        const data = Object.create(null)
        for (const {origin,alias,task} of rows) {
          const group = data[origin] ??= Object.create(null)
          group[alias] = task
        }
        return JSON.stringify(data)
      }
      let rows = [], editing = -1
      try {
        const raw = localStorage.getItem(storageKey)
        if (raw && new TextEncoder().encode(raw).length <= 65536) {
          for (const [origin,group] of Object.entries(JSON.parse(raw))) {
            if (!validOrigin(origin) || !group || typeof group !== 'object') continue
            for (const [alias,value] of Object.entries(group)) {
              if (!valid(alias,value)) continue
              const task = labels.has(value) ? value : {code:value.code,enabled:value.enabled}
              rows.push({origin,alias,task})
            }
          }
        }
      } catch { note.textContent = '无法读取本地设置。' }
      function draw() {
        list.replaceChildren()
        for (const [index,{origin,alias,task}] of rows.entries()) {
          const row = document.createElement('div')
          const text = document.createElement('span')
          const title = labels.get(task) || (task.enabled ? 'JavaScript · 已启用' : 'JavaScript · 已停用')
          text.textContent = origin + '  ·  ' + alias + ' → ' + title
          row.appendChild(text)
          for (const label of ['编辑','删除']) {
            const button = document.createElement('button')
            button.type = 'button'
            button.dataset.index = String(index)
            button.textContent = label
            button.setAttribute('aria-label', label + ' ' + origin + ' ' + alias)
            row.appendChild(button)
          }
          list.appendChild(row)
        }
      }
      function update() {
        $('adapter-script').hidden = action.value !== 'script'
        code.required = action.value === 'script'
      }
      function reset() {
        editing = -1
        site.value = phrase.value = code.value = ''
        action.value = 'help'
        trusted.checked = false
        cancel.hidden = true
        save.textContent = '添加'
        update()
      }
      function apply(next, message) {
        const json = serialize(next)
        if (new TextEncoder().encode(json).length > 65536) {
          note.textContent = '设置已超过 64 KiB，请缩短脚本或删除部分命令。'
          return
        }
        try { localStorage.setItem(storageKey,json) }
        catch { message += ' 本地存储不可用，仅本页有效。' }
        rows = next
        output.value = json
        output.dispatchEvent(new Event('change',{bubbles:true}))
        note.textContent = message
        reset()
        draw()
      }
      listen(list,'click', event => {
        const button = event.target
        if (!event.isTrusted || button.tagName !== 'BUTTON') return
        const index = Number(button.dataset.index)
        if (!rows[index]) return
        if (button.textContent === '删除') {
          apply(rows.filter((_,i)=>i !== index),'已删除。')
          return
        }
        editing = index
        const {origin,alias,task} = rows[index]
        site.value = origin
        phrase.value = alias
        action.value = labels.has(task) ? task : 'script'
        code.value = task.code || ''
        trusted.checked = task.enabled === true
        save.textContent = '保存'
        cancel.hidden = false
        note.textContent = ''
        update()
        phrase.focus()
      })
      for (const field of [site,phrase,code,action]) listen(field,'input', () => { trusted.checked = false })
      listen(action,'change', () => { trusted.checked = false; update() })
      listen(cancel,'click', () => { reset(); note.textContent = '' })
      listen($('adapter-form'),'submit', event => {
        event.preventDefault()
        if (!event.isTrusted) return
        const origin = site.value.trim(), alias = aliasOf(phrase.value)
        const task = action.value === 'script' ? {code:code.value,enabled:trusted.checked} : action.value
        if (!validOrigin(origin)) {
          note.textContent = '请填写完整来源，例如 https://example.com:8443，不含路径或末尾斜杠。'
          return
        }
        if (!valid(alias,task)) {
          note.textContent = '命令限 1–32 个字母、汉字、数字或空格。脚本限 1–4096 个字符。'
          return
        }
        if (rows.some((r,i)=>i !== editing && r.origin === origin && r.alias === alias)) {
          note.textContent = '本站已有同名命令，请使用编辑。'
          return
        }
        const next = rows.slice()
        next[editing < 0 ? next.length : editing] = {origin,alias,task}
        apply(next,task.enabled === false ? '已保存，脚本尚未启用。' : '已保存。')
      })
      // Only the microphone page owns the persistent adapter store.
      listen(document,'tab-dictation:edit-adapter',event=>{
        let msg
        try { msg=JSON.parse(event.detail) } catch { return }
        const {origin,action,value}=msg || {}
        if (!validOrigin(origin)) return
        const alias = action==='script' ? value?.alias : value
        if (typeof alias !== 'string') return
        const index=rows.findIndex(r=>r.origin===origin && r.alias===alias)
        if (index>=0 && labels.has(rows[index].task)) return
        const next=rows.slice()
        if (action==='deleteScript' && index>=0) next.splice(index,1)
        else if (action==='script') {
          const task={code:value.code,enabled:value.enabled}
          if (!valid(alias,task)) return
          next[index<0 ? next.length : index]={origin,alias,task}
        } else return
        if (new TextEncoder().encode(serialize(next)).length > 65536) return
        // An edit from another tab must not clear an unsaved editor draft.
        if (editing>=0 && editing===index) return
        if (action==='deleteScript' && editing>index) editing--
        rows=next
        output.value=serialize(rows)
        try { localStorage.setItem(storageKey,output.value) } catch {}
        draw()
      })
      output.value = serialize(rows)
      reset()
      draw()
    }
    mountAdapters()
    function mountCommandPhrases() {
      const fields=[$('command-prefix'),$('command-end')], note=$('command-validation')
      if (!note || fields.some(field=>!field)) return
      const storage='otoji.command-phrases.v1'
      const normalized=s=>s.normalize('NFKC').trim().replace(/\s+/gu,' ')
      function valid(s) {
        return typeof s==='string' && s.length<=32 && /^[\p{L}\p{N} ]+$/u.test(s) &&
          Array.from(s.replaceAll(' ','')).length>=4
      }
      try {
        const saved=JSON.parse(localStorage.getItem(storage))
        if (Array.isArray(saved) && saved.length===2 && saved.every(valid))
          fields.forEach((field,i)=>{field.value=saved[i]})
      } catch {}
      function update(save) {
        const pair=fields.map(field=>normalized(field.value))
        const ok=pair.every(valid)
        fields.forEach((field,i)=>field.setAttribute('aria-invalid',String(!valid(pair[i]))))
        note.dataset.invalid=String(!ok)
        note.textContent=ok ? '前缀和执行口令各至少 4 个字，空格不计。' : '指令已暂停。请各输入至少 4 个汉字、字母或数字，空格不计。'
        const [start,end]=pair
        $('command-example').textContent=ok ? [start,'发送草稿',end].join(/[a-z]/i.test(start+end)?' ':'') : ''
        if($('command-feedback-example'))$('command-feedback-example').textContent=ok ? [start,'发送反馈','按钮太小',end].join(' ') : ''
        $('command-target-example').textContent=ok ? [start,'原神','启动',end].join(' ') : ''
        if (ok && save) {
          try { localStorage.setItem(storage,JSON.stringify(pair)) }
          catch { note.textContent='设置仅本页有效。' }
        }
      }
      for (const field of fields) listen(field,'input',()=>update(true))
      update(false)
    }
    mountCommandPhrases()
    const input = $('auto-input')
    if (input) {
      try { history.autoInput ??= localStorage.getItem('otoji.autoInput') !== 'off' } catch {}
      input.checked = history.autoInput !== false
    }
    const writing = () => !standalone() && input?.checked !== false
    const wake = $('wake-enabled'), wakeFilter = $('wake-filter')
    if (wakeFilter && wake) {
      wakeFilter.checked = false
      listen(wakeFilter,'change',()=>{
        wake.checked = wakeFilter.checked
        wake.dispatchEvent(new Event('change'))
      })
    }
    const focusTime = $('focus-time'), endpointMs = $('endpoint-ms')
    const normalizeMs = value => value && Number.isFinite(Number(value))
      ? Math.max(100,Math.min(1500,Math.round(Number(value) / 20) * 20)) : 200
    if (history.focusTime === undefined || history.endpointMs === undefined) {
      try {
        history.focusTime ??= localStorage.getItem('otoji.focusTime') !== 'off'
        history.endpointMs ??= normalizeMs(localStorage.getItem('otoji.endpointMs'))
      } catch { /* Retain changes in memory when storage is unavailable. */ }
    }
    history.focusTime ??= true
    history.endpointMs ??= 200
    function sendEndpoint() {
      if (current?.key && current.ws.readyState === WebSocket.OPEN)
        current.ws.send(JSON.stringify({type:'endpoint',ms:history.endpointMs}))
    }
    if (focusTime) {
      focusTime.checked = history.focusTime
      listen(focusTime,'change',() => {
        history.focusTime = focusTime.checked
        try { localStorage.setItem('otoji.focusTime',history.focusTime ? 'on' : 'off') } catch {}
        if (current?.key) announce(current.key)
      })
    }
    if (endpointMs) {
      endpointMs.value = String(history.endpointMs)
      listen(endpointMs,'change',() => {
        history.endpointMs = normalizeMs(endpointMs.value)
        endpointMs.value = String(history.endpointMs)
        try { localStorage.setItem('otoji.endpointMs',endpointMs.value) } catch {}
        sendEndpoint()
      })
    }
    const sound = $('route-sound')
    if (sound) {
      try { sound.checked = localStorage.getItem('otoji.cues') !== 'off' } catch { sound.checked = true }
      listen(sound,'change',()=>{
        try { localStorage.setItem('otoji.cues',sound.checked ? 'on' : 'off') } catch {}
      })
    }
    // Reuse the unlocked capture context. Cue audio goes only to speakers.
    function cue(kind) {
      const ctx = current?.ctx
      if (!current?.key || !sound?.checked || !ctx?.createOscillator || ctx.state === 'closed') return
      try {
        const notes = kind === 'disconnect' ? [659,494,330] : kind === 'command' ? [660,990] : kind === 'named' ? [880,554] :
          kind === 'send' ? [784,1047,1319] : [kind === 'write' ? 1175 : kind === 'leave' ? 370 : 740]
        const when = Math.max(ctx.currentTime, Math.min(current.cueEnd || 0,ctx.currentTime+.35))
        current.cueEnd = when + notes.length*.085
        notes.forEach((hz,i)=>{
          const start = when + i*.085
          const osc = ctx.createOscillator(), gain = ctx.createGain()
          osc.frequency.value = hz
          gain.gain.setValueAtTime(0,start)
          gain.gain.linearRampToValueAtTime(.045,start+.009)
          gain.gain.exponentialRampToValueAtTime(.0001,start+.074)
          osc.connect(gain)
          gain.connect(ctx.destination)
          osc.start(start)
          osc.stop(start+.08)
        })
      } catch { /* unavailable output must never stop capture */ }
    }
    listen(document,'tab-dictation:cue',event=>{
      if (event.detail === 'disconnect' || event.detail === 'send' || (event.detail === 'write' && writing()) ||
          (wake?.checked && ['command','named','route'].includes(event.detail))) cue(event.detail)
    })
    const nickname = $('wake-name')
    if (nickname) {
      try { nickname.value = localStorage.getItem('otoji.nickname') || 'Otoji' } catch {}
      listen(nickname,'change',()=>{
        if (!/^[a-z]{2,16}$/i.test(nickname.value)) nickname.value = 'Otoji'
        try { localStorage.setItem('otoji.nickname',nickname.value) } catch {}
      })
    }
    let wakeEpoch=0
    // Filtered sentences need their original indices. A prefix receipt cannot
    // represent a command followed by an ordinary sentence in the same slice.
    listen(document,'tab-dictation:ordinary-final',event=>{
      if (!current?.key || !classifyVoice() || !writing() || !sendMode()) return
      let row
      try { row=JSON.parse(event.detail) } catch { return }
      if (!row || row.suppress || typeof row.text!=='string') return
      if(sendMode()==='cloud')journal?.ordinary(row)
      else void publishResult({...row,raw:row.text,text:localPolish(row.text)},'local')
    })
    // Logs are cumulative. A new receipt or a peer joining cannot reclaim a
    // previous final. Keep mic credentials and target IDs out of the radio.
    let radioSerial=0
    function radioLog(s,msg) {
      const radio=window.OtojiRadio
      if (!radio?.route || !s.key || s.externalAudio || typeof msg.target!=='string' ||
          !Number.isFinite(msg.start) || !Number.isSafeInteger(msg.finalized) ||
          msg.finalized<0 || !Array.isArray(msg.sentences) || msg.finalized>msg.sentences.length) return
      const intervals=s.radioIntervals??=new Map()
      const token=msg.target+'/'+msg.start
      let row=intervals.get(token)
      if(!row) {
        row={id:++radioSerial,through:0,claimed:[]}
        intervals.set(token,row)
        if(intervals.size>1024)intervals.delete(intervals.keys().next().value)
      }
      const from=row.through
      row.through=Math.max(row.through,msg.finalized)
      if(['sensitive','paused','edited','cancelled'].includes(msg.reason))return
      // Older scripts cannot suppress a radio final in the focused editor.
      if(!s.standalone && (!wake?.checked || !named?.checked ||
          !(compareVersion(document.documentElement.dataset.tabDictationVersion,'1.19.35')>=0)))return
      for(let i=from;i<Math.min(msg.sentences.length,msg.finalized+1);i++) {
        if(msg.voiceFlags?.[i])continue
        const text=msg.sentences[i], final=i<msg.finalized
        if(typeof text!=='string' || !text)continue
        if(radio.route({key:row.id+'/'+i,text,final})===true) {
          if(final)row.claimed.push(i)
          msg.routeHint='电台'
        }
      }
      if(row.claimed.length)msg.radioIndices=row.claimed.slice()
    }
    function deliverWake(s,msg) {
      if (activation?.target===msg.target && activation.title)
        msg={...msg,title:activation.title}
      const dispatch=row=>document.dispatchEvent(new CustomEvent('tab-dictation:wake-log',{detail:JSON.stringify(row)}))
      if (!wake?.checked || !locations?.apiOnly('wake')) return dispatch(msg)
      if (!Array.isArray(msg.sentences) || !Number.isSafeInteger(msg.finalized) ||
          msg.finalized>msg.sentences.length || ['sensitive','paused','edited','cancelled'].includes(msg.reason)) return
      const epoch=wakeEpoch, config=locations.config('wake')
      const key=msg.target+'/'+msg.start
      const seen=s.wakeSeen??=new Map()
      const first=seen.get(key)||0
      if (msg.finalized<=first) return
      seen.set(key,msg.finalized)
      for (let i=first;i<msg.finalized;i++) {
        const valid=()=>current===s && wake.checked && epoch===wakeEpoch && !overlapsReading(s,msg,i)
        const text=msg.sentences[i]
        if (!msg.voiceFlags?.[i] && (!text || (!msg.radioIndices?.includes(i) && !localPolish(text)))) continue
        s.pendingWake=(s.pendingWake||0)+1
        s.wakeChain=(s.wakeChain||Promise.resolve()).then(async()=>{
          if (!valid()) return
          if(msg.voiceFlags?.[i] || msg.radioIndices?.includes(i)){
            dispatch({...msg,sentences:[...Array(i).fill(''),text],finalized:i+1})
            return
          }
          const response=await fetch(config.endpoint,{method:'POST',credentials:'omit',redirect:'error',cache:'no-store',
            referrerPolicy:'no-referrer',signal:AbortSignal.any([AbortSignal.timeout(8000),s.abort.signal]),
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token},
            body:JSON.stringify({model:config.model,messages:[
              {role:'system',content:'Return only YES for a voice command or named dictation including a wake phrase. Otherwise NO.'},
              {role:'user',content:text}]})})
          if (!response.ok) throw new Error()
          const data=await response.json()
          if (valid() && ['YES','NO'].includes(data.choices?.[0]?.message?.content?.trim()))
            dispatch({...msg,sentences:[...Array(i).fill(''),text],finalized:i+1})
        }).catch(()=>{if(valid()) $('wake-status').textContent='唤醒检测服务不可用，本句已跳过。'})
          .finally(()=>{s.pendingWake--})
      }
    }
    const capabilities=$('capabilities'),capTrigger=$('capability-trigger'),capList=$('capability-list')
    if (capabilities && capTrigger && capList) {
      const floating=!!capList.showPopover && !!window.TabDictationScreen?.positionMenu
      const position=()=>{if(floating && !capList.hidden)window.TabDictationScreen.positionMenu(capTrigger,capList)}
      if(floating){
        capList.popover='manual'
        capList.classList.add('model-menu')
        listen(window,'resize',position)
        document.addEventListener('scroll',e=>{if(!capList.contains(e.target))position()},{capture:true,signal:ui.signal})
      }
      function showCapabilities(open) {
        if(floating && !open && capList.matches(':popover-open'))capList.hidePopover()
        capList.hidden=!open
        capTrigger.setAttribute('aria-expanded',String(open))
        if(floating && open){capList.showPopover();position()}
      }
      listen(capTrigger,'click',()=>showCapabilities(capList.hidden))
      listen(capabilities,'keydown',event=>{
        if(event.key==='Escape' && !capList.hidden) {
          showCapabilities(false)
          capTrigger.focus()
        }
      })
      listen(document,'pointerdown',event=>{
        if (!capList.hidden && !capabilities.contains(event.target)) showCapabilities(false)
      })
      if ($('connection-status')) listen($('connection-status'),'click',()=>showCapabilities(false))
      function reflectConnectors() {
        const chosen=connectors.filter(([,el])=>el.checked && !el.disabled)
        capTrigger.textContent=chosen.map(([key,el])=>el.nextElementSibling?.textContent || key).join(' + ') || '关闭 · 仅记录'
        if(window.TabDictationLocations?.statusIcon && capTrigger.prepend){
          const icon=document.createElement('span')
          window.TabDictationLocations.statusIcon(icon,!chosen.length?'disabled':scriptReady()?'ready':'disconnected',!chosen.length?'仅记录':scriptReady()?'脚本已连接':'等待连接')
          capTrigger.prepend(icon)
        }
        return chosen.map(([key])=>key)
      }
      reflectConnectors()
      for (const [key,field] of connectors) listen(field,'change',()=>{
        const s=current
        if (s?.externalAudio || field.disabled) {
          field.checked=!field.disabled && selected.includes(key)
          return
        }
        selected=reflectConnectors()
        publishIdleNames()
        try { localStorage.setItem(connectorKey,JSON.stringify(selected)) } catch {}
        if (s && !useScript() && !s.standalone) {
          if (s.key) announce('',s.key)
          s.standalone=true
          reading?.stop()
          showActivePage()
          wakeEpoch++
          for(const el of [local,wakeSend,namedSend]) if(el)el.checked=false
          if(s.key && !s.registering) setMode('listening','仅记录',journalTip())
        } else if(s?.standalone)attachScript(s)
        reflectInstallation()
      })
    }
    if ($('telegram-open')) listen($('telegram-open'),'click',()=>$('telegram-guide').showModal())
    const nameStyle=$('name-style'), namingHelp=$('naming-help')
    if (nameStyle) {
      try {
        const saved=localStorage.getItem('otoji.nameStyle')
        if (['zh','kana','en'].includes(saved)) nameStyle.value=saved
      } catch {}
      listen(nameStyle,'change',()=>{
        try { localStorage.setItem('otoji.nameStyle',nameStyle.value) } catch {}
        publishIdleNames()
        if (current?.key) announce(current.key)
      })
    }
    if(namingHelp) listen(namingHelp,'click',()=>{
      const tip=$('naming-tip')
      tip.hidden=!tip.hidden
      namingHelp.setAttribute('aria-expanded',String(!tip.hidden))
    })
    const wakeSend = $('wake-send'), commands=$('command-input'), named=$('named-input')
    // The userscript can request these two preferences before or after
    // microphone startup. This handshake never includes the session key.
    function publishIdleNames() {
      if (!scriptReady() || ui.signal.aborted) return
      document.dispatchEvent(new CustomEvent('tab-dictation:idle-names',{detail:JSON.stringify({
        autoNames:useScript() && !!named?.checked,
        nameStyle:['zh','kana','en'].includes(nameStyle?.value) ? nameStyle.value : 'zh'
      })}))
    }
    listen(document,'tab-dictation:request-idle-names',publishIdleNames)
    const echoCommand=$('command-echo'), speakCommand=$('command-speak'), namedSend=$('named-send')
    // Remember explicit choices only. Temporary policy restrictions (e.g.
    // suggestion-only polish) must not overwrite the user's preferences.
    function routeSetting(field) {
      try {
        const saved=localStorage.getItem('otoji.route.'+(field.id==='local-polish'?'timed-send':field.id))
        if (saved==='on' || saved==='off') return saved==='on'
      } catch {}
      return field.defaultChecked
    }
    function saveRoute(field) {
      try { localStorage.setItem('otoji.route.'+(field.id==='local-polish'?'timed-send':field.id),field.checked?'on':'off') } catch {}
    }
    for (const field of [commands,named,echoCommand,speakCommand,namedSend]) if (field) {
      field.checked=routeSetting(field)
      listen(field,'change',event=>{ if (event.isTrusted) saveRoute(field) })
    }
    function syncRoutes(reset=false) {
      const enabled=!!wake?.checked
      if (wakeFilter) wakeFilter.checked=enabled
      locations?.refresh()
      if (echoCommand) echoCommand.disabled=!commands?.checked
      if (speakCommand) {
        speakCommand.disabled=!commands?.checked
        if (speakCommand.disabled && speakCommand.checked) {
          speakCommand.checked=false
          speakCommand.dispatchEvent(new Event('change'))
        }
      }
      const allow=enabled && !!named?.checked && !suggestionsOnly()
      if (wakeSend) {
        wakeSend.disabled=!allow
        if (!allow || reset) wakeSend.checked=false
      }
      if (namedSend) {
        namedSend.disabled=!allow
        namedSend.checked=allow && !!wakeSend?.checked
      }
    }
    for (const field of [commands,named]) if (field) {
      listen(field,'change',()=>{
        if (current?.externalAudio) { field.checked=false; return }
        wake.checked=commands.checked || named.checked
        wakeEpoch++
        syncRoutes(field===named)
        if(field===named)refreshBindingNames()
        reflectInput()
        if (current?.key) announce(current.key)
      })
    }
    listen(document,'tab-dictation:command-panic',event=>{
      if(!current?.key)return
      const line=$('command-state')
      if(line)line.textContent=event.detail==='timeout'?'指令超时 · 等待唤名':
        event.detail==='feedback-timeout'?'反馈投送超时 · 未重试':'指令已取消 · 等待唤名'
      if(['timeout','feedback-timeout'].includes(event.detail))cue('leave')
    })
    listen(document,'tab-dictation:command-confirm',()=>{
      if (current?.key && commands?.checked && speakCommand?.checked) reading?.confirm?.()
    })
    if (namedSend) listen(namedSend,'change',()=>{
      if (!wakeSend.disabled) wakeSend.checked=namedSend.checked
      syncRoutes()
      if (current?.key) announce(current.key)
    })
    let typedSession=false
    if (wakeSend) {
      wakeSend.checked = !!namedSend?.checked
      listen(wakeSend,'change',()=>{ syncRoutes(); if(namedSend)saveRoute(namedSend); if (current?.key) announce(current.key) })
      listen(document,'tab-dictation:check-wake-send',event=>{
        const typed=typedSession && $('connect-popup')?.matches?.(':popover-open') && useScript() &&
          scriptReady() && !current?.externalAudio && !current?.ownerBusy && namedSend?.checked
        if ((current?.key || typed) && wake?.checked && named?.checked && !suggestionsOnly() && wakeSend.checked && localPolish(event.detail))
          event.preventDefault()
      })
    }
    if (wake) {
      wake.checked = !!(commands?.checked || named?.checked)
      listen(wake,'change',() => {
        wakeEpoch++
        if (current?.externalAudio) wake.checked=false
        if (commands) commands.checked=wake.checked
        if (named) named.checked=wake.checked
        if (commands) saveRoute(commands)
        if (named) saveRoute(named)
        refreshBindingNames()
        syncRoutes(true)
        reflectInput()
        if (current?.key) announce(current.key)
      })
    }
    const phraseField=$('send-phrase')
    const validPhrase=value=>typeof value==='string' && /^[\p{L}\p{N} ]{4,32}$/u.test(value) &&
      [...value.replaceAll(' ','')].length>=4
    let sendPhrase='立即发送'
    if(phraseField){
      try{
        const saved=localStorage.getItem('otoji.sendPhrase')
        if(validPhrase(saved))sendPhrase=saved
      }catch{}
      phraseField.value=sendPhrase
      listen(phraseField,'change',()=>{
        const next=phraseField.value.normalize('NFKC').trim().replace(/\s+/g,' ')
        if(!validPhrase(next)){
          phraseField.value=sendPhrase
          $('send-phrase-note').textContent='请至少输入 4 个字，已保留原口令'
          return
        }
        $('send-phrase-note').textContent='句末说出口令即可发送，口令不会写入'
        phraseField.value=sendPhrase=next
        try{localStorage.setItem('otoji.sendPhrase',next)}catch{}
        if(current?.key)announce(current.key)
      })
    }
    const delay = $('send-delay')
    const sendDelay = () => Math.max(500,Math.min(5000,Math.round(Number(delay?.value)||1500)))
    if (delay) {
      try {
        delay.value = localStorage.getItem('otoji.sendDelayMs') ||
          String((Number(localStorage.getItem('otoji.sendDelaySeconds'))||1.5)*1000)
      } catch { delay.value='1500' }
      delay.value=String(sendDelay())
      listen(delay,'change',()=>{
        delay.value=String(sendDelay())
        try { localStorage.setItem('otoji.sendDelayMs',delay.value) } catch {}
        if (current?.key) announce(current.key)
      })
    }
    const phrase = $('phrase-send')
    if (phrase) {
      phrase.checked = routeSetting(phrase)
      listen(phrase,'change',()=>{
        saveRoute(phrase)
        if(current?.key) announce(current.key)
      })
    }
    const local = $('local-polish')
    if (local) local.checked = routeSetting(local)
    const level = $('lock-level')
    const rule = () => /^[0-4]$/.test(level?.value) ? Number(level.value) : 1
    function reflectRule(fromCheckbox = false) {
      if (!level || !local) return
      if (fromCheckbox && [1,2].includes(rule())) level.value = local.checked ? '2' : '1'
      local.disabled = (!standalone() && !writing()) || !!current?.externalAudio || !!suggestionsOnly() ||
        (scriptReady() && document.documentElement.dataset.tabDictationAuto !== '1')
      if (local.disabled) local.checked = false
      else if ([1,2].includes(rule())) local.checked = rule() === 2
      $('lock-note').textContent = [
        '双击不会锁定。定稿写入当前焦点所在的输入框。',
        '切到其他页暂停，返回后继续。可在本页操作其他控件。',
        '切到其他页暂停。发送前短暂预览，可按 Esc 取消。',
        '仅能检测运行了同一用户脚本的网页。切到其他配置或应用时暂停。',
        '切到其他应用仍会投递语音。浏览器冻结目标页或连接中断时会停止。'
      ][rule()]
    }
    if (level) {
      level.value = local?.checked ? '2' : '1'
      try{
        const saved=localStorage.getItem('otoji.lockLevel')
        if(/^[0-4]$/.test(saved))level.value=saved
      }catch{}
      reflectRule()
      listen(level,'change',() => {
        try{localStorage.setItem('otoji.lockLevel',level.value)}catch{}
        reflectRule()
        if(local && !local.disabled)saveRoute(local)
        if (current?.key) announce(current.key)
      })
    }
    function reflectInput() {
      const enabled = writing() || !!wake?.checked
      for (const field of [level,focusTime,wake,wakeFilter]) if (field) field.disabled = !enabled || !!current?.externalAudio
      for (const field of [commands,named]) if (field) field.disabled=!!current?.externalAudio
      syncRoutes()
      if (!enabled) {
        if (wake) wake.checked = false
        if (wakeFilter) wakeFilter.checked = false
        if (wakeSend) { wakeSend.checked = false; wakeSend.disabled = true }
      }
      if ((!standalone() && !writing()) || suggestionsOnly() || current?.externalAudio) {
        if (local) local.checked = false
        if (level && rule() === 2) level.value = '1'
      }
      reflectRule()
      if ($('write-path')) $('write-path').textContent = wake?.checked && !writing() ? '语音指令 / 指名投送' : enabled ? '其他标签页的输入框' : '仅笔记'
      if ($('delivery-note')) $('delivery-note').textContent = standalone() ? journalTip() : !enabled ? '仅保留笔记，不写入或发送。' :
        wake?.checked && !writing() ? '仅处理已启用的语音指令或指名投送。' :
        suggestionsOnly() ? '此润稿模式仅提供建议，自动发送暂停。' :
        (wake?.checked ? '未匹配指令或指名投送的句子写入焦点框。' : '') + '聚焦空白聊天框后才可自动发送。失焦、编辑或新语音会中断倒计时。'
    }
    reflectInput()
    if (input) listen(input,'change',()=>{
      history.autoInput = input.checked
      try { localStorage.setItem('otoji.autoInput',input.checked ? 'on' : 'off') } catch {}
      reflectInput()
      if (current?.key) announce(current.key)
    })
    listen(document,'click',event=>{
      if (['polish-toggle','polish-offline-toggle'].includes(event.target?.id)) reflectInput()
    })
    listen(document,'change',event=>{
      if (['polish-enabled','polish-model','polish-range'].includes(event.target?.id)) reflectInput()
    })
    function sendMode() {
      if (!writing() || suggestionsOnly()) return ''
      return polish?.isEnabled?.() || second?.enabled() ? 'cloud' : (local?.checked || phrase?.checked) ? 'local' : ''
    }
    let activation
    function showActivePage(snapshot) {
      if (snapshot && (!current?.key || current.standalone || snapshot.at < (activation?.at || 0) ||
          (snapshot.changed && snapshot.target!==activation?.target))) return
      activation=snapshot
      const title=snapshot?.title || ''
      const line=$('active-page-title')
      if (line) {
        line.hidden=!title
        line.textContent=title?'激活页 · '+title:''
      }
    }
    const journal = bindJournal(history, listen, ui.signal, polish, sendMode, showActivePage, translation,{
      prepare:()=>sendMode()!=='cloud'?null:classifyVoice()?'ordinary':displayMode?.value==='wait'?'hold':null,
      listening:()=>second?.enabled(),refine:(msg,i)=>second?.refine(msg,i),publish:publishResult
    })
    if (local) listen(local,'change',() => {
      reflectRule(true)
      if(level && !local.disabled)try{localStorage.setItem('otoji.lockLevel',level.value)}catch{}
      if(!local.disabled)saveRoute(local)
      if (current?.key) announce(current.key)
    })
    const sendState = $('send-state')
    if (sendState) listen(document,'tab-dictation:lock-status', event => {
      const locked = !!current?.key && ['cloud','local','draft'].includes(event.detail)
      sendState.dataset.locked = String(locked)
      sendState.textContent = locked && event.detail === 'draft' ? '已锁定 · 仅写入' : locked ? (event.detail === 'cloud' ? 'DeepSeek' : '本机整理') + ' · 已锁定，逐句发送' : '自动发送已关闭'
    })

    if ($('notes-auto')) listen($('notes-auto'),'change',()=>{if(current?.key)announce(current.key)})
    // Only an already-announced development session can grant a quiet
    // window. Measure silence in the capture clock. A stalled tab, worker
    // or audio track cannot turn the mere passage of time into permission.
    function watchQuiet(s) {
      const key=s.key, unfinished=new Set()
      let since, last, value, closed=false
      function eligible() {
        const track=s.stream?.getAudioTracks()[0]
        return !closed && current===s && dev() && s.key===key && !s.standalone &&
          scriptReady() && useScript() && s.ready && !s.registering && !s.updating &&
          !s.catching && !s.replaying && !s.recognizing && !s.retry &&
          track?.readyState==='live' && track.enabled!==false && !track.muted &&
          (!s.ctx.state || s.ctx.state==='running') && s.ws?.readyState===WebSocket.OPEN &&
          !s.hasQueuedAudio?.() && !s.gate?.busy?.() && !s.ws.running?.() &&
          (s.sleeping || !s.ws.busy?.()) && !unfinished.size && !s.pendingWake &&
          !suggestions.size && !polish?.running?.() && !latency?.busy?.()
      }
      const fresh=stamp=>Math.abs(performance.timeOrigin+performance.now()-stamp)<180
      const isQuiet=()=>last-since>=2000 && fresh(last) && eligible()
      function publish(quiet,force=false) {
        if(closed || !dev() || !force && quiet===value)return
        value=quiet
        document.dispatchEvent(new CustomEvent('tab-dictation:quiet',{detail:JSON.stringify({key,quiet})}))
      }
      function interrupt() {
        since=undefined
        publish(false)
      }
      function sample(stamp,loud) {
        if(loud || !fresh(stamp) || !eligible())return interrupt()
        if(since===undefined || stamp<=last || stamp-last>50)since=stamp
        last=stamp
        publish(stamp-since>=2000)
      }
      function log(msg) {
        interrupt()
        const id=msg.target+'/'+msg.start
        if(!msg.done && !msg.closed && !['sensitive','paused','edited','cancelled'].includes(msg.reason) && msg.sentences?.length>msg.finalized)unfinished.add(id)
        else unfinished.delete(id)
      }
      const beat=setInterval(()=>{
        if(!fresh(last) || !eligible())since=undefined
        publish(last-since>=2000,true)
      },3000)
      const close=()=>{
        clearInterval(beat)
        interrupt()
        closed=true
        s.idleWatch=undefined
        s.isQuiet=undefined
      }
      s.isQuiet=isQuiet
      s.idleWatch={sample,interrupt,close,log}
      interrupt()
    }
    function announce(key, old = '') {
      if (current?.standalone || (key && (current?.catching || current?.micOff))) return
      if(!key && old && current?.key===old)current.idleWatch?.close()
      const gated=routing()
      const routeReady=!gated||compareVersion(document.documentElement.dataset.tabDictationVersion,'1.19.64')>=0
      document.dispatchEvent(new CustomEvent('tab-dictation:state', {
        detail: JSON.stringify({ key, old, at: Date.now(), browserSession:browserASR(current?.choice) || current?.choice==='byok',
          voiceRouting:gated,voiceRoute:voiceRouter?.badge()||'',voicePTT:voiceRouter?.ptt()||'',
          holdPolish:sendMode()==='cloud' && displayMode?.value==='wait',
          sendPhrase:phrase?.checked ? sendPhrase : '',
          phraseSend:!!(key && writing() && !suggestionsOnly() && phrase?.checked && !current?.externalAudio),
          focusSend:!!(key && writing() && !suggestionsOnly() && local?.checked && !current?.externalAudio),
          wakePhase:sleepUI?.get()?.enabled===false?'disabled':current?.wakePhase,
          sleeping:current?.sleeping || false, ordinary:writing() && !current?.armed, autoInput:routeReady && !voiceRouter?.paused() && !current?.armed && (writing() || !!wake?.checked), focusTime:history.focusTime, filterVoice:$('notes-auto')?.checked!==false, echo: $('echo').textContent, scope:$('scope').value, topK:limit(), wordWeights:wordWeights.join(''),
          wake:!!(key && classifyVoice()), autoNames:!!(key && wake?.checked && named?.checked), nameStyle:nameStyle?.value || 'zh', sendDelay:sendDelay(), wakeSend:!!(key && named?.checked && wake?.checked && !suggestionsOnly() && wakeSend?.checked), sendMode:key ? sendMode() : '', level:current?.externalAudio ? 0 : rule(), autoSend:!!(!current?.externalAudio && writing() && key && !suggestionsOnly() && rule() && local?.checked),
          context: !!(current?.vocabulary && $('context').checked) })
      }))
      if(key && current?.key===key && dev() && !current.idleWatch && scriptReady() && useScript())watchQuiet(current)
    }

    const asrNames = {...Object.fromEntries(Object.entries(metalNames).map(([id,name])=>[decoderMode(id),name])),qwen:'Qwen3-ASR',lite:'SenseVoice',byok:'API'}
    function path(mode) {
      const provider=mode==='byok' ? locations?.config('asr') : null
      const p=polish?.activeModel?.() || ''
      const gate=speaker?.checked ? locations?.apiOnly('speaker') ? locations.config('speaker').model : 'CAM++' : ''
      const browser = !provider && (inBrowser || browserASR(mode))
      const host = provider ? new URL(provider.endpoint).host : location.host
      const name = provider ? 'API · '+host+' · '+provider.model :
        (isMetal(mode) ? '本机 App' : browser ? '浏览器' : host)+' · '+(whisperNames[mode] || asrNames[decoderMode(mode)])
      const label=[name,gate,p].filter(Boolean).join(' → ')
      const id=JSON.stringify([mode,provider?.endpoint,provider?.model,gate,p,$('polish-range')?.value,history.endpointMs,wake?.checked])
      const allowed=locations?.allowed?.('asr')
      const enabled=recognize?.checked!==false && (choice!=='auto' ? choice===mode :
        allowed ? allowed.includes(mode) : mode!=='byok')
      let unavailableReason=''
      const qwen=decoderMode(mode)==='qwen'
      if(provider && (!writing() || wake?.checked))
        unavailableReason='转写 API 仅支持聚焦输入。请开启自动输入并关闭唤醒模式。'
      else if(qwen && !browser && serverLowMemory)
        unavailableReason=host+' 服务器可用内存不足，暂缓 Qwen 测试。可先测试 SenseVoice。'
      else if(mode===whisperGPU || (qwen && browser)){
        if(!navigator.gpu)unavailableReason='当前浏览器未提供 WebGPU。'
        else if(typeof Float16Array==='undefined')unavailableReason='当前浏览器不支持 Float16Array，无法运行 WebGPU FP16 模型。'
        else if(qwen && navigator.deviceMemory>0 && navigator.deviceMemory<=4)
          unavailableReason='浏览器报告设备内存不超过 4 GiB，已跳过 Qwen 测试。'
      }
      return {id,label,mode,trialEndpoint:provider?.endpoint,device:isMetal(mode)?'native':browser?'browser':host,polish:!!p,enabled,safe:!unavailableReason,unavailableReason,browser,remote:!browser}
    }
    const paths=()=>['qwen','lite',...(inBrowser?[]:['browser-qwen','browser-lite']),...Object.keys(whisperNames),...Object.keys(metalNames).filter(id=>locations?.nativeKnown?.has(id)),...(locations?.config('asr') ? ['byok'] : [])].map(path)
    const currentPath=()=>current?.actual ? path(current.actual) : null
    function choose(id) {
      const selected=paths().find(p=>p.id===id)
      if (current || !selected) return false
      picker.value=selected.mode
      picker.dispatchEvent(new Event('change',{bubbles:true}))
      return true
    }
    const review=window.OtojiReviewEngine?.create({
      lifetime:ui.signal,interrupt:()=>latency?.interrupt?.(),
      paths:()=>paths().map(p=>({...p,label:p.label.split(' → ')[0]})),
      prepare:async item=>({
        inBrowser,cacheBrowserModel,engine:item.browser?await browserRuntime():undefined,
        managed:document.documentElement.dataset.managed==='true',
        api:item.mode==='byok'?locations.config('asr'):undefined
      })
    })
    const spare=()=>{
          const s=current
          if(highCpu || polish?.running?.())return false
          if(!s)return true
          return !!(s.ready && !s.updating && !s.registering && !s.recognizing && !s.catching &&
            !s.replaying && !s.pendingWake && !s.retry && !s.sleeping && !s.hasQueuedAudio?.() &&
            !s.ws?.busy?.() && !s.ws?.running?.() && !s.gate?.busy?.() && s.probeQuiet &&
            performance.now()-s.probeQuiet>5000 && performance.now()-s.probeFrame<300)
        }
    if(review && archive?.autoReview)review.auto({
      archive,patch:journal.patch,cache:async()=> (await browserRuntime()).modelStatus(),
      idle:()=>!lowMemory && !speaker?.checked && !latency?.busy?.() && spare() &&
        !(current && (inBrowser || browserASR(current.choice)) && decoderMode(current.choice)==='qwen')
    })
    if(review){
      window.OtojiReview=review
      ui.signal.addEventListener('abort',()=>{
        if(window.OtojiReview===review)delete window.OtojiReview
      },{once:true})
    }
    if ($('latency') && window.TabDictationLatency) {
      latency=window.TabDictationLatency.mount({root:$('latency'),signal:ui.signal,current:currentPath,paths,choose,
        idle:()=>!review?.busy() && spare(),
        chainContext:()=>{
          const settings={...sleepUI?.get(),sleepGate,endpointMs:history.endpointMs,smartTurn:!!$('smart-turn')?.checked}
          const rules=voiceRouter?.settings?.()
          const polishes=polish?.trialPaths?.()||[]
          return {settings,rules,polishes,
            blocked:voiceRouter?.paused() || voiceRouter?.ptt?.()?'请先退出隐私暂停或按住说话模式。':
              speaker?.checked?'声纹筛选正在启用，暂不支持整链路模拟。':
              ($('polish-enabled')?.checked||polish?.activeModel?.())&&!polishes.length?'请先准备已选润稿模型。':
              lowMemory?'内存不足，暂缓优化。':'',
            pipeline:{
              replay:(pcm,settings,signal)=>window.otojiWakeReplay({pcm,settings,signal,asset}),
              polish:(id,text,signal)=>polish.trial(id,text,signal),
              route:text=>{
                if(!rules || rules.mode==='all')return text
                const decision=window.OtojiVoiceRules.create({phonetic:window.otojiSoundsAlike}).decide(text,rules)
                return decision.allow?decision.text:''
              }
            }
          }
        },
        applyChain:(result,live)=>{
          polish?.preferTrial?.(result?.model??null)
          const s=current
          if(!result||!live||!s||s.gated||s.externalAudio||s.noASR)return
          if(choice==='auto'&&result.mode!=='byok'&&result.mode!==s.actual)
            s.replaceModel?.(s.requested=result.mode)
          if(sleepUI?.get()?.vad==='auto')s.gate?.reset()
        },
        canProbe:p=>!p.browser || !(lowMemory && (inBrowser || browserASR(current?.choice))) &&
          !(current && (inBrowser || browserASR(current.choice)) && decoderMode(p.mode)==='qwen'),
        environment,liveTrack:()=>current?.stream?.getAudioTracks()[0],canBenchmark:()=>!current?.registering,onEnvironment:({mic,noise})=>{lastMic=mic||lastMic;ambient=noise},
        benchmark:window.OtojiBenchmark && (async (candidate,sample,signal,offer,batch)=>{
          const item=paths().find(p=>p.id===candidate.id)
          if(current?.registering || !item?.enabled || !item.safe || signal.aborted)throw Error('路径不可用')
          return (batch||window.OtojiBenchmark).run(item,sample,signal,{
            offer,inBrowser,cacheBrowserModel,engine:item.browser?await browserRuntime():undefined,managed:document.documentElement.dataset.managed==='true',
            api:item.mode==='byok'?locations.config('asr'):undefined
          })
        })
      })
      if(window.TabDictationLocations)window.TabDictationLocations.speed=id=>latency?.speed(id)
      watchBenchmarkPressure($('asr-benchmark'))
      listen(document,'change',()=>{latency.refresh(); speakerStatus(current?.key?'逐句验证':'待登记')})
    }
    if($('asr-model-menu'))listen($('asr-model-menu'),'toggle',showPair)
    function resolveChoice() {
      if (locations?.apiOnly('asr')) return 'byok'
      if (choice!=='auto') return choice
      const optimized=latency?.optimized?.()
      if(optimized)return optimized.mode
      if(autoPair()){
        const quick=window.OtojiSecondPass?.planner?.().first(pairRows())
        if(quick)return quick.mode
      }
      const checked = paths().filter(p=>p.enabled)
      const candidates = checked.filter(p=>p.safe)
      const ids=candidates.map(p=>p.id)
      const smart=latency?.recommend?.(ids)
      if(smart)return candidates.find(p=>p.id===smart).mode
      const best=latency?.best(ids)
      const fast=candidates.find(p=>p.id===best)?.mode
      const local=(candidates.length ? candidates : checked).filter(p=>p.mode!=='byok')
      // Let the shared server decide at allocation time. Its memory can
      // change between a latency measurement and a second profile connecting.
      if (!inBrowser && fast==='qwen' && local.some(p=>p.mode==='lite')) return 'auto'
      if (fast) return fast
      const native=local.filter(p=>!browserASR(p.mode))
      if (native.length) return native.length===1 ? native[0].mode : 'auto'
      if (local.length===1) return local[0].mode
      if (local.length) return local.find(p=>p.mode===(navigator.gpu?'browser-qwen':'browser-lite'))?.mode || local[0].mode
      return 'auto'
    }

    // Report enabled processing stages, not the site serving the dashboard
    // or a list of saved credentials. A live session pins its own model.
    function refreshBadges() {
      if (!$('service-badges') || ui.signal.aborted) return
      const mode = current?.choice || resolveChoice()
      const browser = inBrowser || offlineJR || browserASR(mode)
      const host = location.hostname
      const service = /^(localhost|127\.[\d.]+|\[::1\])$/.test(host) ? 'local' :
        host==='otoji.org' || host==='api.otoji.org' ? 'official' : 'lan'
      const device = browser ? 'local' : service
      const stages = {local:[],lan:[],official:[],byok:[]}
      const enabled=recognize?.checked!==false
      if(enabled)stages[mode==='byok'?'byok':device].push('语音识别')
      if (enabled && (current ? current.gated : speaker?.checked)) {
        const external = current ? current.externalSpeaker : locations?.apiOnly('speaker')
        stages[external?'byok':device].push('声纹筛选')
      }
      if (enabled && wake?.checked && !standalone() && locations?.apiOnly('wake')) stages.byok.push('唤醒词')
      if (enabled && polish?.isEnabled?.()) {
        const localModel = inBrowser || offlineJR || polish.activeModel?.()==='browser' ? 'local' : service
        stages[polish.isLocal?.()?localModel:'byok'].push('润稿')
      }
      const mixed = stages.lan.length || stages.official.length || stages.byok.length
      const localBadge = $('service-local')
      const label = mixed ? '本地' : '纯本地'
      if (localBadge.textContent!==label) localBadge.textContent=label
      for (const [key,items] of Object.entries(stages)) {
        const badge = $('service-'+key)
        const title = items.join('、')
        if (badge.hidden!==!items.length) badge.hidden = !items.length
        if (badge.title!==title) badge.title = title
      }
    }
    refreshBadges()
    listen(document,'change',refreshBadges)
    listen(document,'click',event=>{
      if (['polish-toggle','polish-offline-toggle','speaker-start'].includes(event.target?.id)) refreshBadges()
    })
    listen(document,'tab-dictation:installed',refreshBadges)
    listen(document,'tab-dictation:state',refreshBadges)

    const matrix = $('word-matrix')
    function renderWeights() {
      if (!matrix) return
      matrix.hidden = !$('context').checked || $('scope').value !== 'site'
      const sharing = wordWeights.some((weight,i)=>i%3===2 && weight)
      $('word-privacy').dataset.sharing = String(sharing)
      wordWeights.forEach((weight,i)=>{
        const button = $('word-weight-'+i)
        const row = ['激活','可见','后台'][Math.floor(i/3)]
        const column = ['同页','同源','跨域'][i%3]
        const label = ['关','弱','中','强'][weight]
        button.textContent = label
        button.dataset.strength = String(weight)
        button.setAttribute('aria-label',row+' · '+column+' · '+label+' ×'+[0,1,2,4][weight])
      })
    }
    if (matrix) wordWeights.forEach((_,i)=>{
      listen($('word-weight-'+i),'click',()=>{
        wordWeights[i] = (wordWeights[i]+1)%4
        saveWords()
        renderWeights()
        if (current?.key) announce(current.key)
      })
    })
    const wordsRule = $('words-rule')
    if (wordsRule) listen(wordsRule,'change',()=>{
      $('context').checked = wordsRule.value !== 'manual'
      if ($('context').checked) $('scope').value = wordsRule.value
      preferences()
    })
    // Command grammar and decoder vocabulary are separate. Expose the
    // source on each row without putting private terms in button titles.
    const wordPanel=$('route-word-panel')
    let termRows={},openTerms=''
    function showTerms(key){
      const row=termRows[key]
      if(!row)return
      openTerms=key
      $('route-word-title').textContent=key+' '+row.title+' · '+row.words.length+' 词'
      $('route-word-note').textContent=row.note
      $('route-word-list').replaceChildren(...row.words.map(text=>{
        const el=document.createElement('span')
        el.textContent=text
        return el
      }))
    }
    function showTermCounts(names,manual,submitted){
      if(!wordPanel)return
      const grammar='本地口令匹配，识别后生效。'
      const vocab=words=>submitted ? '已提交 '+words.filter(w=>submitted.has(w.toLowerCase())).length+
        ' 个候选词，实际采用取决于模型和上下文长度。' : '当前尚未向识别器提交。'
      function row(key,title,enabled,terms,note){
        const words=enabled?[...new Set(terms.filter(Boolean))]:[]
        termRows[key]={title,words,note:enabled?note:'已关闭，不提供额外热词。'}
        const el=$('terms-'+key)
        el.textContent='词 '+words.length
        el.dataset.empty=String(!words.length)
        el.setAttribute('aria-label',key+' '+title+' · '+words.length+' 个建议热词')
        if(openTerms===key && wordPanel.matches(':popover-open'))showTerms(key)
      }
      const prefix=$('command-prefix').value.trim(),end=$('command-end').value.trim()
      row('4a1','语音指令',commands.checked,validPhrase(prefix)&&validPhrase(end)?
        [prefix,'发送草稿','清除草稿','发送反馈',end]:[],grammar+' 显示常用指令和当前口令。')
      row('4a2','回显与播报',true,[],'只负责输出，不追加热词。')
      row('4b1','指名投送',named.checked,names,'输入框名按可见性排序。'+vocab(names))
      row('4b2','指名发送',named.checked && namedSend.checked,
        ['立即发送','完毕完毕','overover',ending.value.trim()],grammar+' 包含指名投送的结束词。')
      row('4c1','自动输入',input.checked,manual,'共用自定义词表。网页热词随焦点动态变化，可在目标页查看。'+vocab(manual))
      row('4c2','口令发送',input.checked && phrase.checked,[sendPhrase],grammar)
      row('4c3','延时发送',true,[],'由计时器触发，不追加热词。')
    }
    if(wordPanel){
      for(const key of ['4a1','4a2','4b1','4b2','4c1','4c2','4c3'])
        listen($('terms-'+key),'click',()=>showTerms(key))
      for(const field of [commands,phrase,input,namedSend,phraseField])
        listen(field,'change',preferences)
      for(const field of [$('command-prefix'),$('command-end'),ending])
        listen(field,'input',preferences)
      listen(wordPanel,'toggle',()=>{
        if(!wordPanel.matches(':popover-open')){openTerms='';$('route-word-list').replaceChildren()}
      })
    }
    let bindingWords=[]
    function refreshBindingNames(){
      publishIdleNames()
      if(!named?.checked)bindingWords=[]
      preferences()
      if(named?.checked && current?.key)document.dispatchEvent(new Event('tab-dictation:request-binding-words'))
    }
    listen(document,'tab-dictation:binding-words',event=>{
      if(!current?.key || current.standalone || !named?.checked)return
      let words
      try{words=JSON.parse(event.detail)}catch{return}
      if(!Array.isArray(words))return
      bindingWords=words.filter(w=>typeof w==='string' && validTerm(w)).slice(0,128)
      preferences()
    })
    listen(document,'tab-dictation:radio-peers',preferences)
    function preferences() {
      renderWeights()
      if (wordsRule) wordsRule.value = $('context').checked ? $('scope').value : 'manual'
      const list = $('words').value.split(inputs).map(v => v.trim()).filter(Boolean)
      const manual = []
      const seen = new Set()
      for (const term of list) {
        if (!validTerm(term)) continue
        if (seen.has(term.toLowerCase()) || manual.length >= 128) continue
        seen.add(term.toLowerCase())
        manual.push(term)
      }
      $('count').textContent = manual.length + ' 个自定义词' + (manual.length < list.length ? ' · 已过滤重复或无效项' : '')
      $('choices').hidden = !$('context').checked
      $('scope-info').textContent = {
        viewport:'只统计当前屏幕内可见的文字与控件标签，滚动时自动更新。',
        page:'统计激活页，包括屏幕外的文字。跳过隐藏内容和输入值。',
        site:'默认只用同源热词。仅从脚本可访问的已打开页面和本次听写的同源记录中提取。'
      }[$('scope').value]
      const names=named?.checked ? bindingWords : []
      if($('binding-hints')){
        $('binding-hints').hidden=!names.length
        $('binding-count').textContent=names.length+' 个输入框名 · 优先热词'
        $('binding-list').textContent=names.join('、')
      }
      let submitted
      if (current?.vocabulary && current.ws.readyState === WebSocket.OPEN) {
        // Session-local names never go into the user's custom word field or storage.
        const ranked=new Map()
        const peers=(window.OtojiRadio?.names?.()||[]).filter(w=>typeof w==='string' && validTerm(w))
        for(const word of [...names,...peers]){
          if(!ranked.has(word.toLowerCase()))ranked.set(word.toLowerCase(),word)
        }
        const bindingCount=Math.min(128,ranked.size)
        for(const word of manual)if(!ranked.has(word.toLowerCase()))ranked.set(word.toLowerCase(),word)
        current.ws.send(JSON.stringify({type:'vocabulary', bindingCount, context:$('context').checked, manual:[...ranked.values()].slice(0,128)}))
        submitted=new Set([...ranked.keys()].slice(0,128))
        announce(current.key)
      }
      showTermCounts(names,manual,submitted)
    }

    for(const field of [$('context'),$('scope'),$('top'),wordsRule])if(field)listen(field,'change',saveWords)
    listen($('words'),'input',saveWords)
    listen($('words'), 'input', preferences)
    listen($('context'), 'change', preferences)
    listen($('scope'), 'change', preferences)
    listen($('top'), 'change', () => { $('top').value = limit(); preferences() })
    preferences()
    const sendHint = $('send-hint')
    const sendGuide = sendHint?.textContent
    // These versions ship with this dashboard. Never fetch or run another
    // userscript just to display its version.
    const latestClient = '1.19.81', latestLoader = '1.4.4'
    function compareVersion(version,latest) {
      const valid = /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(version)
      const parts = valid ? version.split('.').map(Number) : []
      const target = latest.split('.').map(Number)
      let diff = 0
      for (let i = 0; i < 4 && !diff; i++) diff = (parts[i] || 0) - (target[i] || 0)
      return valid ? diff : NaN
    }
    function showVersion(row, name, version, latest, installed) {
      if (!row) return false // A live update may still have the previous HTML.
      const diff=compareVersion(version,latest), valid=Number.isFinite(diff)
      const value = !installed ? '未检测到' : valid ? '当前 ' + version : '当前版本未知，建议更新'
      const status = !installed || !valid ? '' : diff < 0 ? ' · 有更新' : diff > 0 ? ' · 高于本站版本' : ' · 已是最新'
      row.dataset.status = !installed || !valid ? 'unknown' : diff < 0 ? 'outdated' : diff > 0 ? 'newer' : 'current'
      row.textContent = name + ' · ' + value + ' · 最新 ' + latest + status
      return row.dataset.status === 'outdated'
    }
    // A late userscript may join the current capture, but must never
    // displace another mic owner or replay speech from journal-only mode.
    function attachScript(s) {
      if (!s || s.display || current!==s || !s.standalone || !s.ready || !s.key || s.catching ||
          s.registering || s.externalAudio || !useScript() || !scriptReady() ||
          (browserASR(s.choice) && document.documentElement.dataset.tabDictationBrowser!=='1'))return false
      if (!document.dispatchEvent(new Event('tab-dictation:check-owner',{cancelable:true}))) {
        s.ownerBusy=true
        return false
      }
      s.ownerBusy=false
      s.recordOnlyUntil=Date.now()
      s.standalone=false
      wakeEpoch++
      reflectInstallation()
      announce(s.key)
      reading?.start()
      if(s.vocabulary)document.dispatchEvent(new Event('tab-dictation:request-binding-words'))
      if(!s.sleeping)setMode('waiting','正在等待输入框','切换到目标网页并点入输入框。')
      return true
    }
    function typedControls() {
      const popup=$('connect-popup'), field=$('typed-command'), run=$('typed-submit')
      const targets=$('typed-targets'), status=$('typed-status'), guide=$('typed-guide')
      if (!popup || !field || !run || !targets || !status || !guide) return ()=>{}
      let composing=false
      const open=()=>popup.matches?.(':popover-open')
      function sessionState(active) {
        if (active===typedSession) return
        typedSession=active
        targets.textContent=''
        document.dispatchEvent(new CustomEvent('tab-dictation:typed-session',{detail:active?'open':'close'}))
      }
      function sync() {
        const canCommand=commands?.checked && !commands.disabled && $('command-validation')?.dataset.invalid!=='true'
        const canName=named?.checked && !named.disabled
        const reason=!useScript() ? '请先在收发能力中勾选 Userscript。' :
          !scriptReady() ? '请安装或更新用户脚本，再打开目标网页。' :
          current?.externalAudio ? '当前识别连接不支持跨页指令。' :
          current?.ownerBusy ? '请在正在听写的常驻页测试。' :
          !wake?.checked || !(canCommand || canName) ? '请启用 4a 语音指令或 4b 指名投送，并检查口令。' : ''
        const command=canCommand ? [$('command-prefix')?.value,'指令',$('command-end')?.value].join(' ') : ''
        const route=canName ? ['输入框名','正文',$('wake-end')?.value||'完毕完毕'].join(' ') : ''
        guide.textContent=[command,route].filter(Boolean).join('　或　')
        field.placeholder=command || route || '输入完整指令'
        field.disabled=!!reason
        run.disabled=!!reason || !field.value.trim() || composing
        if(reason || status.dataset.blocked==='true') status.textContent=reason
        status.dataset.blocked=String(!!reason)
        sessionState(!reason && !!open())
      }
      function close() {
        sessionState(false)
        field.value=targets.textContent=status.textContent=''
        composing=false
      }
      function submit(event) {
        if(!event.isTrusted || composing || !open())return
        sync()
        const text=field.value.trim()
        if(!typedSession || run.disabled || !text || text.length>2048)return
        field.value=''
        run.disabled=true
        status.textContent='已交给脚本。若无响应，请更新脚本并重新打开目标网页。'
        document.dispatchEvent(new CustomEvent('tab-dictation:typed-command',{detail:text}))
      }
      listen(popup,'toggle',()=>{
        if(!open())return close()
        sync()
        if(!field.disabled)field.focus({preventScroll:true})
      })
      listen(field,'compositionstart',()=>{composing=true;sync()})
      listen(field,'compositionend',()=>{composing=false;sync()})
      listen(field,'input',sync)
      listen(field,'keydown',event=>{
        if(event.key!=='Enter'||event.isComposing||event.keyCode===229||composing||event.repeat)return
        event.preventDefault()
        submit(event)
      })
      listen(run,'click',submit)
      listen(document,'tab-dictation:typed-status',event=>{
        if(typedSession && open() && typeof event.detail==='string')status.textContent=event.detail.slice(0,256)
      })
      ui.signal.addEventListener('abort',close,{once:true})
      return sync
    }
    const refreshTyped=typedControls()
    function reflectInstallation() {
      const ready = scriptReady()
      const oldClient = ready && document.documentElement.dataset.tabDictationAuto !== '1'
      if (sendHint) sendHint.textContent = oldClient ? '锁定发送需要 1.9.0 或更新版脚本。普通听写仍然可用。' : sendGuide
      if (local) local.disabled = oldClient || !writing() || !!suggestionsOnly()
      const legacy = !ready && document.documentElement.dataset.tabDictation === '1'
      const data = document.documentElement.dataset
      const clientUpdate = showVersion($('script-version'), '用户脚本', data.tabDictationVersion, latestClient, ready || legacy)
      if (input && !current?.externalAudio) {
        input.checked = history.autoInput !== false
        input.disabled = !standalone() && clientUpdate
      }
      const hint = $('connect-hint')
      if (hint) hint.textContent = !useScript() ? '收发已关闭，仅在本页记录。' : !ready ? '4、5 区需要收发连接。请安装并启用 Userscript。' :
        current?.ownerBusy ? '其他常驻页正在听写，本页仅记录。' : clientUpdate ? '更新脚本以使用最新功能。' : ''
      const popup = $('connect-popup')
      if (popup) popup.dataset.ready = String(ready)
      reflectInput()
      if (input && ready && clientUpdate && !standalone()) {
        input.disabled = true
        $('delivery-note').textContent = '请先更新用户脚本并重新打开目标页面，再切换自动输入。'
      }
      const loader = $('loader-version')
      const hasLoader = data.tabDictationDev === '1'
      if (loader) loader.hidden = !hasLoader && data.dev !== 'true' && $('dev').hidden
      const loaderUpdate = showVersion(loader, '开发版加载器', data.tabDictationLoaderVersion, latestLoader, hasLoader)
      const update = clientUpdate || loaderUpdate || legacy
      $('installed').dataset.status = update ? 'outdated' : ''
      $('installed').textContent = update ? '有更新' : ready ? '脚本已连接' : '等待安装'
      $('dev').textContent = loaderUpdate ? '更新开发版加载器' : '开发版加载器'
      $('installed').dataset.ready = String(ready && useScript())
      if(!useScript())$('installed').textContent='收发已关闭'
      $('installed').title=$('installed').textContent
      refreshTyped()
      const fewerWords = ready && document.documentElement.dataset.tabDictationWords !== '128'
      $('install').textContent = fewerWords ? '更新脚本以启用 128 个热词' :
        clientUpdate ? '更新用户脚本' : ready ? '重新安装脚本' : legacy ? '更新到支持日志的脚本' : '安装用户脚本'
      $('test').disabled = !ready
      if (!current) toggle.disabled = false
      if (!current && document.body.dataset.mode === 'off') $('detail').textContent = readyTip()
    }

    const refresh = $('refresh-app')
    function showRefresh() {
      if (!refresh) return
      refresh.hidden = false
      refresh.disabled = !!current?.updating
      const waiting=history.hotWaiting && !history.refreshRequired
      refresh.textContent = waiting ? '停麦后更新' : '立即更新'
      refresh.title = waiting ? '停麦后自动应用。现在点击会短暂断麦。' : !current ? '刷新以应用更新，笔记保留在此浏览器。' :
        current.gated ? '更新会短暂断麦，刷新后需要重新登记声纹。' :
        current.externalAudio ? '更新会断麦，刷新后需手动确认外部服务。' :
        '更新会短暂断麦，刷新后自动续听。未识别的缓存音频仅补记到笔记。'
    }
    if (refresh) {
      listen(document,'tab-dictation:refresh-required',showRefresh)
      listen(refresh,'click',async event=>{
        if (!event.isTrusted || refresh.hidden || refresh.disabled) return
        const s=current
        if(!s)return location.reload()
        try {
          // Verify that this tab can pass its mic intent before interrupting it.
          sessionStorage.setItem(audioKey,'')
          sessionStorage.removeItem(audioKey)
          s.updating=true
          s.idleWatch?.interrupt()
          showRefresh()
          await archive?.flush()
          const frames=s.display?null:await s.pendingFrames?.()
          if(frames?.length){
            const token=crypto.randomUUID()
            if(!await exchange(token,frames))throw Error()
            if(current!==s)return
            sessionStorage.setItem(audioKey,JSON.stringify({token,at:Date.now(),engine:s.bufferEngine}))
          }
          if(current===s)location.reload()
        }catch{
          if(current!==s)return
          s.updating=false
          showRefresh()
          $('detail').textContent='未能安全交接缓存，已继续听写，请稍后重试更新。'
        }
      })
      if (history.refreshRequired || document.documentElement.dataset.updateAvailable) showRefresh()
    }
    function setMode(mode, title, tip) {
      if(current?.micOff){
        mode='off'
        title='麦克风已关闭'
        tip='正在补识别 · 仅写入笔记'
      }
      if (refresh && !refresh.hidden) showRefresh()
      if (dialog?.open && current?.gated) step.textContent = title
      document.body.dataset.mode = mode
      $('state').textContent = title
      $('detail').textContent = tip
      inputsUI?.lock(!!current)
      const sharing=current?.display || (!current && inputsUI?.read().display)
      $('action').textContent = current && !current.micOff ? sharing?'停止共享':'关闭麦克风' : sharing?'开始共享':'开启麦克风'
      if(current?.display && mode==='listening'){
        $('state').textContent=current.capture.deviceIds.length?'混音 · 仅记录':'共享音频 · 仅记录'
        $('detail').textContent='共享期间不投送、不执行语音指令。停止共享将结束本次录音。'
      }
      toggle.setAttribute('aria-pressed', String(!!current && !current.micOff))
      toggle.disabled = false
    }

    let micRequest, hintTimer
    function clearMicHint() {
      clearTimeout(hintTimer)
      delete toggle.dataset.micHint
    }
    function hintMic(reason) {
      if (current || ui.signal.aborted) return
      cancelRestore()
      if(reason)$('detail').textContent=reason
      if(toggle.dataset.micHint) return
      toggle.dataset.micHint='true'
      hintTimer=setTimeout(clearMicHint,3000)
    }
    ui.signal.addEventListener('abort',clearMicHint,{once:true})
    function stop(reason = '', transfer = false) {
      live?.stop()
      micRequest=null
      const s = current
      if (!s) return
      s.idleWatch?.close()
      second?.reset()
      voiceRouter?.stop()
      current = null
      renderWeights()
      showActivePage()
      if ($('resume-audio')) $('resume-audio').hidden=true
      latency?.stop()
      locations?.active(false)
      if (choice==='byok') choice='auto'
      s.gate?.dispose()
      sleepUI?.status('')
      archive?.finish()
      s.clearAudio?.()
      clearTimeout(s.speakerTimer)
      s.worker?.terminate()
      if (s.worker && !s.externalSpeaker) engine?.setSpeakerLoaded?.(false)
      s.sample?.fill(0)
      if ($('capability-script')) $('capability-script').disabled=false
      if (input) input.disabled=false
      if (speaker) speaker.disabled = false
      if (record) record.disabled = speakerModel.disabled = false
      if (dialog?.open) {
        if (!reason) dialog.close()
        else {
          step.textContent = reason
          progress.value = 0
          begin.disabled = false
        }
      }
      speakerStatus('待登记')
      recent.clear()
      showPressure(null)
      document.dispatchEvent(new Event('tab-dictation:radio-reset'))
      document.dispatchEvent(new Event('tab-dictation:cancel-claim'))
      const track = s.stream?.getAudioTracks()[0]
      // Transfer only a running, explicitly enabled microphone. A cancelled start,
      // a disabled track or revoked permission never causes another media request.
      const keep = !s.inputs && transfer && (transfer==='settings' || (s.key && !s.standalone && scriptReady())) && track?.readyState === 'live' &&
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
      reading?.stop()
      if (s.key && !s.standalone) announce('', s.key)
      if (s.ws) {
        s.ws.onclose = s.ws.onerror = s.ws.onmessage = null
        if (s.ws.readyState === WebSocket.OPEN) s.ws.send('stop')
        s.ws.close()
      }
      s.abort.abort()
      if(!transfer && dev())Promise.resolve().then(()=>{
        if(!current && !ui.signal.aborted)document.dispatchEvent(new Event('tab-dictation:mic-stopped'))
      })
      s.engine?.close()
      bindingWords=[]
      preferences()
      if (s.key) journal?.end()
      polish?.stop?.()
      reflectInput()
      if (sendState) {
        sendState.dataset.locked = 'false'
        sendState.textContent = '自动发送已关闭'
      }
      bars.forEach(el => { el.style.height = '' })
      peaks.fill(0)
      $('echo').textContent = '回声消除待检测'
      setMode(reason ? 'error' : 'off', reason ? '听写已停止' : '麦克风已关闭',
        reason || readyTip())
      reflectInstallation()
      updatePicker()
      if (keep) return {choice:s.noASR?resolveChoice():s.choice, stream:s.stream, release:s.release, permission:s.permission, previous:s.ws}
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

    function claim(signal) {
      return new Promise(resolve => {
        const finish = ok => {
          clearTimeout(timer)
          document.removeEventListener('tab-dictation:released',released)
          signal.removeEventListener('abort',cancel)
          resolve(ok)
        }
        const released = () => finish(true)
        const cancel = () => finish(false)
        const timer = setTimeout(cancel,5500)
        document.addEventListener('tab-dictation:released',released)
        signal.addEventListener('abort',cancel)
        if (document.dispatchEvent(new Event('tab-dictation:claim',{cancelable:true}))) finish(true)
        else setMode('starting','正在接管麦克风','等待同一浏览器配置中的旧标签页释放麦克风。')
      })
    }

    async function start(resume,restoring=false,audio,shareGesture=false) {
      micRequest=null
      cancelRestore()
      latency?.interrupt?.()
      review?.interrupt?.()
      if(latency?.busy?.()){
        releaseStream(resume)
        $('detail').textContent='正在测试模型，请先结束测试。'
        return
      }
      if (current || ui.signal.aborted) {
        releaseStream(resume)
        return
      }
      const relayAvailable=scriptReady() && !(!writing() && input?.disabled)
      const sources=inputsUI?.read() || {display:false,deviceIds:['default']}
      const display=!!sources.display
      if(display&&!shareGesture){releaseStream(resume);return}
      const journalOnly = display || !useScript() || !relayAvailable
      const s = current = { key:'', ws:null, abort:new AbortController(), standalone:!!journalOnly,display,capture:sources,
        choice:resume?.choice || resolveChoice(),
        stream:resume?.stream, release:resume?.release, permission:resume?.permission }
      let onDevice=browserASR(s.choice)
      let useBrowser=inBrowser || onDevice || s.choice==='byok'
      if(!inBrowser && useBrowser && document.documentElement.dataset.tabDictationBrowser!=='1')s.standalone=true
      if (s.standalone) reflectInstallation()
      s.noASR=recognize?.checked===false
      s.gated = !s.noASR && !!speaker?.checked
      s.externalSpeaker = s.gated && locations?.apiOnly('speaker')
      s.externalAudio = !s.noASR && (s.externalSpeaker || s.choice==='byok')
      if(display && (s.gated || s.externalAudio || (!useBrowser && !s.noASR)))
        return stop('共享音频请使用浏览器或本机 App 识别，并关闭声纹筛选。')
      if (s.externalSpeaker && !useBrowser)
        return stop('声纹 API 需搭配浏览器识别或自带密钥的语音识别 API。')
      if (s.gated && !s.externalSpeaker && !inBrowser && s.choice==='byok')
        return stop('转写 API 无法使用设备声纹，请选择声纹 API 或关闭声纹筛选。')
      if (s.externalAudio && sleepUI?.get().enabled && sleepUI.get().mode==='wake')
        return stop('外部语音 API 不支持口令待机。')
      if (s.externalAudio && (!writing() || wake?.checked)) return stop('外部语音 API 仅支持聚焦输入，请关闭唤醒模式并启用自动输入。')
      locations?.active(true)
      if (s.externalAudio) {
        for (const field of [input,wake,wakeFilter,local,level,commands,named,$('capability-script')]) if (field) field.disabled=true
        if (local) local.checked=false
      }
      if (speaker) speaker.disabled = true
      if (record) record.disabled = speakerModel.disabled = true
      updatePicker()
      if(display)setMode('starting','正在选择音频','在浏览器中勾选共享音频。')
      else setMode('starting', '正在开启麦克风', '如有提示，请允许此页面使用麦克风。')
      const fail = message => { if (current === s) stop(message) }
      try {
        // Request display media on the original click stack, before waiting on locks.
        const custom=display || sources.deviceIds.length!==1 || sources.deviceIds[0]!=='default'
        const acquire=async()=>{
          const lease=await window.OtojiAudioInputs.open({...sources,context:s.ctx,signal:s.abort.signal,
            onEnd:()=>{
              if(current!==s)return
              if(!s.micOff && !s.pauseCapture?.())stop('音频来源已断开。')
            }})
          if(current!==s){lease.close();throw Error('cancelled')}
          s.inputs=lease
          return lease.stream
        }
        if(display){
          s.ctx=new AudioContext({latencyHint:'interactive'})
          s.stream=await acquire()
          if(current!==s)return
        }
        if (resume) {
          protect(s, s.stream.getAudioTracks()[0], fail)
          await waitForClose(resume.previous, s.abort.signal)
          if (current !== s) return
        } else if (!restoring && !s.standalone) {
          const available = await claim(s.abort.signal)
          if (s !== current) return
          if (!available) return fail('旧标签页未响应，请确认它仍能运行用户脚本后重试。')
        }
        if (!resume && navigator.locks) {
          // Both editions served on the same origin share one microphone.
          const acquired = await new Promise((resolve, reject) => {
            navigator.locks.request('tab-dictation.microphone', {ifAvailable:true}, lock => {
              if (!lock || s !== current) return resolve(false)
              return new Promise(release => { s.release = release; resolve(true) })
            }).catch(reject)
          })
          if (s !== current) return
          if (!acquired) return fail('此浏览器配置中已有常驻页正在听写。请切回该页面，或使用其他浏览器配置。')
        }
        const ctx = s.ctx ??= new AudioContext({ latencyHint: 'interactive' })
        const openTrack = () => custom ? acquire() : navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        })
        const mic = resume || display ? s.stream : openTrack().then(stream => {
          if (current !== s) stream.getTracks().forEach(t => t.stop())
          else {
            s.stream = stream
            protect(s, stream.getAudioTracks()[0], fail)
          }
          return stream
        })
        const [stream] = await Promise.all([mic, ctx.audioWorklet.addModule(asset('meter.js', revision))])
        if (current !== s) return
        if (ctx.state==='suspended' && restoring) {
          setMode('starting','正在恢复麦克风','如果浏览器阻止自动恢复，请点击继续录音。')
          if ($('resume-audio')) $('resume-audio').hidden=false
        }
        await ctx.resume()
        if (current===s && $('resume-audio')) $('resume-audio').hidden=true
        if (current !== s) return
        let track = stream.getAudioTracks()[0]
        inputsUI?.refresh()
        if(display && s.inputs.microphones.length)protect(s,s.inputs.microphones[0],fail)
        lastMic=custom?JSON.stringify([display,...sources.deviceIds]):track.getSettings?.().deviceId
        ambient=undefined
        const echo = display?'共享音频':await checkEcho(s.inputs?.microphones[0]||track)
        if (s !== current) return
        $('echo').textContent = echo
        let buffered = !s.gated && !s.externalAudio
        // Only unsent mono 16 kHz PCM lives here. A frame owns 20 ms (648 bytes).
        const bufferSeconds = 5 * 60, framesPerSecond = 50
        // Browser-local temporary spill holds only unsent ASR frames. The
        // persistent replay archive is never a source for recognition.
        let spillError=''
        const spool=buffered && !s.noASR && window.OtojiReplayQueue?.create(
          ()=>{if(current===s){count=spool.length;drain()}},
          error=>{if(current===s){spillError=error.message;notice(waiting||'暂存受限')}})
        const ring = new Array(spool ? 0 : bufferSeconds * framesPerSecond)
        let head = 0, count = 0, dropped = false, waiting = '', draining = false
        s.hasQueuedAudio=()=>!!(count || draining || s.ws?.bufferedAmount)
        s.clearAudio = () => { if(spool)spool.clear(); ring.fill(undefined); count = 0; clearTimeout(s.retry) }
        function notice(detail) {
          waiting = detail
          $('detail').textContent = detail + ' · 已开麦，暂存 ' + Math.ceil(count/framesPerSecond) +
            (spool?'':'/'+bufferSeconds) + ' 秒（仅记录）' + (spillError?' · '+spillError:dropped?' · 已覆盖最早待识别录音':'')
        }
        function enqueue(frame) {
          if(spool){
            spool.push(frame)
            count=spool.length
          }else{
            if (count === ring.length) {
              head = (head+1)%ring.length
              count--
              dropped = true
            }
            ring[(head+count)%ring.length] = frame
            count++
          }
          if ((!s.ready || s.catching) && (count===1 || Math.ceil(count/framesPerSecond)!==s.lastSeconds || dropped!==s.reportedDrop)) {
            notice(waiting || '正在准备识别')
            s.reportedDrop = dropped
            s.lastSeconds = Math.ceil(count/framesPerSecond)
          }
          drain()
        }
        function drain() {
          const ws = s.ws
          if (s.holding || s.updating || draining || !s.ready || ws?.readyState !== WebSocket.OPEN) return
          draining = true
          try {
            // Pace replay from audio callbacks, even in background tabs with throttled timers.
            for (let i=0; i<5 && count && current===s && s.ready; i++) {
              if(!useBrowser && !s.catching){
                const stamp=performance.now()
                // JR responds about every 160 ms during continuous PCM. A gap
                // in capture (sleep, background throttling) restarts this clock.
                if(s.waitingSince==null || stamp-s.lastWrite>1000)s.waitingSince=stamp
                s.lastWrite=stamp
                if(stamp-s.waitingSince>4500)return reconnect('识别服务未响应')
              }
              if (ws.bufferedAmount > 32000 || ws.busy?.()) {
                if (!useBrowser && !s.catching && count>40) reconnect('网络拥堵，正在重连')
                return
              }
              const frame = spool ? spool.peek() : ring[head]
              if(!frame)return
              const stamp=s.flushThrough?new DataView(frame).getFloat64(0,true):0
              if ((s.catching || s.replaying || s.micOff) && useBrowser) ws.send(frame,true)
              else ws.send(frame)
              if(s.flushThrough && ws.finishCapture && (count===1 || stamp+21>=s.flushThrough)){
                ws.finishCapture()
                ws.resumeCapture?.()
                s.flushThrough=0
              }
              if(spool){
                spool.shift()
                count=spool.length
              }else{
                ring[head] = undefined
                head = (head+1)%ring.length
                count--
              }
            }
            if (!count) s.replaying=false
            if (!count && s.catching && current===s && s.ready) {
              s.catching = false
              s.recordOnlyUntil = Date.now()
              s.activate()
            }
          } catch { reconnect('音频连接中断，正在重连') }
          finally { draining = false }
        }
        function transmit(frame) {
          if (s.noASR||voiceRouter?.paused())return
          if (buffered) return enqueue(frame)
          const ws=s.ws
          if (ws?.readyState !== WebSocket.OPEN) return
          if (ws.bufferedAmount>64000) return fail('连接拥堵，已关闭麦克风。')
          ws.send(frame)
        }
        function configureGate() {
          if (!sleepUI || s.gate) return
          const canRelease = buffered && useBrowser
          const display=$('sleep-vad-status'), meter=$('sleep-current'), dialog=$('sleep-dialog')
          let nextLevel=0
          sleepUI.setBrowser?.(canRelease)
          s.gate = sleepGate({
            read:()=>{
              const cfg=sleepUI.get()
              const best=latency?.optimized?.()
              return cfg.vad==='auto' && best && best.mode===s.actual ? {...cfg,vad:best.vad}:cfg
            }, send:transmit, stop:fail,
            activity:(stamp,loud)=>s.idleWatch?.sample(stamp,loud),
            native:!useBrowser, endpoint:()=>history.endpointMs,
            vad:{
              create:mode=>new Worker(asset('worker.js?mode='+(mode==='webrtc'?'vad-webrtc':'vad')),{type:'module'}),
              status:text=>{
                if(display)display.textContent=text
                if(meter)meter.textContent='—'
                nextLevel=0
              }
            },
            level:value=>{
              const now=performance.now()
              if(!meter || !dialog?.open || document.hidden || now<nextLevel)return
              nextLevel=now+125
              const text=value.toFixed(2)
              if(meter.textContent!==text)meter.textContent=text
            },
            pressure:()=>{
              const m=performance.memory
              return !!m?.jsHeapSizeLimit && m.usedJSHeapSize/m.jsHeapSizeLimit>.85
            },
            release:canRelease ? ()=>s.ready && !count && s.ws?.sleep?.() : null,
            reload:async()=>{
              s.replaying=true
              const ready=await s.ws.wake()
              if (ready && current===s) drain()
              return ready
            },
            show:phase=>current===s && !s.micOff && sleepUI.status(({on:'',light:canRelease?'浅眠':'浅眠 · 停止送音',
              deep:'深眠 · 模型已释放',loading:'正在唤醒',word:'等待唤醒口令'})[phase],phase),
            notify:(phase,armed,tone)=>{
              s.wakePhase=phase
              s.sleeping=['light','deep','word'].includes(phase)
              if (s.armed && !armed) s.ignoreThrough=Date.now()
              s.armed=armed
              if (s.key) announce(s.key)
              if (tone) cue(phase==='on'?'route':'leave')
            }
          })
          s.gate.reset()
        }
        // The recorder and recognizer have independent lifetimes. No replay
        // archive is read here. Only frames already accepted for ASR are drained.
        let finishing, opening, boundary
        function clearBoundary(){
          clearInterval(finishing)
          finishing=boundary=null
          s.holding=false
        }
        s.abort.signal.addEventListener('abort',clearBoundary,{once:true})
        function finishDecoder(){
          const ws=s.ws
          if(!s.ready || !ws || ws.readyState!==1 || ws.bufferedAmount)return false
          if(boundary?.ws!==ws){
            boundary={ws,at:Date.now()}
            ws.finishCapture?.()
          }
          if(ws.settled)return ws.settled()
          // Legacy services need endpoint silence on their capture clock.
          const now=Date.now()
          // JR emits log events only on audio packets. Keep polling with
          // silence past its 1260 ms focus horizon and the endpoint delay.
          const horizon=1410+(history.endpointMs||200)
          if(now-boundary.at>=horizon && !s.recognizing &&
             (s.through>=boundary.at+horizon && s.pendingDecode===false ||
              s.through==null && now-boundary.at>Math.max(horizon+1200,4200) &&
              now-(s.lastLog||0)>1800 && (!s.partialNote || now-s.lastLog>30000)))return true
          if(now-(boundary.last||0)>=18){
            const frame=new ArrayBuffer(648)
            new DataView(frame).setFloat64(0,now,true)
            ws.send(frame)
            boundary.last=now
            return false
          }
          return false
        }
        if(buffered && !s.noASR){
          s.pauseCapture=()=>{
            if(!s.node || s.updating || (!count && !s.recognizing && !s.pendingDecode && !s.partialNote && !s.ws?.bufferedAmount && !s.ws?.running?.() &&
              !s.ws?.busy?.() && s.ws?.settled?.()!==false && !(Date.now()-s.lastSound<2500)))return false
            live?.stop()
            s.micOff=true
            if(current===s)sleepUI?.status('')
            s.recordOnlyUntil=Date.now()
            s.source.disconnect()
            s.inputs?.close()
            for(const t of s.stream.getTracks())t.stop()
            archive?.finish()
            reading?.stop()
            s.idleWatch?.interrupt()
            if(s.key && !s.standalone)announce('',s.key)
            bars.forEach(el=>{el.style.height=''})
            peaks.fill(0)
            setMode('off')
            clearInterval(finishing)
            finishing=setInterval(()=>{
              if(current!==s || !s.micOff)return clearBoundary()
              if(opening || s.holding || s.gate?.busy?.())return
              if(count){drain();return}
              if(!s.ready || Date.now()-s.recordOnlyUntil<120)return
              if(finishDecoder())stop()
            },20)
            return true
          }
          s.reopen=async()=>{
            if(opening || !s.micOff || s.display)return
            opening=true
            let next
            try{
              next=await openTrack()
              const t=next.getAudioTracks()[0]
              const echo=await checkEcho(t)
              await ctx.resume()
              if(current!==s || !s.micOff)return
              protect(s,t,fail)
              const source=ctx.createMediaStreamSource(next)
              source.connect(s.node)
              s.source=source
              s.stream=next
              next=null
              track=t
              $('echo').textContent=echo
              if(!count && !boundary)s.ws?.finishCapture?.()
              if(count)s.flushThrough=s.recordOnlyUntil
              s.ws?.resumeCapture?.()
              clearInterval(finishing)
              boundary=null
              s.micOff=false
              s.recordOnlyUntil=Date.now()
              s.gate?.reset()
              if(s.ready && !s.catching && !count)s.activate()
              else{
                s.catching=true
                setMode('starting','麦克风已开启','正在补识别')
                drain()
              }
            }catch{
              if(current===s)$('detail').textContent='无法重新开麦，请检查麦克风权限。'
            }finally{
              for(const t of next?.getTracks()||[])t.stop()
              opening=false
            }
          }
        }
        function capture() {
          const node = s.node = new AudioWorkletNode(ctx, 'capture', {
            channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1]
          })
          node.onprocessorerror = () => fail('音频处理已停止，请重新开启。')
          let origin = performance.timeOrigin + performance.now() - ctx.currentTime * 1000
          let last = 0
          const senseSpeech = readingDetector(s)
          if(!s.noASR)configureGate()
          node.port.onmessage = ({ data }) => {
            if (current !== s || s.updating || s.micOff) return
            const ws = s.ws
            // A suspended audio clock must never credit old audio to a new field.
            const now = performance.timeOrigin + performance.now()
            if (Math.abs(now - ctx.currentTime * 1000 - origin) > 90) {
              origin = now - ctx.currentTime * 1000
            }
            const stamp = origin + data.start
            // Privacy is enforced on raw frames, upstream of the archive, ASR and recovery queues.
            if(!s.registering && voiceRouter?.consume(data.frame,stamp)){
              if(!voiceRouter.paused() && s.ready && s.key){
                // Silence can finalize audio from the last key press, even after key-up.
                new Uint8Array(data.frame).fill(0)
                new DataView(data.frame).setFloat64(0,stamp,true)
                if(s.gate)s.gate.tick(data.frame,stamp,0)
                else transmit(data.frame)
              }
              return
            }
            // Copy before any ASR transfer, sleep/VAD suppression or routing.
            // Biometric calibration and enrollment are intentionally ephemeral.
            if (!s.registering && (!s.gated || s.key) && track.enabled!==false && !track.muted)
              archive?.capture(data.frame,stamp)
            if (!buffered && !s.key) return
            if (now - stamp > (buffered ? bufferSeconds * 1000 : 1000)) return
            new DataView(data.frame).setFloat64(0, stamp, true)
            const rms = s.registering ? 0 : senseSpeech(data.frame)
            if(!s.display && s.key && !s.gated && !s.sleeping && !s.registering && !s.catching && track.enabled!==false && !track.muted)
              second?.capture(data.frame,stamp)
            if(rms>.003)s.lastSound=Date.now()
            if(!s.registering && Number.isFinite(rms)){
              // Follow the noise floor, with slow attack so speech peaks don't
              // invalidate a test result while the user is talking.
              ambient=ambient===undefined?rms:ambient+(rms-ambient)*(rms < ambient ? .15 : .001)
            }
            if (s.registering) {
              // Measure background locally. No calibration audio goes to ASR,
              // the speaker model, the private service or the journal.
              if (s.quiet < 50) {
                if (data.peak > .04) s.noisy++
                if (++s.quiet === 50) {
                  if (s.noisy > 10) return fail('背景音偏大，请换到安静处或调整麦克风后重试。')
                  speakerStatus('请说话 · 剩余 6 秒')
                  setMode('starting','现在请朗读 · 剩余 6 秒','请用平时的音量连续朗读。')
                }
                return
              }
              if (s.frames >= 300) return
              if (useBrowser) {
                const samples = new Int16Array(data.frame,8)
                for (let i=0;i<320;i++) s.sample[s.frames*320+i] = samples[i]/32768
              } else ws.send(data.frame)
              s.frames++
              if (progress) progress.value = s.frames
              if (s.frames === 300) {
                speakerStatus('登记中')
                setMode('starting','正在登记声纹','登记完成后再开始听写。')
                if (useBrowser) {
                  s.worker.postMessage({type:'enroll',samples:s.sample},[s.sample.buffer])
                  s.sample = null
                }
              } else if (s.frames % 50 === 0) {
                const left = '请继续朗读 · 剩余 ' + (6-s.frames/50) + ' 秒'
                speakerStatus(left)
                if (step) step.textContent = left
              }
            } else if(s.gate){
              if(!s.ready || s.catching)s.recordOnlyUntil=stamp
              s.gate.tick(data.frame,stamp,rms)
              if(count)drain()
            }else {
              s.idleWatch?.sample(stamp,!Number.isFinite(rms) || rms>.009)
              transmit(data.frame)
            }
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
        }
        if(s.noASR){
          capture()
          if(current===s)setMode('listening','仅音量','麦克风已开启。识别已关闭，录音由「本地录音」独立控制。')
          return
        }
        if (buffered) {
          s.bufferEngine=useBrowser?'browser':'server'
          s.pendingFrames=()=>spool?spool.snapshot():Array.from({length:count},(_,i)=>ring[(head+i)%ring.length])
          if(audio && audio.engine===s.bufferEngine){
            const frames=await audio.frames
            if(current!==s)return
            if(Array.isArray(frames))for(const frame of frames)enqueue(frame)
          }
          capture()
          if (s !== current) return
          setMode('starting','麦克风已开启','正在准备识别')
          notice('正在准备识别')
        }else if(archive && !s.gated)capture()
        // A cold start has no live decoder to preserve. Replace only the
        // pending preparation, leaving the worklet and unsent queue intact.
        while(useBrowser){
          const boot=new AbortController()
          const cancelBoot=()=>boot.abort()
          s.abort.signal.addEventListener('abort',cancelBoot,{once:true})
          if(buffered)s.replaceModel=next=>{
            if(s.display&&!inBrowser&&!browserASR(next))return
            if(next!==s.choice && next!=='byok')cancelBoot()
          }
          if(buffered && s.requested)s.replaceModel(s.requested)
          const progress = detail => {
            if (s !== current || boot.signal.aborted) return
            setMode('starting', '正在准备浏览器模型', detail)
            if (buffered) notice(detail)
            else $('action').textContent = '取消准备'
          }
          progress(isMetal(s.choice)?'正在连接本机 App · Metal…':isWhisper(s.choice)?'正在准备 '+whisperNames[s.choice]+'…':s.choice==='byok' ? '正在准备转写 API…' : decoderMode(s.choice)==='lite' ? '正在准备轻量模型…' : '正在检测 WebGPU 支持…')
          try {
            if(boot.signal.aborted)throw Error()
            await ctx.resume()
            if (s !== current) return
            if(boot.signal.aborted)throw Error()
            let prepared
            if(s.choice===whisperGPU){
              const adapter=await navigator.gpu?.requestAdapter()
              if(s!==current)return
              if(!adapter?.features.has('shader-f16') || typeof Float16Array==='undefined')
                return fail('Whisper Tiny GPU 需要支持 FP16 的 WebGPU。请选择 Whisper Tiny 或 Base 的 WASM 版。')
            }
            if(!inBrowser){
              await browserRuntime()
              if(s!==current)return
              if (s.choice==='browser-qwen') {
                // Check the same prerequisites as prepareQwen before a large cache fill.
                const adapter=await navigator.gpu?.requestAdapter()
                if (s!==current) return
                if (!adapter?.features.has('shader-f16') || typeof Float16Array==='undefined')
                  return fail('浏览器 Qwen3-ASR 需要支持 FP16 的 WebGPU。请选浏览器 SenseVoice 或设备识别。')
              }
              if(onDevice && !isMetal(s.choice)) {
                const mode=decoderMode(s.choice)
                const cached=isWhisper(s.choice) && (await engine.modelStatus?.())?.[mode]?.downloaded
                if(boot.signal.aborted)throw Error()
                if(!cached)await cacheBrowserModel(boot.signal,progress,mode)
              }
              if(s!==current)return
            }
            if (!onDevice && s.choice!=='byok' && (offlineJR || navigator.onLine===false) && engine.modelStatus) {
              const models=await engine.modelStatus()
              if (s!==current)return
              if (s.choice==='auto')s.choice=models.qwen.downloaded && !models.lite.downloaded ? 'qwen' : 'lite'
              if (!models[s.choice]?.downloaded) return fail('离线模型不可用。请联网后在语音识别配置中下载，或选择已下载的模型。')
            }
            while (!boot.signal.aborted && current===s && !prepared) {
              try {
                prepared = s.choice==='byok'
                  ? await engine.prepareApi(locations.config('asr'),boot.signal)
                  : await engine.prepare(progress, boot.signal, decoderMode(s.choice),streamOptions())
              } catch (error) {
                if (boot.signal.aborted || isMetal(s.choice) || !buffered || current!==s || offlineJR || navigator.onLine===false) throw error
                progress('浏览器模型加载失败，15 秒后重试。请检查内存和网络')
                await new Promise(resolve=>{
                  const done = () => {
                    boot.signal.removeEventListener('abort',done)
                    resolve()
                  }
                  boot.signal.addEventListener('abort',done,{once:true})
                  s.retry=setTimeout(done,15000)
                })
              }
            }
            if (s !== current) { prepared?.close(); return }
            if(boot.signal.aborted){prepared?.close();throw Error()}
            s.engine = prepared
            s.actual = onDevice ? s.choice : s.choice==='byok' ? 'byok' : prepared.model
            if (s.choice==='byok' && place) place.textContent='API '
            $('model').textContent = isMetal(s.choice) ? metalNames[s.choice] : s.choice==='byok' ? locations.config('asr').model : isWhisper(s.choice) ? whisperNames[s.choice]+(s.choice===whisperGPU?' · WebGPU':' · WebAssembly') : prepared.model === 'qwen'
              ? 'Qwen3-ASR 0.6B · WebGPU' : 'SenseVoice Small · WebAssembly'
          } catch {
            if(current!==s)return
            if(s.display && s.requested && !inBrowser && !browserASR(s.requested))return fail('共享音频需使用本机识别。')
            if(buffered && boot.signal.aborted && s.requested){
              s.abort.signal.removeEventListener('abort',cancelBoot)
              s.choice=s.requested
              onDevice=browserASR(s.choice)
              useBrowser=inBrowser || onDevice
              s.bufferEngine=useBrowser?'browser':'server'
              updatePicker()
              continue
            }
            if (isMetal(s.choice)) return fail('无法使用本机 '+metalNames[s.choice]+'。请启动 Otoji Native 并允许本地网络访问，再检查连接。')
            if (s.choice==='byok') return fail('请检查转写 API 地址、密钥与模型。')
            if(isWhisper(s.choice))return fail(whisperNames[s.choice]+' 加载失败，请检查网络、缓存空间和内存。')
            if(s.choice==='browser-lite')return fail('浏览器 SenseVoice 准备失败，请检查网络、缓存空间及内存。')
            return fail(decoderMode(s.choice) === 'qwen'
              ? 'Qwen3-ASR 加载失败。请检查 WebGPU、网络和存储空间，或选择 SenseVoice。'
              : '浏览器模型加载失败，请检查网络、浏览器存储空间和 WebAssembly 支持。')
          }
          if (buffered) notice('正在连接浏览器模型')
          break
        }
        const speakerFail = () => fail('声纹登记失败，未开启听写。请检查模型下载，或在安静环境下重新登记。')
        const enrolled = () => {
          if (s !== current || !s.registering || s.frames !== 300) return
          clearTimeout(s.speakerTimer)
          s.registering = false
          if(speaker)speaker.disabled=false
          if (dialog?.open) dialog.close()
          speakerStatus('逐句验证')
          if (!s.standalone) reading?.start()
          else attachScript(s)
          if (s.standalone) setMode('listening','声纹登记完成 · 仅记录',journalTip())
          else setMode('waiting','声纹登记完成','现在可以开始听写。')
        }
        if (s.gated && useBrowser) {
          setMode('starting','正在准备声纹模型','首次使用需下载 CAM++ 和浏览器运行环境。')
          try {
            const worker = s.worker = s.externalSpeaker
              ? new Worker(asset('speaker-api.js',revision))
              : new Worker(asset('speaker-worker.js',revision),{type:'module'})
            worker.remote = !!s.externalSpeaker
            if (!worker.remote) engine.setSpeakerLoaded?.('loading')
            await new Promise((resolve,reject)=>{
              s.speakerTimer = setTimeout(reject,120000)
              s.abort.signal.addEventListener('abort',()=>reject(),{once:true})
              worker.onerror = () => { reject(); speakerFail() }
              worker.onmessage = ({data})=>{
                if (data?.type === 'ready') {
                  if (!worker.remote && current===s) engine.setSpeakerLoaded?.(true)
                  clearTimeout(s.speakerTimer)
                  resolve()
                }
                if (data?.type === 'error') { reject(); speakerFail() }
                if (data?.type === 'enrolled') enrolled()
              }
              worker.postMessage({type:'warm',...(s.externalSpeaker ? locations.config('speaker') : {})})
            })
            if (s !== current) return
          } catch { return speakerFail() }
        }
        const endpoint = new URL(wsUrl)
        if (!useBrowser && s.choice !== 'auto') endpoint.searchParams.set('model', s.choice)
        if (s.gated && !useBrowser) endpoint.searchParams.set('speaker','1')
        // Only change the decoder. Keep the capture track, clock and unsent PCM.
        // An enrolled remote speaker identity cannot be moved to this device.
        async function localBackup(){
          if(s.gated || s.noASR)return false
          const runtime=await browserRuntime()
          let cached={}
          try{cached=await runtime.modelStatus?.()||{}}catch{}
          const known=locations?.nativeKnown
          const preferred=locations?.allowed?.('asr') || []
          // Within a preference tier, try smaller local decoders first.
          const modes=['browser-native','browser-whisper-tiny','browser-whisper-base','browser-lite',
            'browser-native-qwen-q4','browser-native-qwen','browser-qwen',whisperGPU,'browser-native-qwen-17-q4'].filter(mode=>{
              if(mode===s.choice || s.unavailable?.has(mode))return false
              if(isMetal(mode))return !!known?.has(mode)
              if(!cached[decoderMode(mode)]?.downloaded)return false
              if(mode==='browser-qwen' && navigator.deviceMemory<=4)return false
              return !['browser-qwen',whisperGPU].includes(mode) || (!!navigator.gpu && typeof Float16Array!=='undefined')
            }).sort((a,b)=>Number(preferred.includes(b))-Number(preferred.includes(a)))
          for(const mode of modes){
            if(current!==s)return false
            const name=metalNames[mode] || whisperNames[mode] || asrNames[decoderMode(mode)]
            notice('网络中断，正在切换至本机 '+name)
            let prepared
            try{
              prepared=await runtime.prepare(()=>{},s.abort.signal,decoderMode(mode),streamOptions())
            }catch{continue}
            if(current!==s){prepared.close();return false}
            s.gate?.dispose()
            s.gate=null
            s.engine=prepared
            useBrowser=true
            s.bufferEngine='browser'
            s.choice=s.actual=mode
            s.fallback=name
            if(!inBrowser && document.documentElement.dataset.tabDictationBrowser!=='1')s.standalone=true
            $('model').textContent=name
            $('vocabulary').hidden=false
            sleepUI?.setBrowser?.(true)
            updatePicker()
            return true
          }
          return false
        }
        function reconnect(reason,delay=1800) {
          if (s!==current || s.retry || s.switching) return
          const localFailure=useBrowser && (isMetal(s.choice) || s.choice==='byok')
          if(s.gated || (useBrowser && !localFailure))return fail(reason)
          if(localFailure){
            s.unavailable??=new Set()
            s.unavailable.add(s.choice)
          }
          clearTimeout(s.timeout)
          clearInterval(s.keepAlive)
          document.dispatchEvent(new Event('tab-dictation:radio-reset'))
          s.ready = s.catching = s.recognizing = false
          const old = s.ws
          if (old) {
            old.onmessage = old.onclose = old.onerror = null
            old.close()
          }
          if (s.key) {
            announce('',s.key)
            journal?.end()
            showActivePage()
            reading?.stop()
            s.key = ''
          }
          s.vocabulary = false
          s.target = s.speech = undefined
          setMode('starting','麦克风已开启',reason)
          notice(reason)
          const retry=()=>{
            s.retry = setTimeout(()=>{
              s.retry = null
              if (current===s)connect()
            },delay)
          }
          if(delay!==1800 || (!engine && !locations?.nativeKnown?.size && !globalThis.caches))return retry()
          s.switching=true
          if(localFailure){buffered=true;s.engine?.close();s.engine=null}
          localBackup().catch(()=>false).then(ok=>{
            if(current!==s)return
            s.switching=false
            if(ok)return connect()
            if(localFailure)return fail('本机备用模型不可用，请检查连接或下载浏览器模型。')
            notice('没有可用的本机模型，正在重连')
            retry()
          })
        }
        // A replacement is speculative until it is ready. Keep the old
        // decoder serving live audio and close superseded warmups immediately.
        let warm
        function cancelWarm(){
          if(!warm)return
          const old=warm
          warm=null
          clearInterval(old.timer)
          clearTimeout(old.timeout)
          if(s.holding)s.ws?.resumeCapture?.()
          old.abort.abort()
          old.socket?.close()
          s.holding=false
          boundary=null
        }
        s.abort.signal.addEventListener('abort',cancelWarm,{once:true})
        s.replaceModel=next=>{
          if(s.display && !inBrowser && !browserASR(next))return
          cancelWarm()
          if(!buffered || s.externalAudio || s.gated || next==='byok' ||
             next===s.choice || next===s.actual || current!==s)return
          const local=inBrowser || browserASR(next)
          const job=warm={abort:new AbortController()}
          const label=$('asr-note')
          label.textContent='正在准备新模型，当前识别继续。'
          function failed(){
            if(job!==warm)return
            cancelWarm()
            label.textContent='新模型不可用，已保留原识别路径。'
            drain()
          }
          function ready(){
            if(job!==warm || current!==s)return
            clearTimeout(job.timeout)
            label.textContent='新模型已就绪，正在交接。'
            const since=Date.now()
            job.timer=setInterval(()=>{
              if(job!==warm || current!==s || s.updating)return
              if(job.socket && job.socket.readyState!==1)return failed()
              if(s.switching || s.gate?.busy?.())return
              if(s.ready){
                if(!s.holding && Date.now()-since<1800 && (s.recognizing || Date.now()-s.lastSound<250))return
                s.holding=true
                if(!finishDecoder())return
              }
              clearInterval(job.timer)
              warm=null
              boundary=null
              s.holding=false
              const old=s.ws
              const mode=job.prepared?.model
              old?.resumeCapture?.()
              const adopted=s.ready && local && useBrowser && old?.adoptPrepared?.(mode,job.prepared)
              s.choice=next
              s.actual=next==='auto' ? mode || (job.ready?.vocabulary?'qwen':'lite') : next
              s.fallback=null
              if(!adopted){
                clearTimeout(s.retry)
                s.retry=null
                clearTimeout(s.timeout)
                clearInterval(s.keepAlive)
                if(s.key){
                  if(!s.standalone)announce('',s.key)
                  journal?.end()
                }
                if(old){
                  old.onclose=old.onerror=old.onmessage=null
                  old.close()
                }
                s.engine?.close()
                s.engine=job.prepared
                s.key=''
                s.ready=s.catching=s.recognizing=false
                s.gate?.dispose()
                s.gate=null
                s.wakePhase=undefined
                s.sleeping=false
                useBrowser=local
                s.bufferEngine=local?'browser':'server'
                endpoint.search=''
                if(!local && next!=='auto')endpoint.searchParams.set('model',next)
                if(!inBrowser && local && document.documentElement.dataset.tabDictationBrowser!=='1')s.standalone=true
                connect(job.socket)
                if(job.ready)s.ws.onmessage({data:JSON.stringify(job.ready)})
              }
              if(adopted && sleepUI?.get()?.vad==='auto' && latency?.optimized?.())s.gate?.reset()
              $('model').textContent=metalNames[next]||whisperNames[next]||asrNames[decoderMode(s.actual)]||s.actual
              updatePicker()
              label.textContent=''
              drain()
            },20)
          }
          job.timeout=setTimeout(failed,180000)
          if(local){
            void browserRuntime().then(runtime=>{
              if(job!==warm)return
              return runtime.prepare(detail=>{
                if(job===warm)label.textContent=detail+' · 原模型继续识别'
              },job.abort.signal,decoderMode(next),streamOptions())
            }).then(prepared=>{
              if(job!==warm)return prepared?.close()
              job.prepared=prepared
              ready()
            }).catch(failed)
          }else{
            const url=new URL(wsUrl)
            if(next!=='auto')url.searchParams.set('model',next)
            const socket=job.socket=new WebSocket(url)
            socket.onerror=socket.onclose=failed
            socket.onmessage=event=>{
              if(job!==warm)return
              const msg=JSON.parse(event.data)
              if(msg.type==='ready' && !job.ready){
                job.ready=msg
                ready()
              }else if(msg.type==='error')failed()
            }
          }
        }
        function connect(preloaded) {
          s.waitingSince=null
          if(!s.gated && (!useBrowser || s.choice==='byok') && navigator.onLine===false)return reconnect('网络离线，正在寻找本机模型')
          const ws = s.ws = preloaded || (useBrowser ? s.engine.connect({speaker:s.worker,caption:(pcm,left,orphan)=>{
            // Unassigned notebook audio is eligible only while the consenting
            // mic page itself has remained foreground since capture.
            if(current===s && (!orphan || (!document.hidden && document.hasFocus() && left>=foregroundAt*16)))
              live?.feed(pcm,left)
          },relayEnabled:()=>current===s && !s.standalone && !s.catching}) : new WebSocket(endpoint))
          s.timeout = setTimeout(() => reconnect('连接超时，正在重试'), 6000)
          ws.onclose = ws.onerror = () => reconnect(useBrowser ? '浏览器识别已停止，请重新开启。' :
            buffered ? '网络中断，正在重连' : '听写连接已关闭，请重新开启麦克风。')
          ws.onmessage = e => {
            if (s !== current || s.ws!==ws || s.switching) return
            s.waitingSince=null
            let msg = JSON.parse(e.data)
            if(useBrowser && msg.type==='stream-metrics')return latency?.streaming?.(s.actual,msg)
            if(useBrowser && msg.type==='local-speed')return latency?.usage?.(s.actual,msg.audioMs,msg.elapsedMs)
            if (s.gated) {
              if (msg.type === 'speaker-error') return speakerFail()
              if (!useBrowser && msg.type === 'speaker-ready') return enrolled()
              if (msg.type === 'speaker') return speakerStatus(msg.ok === true ? '通过' : '已拦截')
              if (s.registering && ['log','status'].includes(msg.type)) return
            }
            if (msg.type === 'resources') {
              if(!useBrowser)serverPressure(msg)
              return showPressure(msg)
            }
            if (!useBrowser && msg.type === 'local-polish') return suggestions.get(msg.id)?.(msg)
            if (!useBrowser && msg.type === 'loading' && !s.key) {
              clearTimeout(s.timeout)
              s.timeout = setTimeout(() => reconnect('识别服务加载超时，正在重试'), 120000)
              setMode('starting', '正在加载本机识别模型', msg.model
                ? '正在检查并下载缺少的模型文件 · ' + (msg.model === 'lite' ? 'SenseVoice' : 'Qwen3-ASR + SenseVoice')
                : '首次启动可能需要一段时间。')
              if (buffered) notice($('detail').textContent)
              return
            }
            if (!useBrowser && msg.type === 'model-error') {
              const requested=s.choice==='qwen'?'Qwen3-ASR':s.choice==='lite'?'SenseVoice':'自动识别'
              if (msg.lowMemory && buffered) return reconnect('识别服务器（'+location.hostname+'）内存不足 · '+requested+'，10 秒后重试',10000)
              if (msg.lowMemory) return fail('识别服务器（'+location.hostname+'）可用内存不足，已暂停加载。请选自动或轻量模型，或释放服务器内存。')
              if (buffered) return reconnect('服务器模型准备失败，15 秒后重试',15000)
              return fail('识别模型准备失败。请检查服务端网络、存储空间和内存，或选择其他模型。')
            }
            if (msg.type === 'log') {
              if(voiceRouter?.paused())return
              s.idleWatch?.log(msg)
              // Audio recorded without an active route must never execute commands,
              // be auto-sent, or be reclaimed by a subsequently focused editor.
              s.lastLog=Date.now()
              s.partialNote=msg.finalized<msg.sentences?.length
              if(s.display){
                if(s.key && !s.gate?.match(msg))journal?.record({...msg,voiceFlags:[]})
                return
              }
              msg=guardReading(s,msg)
              if(!msg)return
              if (s.micOff || s.catching || (s.recordOnlyUntil && (msg.speechStart ?? msg.start) <= s.recordOnlyUntil)) {
                if(s.key){
                  const note=routing()?voiceRouter.route(msg):msg
                  if(note)journal?.record({...note,voiceFlags:note.voiceFlags||[]})
                }
                return
              }
              if (s.gate?.match(msg) || (s.ignoreThrough && (msg.speechStart??msg.start)<=s.ignoreThrough)) return
              if(routing()){
                msg=voiceRouter.route(msg)
                if(!msg)return
              }
              if(!s.gated && !msg.voiceFlags?.some(Boolean))second?.observe(msg)
              radioLog(s,msg)
              const draft=msg.sentences?.at(-1)
              if(!routing() && !msg.routeHint && s.key && !s.standalone && wake?.checked && typeof draft==='string' &&
                 !['sensitive','paused','edited','cancelled'].includes(msg.reason)){
                const pending=msg.sentences.length>msg.finalized
                if(pending){
                  const accept=e=>{if(typeof e.detail==='string')msg.routeHint=e.detail.slice(0,48)}
                  document.addEventListener('tab-dictation:prefix-result',accept)
                  try {
                    document.dispatchEvent(new CustomEvent('tab-dictation:prefix',{detail:JSON.stringify({
                      text:draft.slice(0,2048),start:msg.start,target:msg.target,index:msg.sentences.length-1
                    })}))
                  } finally {document.removeEventListener('tab-dictation:prefix-result',accept)}
                }
              }
              // Push interim captions without waiting for the editor delivery poll.
              if(!routing() && s.key && !s.standalone && (writing()||wake?.checked) && /^[a-f0-9]{32}$/.test(msg.target) &&
                 typeof draft==='string' && !['sensitive','paused','edited','cancelled'].includes(msg.reason)){
                const pending=msg.sentences.length>msg.finalized
                if(pending||wake?.checked)document.dispatchEvent(new CustomEvent('tab-dictation:floating',{
                  detail:JSON.stringify({target:msg.target,text:msg.routeHint||'',start:msg.start,
                    draft:pending?draft.slice(-240):'',version:msg.version})
                }))
              }
              if(!routing() && s.key && !s.standalone && (writing()||wake?.checked) && msg.reason==='no-target' &&
                 /^no-target-\d+$/.test(msg.target) && typeof msg.text==='string' && msg.text){
                const text=msg.sentences?.at(-1)||msg.text
                if(typeof text==='string')document.dispatchEvent(new CustomEvent('tab-dictation:floating',{
                  detail:JSON.stringify({text:(msg.routeHint?msg.routeHint+' › ':'')+text.slice(-184),...(msg.routeHint?{draft:text.slice(-184)}:{}),start:msg.speechStart??msg.start})
                }))
              }
              if (s.key) latency?.log(msg)
              if (!s.standalone && s.key && classifyVoice() && msg.finalized > 0) deliverWake(s,msg)
              if (msg.voiceFlags?.at(-1)!=='block' && writing() && s.key && msg.finalized > 0 && msg.finalized === msg.sentences?.length)
                document.dispatchEvent(new CustomEvent('tab-dictation:final', {
                  detail:JSON.stringify({target:msg.target, version:msg.version})
                }))
              if (s.key) journal?.record(msg)
              return
            }
            if (msg.type === 'status') {
              s.through=msg.through
              s.pendingDecode=msg.pending
              s.recognizing=!!msg.speech
              if (s.recognizing)s.idleWatch?.interrupt()
              if (s.catching || s.micOff) return
              if (s.standalone || (!writing() && !wake?.checked)) {
                s.target = undefined
                setMode('listening','仅记录',s.standalone ? journalTip() : '自动输入已关闭。')
                return
              }
              const route = msg.target ? msg.route || 'active' : ''
              if (route !== (s.route || '')) {
                s.route = route
                if (!wake?.checked) cue(route ? 'route' : 'leave')
              }
              if (s.target === msg.target && s.speech === msg.speech) return
              s.target = msg.target
              s.speech = msg.speech
              if (!msg.target) setMode('waiting', '正在等待输入框', '切换到其他网页并点入输入框，或在下方试写。')
              else if (msg.speech) setMode('speaking', '正在听写', history.focusTime ? '文字只写入说话时选中的输入框。' : '已关闭按说话时的焦点写回。')
              else setMode('listening', '输入框已连接', '开始说话，文字会在光标处出现。')
              return
            }
            if (msg.type !== 'ready' || s.key) return
            if (s.gated && msg.speaker !== true) return fail('当前识别服务不支持声纹筛选，已停止。')
            if (s.gated) {
              s.frames = 0
              s.quiet = 0
              s.noisy = 0
              s.registering = true
              if (useBrowser) s.sample = new Float32Array(96000)
              s.speakerTimer = setTimeout(speakerFail,125000)
            }
            clearTimeout(s.timeout)
            s.key = msg.key
            s.catching = count>0
            sendEndpoint()
            if (msg.resources) {
              if(!useBrowser)serverPressure(msg.resources)
              showPressure(msg.resources)
            }
            journal?.begin()
            polish?.ready?.()
            const heartbeat = () => {
              if (current !== s || s.micOff || s.catching || ws.readyState !== WebSocket.OPEN) return
              if (msg.timing) ws.send(JSON.stringify({ type:'clock', at:Date.now() }))
              if(s.standalone)attachScript(s)
              else announce(s.key)
            }
            try {
              if (!buffered && !s.node) capture()
              if (current!==s) return
              s.vocabulary = !!msg.vocabulary
              if (!useBrowser) s.actual=s.vocabulary?'qwen':'lite'
              latency?.refresh()
              if (!useBrowser) {
                $('vocabulary').hidden = !s.vocabulary
                $('model').textContent = s.vocabulary ? 'SenseVoice + Qwen3-ASR 0.6B' : 'SenseVoice Small'
              }
              if (s.vocabulary) {preferences();document.dispatchEvent(new Event('tab-dictation:request-binding-words'))}
              s.activate = () => {
                if(s.micOff)return
                clearInterval(s.keepAlive)
                const attached=!s.standalone
                heartbeat()
                if (!s.registering && attached) reading?.start()
                s.keepAlive = setInterval(heartbeat, 5000)
                if (!resume && !s.standalone) document.dispatchEvent(new Event('tab-dictation:started'))
                if (s.registering) {
                  speakerStatus('检测背景音')
                  setMode('starting','请安静 1 秒，正在检测背景音','看到提示后再开始说话。')
                } else if (s.standalone) setMode('listening','仅记录',journalTip())
                else setMode('waiting', '正在等待输入框', '保持此页打开，然后切到需要听写的网页。')
              }
              s.ready = true
              configureGate()
              if (s.catching) {
                setMode('starting','正在补识别','')
                notice('正在补识别')
                drain()
              } else s.activate()
            } catch { fail('无法启动音频处理，请检查浏览器权限。') }
          }
        }
        if(!s.gated && (!useBrowser || s.choice==='byok')){
          // Resolve the module while the network is still up. No model download.
          if(!engine)void browserRuntime().catch(()=>{})
          window.addEventListener('offline',()=>{
            if(s!==current || useBrowser && s.choice!=='byok')return
            clearTimeout(s.retry)
            s.retry=null
            reconnect('网络离线，正在寻找本机模型')
          },{signal:s.abort.signal})
        }
        connect()
        if(s.requested)s.replaceModel(s.requested)
      } catch (e) {
        if(e.message==='no-display-audio')return fail('没有共享音轨。请选择支持音频的标签页并勾选「共享音频」。')
        if(display)return fail(e.name==='NotAllowedError'?'共享已取消或未获授权。':'无法采集音频。请检查共享来源和所选麦克风。')
        if(e.name==='OverconstrainedError'||e.name==='NotFoundError')return fail('所选麦克风不可用，请重新选择设备。')
        fail(e.name === 'NotAllowedError' ? '请允许本机页面使用麦克风，然后重试。'
          : '无法开启麦克风，请检查设备或浏览器的录音权限。')
      }
    }

    if ($('resume-audio')) listen($('resume-audio'),'click',event=>{
      if (event.isTrusted && current?.ctx?.state==='suspended') void current.ctx.resume().catch(()=>{})
    })
    function beginMic(fromScript=false) {
      if (recognize?.checked!==false && speaker?.checked) openEnrollment()
      else void start(undefined,fromScript)
    }
    listen(toggle, 'click', event => {
      if (!event.isTrusted) return
      micRequest=null
      clearMicHint()
      if(current?.micOff && current.display)return
      if(current?.micOff)void current.reopen()
      else if(current)current.pauseCapture?.() || stop()
      else if(inputsUI?.read().display)void start(undefined,false,undefined,true)
      else beginMic()
    })
    listen(document,'tab-dictation:hint-mic',()=>hintMic())
    // A userscript request is start-only. Never toggle a running capture,
    // displace a live peer, or bypass a browser or provider consent prompt.
    function requestBlocked() {
      return current || ui.signal.aborted || toggle.disabled || dialog?.open ||
        latency?.busy?.() || !scriptReady() || !useScript()
    }
    listen(document,'tab-dictation:request-mic',async()=>{
      if(inputsUI?.read().display)return
      if(current?.micOff && scriptReady() && useScript() && current.permission?.state==='granted')return current.reopen()
      if(micRequest || requestBlocked())return
      const ticket=micRequest={}
      let permission
      try { permission=await navigator.permissions?.query?.({name:'microphone'}) } catch {}
      if(micRequest!==ticket)return
      micRequest=null
      if(requestBlocked())return
      // With unknown/prompt permissions, getUserMedia owns the normal prompt.
      if(permission?.state==='denied')return hintMic('请在浏览器中允许麦克风权限，再点击开启。')
      if(resolveChoice()==='byok' || (speaker?.checked && locations?.apiOnly('speaker')))
        return hintMic('使用外部语音 API 前，请在本页手动开启麦克风。')
      if(!document.dispatchEvent(new Event('tab-dictation:check-owner',{cancelable:true})))
        return hintMic('另一标签页正在听写，点击可手动接管。')
      beginMic(true)
    })
    listen(window, 'pagehide', event => {
      const s=current
      const track=s?.stream?.getAudioTracks()[0]
      try {
        if (!s?.display && !event.persisted && track?.readyState==='live' && track.enabled!==false && s.permission?.state!=='denied')
          sessionStorage.setItem(micKey,s.gated?'speaker':s.externalAudio?'api':s.standalone?'journal':'live')
        else sessionStorage.removeItem(micKey)
      } catch {}
      cancelRestore()
      stop()
      if (!event.persisted) ui.abort()
    })
    ui.signal.addEventListener('abort', () => polish?.dispose?.(), {once:true})
    listen(document, 'tab-dictation:installed', ()=>{
      reflectInstallation()
      publishIdleNames()
      if (restoreTimer && scriptReady()) restoreMic()
      const s=current
      // Finish userscript initialization before dispatching session events.
      if(s?.standalone)Promise.resolve().then(()=>{
        if(!ui.signal.aborted && current===s && !attachScript(s))reflectInstallation()
      })
    })
    listen(document, 'tab-dictation:stop', () => { cancelRestore(); stop() })
    reflectInstallation()
    if (inBrowser) {
      if (picker) $('asr-picker').hidden = false
      updatePicker()
      $('intro').textContent = offlineJR ? '离线 · 浏览器识别，仅在本页记录。' : '保持此页打开。录音留在浏览器。'
      $('vocabulary').hidden = false
      $('budget').textContent = '输入框名优先，其次自定义词，最多 128 词、1024 字符。点听写标记查看候选词。'
      $('dev').hidden = $('edition').hidden = document.documentElement.dataset.dev !== 'true'
    } else {
      const options = {cache:'no-store', signal:ui.signal}
      const initialPressure=pressureRevision
      fetch(asset('health'), options).then(r => r.json()).then(async health => {
        const devReady = health.loader ?? await fetch(asset('tab-dictation.dev.user.js'), options)
          .then(r => r.ok).catch(() => false)
        if (ui.signal.aborted) return
        if (initialPressure===pressureRevision) {
          serverPressure(health.resources)
          if(!current)showPressure(health.resources)
        }
        if (!current) {
          $('model').textContent = health.model
          $('vocabulary').hidden = !(health.vocabulary ?? (devReady && health.model.includes('Qwen3')))
        }
        if (health.modelSelection && picker) {
          $('asr-picker').hidden = false
          updatePicker()
        }
        $('dev').hidden = $('edition').hidden = !devReady
        if (devReady && $('loader-version')) $('loader-version').hidden = false
        if (!health.multiSession && health.active && !current) setMode('off', '另一页面已开启麦克风', '点击开启即可接管同一浏览器配置中的麦克风。')
      }).catch(() => { if (!ui.signal.aborted) $('model').textContent = '本机服务未连接' })
    }

    listen(document, 'tab-dictation:update', updates(revision, ui.signal, history, () => !!current, () => {
      const next = stop('', true)
      ui.abort()
      bars.forEach(el => el.remove())
      return next
    },()=>current?.isQuiet?.() ?? true))
    window.TabDictationScreen?.mount({signal:ui.signal})
    const importing=window.OtojiChain?.mount(ui.signal,()=>!!current,locations)
    popupLinks(ui.signal,locations)
    document.documentElement.dataset.tabDictationHandoff = '1'
    document.dispatchEvent(new Event('tab-dictation:ready'))
    publishIdleNames()
    if (carry) void start(carry)
    else if (hintOnLoad) hintMic()
    else if (!offlineJR && !importing) restoreMic()
  }

  // Only fixed, same-origin assets can be loaded. A revision is an opaque
  // cache key, never a path or code supplied through the event.
  function stage(name, revision, signal) {
    return new Promise((resolve, reject) => {
      const css = name.endsWith('.css')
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

  function updates(revision, signal, history, recording, dispose, quiet) {
    // Never remount the owner of a live audio graph. Keep the newest
    // revisions until normal microphone shutdown, even after a long silence.
    const deferred=new Set()
    function resume(){
      if(signal.aborted || !dev())return
      if(!recording()){
        for(const file of deferred)pending.add(file)
        deferred.clear()
      }
      if(!busy && pending.size && quiet())void flush()
    }
    document.addEventListener('tab-dictation:quiet',resume,{signal})
    document.addEventListener('tab-dictation:mic-stopped',resume,{signal})
    function afterStop(files){
      history.hotWaiting=true
      for(const file of files)deferred.add(file)
      document.dispatchEvent(new Event('tab-dictation:refresh-required'))
    }
    function deferUpdate() {
      history.refreshRequired = true
      document.dispatchEvent(new Event('tab-dictation:refresh-required'))
    }
    const known = new Set(['public/reading.css','public/reading.js','public/screen.css','public/screen.js','public/style.css','public/index.html','public/app.js','public/meter.js','public/polish.js'])
    if (inBrowser) { known.add('browser/engine.js'); known.add('browser/worker.js') }
    const pending = new Set()
    let latest = revision, busy = false
    async function flush() {
      busy = true
      while (pending.size && dev() && !signal.aborted) {
        if(recording()){
          const code=[...pending].filter(file=>!file.endsWith('.css'))
          if(code.length){
            afterStop(code)
            for(const file of code)pending.delete(file)
          }
          if(!pending.size || !quiet())break
        }
        const files = new Set(pending)
        const next = latest
        pending.clear()
        // A remount would close the live WebSocket or dispose a running worker.
        // Recheck after asynchronous staging in case capture started meanwhile.
        const remount = [...files].some(file => !file.endsWith('.css'))
        if (remount && (recording() || history.refreshRequired)) {
          deferUpdate()
          continue
        }
        const previousEngine = globalThis.TabDictationBrowser
        const previousPolish = window.TabDictationPolish
        try {
          for (const ext of ['css','js']) if (files.has('public/reading.'+ext)) await stage('reading.'+ext,next,signal)
          for (const ext of ['css','js']) if (files.has('public/screen.'+ext)) await stage('screen.'+ext,next,signal)
          if (files.has('public/style.css')) await stage('style.css', next, signal)
          if (remount) {
            const body = files.has('public/index.html') ? await markup(next, signal) : null
            const factory = files.has('public/app.js') ? await stage('app.js', next, signal) : mount
            if (files.has('public/meter.js')) await fetchSource('meter.js', next, signal)
            if (files.has('browser/worker.js')) await fetchSource('worker.js', next, signal)
            if (files.has('public/polish.js')) {
              await stage('polish.js', next, signal)
              if (window.TabDictationPolish === previousPolish ||
                  typeof window.TabDictationPolish?.mount !== 'function') throw new Error('Invalid polish module')
            }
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
            if (recording() || history.refreshRequired) {
              if (inBrowser) globalThis.TabDictationBrowser = previousEngine
              window.TabDictationPolish = previousPolish
              if(recording())afterStop(files)
              else deferUpdate()
              continue
            }
            history.hotWaiting=false
            if($('refresh-app') && !document.documentElement.dataset.updateAvailable)$('refresh-app').hidden=true
            const carry = dispose()
            const old = body && Array.from(document.body.childNodes)
            let restore
            try {
              restore = body && replaceMarkup(body)
              factory(carry, next, history)
            } catch (error) {
              releaseStream(carry)
              if (old) document.body.replaceChildren(...old)
              if (inBrowser) globalThis.TabDictationBrowser = previousEngine
              window.TabDictationPolish = previousPolish
              mount(undefined, '', history)
              throw error
            }
            restore?.()
          }
          document.dispatchEvent(new CustomEvent('tab-dictation:updated', {
            detail:JSON.stringify({revision:next, files:[...files]})
          }))
        } catch {
          if (inBrowser) globalThis.TabDictationBrowser = previousEngine
          window.TabDictationPolish = previousPolish
          if (!signal.aborted) document.dispatchEvent(new Event('tab-dictation:refresh-required'))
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
      if (update.files.some(name=>['public/identity.js','public/install.js','public/locations.js','public/latency.js','public/speaker-api.js'].includes(name))) return deferUpdate()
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
