// Real writes only. Keep bounded numeric samples for this page. A transient
// target ID joins the capture, write and optional polish signals in any order.
(() => {
  'use strict'
  const TTL = 120000
  const median = values => {
    const sorted = values.slice().sort((a,b)=>a-b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid])/2
  }
  const ms = n => Math.round(n) + ' ms'

  function mount({root,signal,current,paths,choose}) {
    const samples = new Map(), pending = new Map()
    let armed, message = '', closed = false
    function add(parent,tag,text='') {
      const node = document.createElement(tag)
      node.textContent = text
      parent.appendChild(node)
      return node
    }
    root.replaceChildren()
    root.setAttribute('data-no-reading','')
    root.setAttribute('data-no-dictation','')
    const toggle = add(root,'button','测试延迟')
    toggle.type = 'button'
    const panel = add(root,'div')
    panel.hidden = true
    panel.style.overflowX = 'auto'
    const note = add(panel,'p')
    note.setAttribute('role','status')
    add(panel,'p','用同一句话逐条实测。只统计成功写入，润稿路径等待润稿完成。各条路径都有样本后，按最近 31 次说完到输出的中位数比较。')
    const table = add(panel,'table')
    const header = add(add(table,'thead'),'tr')
    for (const label of ['路径','次数','说完→输出','开口→输出','操作']) add(header,'th',label)
    const body = add(table,'tbody')
    add(panel,'small','连续多句从本段首次开口计时。缺少写入事件时使用回执时间。数据只保留在当前页。')

    function best(ids) {
      if (closed) return
      let winner, lowest = Infinity
      for (const id of ids) {
        const values = samples.get(id)
        if (!values?.length) return
        const delay = median(values.map(v=>v.delay))
        if (delay < lowest) { winner = id; lowest = delay }
      }
      return winner
    }
    function arm(path) {
      if (closed) return
      const active = current()
      if (active && active.id !== path.id) {
        message = '请先停止当前听写，再选择其他路径。'
      } else if (!active && !choose(path.id)) {
        message = '当前无法选择此路径，请检查配置。'
      } else {
        armed = {id:path.id,at:Date.now()}
        message = path.label + (active ? '：请说一句话并等待写入。' : '：请手动开启麦克风，再说一句话。')
      }
      refresh()
    }
    function refresh() {
      if (closed) return
      const active = current()
      note.textContent = message || '测试不会自动开启麦克风或切换正在使用的路径。'
      body.replaceChildren()
      for (const path of paths()) {
        const tr = add(body,'tr')
        add(tr,'td',path.label)
        const values = samples.get(path.id) || []
        add(tr,'td',String(values.length))
        for (const k of ['delay','total'])
          add(tr,'td',values.length ? ms(median(values.map(v=>v[k]))) : '—')
        const selected = active?.id === path.id
        const button = add(add(tr,'td'),'button',armed?.id === path.id ? '等待写入' :
          selected ? '测试下一句' : '选择测试')
        button.type = 'button'
        button.disabled = !!active && !selected
        button.onclick = () => arm(path)
      }
    }
    toggle.onclick = () => {
      if (closed) return
      panel.hidden = !panel.hidden
      toggle.setAttribute('aria-expanded',String(!panel.hidden))
      if (!panel.hidden) refresh()
    }
    toggle.setAttribute('aria-expanded','false')

    function slot(target,now) {
      if (closed || typeof target !== 'string' || !target || target.length > 128) return
      const active = current()
      if (!active) return
      for (const [id,row] of pending) if (now-row.at > TTL) pending.delete(id)
      let row = pending.get(target)
      if (row && row.id !== active.id) return
      if (!row) {
        if (pending.size >= 128) pending.delete(pending.keys().next().value)
        row = {id:active.id,polish:!!active.polish}
        pending.set(target,row)
      }
      row.at = now
      return row
    }
    function complete(row) {
      if (!row.end || !row.write || (row.polish && !row.finish)) return
      const output = Math.max(row.write,row.finish || 0)
      const delay = output - row.end, total = output - row.start
      if (delay < 0 || delay > TTL) return
      const values = samples.get(row.id) || []
      values.push({delay,total})
      if (values.length > 31) values.shift()
      samples.set(row.id,values)
      if (armed?.id === row.id && row.end >= armed.at) {
        message = '本次说完到输出 ' + ms(delay) + '，开口到输出 ' + ms(total) + '。'
        armed = undefined
      }
      row.end = row.start = row.write = row.finish = undefined
      refresh()
    }
    function record(target,kind) {
      const now = Date.now(), row = slot(target,now)
      if (!row || (kind === 'finish' && !row.polish)) return
      row[kind] ??= now
      complete(row)
    }
    function delivered(event) {
      let data
      try { data = JSON.parse(event.detail) } catch { return }
      if (!data?.clear) record(data?.target,'write')
    }
    function log(msg) {
      if (!msg || ['edited','cancelled','no-target','paused','sensitive'].includes(msg.reason)) return
      const now = Date.now()
      const {speechStart:start,speechEnd:end,recognizedAt:recognized,finalized} = msg
      if (![start,end,recognized].every(Number.isFinite) || start <= 0 || start >= end ||
          recognized < end || recognized > now || now-end > TTL ||
          (finalized !== undefined && (!Number.isSafeInteger(finalized) || finalized < 1 ||
            finalized < msg.sentences?.length))) return
      const row = slot(msg.target,now)
      if (!row) return
      // Each finalized prefix contributes at most one observation. A newer
      // prefix supersedes a missed one; never reuse an earlier write.
      const count = finalized ?? recognized
      if (row.count > count) return
      if (row.count !== count) {
        row.count = count
        row.start = start
        row.end = end
        if (row.write < recognized) row.write = undefined
        if (row.finish < recognized) row.finish = undefined
      }
      if (!row.end) return
      if (msg.reason === 'written' && msg.delivered &&
          (!msg.text || msg.text === msg.delivered)) row.write ??= now
      complete(row)
    }
    function stop() {
      pending.clear()
      armed = undefined
      message = ''
      refresh()
    }
    function dispose() {
      closed = true
      pending.clear()
      samples.clear()
      document.removeEventListener('tab-dictation:delivered',delivered)
      toggle.onclick = null
    }
    document.addEventListener('tab-dictation:delivered',delivered)
    if (signal?.aborted) dispose()
    else signal?.addEventListener('abort',dispose,{once:true})
    refresh()
    return {log,polished:target=>record(target,'finish'),best,refresh,stop}
  }
  window.TabDictationLatency = {mount}
})()
