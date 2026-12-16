(() => {
  const lines = [
    "听写 · 翻译 · 投送 · 朗读",
    "叫出名字，把话送到另一页",
    "你说，它写。回信，念给你听。",
    "录下声音，记下灵感",
    "音を字に、字を声に。",
    "麦克风 → 文字 → 另一种语言",
    "一个麦克风，多少个对话框？",
    "叫出名字，话就送到那个输入框",
    "说出去，译过去，读回来",
    "眼睛看着文档，嘴上回着消息",
    "录音 · 听写 · 笔记 · 回放",
    "边想边说，念头落成笔记",
    "开口即写，点名就送",
    "一页开麦，多页听写",
    "一句话，从这页走到那页",
    "说、译、送、听",
    "别切页，喊它的名字",
    "声音进，文字出，回信再出声",
    "今天，输入框叫什么名字？",
    "声音可以倒带，笔记可以改写",
    "把听写和翻译连成一张图",
    "终端里也有你的声音",
    "左手端杯子，右手翻书，谁打字？",
    "浏览器里的对讲机",
    "竹猫星桥，明早九点见，完毕完毕",
    "藏在后台的聊天框，点名！",
    "四个字，给输入框起个代号",
    "一句话停多久算说完？你定。",
    "你切了页，话还记得来处",
    "说「立即发送」，把草稿送出去",
    "双击空白输入框，锁定聊天",
    "同音名只写草稿，留给你确认",
    "先报名字，最后说「完毕完毕」",
    "想了想，再等两秒发",
    "写进去，还是发出去？",
    "四个汉字，六个假名，三个单词",
    "在试写框里，先练一句",
    "话音未落，光标已去远方",
    "你打字时，听写让一让",
    "输入框也可以有小名",
    "先报呼号，再说正文。完毕。",
    "选中一句，换个说法",
    "回信到了，听听看",
    "朗读到一半，你也可以插话",
    "排队、打断，还是插队？",
    "选中一段，读给我听",
    "发出一句，等一声回音",
    "对话又多了一句，耳机里见",
    "戴上耳机，文字聊天也有声音",
    "这封信，用耳朵拆",
    "新消息插个队，读完接着来",
    "关了麦，房间安静下来",
    "长文也可以用耳朵读",
    "眼睛看代码，耳朵收消息",
    "录音里的空白，是关麦的时间",
    "回到昨天下午三点，听听原话",
    "悬停在一句话上，看它去了哪",
    "把「嗯嗯嗯嗯」留给旋律",
    "读六秒，登记你的声纹",
    "屋里静下来，识别也歇一会儿",
    "轻一点的模型，给内存留点地方",
    "密码框，请绕行",
    "没有光标？先记在笔记里。",
    "备好本地模型，断网也能听写",
    "桌面留个位置给麦克风",
    "给录音挑个本地文件夹",
    "听写用哪个模型，试一试再选",
    "说到一半，改个字再继续",
    "小音小音，发送草稿，立即执行",
    "名字难写？把它加进热词。",
    "按钮的无障碍标签，也是线索",
    "同音不同字，看看这页怎么写",
    "热词表里，哪些词该退休了？",
    "给常去的网站写一句口令",
    "小音小音，列表，立即执行",
    "润稿之前，先读读上文",
    "原话和润稿，你喜欢哪一句？",
    "听写接上翻译，换个语言读出来",
    "声音落在时间轴上，成了字幕",
    "小音小音，发送反馈……",
    "加入电台，点名投送",
    "此处是音字电台，收到请回答",
    "摇个房间码，等你上线",
    "同一间电台，不同的呼号",
    "手机收音，电脑接力",
    "麦克风 → 听写 → 翻译 → 朗读",
    "两个节点之间，拉一条线",
    "一个房间，几台设备",
    "这条线的另一端，是扬声器",
    "我的设备，我的听写服务",
    "$ otoji --help",
    "$ otoji node my-room",
    "$ otoji node my-room | grep hi",
    "标准输入，非标准口音",
    "光标在闪，等你开口",
    "键盘声少了，注释多了",
    "await listen()",
    "小声一点，代码在听",
    "录音是原片，文字是字幕",
    "给这一页写个语音快捷键",
    "嘘，等你说完再更新",
    "// 这行注释是我说的",
    "声を文字に、文字を声に。",
    "音声入力・翻訳・読み上げ",
    "話す → 訳す → 聴く",
    "名前を呼べば、その入力欄へ",
    "声で送って、耳で受け取る",
    "お返事、読みましょうか。",
    "ひと声で、タブを越えて。",
    "あの日の声に、巻き戻す。",
    "Speak to a tab by name.",
    "Speak → Translate → Listen",
    "You talk. OTOJI takes notes.",
    "One mic. Many tabs.",
    "Say a name. Send a thought.",
    "Hands full? Speak up.",
    "Dictate. Translate. Read aloud.",
    "Peach Tiger Bell, over over.",
    "「在吗？」「叫我名字就行。」",
    "「刚说到哪儿？」「倒回去听听。」",
    "嘀——轮到这个输入框了",
    "滴答，滴答。字落下来了。",
    "声起此间，字落彼窗",
    "声ひとつ　タブを越えて　春の風",
    "看似在开会，其实在发电报",
    "键盘今天休假，声带值班",
    "先说出来，明天再改",
    "关了灯，日记还可以接着写"
  ]

  // The first set bit picks the line. Redraw the single all-zero outcome
  // so the final two lines still have a 2:1 ratio. Keep all 128 bits.
  function pickLine() {
    const bytes = new Uint8Array(16)
    for (;;) {
      crypto.getRandomValues(bytes)
      const i = bytes.findIndex(byte => byte !== 0)
      if (i >= 0) return i * 8 + Math.clz32(bytes[i]) - 24
    }
  }

  let line, mounted
  function mountLine() {
    const button = document.getElementById('brand-line')
    if (!button || mounted === button) return
    mounted = button
    line ??= pickLine()
    function show() {
      const text = document.createElement('span')
      text.textContent = lines[line]
      button.replaceChildren(text)
      button.title = '换一句 · ' + (line + 1) + ' / ' + lines.length
      button.setAttribute('aria-label', lines[line] + '。换一句')
      button.hidden = false
    }
    button.addEventListener('click', () => {
      line = (line + 1) % lines.length
      show()
    })
    show()
  }
  document.addEventListener('tab-dictation:ready',mountLine)
  mountLine()

  const units = [[86400000,'d'],[3600000,'h'],[60000,'m'],[1000,'s']]
  let timer, updatedAt, source

  function render(event) {
    clearTimeout(timer)
    const node = document.getElementById('identity')
    if (!node) return
    const data = document.documentElement.dataset
    const version = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(data.version) ? data.version : '1.19.66'
    const now = Date.now()
    if (source !== data.updatedAt) {
      source = data.updatedAt
      updatedAt = /^\d{13}$/.test(source) ? Number(source) : undefined
    } else if (event?.type === 'tab-dictation:updated') {
      // A successful hot swap replaces body content but preserves <html>.
      updatedAt = now
    }
    let label = 'OTOJI.org v' + version
    if (updatedAt) {
      const age = Math.max(0,now - updatedAt)
      const [size,unit] = units.find(([ms]) => age >= ms) || units.at(-1)
      label += ' · ' + (age < 1000 ? '刚刚更新' : Math.floor(age / size) + unit + ' 前更新')
      node.title = '更新于 ' + new Date(updatedAt).toLocaleString('zh-CN',{hour12:false})
      if (!document.hidden) timer = setTimeout(render,size - age % size)
    } else node.title = ''
    if (node.textContent !== label) node.textContent = label
  }
  for (const name of ['tab-dictation:ready','tab-dictation:updated','visibilitychange'])
    document.addEventListener(name,render)
  render()

  // A version check only exposes the existing, recording-aware update action.
  let lastCheck = 0, pending = false
  async function check() {
    const data = document.documentElement.dataset
    if (document.hidden || pending || data.updateAvailable || Date.now()-lastCheck < 60000) return
    if (!/^\d+\.\d+\.\d+$/.test(data.version)) return
    pending = true
    lastCheck = Date.now()
    try {
      const response = await fetch('./',{cache:'no-store',mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(10000)})
      if (!response.ok) return
      const version = (await response.text()).match(/<html\b[^>]*\bdata-version="(\d+\.\d+\.\d+)"/i)?.[1]
      if (!version) return
      const current = data.version.split('.').map(Number)
      const delta = version.split('.').map((part,i)=>Number(part)-current[i]).find(n=>n!==0)
      if (delta > 0) {
        data.updateAvailable = version
        document.dispatchEvent(new Event('tab-dictation:refresh-required'))
      }
    } catch { /* Offline pages keep recording. */ }
    finally { pending = false }
  }
  if (typeof fetch === 'function') {
    document.addEventListener('visibilitychange',check)
    setInterval(check,60000)
    void check()
  }
})()
