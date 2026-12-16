// Return readable, self-contained classic scripts even in the bundled editor.
// All markup is static. Transcripts enter the DOM only as text or field values.
const start = `;(() => {
  const app = document.getElementById('app')
  const find = selector => app.querySelector(selector)
`
const incremental = `
  // 每个目标收到的是累计全文。只消费上次定稿之后的新增部分。
  const committed = new Map()
  function onLine(render) {
    otoji.onText((text, { final, target }) => {
      const previous = committed.get(target) || ''
      if (final) committed.set(target, text)
      // 已处理过的句子被修订时，清空预览，不重复执行。
      const line = text.startsWith(previous) ? text.slice(previous.length).trim() : ''
      render(line, final)
    })
  }
`
function script(html, body, incrementalText = false) {
  return start + '  app.innerHTML = \x60' + html + '\x60\n' +
    (incrementalText ? incremental : '') + body + '\n})()'
}

export const examples = [
  {
    id:'dictation', title:'基础听写', part:'dictation',
    code:script(`
    <h2>随口记</h2>
    <p>试说「明天十点，记得给花浇水」。文字会随识别结果更新。</p>
    <textarea rows="5" readonly aria-label="听写内容" placeholder="等待第一句话…"></textarea>
    <p><output>准备就绪</output></p>
    <button type="button">打开听写面板</button>`, `
  const notes = new Map()
  const box = find('textarea')
  const pause = otoji.config.settings['endpoint-ms']
  if (pause) find('output').textContent = '断句停顿 · ' + pause + ' 毫秒'
  find('button').onclick = () => otoji.open()
  otoji.onText((text, { final, target }) => {
    notes.set(target, text)
    box.value = [...notes.values()].join('\\n')
    const count = Array.from(box.value.trim()).length
    find('output').textContent = (final ? '已定稿' : '正在听写') + ' · ' + count + ' 字'
  })`)
  },
  {
    id:'chat', title:'流式聊天框', part:'ext',
    code:script(`
    <h2>给自己发消息</h2>
    <p>说一句话，等定稿后编辑或发送。消息只显示在本页。</p>
    <ol aria-label="本页消息" aria-live="polite"></ol>
    <textarea rows="3" aria-label="消息草稿" placeholder="也可以直接打字"></textarea>
    <p><output>等待听写</output></p>
    <button type="button" disabled>发送到本页</button>`, `
  const draft = find('textarea')
  const send = find('button')
  let saved = ''
  function update(preview = '') {
    draft.value = [saved, preview].filter(Boolean).join(' ')
    draft.readOnly = Boolean(preview)
    send.disabled = draft.readOnly || !draft.value.trim()
  }
  draft.oninput = () => {
    saved = draft.value
    send.disabled = !saved.trim()
  }
  onLine((line, final) => {
    find('output').textContent = final ? '已定稿，可编辑' : '正在听写'
    if (final) saved = [saved, line].filter(Boolean).join(' ')
    update(final ? '' : line)
  })
  send.onclick = () => {
    if (!draft.value.trim()) return
    const item = document.createElement('li')
    item.textContent = draft.value.trim()
    find('ol').append(item)
    saved = ''
    find('output').textContent = '已添加到本页'
    update()
  }`, true)
  },
  {
    id:'commands', title:'固定语音指令', part:'ext',
    code:script(`
    <h2>语音清单</h2>
    <p>试说「小音小音，完成第一项，立即执行」。也可以说「完成第二项」或「重置清单」，保留首尾口令。</p>
    <p><label><input type="checkbox" id="one"> 整理会议记录</label></p>
    <p><label><input type="checkbox" id="two"> 核对行动项</label></p>
    <output>仅执行这三条完整指令</output>`, String.raw`
  const actions = {
    完成第一项() { find('#one').checked = true },
    完成第二项() { find('#two').checked = true },
    重置清单() { find('#one').checked = find('#two').checked = false }
  }
  onLine((line, final) => {
    const status = find('output')
    if (!line) return
    if (!final) {
      status.textContent = '等待定稿 · ' + line
      return
    }
    const words = line.replace(/[\s，。！？,.!?]/g, '')
    const command = /^小音小音(.+)立即执行$/.exec(words)?.[1]
    if (!Object.hasOwn(actions, command)) {
      status.textContent = '未匹配完整指令，清单保持原样'
      return
    }
    actions[command]()
    status.textContent = '已执行 · ' + command
  })`, true)
  },
  {
    id:'reading', title:'只朗读新句', part:'ext',
    code:script(`
    <h2>消息朗读</h2>
    <p>勾选后再追加示例或输入模拟听写。只念新增的定稿，建议戴耳机。</p>
    <label><input type="checkbox"> 朗读之后的新句</label>
    <ol aria-label="消息"><li>这条历史消息不会被朗读。</li></ol>
    <button type="button">追加一条示例</button>`, String.raw`
  function append(text) {
    const item = document.createElement('li')
    item.textContent = text
    find('ol').append(item)
    if (find('input').checked) otoji.speak(text)
  }
  let index = 0
  const replies = ['收到，我们九点见。', '地点改到一楼咖啡厅。', '我会带上资料。']
  find('button').onclick = () => append(replies[index++ % replies.length])
  onLine((line, final) => {
    if (final && line) append(line)
  })`, true)
  },
  {
    id:'meeting', title:'多语会议笔记', part:'dictation',
    code:script(`
    <h2>会议速记</h2>
    <p>试说「设计稿 ready 了，明日レビューします」。保留原文，点星号标出重点。</p>
    <button type="button" aria-pressed="false">只看重点</button>
    <ol aria-label="会议笔记"></ol>`, String.raw`
  const filter = find('button')
  const rows = new Map()
  let highlights = false
  function refresh() {
    filter.setAttribute('aria-pressed', String(highlights))
    for (const row of rows.values()) row.item.hidden = highlights && !row.starred
  }
  filter.onclick = () => { highlights = !highlights; refresh() }
  otoji.onText((text, { final, target }) => {
    let row = rows.get(target)
    if (!row) {
      const item = document.createElement('li')
      const star = document.createElement('button')
      const note = document.createElement('span')
      row = { item, note, starred: false }
      rows.set(target, row)
      star.type = 'button'
      star.textContent = '☆'
      star.setAttribute('aria-label', '标记重点')
      star.setAttribute('aria-pressed', 'false')
      star.onclick = () => {
        row.starred = !row.starred
        star.textContent = row.starred ? '★' : '☆'
        star.setAttribute('aria-pressed', String(row.starred))
        refresh()
      }
      item.append(star, note)
      find('ol').append(item)
    }
    const time = new Date().toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit' })
    row.note.textContent = ' ' + time + (final ? ' · ' : ' · 听写中 · ') + text
    refresh()
  })`)
  }
]
