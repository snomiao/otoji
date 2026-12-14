function showPagePanel({load,save,close,canBind}) {
  const host = document.createElement('div')
  for (const name of ['data-private','data-no-dictation','data-no-reading']) host.setAttribute(name,'')
  host.setAttribute('data-otoji-panel','')
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0 auto auto 0!important;z-index:2147483647!important'
  const root = host.attachShadow({mode:'closed'})
  function el(parent,tag,text,css) {
    const item = document.createElement(tag)
    if (css) item.className = css
    if (text != null) item.textContent = text
    parent.appendChild(item)
    return item
  }
  const css = `
    * { box-sizing:border-box }
    dialog { color-scheme:light; border:1px solid #d1e2dc; border-radius:20px; margin:auto; padding:0;
      width:min(480px,94vw); max-width:none; max-height:min(660px,90dvh); background:#fff; color:#15392f;
      font:14px/1.5 system-ui,sans-serif; box-shadow:0 24px 100px #03271c40; overflow:hidden }
    dialog[open] { display:flex; flex-direction:column }
    dialog::backdrop { background:#06211e66; backdrop-filter:blur(4px) }
    header,footer { background:#f3f8f6; padding:14px 18px; flex:none }
    header { padding-bottom:10px }
    h2,p { margin:0 }
    h2 { font-size:17px; letter-spacing:.03em }
    .row,nav { display:flex; gap:8px; align-items:center }
    .row>:first-child { flex:1; min-width:0 }
    nav { gap:2px; background:#e3ede9; border-radius:11px; padding:3px }
    nav button { flex:1; padding:6px 2px; background:none; color:#4c665e; white-space:nowrap }
    nav button[aria-pressed=true] { background:white; color:#00634c; box-shadow:0 1px 4px #254d4224 }
    nav+nav { margin-top:8px; background:none; padding:0 }
    nav+nav button[aria-pressed=true],button.primary { background:#086854; color:white }
    button,input,textarea { font:inherit; color:inherit; border-radius:8px; padding:7px 11px }
    button { font-weight:600; border:none; cursor:pointer; background:#e8f3ef }
    button:disabled { opacity:.5; cursor:default }
    button:not(:disabled):hover { filter:brightness(.94) }
    :focus-visible { outline:3px solid #27957f; outline-offset:1px }
    .close { font:22px/1 system-ui; padding:5px 8px; background:none }
    .warn { color:#923d26; background:#fff1e9 }
    input:not([type=checkbox]),textarea { background:white; border:1px solid #b9cec6; width:100%; display:block }
    input[type=checkbox] { accent-color:#086854; width:16px; height:16px; vertical-align:middle }
    textarea { resize:vertical; min-height:86px }
    textarea.code { font:13px/1.5 ui-monospace,monospace; tab-size:2 }
    main { overflow:auto; overscroll-behavior:contain; padding:16px 18px; min-height:110px; overflow-wrap:anywhere }
    main>*+* { margin-top:12px }
    article { border-top:1px solid #e4eee9; padding-top:10px }
    article p { white-space:pre-wrap; user-select:text }
    .editor>*+*,.editor label>textarea,.editor label>input:not([type=checkbox]),.row+button { margin-top:9px }
    small,footer { display:block; font-size:12px; color:#526f66 }
    .origin { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; margin:1px 0 12px }
    footer { padding-block:9px; overflow:auto; max-height:72px }
    label { display:block }
    @media(max-height:430px) { header { padding-block:4px } .origin { display:none } main { min-height:0 } }
  `
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    root.adoptedStyleSheets = [sheet]
  } catch { el(root,'style',css) }
  const dialog = el(root,'dialog')
  dialog.lang = 'zh-CN'
  dialog.dir = 'ltr'
  dialog.setAttribute('aria-labelledby','otoji-heading')
  const header = el(dialog,'header')
  const row = el(header,'div',null,'row')
  el(row,'h2','Otoji · 听写设置').id = 'otoji-heading'
  const exit = button(row,'×',dismiss,'close')
  exit.setAttribute('aria-label','关闭面板')
  el(header,'small',location.origin,'origin')
  const scopes = el(header,'nav')
  scopes.setAttribute('aria-label','应用范围')
  const sections = el(header,'nav')
  sections.setAttribute('aria-label','设置项目')
  const main = el(dialog,'main')
  const status = el(dialog,'footer')
  status.setAttribute('role','status')
  let dead = false, busy = false, scope = 'page', section = '历史', data
  function cleanup() {
    if (dead) return
    dead = true
    if (dialog.open) dialog.close()
    host.remove()
  }
  function dismiss() {
    if (dead) return
    cleanup()
    close()
  }
  dialog.addEventListener('cancel',event => { event.preventDefault(); dismiss() })
  dialog.addEventListener('close',dismiss)
  dialog.addEventListener('click',event => {
    if (!event.isTrusted || event.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dismiss()
  })
  for (const type of ['keydown','keyup','keypress','input','change','click','pointerdown','pointerup','paste','copy'])
    dialog.addEventListener(type,event => event.stopPropagation())

  function button(parent,label,fn,css) {
    const b = el(parent,'button',label,css)
    b.type = 'button'
    b.addEventListener('click',event => { if (event.isTrusted && !dead && (!busy || fn === dismiss)) fn() })
    return b
  }
  function choose(parent,label,fn) {
    const b = button(parent,label,fn)
    return selected => b.setAttribute('aria-pressed',String(selected))
  }
  const page = choose(scopes,'当前页',() => switchScope('page'))
  const origin = choose(scopes,'同源网站',() => switchScope('origin'))
  const tabs = ['历史','唤醒词','脚本','朗读','热词'].map(name =>
    [name,choose(sections,name,() => { if (section !== name) { section = name; render() } })])
  function switchScope(next) {
    if (scope === next) return
    scope = next
    data = null
    render()
    void refresh()
  }
  async function refresh(action,value) {
    if (dead || busy) return
    busy = true
    main.inert = true
    main.setAttribute('aria-busy','true')
    status.textContent = action ? '正在处理…' : '正在加载…'
    try {
      let message
      if (action) {
        message = await save(scope,action,value)
        if (dead) return
        if (action === 'pick') return dismiss()
      }
      data = await load(scope)
      if (!dead) render(message)
    } catch (error) {
      status.textContent = error?.message || '操作未完成，请检查麦克风页连接后重试。'
      if (!data) {
        main.replaceChildren()
        button(main,'重新加载',() => refresh())
      }
    } finally {
      main.inert = busy = false
      main.removeAttribute('aria-busy')
    }
  }
  function confirmDelete(parent,label,action,value) {
    const b = button(parent,label,() => {
      if (b.textContent !== label) return refresh(action,value)
      b.textContent = '确认' + label
      b.className = 'warn'
    })
    b.addEventListener('blur',() => { b.textContent = label; b.className = '' })
  }
  function render(message) {
    main.replaceChildren()
    main.scrollTop = 0
    const here = scope === 'page'
    page(here)
    origin(!here)
    for (const [name,select] of tabs) select(section === name)
    status.textContent = message || (here ? '仅当前页' : '同源指协议、域名和端口均相同的网站。')
    if (!data) {
      if (!busy && dialog.open) button(main,'重新加载',() => refresh())
      return
    }
    if (section === '历史') {
      el(main,'small','本次听写 · 最近写入')
      const bar = el(main,'div',null,'row')
      el(bar,'strong',data.history.length ? data.history.length + ' 条听写记录' : '暂无听写记录')
      if (data.history.length) confirmDelete(bar,'清空','clear',null)
      for (const item of data.history) {
        const article = el(main,'article')
        const time = new Date(item.time).toLocaleTimeString('zh-CN',{hour12:false})
        el(article,'small',[time,item.title].filter(Boolean).join(' · '))
        el(article,'p',item.text).dir = 'auto'
      }
    } else if (section === '热词') {
      el(main,'small','仅本次听写，需开启页面热词')
      const label = el(main,'label','每行一个热词，例如人名、项目名。')
      const words = el(label,'textarea')
      words.rows = 7
      words.value = data.words.join('\n')
      button(main,'保存热词',() => refresh('words',[...new Set(words.value.split(/\r?\n/).map(w=>w.trim()).filter(Boolean))]),'primary')
    } else if (section === '脚本') {
      if (!here) return scripts()
      el(main,'p','脚本按同源网站共享，修改将影响此网站的其他页面。')
      button(main,'管理同源脚本',() => switchScope('origin'))
    } else if (!here) {
      el(main,'p',section + '仅适用于当前页。')
      button(main,'切换到当前页',() => switchScope('page'))
    } else if (section === '朗读') {
      el(main,'p',data.reading ? '当前页正在监听区域文字变化。' : '当前页未监听区域文字变化。')
      button(main,'选择朗读区域',() => refresh('pick',null),'primary')
      button(main,data.reading ? '暂停监听' : '恢复监听',() => refresh('reading',!data.reading))
    } else {
      if (data.canBind ?? canBind) {
        el(main,'p','给打开面板前的输入框起名，再说出名字和听写内容。')
        const bar = el(main,'div',null,'row')
        const name = el(bar,'input')
        name.placeholder = '例如 小林'
        name.setAttribute('aria-label','唤醒词')
        name.maxLength = 32
        button(bar,'绑定',() => {
          if (name.value.trim()) return refresh('bind',name.value.trim())
          status.textContent = '请先填写唤醒词。'
        },'primary')
      } else el(main,'p','先聚焦可听写的输入框，再打开面板绑定唤醒词。')
      for (const name of data.bindings) {
        const bar = el(main,'article',null,'row')
        el(bar,'strong',name)
        button(bar,'解绑',() => refresh('unbind',name))
      }
    }
  }
  function scripts() {
    el(main,'p','说出唤醒命令和别名时执行。脚本可读写同源页面，仅启用已审查的可信代码。网页可捕获按键，请勿输入密钥等敏感信息。')
    const list = el(main,'div')
    const editor = el(main,'div',null,'editor')
    function edit(script) {
      editor.replaceChildren()
      const alias = el(el(editor,'label','命令别名'),'input')
      alias.maxLength = 32
      alias.value = script?.alias || ''
      alias.readOnly = !!script
      alias.autocomplete = 'off'
      const code = el(el(editor,'label','JavaScript 函数体'),'textarea',null,'code')
      code.rows = 5
      code.spellcheck = false
      code.maxLength = 4096
      code.placeholder = 'document.title = args'
      code.value = script?.code || ''
      el(editor,'small','args 为命令后的话，input 为当前输入框或 null。支持 await，最多 4096 个字符。')
      const review = el(editor,'label')
      const enabled = el(review,'input')
      enabled.type = 'checkbox'
      review.append(' 已审查并信任此脚本，保存后启用')
      for (const field of [alias,code]) field.addEventListener('input',() => { enabled.checked = false })
      const bar = el(editor,'div',null,'row')
      const submit = button(bar,'保存为停用',() => {
        const name = alias.value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ')
        if (!/^[\p{L}\p{N}][\p{L}\p{N} ]{0,31}$/u.test(name) || !code.value.trim() || code.value.length > 4096) {
          status.textContent = '别名限 1–32 个文字、数字或空格，代码不能为空。'
          return
        }
        if (!script && data.scripts.some(item => item.alias === name)) {
          status.textContent = '别名已存在，请从列表选择编辑。'
          return
        }
        return refresh('script',{alias:name,code:code.value,enabled:enabled.checked})
      },'primary')
      const updateLabel = () => {
        submit.textContent = enabled.checked ? '保存并启用' : '保存为停用'
      }
      for (const field of [alias,code,enabled]) field.addEventListener('input',updateLabel)
      button(bar,'取消',() => { editor.replaceChildren(); list.hidden = false; add.hidden = false })
      list.hidden = add.hidden = true
      const first = script ? code : alias
      first.focus()
    }
    const add = button(main,'新建脚本',() => edit(),'primary')
    for (const item of data.scripts) {
      const bar = el(list,'article',null,'row')
      el(bar,'strong',item.alias + (item.enabled ? ' · 已启用' : ' · 已停用'))
      button(bar,'编辑',() => edit(item))
      confirmDelete(bar,'删除','deleteScript',item.alias)
    }
  }
  document.documentElement.appendChild(host)
  try {
    render()
    dialog.showModal()
    void refresh()
  } catch (error) {
    cleanup()
    throw error
  }
  return cleanup
}
