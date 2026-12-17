function installWake({local,idleNames,idleEligible,activateMic,liveState=()=>GM_getValue('tab-dictation.live.v1',null),sendFeedback,quietVoice=text=>text,on,hot,now,id,session,owner,tabId,pageId,active,deepFocus,
    eligible,value,privateEditor,insert,previewDraft,finalOnly,sendButton,beforeSend,bindSelection,enableTransform,seal,openBox,keyFor,onNames,onDecision,ownInput,clearDraft,sendDraft,onPending,soundsAlike,commonWord,nameCatalog}) {
  const bus = 'tab-dictation.wake.v1'
  const ack = bus + '.ack'
  const maxBindings=128
  // A rename confirms its replacement before revoking the old handle.
  const maxHandles=maxBindings+1
  const fields = new Map(), bindings = new Map(), seen = new Map(), received = new Set()
  const node = name => document.getElementById?.('wake-' + name)
  let key = '', epoch = 0, pending, composing, writing, disposed = false
  let sequence = Promise.resolve(), queued = 0, streaming, previewVersion=0, receiving=0
  let resume=hot?.data?.wakeRoutes
  let cue, frame, firstCall, answer, managing, reporting = false
  const option = name => document.getElementById?.(name)?.checked
  const commandsOn = () => option('command-input') !== false
  const namedOn = () => option('named-input') !== false
  const tone = kind => document.dispatchEvent(new CustomEvent('tab-dictation:cue',{detail:kind}))
  function chat(request) {
    reporting = true
    if (option('command-echo') === false) return
    const log = node('chat')
    if (!log) return
    const row = document.createElement('div')
    const user = document.createElement('p')
    user.className = 'wake-user'
    user.textContent = request
    answer = document.createElement('p')
    answer.className = 'wake-answer'
    row.append(user,answer)
    log.append(row)
    while (log.children.length > 12) log.firstElementChild.remove()
  }
  const status = message => {
    if (answer) {
      answer.textContent = message
      answer = null
      const log = node('chat')
      if (log) log.scrollTop = log.scrollHeight
    }
    if(local)document.dispatchEvent(new CustomEvent('tab-dictation:typed-status',{detail:message}))
    if (local && node('status')) node('status').textContent = message
    // Only complete commands call chat(). Never speak the command, its
    // arguments, a script's output or the destination name.
    if (reporting) {
      reporting = false
      if (local && commandsOn() && option('command-speak') === true)
        document.dispatchEvent(new CustomEvent('tab-dictation:command-confirm',{detail:'指令已处理'}))
    }
  }
  function current() {
    if (disposed || hot?.signal.aborted || !session() || (local && owner() !== session())) return ''
    const live = liveState()
    return live?.wake === true && live.key === session() && Math.abs(now()-live.at) < 15000 ? live.key : ''
  }
  const normalizedName = value => value.trim().replace(/\s+/g,' ')
  const validName = name => typeof name==='string' && name.length<=24 && /^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+){0,2}$/u.test(name)
  const folded = value => value.toLowerCase().replace(/[ぁ-ゖ]/gu,c=>String.fromCharCode(c.charCodeAt(0)+96))
  function nameLength(line,name,second=false) {
    // Only validated letters, numbers and spaces can enter the pattern.
    if (!validName(name)) return 0
    const words=folded(name).split(' ')
    if (/^[\p{Script=Han}\p{Script=Katakana}]+$/u.test(folded(name))) {
      return new RegExp('^'+[...folded(name)].join('[\\s，、,:：]*'),'u').exec(folded(line))?.[0].length || 0
    }
    const pattern=words.join('[\\s，、,:：]+')
    const boundary=second || words.length>1 ? '(?![a-z0-9])' : ''
    return new RegExp('^'+pattern+boundary,'u').exec(folded(line))?.[0].length || 0
  }
  function namedPrefix(line) {
    const names=[...bindings.keys()].sort((a,b)=>b.length-a.length)
    for (const name of names) {
      const length=nameLength(line,name)
      if (length) return {name,length,approximate:false}
    }
    // Compare whole Han syllables and preserve the original UTF-16 offset,
    // even if ASR punctuated the name. A joined body needs an explicit end
    // marker in this sentence to avoid claiming ordinary conversation.
    if (!soundsAlike) return null
    const chars=[],offsets=[]
    const parts=/[\s，、,:：。.!！?？；;]*([\p{Script=Han}])/uy
    for(let hit;chars.length<24 && (hit=parts.exec(line));){
      chars.push(hit[1])
      offsets.push(parts.lastIndex)
    }
    if(chars.length<4)return null
    const full=[],near=[]
    const end=compactName(node('end')?.value||'')
    for(const name of names){
      if(!/^\p{Script=Han}{4,24}$/u.test(name))continue
      const size=[...name].length,length=offsets[size-1]
      if(!length)continue
      const rest=line.slice(length),tail=compactName(rest)
      if(rest && !/^[\s，、,:：。.!！?？；;]/u.test(rest) &&
         !/(?:立即[发發]送|完[毕畢]完[毕畢]|overover)$/i.test(tail) &&
         !(end.length>=4 && tail.endsWith(end)))continue
      const spoken=chars.slice(0,size).join('')
      const hit={name,length,approximate:true,suggestion:/^立即[发發]送$/u.test(tail)}
      if(soundsAlike(spoken,name))full.push(hit)
      else if(soundsAlike.nearAddress?.(spoken,name))near.push(hit)
    }
    const best=full.length?full:near
    if(best.length>1)return {...best[0],ambiguous:true,suggestion:true}
    return best[0]||null
  }
  const sameName=(a,b)=>folded(a)===folded(b) || !!soundsAlike?.(a,b)
  const conflict=(name,except)=>[...bindings.keys()].some(w=>w!==except && sameName(w,name))
  function reserved(name) {
    return /^(otoji|小音小音|小音小[输輸]入框|over)$/i.test(name) ||
      folded(name)===folded(commandWords()?.start || '') ||
      folded(name)===folded(node('name')?.value?.trim() || '') ||
      folded(name)===folded(trim(node('end')?.value || '') || '完毕')
  }
  function renameFromHub(name,dest,next) {
    const n=epoch
    sequence=sequence.then(async()=>{
      if (!valid(n) || bindings.get(name)!==dest || name===next) return draw()
      if (frame || (composing && now()-composing.at<=30000)) return status(busy)
      if (!validName(next) || reserved(next) ||
          conflict(next,name))return status('名称重复、同音或保留，请换一个名字')
      const replacement={...dest,ref:id()}
      const ok=await call({...replacement,action:'change-name',source:dest.ref,name:next},n)
      if (!valid(n))return
      if (ok!==true || bindings.get(name)!==dest) {
        forget(replacement)
        return status('输入框已变化或未响应，未改名')
      }
      bindings.delete(name)
      bindings.set(next,replacement)
      forget(dest)
      status('已改名为 '+next)
      draw()
    }).catch(()=>status(stale))
  }
  function draw() {
    if (!local) return
    updateWordSources()
    const targets=document.getElementById?.('typed-targets')
    if(targets)targets.textContent=bindings.size ? [...bindings.keys()].join('、') : '暂无绑定'
    if (!node('bindings')) return
    const list=node('bindings')
    list.textContent = bindings.size ? [...bindings.keys()].join('、') : '暂无绑定'
    if(!bindings.size||!list.replaceChildren)return
    list.replaceChildren()
    for(const [name,dest] of bindings){
      const group=document.createElement('span')
      const edit=document.createElement('button')
      edit.type='button'
      edit.textContent=name
      edit.setAttribute('aria-label','改名 '+name)
      edit.addEventListener('click',event=>{
        if (!event.isTrusted || !valid(epoch) || bindings.get(name)!==dest)return
        const input=document.createElement('input')
        input.value=name
        input.maxLength=24
        input.autocomplete='off'
        input.setAttribute('aria-label','新呼叫名')
        const button=(label,fn)=>{
          const el=document.createElement('button')
          el.type='button'
          el.textContent=label
          el.addEventListener('click',e=>{if(e.isTrusted)fn()})
          return el
        }
        const save=()=>{if(bindings.get(name)===dest)sync.rename(name,input.value)}
        input.addEventListener('keydown',e=>{
          if(!e.isTrusted || e.isComposing)return
          if(e.key==='Enter'){e.preventDefault();save()}
          if(e.key==='Escape'){e.preventDefault();draw()}
        })
        group.replaceChildren(input,button('保存',save),button('取消',draw))
        input.focus()
        input.select()
      })
      const remove=document.createElement('button')
      remove.type='button'
      remove.textContent='×'
      remove.setAttribute('aria-label','解绑 '+name)
      remove.addEventListener('click',event=>{
        if(!event.isTrusted||!valid(epoch)||bindings.get(name)!==dest)return
        lost([name])
        forget(dest)
      })
      group.append(edit,remove)
      list.append(group)
    }
  }
  // A document can disappear before an asynchronous encryption finishes.
  // The synchronous revocation contains only random, single-binding handles.
  const revokeBus=bus+'.revoke'
  function detach(refs){
    // A framework may reuse a control after moving it or changing its label.
    // Only invalidation permits rediscovery. Explicit removal uses dropField.
    const retry=refs.map(ref=>fields.get(ref)?.el).filter(Boolean)
    const removed=refs.filter(ref=>fields.delete(ref))
    for(const el of retry)if(![...fields.values()].some(dest=>dest.el===el))assigned.delete(el)
    if(!removed.length)return
    GM_setValue(revokeBus,{refs:removed,at:now()})
    refreshNames()
  }
  function lost(names){
    if(!names.length)return
    for(const name of names)bindings.delete(name)
    if(names.includes(composing?.name))composing=null
    draw()
    tone('disconnect')
    status('已断开 · '+names.join('、'))
  }
  // Inactive labels stay in this document. They have no session handle,
  // editor snapshot, or authority to write. Promotion requires the ordinary
  // encrypted bind and the owner's conflict and vocabulary checks.
  const idleFields=new Map(), preferred=hot?.data?.preferredNames || new WeakMap()
  const idleSettings=()=>!local && !disposed && !hot?.signal.aborted && !key && !session() && idleNames?.()
  function idleSafe(el){
    return safe(el) && !(el.isContentEditable && el.parentElement?.isContentEditable) &&
      !el.closest('[inert],[aria-hidden="true"]') && !!idleEligible?.(el)
  }
  function activateLabel(el,item){
    if(item.idle){
      if(!idleSettings()?.autoNames || idleFields.get(el)!==item || !idleSafe(el))return
    }else if(!valid(epoch) || !liveState()?.typed || !unchanged(item))return
    activateMic?.()
  }
  const badges = !local && typeof requestAnimationFrame === 'function' &&
    wakeBadges(fields,dest=>dest.idle ? idleSafe(dest.el) : unchanged(dest),
      (...args)=>sync.manage(...args),idleFields,activateLabel)
  function refreshNames() {
    badges?.refresh?.()
    if (!local) {
      intersections?.disconnect()
      for (const {el} of fields.values()) intersections?.observe(el)
      reportVisibility()
    }
    onNames?.()
  }
  function dropField(ref) {
    const deleted=fields.delete(ref)
    if (deleted) refreshNames()
    return deleted
  }
  let assigned = new WeakSet(), scanning = false
  const automatic = () => !local && key && liveState()?.autoNames === true
  function remember(msg,dest) {
    assigned.add(dest.el)
    idleFields.delete(dest.el)
    if(idleNames && dest.automatic)
      preferred.set(dest.el,{style:liveState()?.nameStyle||'zh',name:msg.name})
    fields.set(msg.ref,{...dest,name:msg.name})
    if (fields.size > maxHandles) fields.delete(fields.keys().next().value)
    refreshNames()
  }
  function reset(keepCursor = false) {
    cue=null
    epoch++
    if (frame) onPending?.(frame,'')
    clearTimeout(frame?.timer)
    frame = firstCall = answer = null
    if(local)indicate({state:'idle'})
    reporting = false
    if (local && !keepCursor) node('chat')?.replaceChildren()
    pending?.finish(false)
    managing?.finish(stale)
    sequence = Promise.resolve()
    queued = 0
    composing = null
    clearTimeout(streaming?.timer)
    streaming=null
    previewVersion++
    if(!local)for(const dest of fields.values())discardPreview(dest)
    assigned = new WeakSet()
    fields.clear()
    refreshNames()
    bindings.clear()
    if (!keepCursor) seen.clear()
    received.clear()
    draw()
  }
  function sync() {
    const next = current()
    if (key === next) {
      if(!local && !next && idleNames)syncIdle()
      if(!local && key && fields.size) {
        detach([...fields.keys()].filter(ref=>!unchanged(fields.get(ref))))
        reportVisibility()
      }
      if(automatic()) void Promise.resolve().then(discover)
      return
    }
    if(local && !disposed && key && !next && bindings.size && owner()===session())tone('disconnect')
    if(!local && idleNames && !disposed){
      idleDirty=true
      // Opening the real microphone replaces a temporary typed session.
      // Preserve its automatic names even if focus moved to the new tab.
      if(next)for(const {el,automatic} of fields.values()){
        const hint=preferred.get(el)
        if(automatic && hint && idleSafe(el))idleFields.set(el,{el,...hint,idle:true})
      }
    }
    const carry=next && resume?.key===next && resume.page===pageId() && resume.href===location.href ? resume : null
    if(next)resume=null
    reset(!!carry)
    key = next
    if(carry){
      for(const [name,dest] of carry.bindings)bindings.set(name,dest)
      for(const [ref,dest] of carry.fields){
        if(!unchanged(dest) || value(dest.el)!==dest.previous)continue
        fields.set(ref,{...dest})
        assigned.add(dest.el)
      }
      for(const [token,count] of carry.seen)seen.set(token,count)
      for(const ticket of carry.received)received.add(ticket)
      version=carry.version
      draw()
      refreshNames()
      if(!local) {
        // Let the owner drop handles whose editor changed during the swap.
        const lost=[...carry.fields.keys()].filter(ref=>!fields.has(ref))
        if(lost.length)GM_setValue(revokeBus,{refs:lost,at:now()})
      }
    }
    if(!local && !key && idleNames)syncIdle()
    else if(!automatic() && idleFields.size){idleFields.clear();badges?.refresh()}
    if(automatic()) void Promise.resolve().then(discover)
    if (local) status(key ? '唤醒词模式已开启。指名发送由 4b2 控制。' : '唤醒词模式已关闭')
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
  function listen(channel,handle,replay=false) {
    const receive = async (_name,_old,box) => {
      const n = epoch
      if (!box || !valid(n)) return
      receiving++
      try {
        const msg = await openBox(await keyFor(key),channel,box)
        if (valid(n) && Math.abs(now()-msg.at) < 5000) await handle(msg,n)
      } catch { /* unrelated ciphertext or expired session */ }
      finally { receiving-- }
    }
    const token = GM_addValueChangeListener(channel,receive)
    if (replay) void receive(channel,null,GM_getValue(channel,null))
    return token
  }

  // Each document reports only opaque handles and ranks. The microphone
  // owner resolves names from its own confirmed, session-scoped bindings.
  const visibility = bus+'.visibility.'
  const sources = new Map()
  let lastWords='[]', lastRanks='', version=0
  function emitWords(force=false) {
    const rank=dest=>sources.get(dest.tab)?.ranks.get(dest.ref) ?? 3
    const names=valid(epoch) ? [...bindings].sort((a,b)=>rank(a[1])-rank(b[1])).map(([name])=>name) : []
    const detail=JSON.stringify(names)
    if (!force && detail===lastWords) return
    lastWords=detail
    document.dispatchEvent(new CustomEvent('tab-dictation:binding-words',{detail}))
  }
  function updateWordSources() {
    const tabs=new Set([...bindings.values()].map(dest=>dest.tab))
    for (const [tab,source] of sources) if (!tabs.has(tab)) {
      sources.delete(tab)
      if (source.token!=null && typeof GM_removeValueChangeListener==='function')
        GM_removeValueChangeListener(source.token)
    }
    for (const tab of tabs) if (!sources.has(tab)) {
      const source={ranks:new Map(),version:0}
      sources.set(tab,source)
      // The initial visibility report may race the bind acknowledgement.
      source.token=listen(visibility+tab,msg=>{
        if (sources.get(tab)!==source || !Number.isSafeInteger(msg.version) || msg.version<=source.version ||
            !Array.isArray(msg.ranks) || msg.ranks.length>maxHandles || !msg.ranks.every(row=>Array.isArray(row) &&
              typeof row[0]==='string' && [0,1,2,3].includes(row[1]))) return
        source.version=msg.version
        source.ranks=new Map(msg.ranks)
        emitWords()
      },true)
    }
    emitWords()
  }
  const clipped=new WeakSet()
  const intersections=!local && typeof IntersectionObserver==='function' ? new IntersectionObserver(entries=>{
    for (const entry of entries) {
      if (entry.isIntersecting) clipped.delete(entry.target)
      else clipped.add(entry.target)
    }
    reportVisibility()
  }) : null
  function reportVisibility() {
    if (!fields.size) { lastRanks=''; return }
    if (!valid(epoch)) return
    const front=foreground(), focused=front && deepFocus()
    const ranks=[]
    for (const [ref,{el}] of fields) {
      let rank=3
      if (!document.hidden && el.isConnected) {
        if (el===focused) rank=0
        else if (!clipped.has(el) && el.checkVisibility?.({opacityProperty:true,visibilityProperty:true})!==false) {
          const r=el.getBoundingClientRect?.()
          if (r && r.width && r.height && r.right>0 && r.bottom>0 && r.left<window.innerWidth && r.top<window.innerHeight)
            rank=front ? 1 : 2
        }
      }
      ranks.push([ref,rank])
    }
    const next=JSON.stringify(ranks)
    if (next===lastRanks) return
    lastRanks=next
    void publish(visibility+tabId,{version:++version,ranks},epoch).catch(()=>{
      if (lastRanks===next) lastRanks=''
    })
  }
  if (local) on(document,'tab-dictation:request-binding-words',()=>emitWords(true))
  else {
    for (const type of ['focusin','focusout','visibilitychange']) on(document,type,reportVisibility,true)
    for (const type of ['focus','blur','resize']) on(window,type,reportVisibility)
    if (!intersections) on(document,'scroll',reportVisibility,true)
  }
  // Only the target document knows the editor, URL and previous value.
  function safe(el) {
    return el?.isConnected && !el.readOnly && !el.matches(':disabled') &&
      !el.closest('.xterm,.xterm-helper-textarea,[data-private],[data-no-dictation]') &&
      !privateEditor(el) && (el.tagName === 'TEXTAREA' || el.isContentEditable ||
        (el.tagName === 'INPUT' && ['text','search','url','email','tel'].includes(el.type)))
  }
  const capture = el => ({el,previous:value(el),href:location.href,parent:el.parentElement,
    form:el.form,label:el.getAttribute('aria-label')})
  const unchanged = ({el,href,parent,form,label}) => href === location.href && safe(el) &&
    el.parentElement === parent && el.form === form && el.getAttribute('aria-label') === label
  // Distinct semantic groups make these pronounceable but unlikely to
  // occur together in ordinary speech. Each style has 16^3 combinations.
  const hanFirst='竹雪桃云茶雨松糖梨金麦蓝冰风柳橙'
  const hanAnimal='猫鲸鹿熊兔虎牛马羊猴狼狐鱼龙鸭象'
  const hanLast='星桥 纸船 风铃 木舟 银灯 石塔 竹笛 月饼 飞轮 花鼓 雨伞 山洞 云梯 沙漏 风车 灯笼'.split(' ')
  const kanaFirst='ソラ ユキ ハナ ヤマ ウミ モリ カゼ ホシ クモ ツキ ミズ ナツ アメ モモ マメ ユメ'.split(' ')
  const kanaAnimal='ネコ イヌ トリ クマ ウシ ウマ サル トラ シカ タカ カメ カニ ゾウ リス ハト イカ'.split(' ')
  const kanaLast='カギ ベル フネ ホン イス ペン ハコ クツ フエ カサ マド スズ イト ハシ タコ ナベ'.split(' ')
  const firstEn='peach snow cherry maple mint honey apple plum cloud mango lemon pine olive grape sugar rain'.split(' ')
  const animals='tiger cat dog panda whale fish duck bear frog horse fox mouse wolf zebra sheep rabbit'.split(' ')
  const things='bell book drum chair boat bridge lamp clock kite wheel cup key ring brush spoon shoe'.split(' ')
  function randomName(bits=parseInt(id().slice(-4),16),mode=liveState()?.nameStyle) {
    const a=bits&15, b=(bits>>4)&15, c=(bits>>8)&15
    if(mode==='kana')return kanaFirst[a]+kanaAnimal[b]+kanaLast[c]
    if(mode==='en')return [firstEn[a],animals[b],things[c]].join(' ')
    return hanFirst[a]+hanAnimal[b]+hanLast[c]
  }
  const compactName=text=>folded(text.normalize('NFKC')).replace(/[\s\p{P}]+/gu,'')
  // Only the mic owner sees these exclusions. Never publish the source
  // strings or read drafts from destination editors.
  function availableName(suggested) {
    const seed=parseInt(id().slice(-4),16)
    const recent=compactName((document.getElementById('notes')?.value||'').slice(-16384))
    const custom=compactName(document.getElementById('words')?.value||'')
    const words=new Set()
    for(const rows of nameCatalog?.()||[])for(const word of rows.keys())words.add(compactName(word))
    // An odd stride visits each slot once, changing all three components
    // when multiple tabs request the same seed.
    for(let i=suggested?-1:0;i<4096;i++){
      const name=i<0?suggested:randomName(seed+i*1597)
      const key=compactName(name)
      if(recent.includes(key)||custom.includes(key)||words.has(key)||commonWord?.(name))continue
      if(!reserved(name)&&!conflict(name))return name
    }
  }
  function autoEligible(el) {
    // Do not require focus or a viewport hit to name an editor. Insertion
    // and sending still perform the full visibility and hit checks.
    return !assigned.has(el) && safe(el) && !(el.isContentEditable && el.parentElement?.isContentEditable) &&
      !el.closest('[inert],[aria-hidden="true"]') && eligible(el,idleFields.has(el),true)
  }
  function collectEditors(root,editors) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName==='INPUT' || el.tagName==='TEXTAREA' || el.hasAttribute?.('contenteditable')) editors.add(el)
      if (el.shadowRoot) collectEditors(el.shadowRoot,editors)
    }
  }
  let idleDirty=true, idleStyle
  function syncIdle(){
    const cfg=idleSettings()
    if(!cfg?.autoNames || !idleEligible){
      idleDirty=true
      if(idleFields.size){idleFields.clear();badges?.refresh()}
      return
    }
    const style=cfg.nameStyle||'zh'
    if(!idleDirty && idleStyle===style)return
    if(document.hidden)return
    idleDirty=false
    idleStyle=style
    const editors=new Set([deepFocus()])
    collectEditors(document,editors)
    for(const [el,item] of idleFields){
      if(item.style!==style || !editors.has(el) || !idleSafe(el))idleFields.delete(el)
    }
    const names=Array.from(idleFields.values(),item=>item.name)
    for(const el of editors){
      if(idleFields.size>=maxBindings)break
      if(idleFields.has(el) || !idleSafe(el))continue
      const old=preferred.get(el)
      const seed=parseInt(id().slice(-4),16)
      for(let i=old?.style===style?-1:0;i<4096;i++){
        const name=i<0 ? old.name : randomName(seed+i*1597,style)
        if(names.some(other=>sameName(name,other)))continue
        const item={el,name,style,idle:true}
        idleFields.set(el,item)
        preferred.set(el,{name,style})
        names.push(name)
        break
      }
    }
    badges?.refresh()
  }
  async function discover(){
    if(scanning || managing || !automatic() || (!idleFields.size && (document.hidden || !document.hasFocus())))return
    scanning = true
    const n = epoch
    try {
      const editors = new Set(idleFields.keys())
      if(!document.hidden && document.hasFocus()){
        editors.add(deepFocus())
        collectEditors(document,editors)
      }
      for(const el of editors){
        if(!valid(n) || !automatic() || managing || fields.size>=maxBindings)return
        if(!autoEligible(el))continue
        const suggested=preferred.get(el)
        const name=suggested?.style===(liveState()?.nameStyle||'zh') ? suggested.name : randomName()
        try { await sync.manage('bind',name,el,undefined,true) }
        catch (error) {
          // A disappearing editor must not starve the rest of the page.
          if (error.message!==stale) return
        }
      }
    }
    finally { scanning = false }
  }
  const panel = bus + '.panel'
  const stale = '页面、输入框或听写会话已改变，请重新打开面板'
  const busy = '正在处理其他命令，请稍后重试'
  if (!local) {
    // Only the owning document can resolve a binding. Do not infer an alias
    // from the editor's placeholder, accessible name, or other page content.
    sync.focusName = (el,hint) => {
      if(!key && idleFields.has(el) && deepFocus()===el && foreground() && idleSafe(el))
        return idleFields.get(el).name
      if (!fields.size || !valid(epoch) || deepFocus()!==el || !foreground()) return ''
      const live=liveState()
      if (!live?.autoNames && !live?.wakeSend) return ''
      for (const dest of fields.values()) {
        if (dest.el!==el || !dest.name || !unchanged(dest) || value(el)!==dest.previous) continue
        if (!hint || hint==='指名投送 · '+dest.name) return dest.name
      }
      return ''
    }
    sync.manage = async (action,name = '',el,source,auto=false) => {
      sync()
      const n = epoch
      if (!valid(n)) {
        if (action === 'list') return []
        throw new Error('请先在麦克风页开启唤醒词模式')
      }
      if (managing) throw new Error(busy)
      if (!['list','bind','rename','unbind'].includes(action)) throw new Error('不支持此操作')
      const existing=fields.get(source)
      if ((source || action==='rename') && (!existing || existing.el!==el ||
          !unchanged(existing) || existing.previous!==value(el))) throw new Error(stale)
      if (action === 'bind' && !safe(el)) throw new Error('请选择普通输入框')
      const ticket = id(), page = pageId(), href = location.href
      const dest = action === 'bind' || action === 'rename' ? capture(el) : null
      return new Promise((resolve,reject) => {
        const finish = (error,names) => {
          if (managing?.ticket !== ticket) return
          clearTimeout(timer)
          managing = null
          if (!valid(n) || pageId() !== page || location.href !== href) error = stale
          if (error) reject(new Error(error))
          else resolve(names)
        }
        const timer = setTimeout(()=>finish('麦克风页未响应，请刷新列表'),5500)
        managing = {auto,ticket,action,page,href,dest,finish,source,existing}
        void publish(panel,{auto,action,source,name:normalizedName(name),ticket,tab:tabId,page},n).catch(()=>finish(stale))
      })
    }
    listen(panel + '.' + tabId,msg => {
      if (managing && msg.ticket === managing.ticket && msg.page === managing.page)
        managing.finish(msg.error,msg.names)
    })
  } else {
    sync.rename = (name,next)=>{if(bindings.has(name))renameFromHub(name,bindings.get(name),normalizedName(next))}
    // Share the voice queue and its single acknowledgement slot. A round trip
    // to the originating page confirms a pending request before changing routes.
    listen(panel,(msg,n) => {
      const {tab,page,ticket,action} = msg
      if (!tab || !page || !ticket || received.has(ticket)) return
      received.add(ticket)
      if (received.size > 256) received.delete(received.values().next().value)
      const own = dest => dest.tab === tab && dest.page === page
      const reply = error => {
        if (!valid(n)) return
        const names = [...bindings].filter(([,dest])=>own(dest)).map(([name])=>name)
        return publish(panel + '.' + tab,{ticket,page,names,error},n)
      }
      sequence = sequence.then(async () => {
        if (!valid(n)) return
        if (Math.abs(now()-msg.at) > 3800) return reply(stale)
        if (action === 'list') return reply()
        if (frame || (composing && now()-composing.at <= 30000)) return reply(busy)
        if (!['bind','rename','unbind'].includes(action) || !validName(msg.name))
          return reply('请使用最多 24 个字母、汉字或数字，最多三组')
        const lower = folded(msg.name)
        const existing = [...bindings.keys()].find(w=>folded(w) === lower)
        if(msg.auto && (!namedOn() || action!=='bind' || msg.source))return reply(busy)
        const rename = action === 'rename'
        const name = msg.auto ? availableName(msg.name) :
          rename ? msg.name : existing || msg.name
        if (!name) return reply(busy)
        const previous = rename ? [...bindings.keys()].find(w=>bindings.get(w).ref===msg.source) : name
        const old = bindings.get(previous)
        if (action!=='unbind' && conflict(name,rename?previous:undefined))
          return reply('此名称不可用，已存在重名或同音名')
        if ((old && !own(old)) || (rename && existing && existing!==previous)) return reply('此名称不可用')
        if ((rename || msg.source) && (!old || old.ref!==msg.source)) return reply(stale)
        if (action === 'unbind' && !old) return reply('此页没有该绑定')
        if (action !== 'unbind') {
          if (reserved(name)) return reply('请避开命令唤醒词和结束词')
          if (!old && bindings.size >= maxBindings) return reply('最多绑定 '+maxBindings+' 个唤醒词')
        }
        const dest = {tab,page,ref:id()}
        const ok = await call({...dest,name,action:'confirm-'+action,request:ticket},n)
        if (!valid(n)) return
        if (ok !== true || Math.abs(now()-msg.at) >= 5000) {
          forget(dest)
          return reply(stale)
        }
        forget(old)
        if (rename) bindings.delete(previous)
        if (action === 'unbind') lost([name])
        else bindings.set(name,dest)
        draw()
        return reply()
      }).catch(()=>reply(stale)).catch(()=>{})
    })
  }
  const maySend = () => !!current() && liveState()?.wakeSend === true
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
  function discardPreview(dest){
    if(!dest?.draft || !unchanged(dest) || value(dest.el)!==dest.previous)return
    writing=dest.el
    try{
      previewDraft?.(dest.el,dest.draft.token,'',true,false)
    }finally{writing=null;dest.draft=null}
  }
  async function apply(msg,n) {
    if (msg.action === 'forget') {discardPreview(fields.get(msg.ref));return dropField(msg.ref)}
    if (msg.page !== pageId()) return false
    if (msg.action === 'change-name') {
      const dest=fields.get(msg.source)
      if (!dest || !unchanged(dest) || value(dest.el)!==dest.previous || !validName(msg.name))return false
      remember(msg,dest)
      return true
    }
    if (msg.action === 'confirm-bind' || msg.action === 'confirm-rename' || msg.action === 'confirm-unbind') {
      if (!managing || managing.ticket !== msg.request || managing.page !== msg.page ||
          managing.href !== location.href || msg.action !== 'confirm-'+managing.action) return false
      const {dest,source,existing} = managing
      if(managing.auto && (!automatic() || !autoEligible(dest.el)))return false
      if (source && fields.get(source)!==existing) return false
      if (dest) {
        if (!unchanged(dest) || value(dest.el) !== dest.previous) return false
        remember(msg,{...dest,automatic:managing.auto})
      }
      return true
    }
    if(msg.namedDraft && !maySend())return false
    if (msg.action==='clear-draft' || msg.action==='send-draft') {
      if (!valid(n) || !current() || msg.tab!==tabId || !titleMatches(msg)) return false
      const dest = msg.ref ? fields.get(msg.ref) : null
      const slice = active()
      const el = dest ? dest.el : slice?.group?.el
      if (!safe(el) || !value(el)) return false
      if (msg.ref) {
        if (!dest || dest.name!==msg.name || !unchanged(dest) || dest.previous!==value(el)) return false
      } else if (!foreground() || !msg.target || slice?.id!==msg.target || slice.mode || slice.until ||
          slice.group.dead || slice.group.terminal || el!==deepFocus() || !eligible(el)) return false
      // The editor owns the final provenance check. Do not serialize its text.
      writing = el
      try {
        const act = msg.action==='send-draft' ? sendDraft : clearDraft
        if (act?.(el)!==true) return false
        if (!value(el)) for (const item of fields.values()) if (item.el===el) item.previous=''
        return true
      } finally { writing = null }
    }
    if (msg.action === 'bind') {
      const slice = active(), el = slice?.group?.el
      if (!slice || slice.id !== msg.target || slice.mode || slice.until || slice.group.dead ||
          slice.group.terminal || !safe(el) || deepFocus() !== el || !eligible(el)) return false
      remember(msg,capture(el))
      return true
    }
    const dest = fields.get(msg.ref)
    const sending = msg.action === 'send', preview=msg.action==='preview'
    if (!dest || (!sending && !preview && msg.action !== 'write') || typeof msg.text !== 'string' ||
        msg.text.length > 2048 || (!msg.text.trim() && !(msg.token && msg.action==='write'))) return false
    const {el} = dest
    const same = () => valid(n) && fields.get(msg.ref) === dest && msg.page === pageId() &&
      unchanged(dest)
    const prior=dest.draft
    if (!same() || value(el) !== dest.previous || prior && prior.token!==msg.token ||
        (sending && (!maySend() || (prior ? !prior.empty : dest.previous) ||
          msg.text.length > 480 || /[\r\n]/.test(msg.text)))) return false
    if(preview && (!previewDraft || finalOnly?.()))return prior ? false : 'unsupported'
    writing = el
    try {
      if(preview || msg.token){
        if(!previewDraft || !msg.token || (!preview && !prior) ||
           !previewDraft(el,msg.token,msg.text,!preview,sending))return false
        dest.draft=preview ? prior || {token:msg.token,empty:!dest.previous} : null
      }else if (!insert(el,msg.text,sending)) return false
      for (const item of fields.values()) if (item.el === el) item.previous = value(el)
    } finally { writing = null }
    if (!sending) return true
    // Allow controlled editors to enable their send button after input.
    await wait(120)
    const ready = () => same() && maySend() && value(el) === msg.text && Math.abs(now()-msg.at) < 3800
    if (!ready()) return false
    const button = sendButton(el)
    if (!button || typeof button.click !== 'function') return 'draft'
    await wait(180)
    if (!ready() || sendButton(el) !== button) return false
    // A click is never retried, even if the page fails to acknowledge it.
    writing = el
    const confirmed = beforeSend?.(msg.text)
    dest.clicked = true
    try { button.click() } finally { writing = null }
    for (let i=0;i<8 && value(el) && valid(n);i++) await wait(80)
    dest.clicked = false
    if (!same() || value(el)) return 'uncertain'
    for (const item of fields.values()) if (item.el === el) item.previous = ''
    confirmed?.()
    return 'sent'
  }
  const titleMatches = msg => !msg.title || document.title?.trim()===msg.title
  function foreground() {
    return window === window.top && !document.hidden && document.hasFocus()
  }

  // User code runs only as an ordinary script of the selected origin. Do
  // not evaluate it in the userscript sandbox or forward privileged handles.
  function runPage(msg,n) {
    const el = deepFocus()
    if (msg.ref) {
      const dest = fields.get(msg.ref)
      if (!dest || dest.name!==msg.name || el!==dest.el || !unchanged(dest) || value(el)!==dest.previous) return false
    }
    if (!foreground() || !titleMatches(msg) || msg.origin !== location.origin || msg.page !== pageId() ||
        !/^https?:$/.test(location.protocol) || typeof msg.code !== 'string' ||
        msg.code.length > 4096 || typeof msg.args !== 'string' || msg.args.length > 96 ||
        (msg.target && (active()?.id !== msg.target || active()?.group?.el !== el || !safe(el) || !eligible(el))) ||
        (el && (privateEditor(el) || el.closest?.('[data-private],[data-no-dictation],.xterm')))) return false
    return new Promise(resolve => {
      const nonce = 'otoji-' + id()
      const script = document.createElement('script')
      let done = false
      const finish = result => {
        if (done) return
        done = true
        clearTimeout(timer)
        document.removeEventListener(nonce,receive)
        resolve(result)
      }
      const receive = event => {
        if (!valid(n)) return finish(false)
        if (event.detail === 'off') finish('off')
        else if (event.detail === 'transform') enableTransform(nonce)
        else finish(event.detail === 'ok')
      }
      const timer = setTimeout(()=>finish(false),4000)
      document.addEventListener(nonce,receive)
      try {
        const setup = pageAPI.toString()
        script.textContent = '(' + setup + ')(' + JSON.stringify(nonce) + ',' +
          JSON.stringify(msg.args) + ',' + !!msg.target + ',async function(otoji,args,input){\n"use strict";\n' +
          msg.code + '\n})'
        document.documentElement.append(script)
      } catch { finish(false) }
      finally { script.remove() }
    })
  }

  function pageAPI(nonce,args,hasInput,run) {
    const reply = detail=>document.dispatchEvent(new CustomEvent(nonce,{detail}))
    const off = ()=>reply('off')
    let input = hasInput ? document.activeElement : null
    while (input?.shadowRoot?.activeElement) input = input.shadowRoot.activeElement
    const otoji = {
      mic:{off},
      sleep(ms) {
        if (ms === undefined) return off()
        return new Promise(resolve=>setTimeout(resolve,Math.min(3000,Math.max(0,Number(ms)||0))))
      },
      input:{transform(fn) {
        if (typeof fn !== 'function') throw new TypeError('Expected a text transformer')
        document.addEventListener(nonce+'-input',event=>{
          const text = fn(event.detail.text)
          if (typeof text === 'string') event.detail.text = text
        })
        reply('transform')
      }}
    }
    run(otoji,args,input).then(()=>reply('ok'),()=>reply('error'))
  }
  if (!local) {
    // A text selection often has no editor ID. Only the focused top-level
    // document can accept this request and the selection stays on that page.
    listen(bus + '.selection',(msg,n) => {
      if (!['read','identify'].includes(msg.action) || !foreground() || received.has(msg.ticket)) return
      received.add(msg.ticket)
      if (received.size > 256) received.delete(received.values().next().value)
      if (msg.action === 'identify') {
        const site = {tab:tabId,page:pageId(),origin:location.origin}
        return void publish(ack,{ticket:msg.ticket,site},n).catch(()=>{})
      }
      const ok = bindSelection?.() === true
      void publish(ack,{ticket:msg.ticket,ok},n).catch(()=>{})
    })
    listen(bus + '.' + tabId,async (msg,n) => {
      if (msg.tab !== tabId || received.has(msg.ticket)) return
      received.add(msg.ticket)
      if (received.size > 256) received.delete(received.values().next().value)
      let ok = false
      try { ok = msg.action === 'script' ? await runPage(msg,n) : await apply(msg,n) } catch { /* instructions never retry a write */ }
      if (msg.action !== 'forget') await publish(ack,{ticket:msg.ticket,ok},n).catch(()=>{})
    })
    let discoveryTimer
    const canDiscover=()=>automatic() || idleSettings()?.autoNames
    const scheduleDiscovery = ()=>{
      idleDirty=true
      if (!canDiscover() || discoveryTimer) return
      discoveryTimer=setTimeout(()=>{discoveryTimer=null;sync()},80)
    }
    // Hydration can replace the mobile textarea with a rich editor without focusin.
    if(typeof MutationObserver==='function'){
      const selector='textarea,input,[contenteditable]'
      const observer=new MutationObserver(records=>{
        if(!canDiscover() || document.hidden || discoveryTimer)return
        if(records.some(r=>r.type==='attributes' ? r.target.matches(selector) :
          [...r.addedNodes,...(r.removedNodes||[])].some(el=>el.matches?.(selector)||el.querySelector?.(selector))))scheduleDiscovery()
      })
      observer.observe(document,{childList:true,subtree:true,attributes:true,
        attributeFilter:['contenteditable','aria-label','readonly','disabled','hidden','type','inert','aria-hidden','autocomplete','data-private','data-no-dictation']})
      hot?.dispose(()=>{observer.disconnect();clearTimeout(discoveryTimer)})
    }
    on(document,'visibilitychange',scheduleDiscovery)
    on(document,'focusin',scheduleDiscovery,true)
    on(document,'toggle',scheduleDiscovery,true)
    on(window,'focus',scheduleDiscovery)
    if(window.addEventListener)on(window,'pagehide',()=>detach([...fields.keys()]),true)
    on(document,'input',event => {
      for (const [ref,dest] of fields) {
        if (dest.el !== writing && event.composedPath().includes(dest.el)) {
          if(dest.draft){detach([ref]);continue}
          if (ownInput?.(dest.el)) dest.previous=value(dest.el)
          else if (dest.clicked && !value(dest.el)) dest.previous = ''
          // Keep an automatic label while typing. A changed draft still fails
          // the value check in apply; only clearing it restores an empty target.
          else if(dest.automatic && unchanged(dest)){
            if(!value(dest.el))dest.previous=''
          }else detach([ref])
        }
      }
    },true)
  } else {
    GM_addValueChangeListener(revokeBus,(_name,_old,notice)=>{
      if(!valid(epoch)||!Array.isArray(notice?.refs)||Math.abs(now()-notice.at)>5000)return
      lost([...bindings].filter(([,dest])=>notice.refs.includes(dest.ref)).map(([name])=>name))
    })
    listen(ack,msg => {
      if (pending && pending.ticket === msg.ticket) pending.finish(msg.site || (['off','sent','draft','uncertain','unsupported'].includes(msg.ok) ? msg.ok : msg.ok === true))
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
  const legacyCommand = /^(?:小音小[输輸]入框|(?:绑定|綁定|解绑|解綁)\s*[唤喚]醒[词詞])/u
  function commandWords() {
    const read = (id,fallback) => (document.getElementById?.(id)?.value ?? fallback).normalize('NFKC').trim()
    const start = read('command-prefix','小音小音'), end = read('command-end','立即执行')
    const valid = text => text.length<=32 && /^[\p{L}\p{N}\s]+$/u.test(text) && [...text.replace(/\s/g,'')].length>=4
    if (!valid(start) || !valid(end)) return null
    return {start,end,defaults:start==='小音小音' && /^立即[执執]行$/u.test(end)}
  }
  const separators = '[\\s，。！？、,.!?:：；;]*'
  // Only letters and numbers reach the dynamic pattern.
  const spoken = text => [...text.replace(/\s/g,'')].join(separators)
  function commandHead(word,line,mayInterrupt,msg,draft,words) {
    if (!words) return
    const english = words.defaults ? '(?<![a-z0-9])('+word+'|Otoji)'+separators+'\\1\\b|' : ''
    const prefix = new RegExp(english + spoken(words.start) + (/[a-z0-9]$/i.test(words.start)?'(?![a-z0-9])':''),'iu')
    const match = (text,hit) => ({end:hit[1]?'over':words.end,body:text.slice(hit.index+hit[0].length)})
    const head = prefix.exec(line)
    if (head && (head.index===0 || mayInterrupt)) return match(line,head)
    if (draft?.last) {
      const joined = draft.last+' '+line
      const split = prefix.exec(joined)
      if (split && split.index<draft.last.length && split.index+split[0].length>draft.last.length) {
        if (draft.target!==msg.target || draft.start!==msg.start) return {stale:true}
        return match(joined,split)
      }
    }
  }
  const binding = /^(?:[输輸]入框\s*)?(绑定|綁定|解绑|解綁|bind\b|unbind\b)[\s，,:：]*(?:(?:[输輸]入框|[唤喚]醒[词詞]|input\s*box\b)[\s，,:：]*)?([\p{L}\p{N}]{1,24})$/iu
  // Shallow command grammar: call → verb + opaque argument → terminator.
  // Parse the whole mutable hypothesis. Only finalized input can execute.
  const feedbackVerb=/^(?:[发發][\s，,、]*送[\s，,、]*反[\s，,、]*[馈饋]|send\s+feedback\b)/iu
  const floatingCommand=msg=>msg.reason==='no-target' && /^no-target-\d+$/.test(msg.target) && !msg.tab && !msg.field
  // Silence splits the unaddressed journal into distinct targets. Only the
  // destination-free feedback grammar may continue over such boundaries.
  function continuesFeedback(current,msg,line){
    return current?.floating && floatingCommand(msg) && msg.start>=current.latest &&
      msg.start-current.start<=12000 && feedbackVerb.test(trim(current.body+line))
  }
  function parseCommand(source,end) {
    const pattern=spoken(end).replace(/[执執]/gu,'[执執]')
    const close=new RegExp((/^[a-z0-9]/i.test(end)?'(?<![a-z0-9])':'')+pattern+'$','iu')
    const complete=close.test(source)
    const body=trim(source.replace(close,''))
    const verb=feedbackVerb.exec(body)
    const argument=verb ? trim(body.slice(verb[0].length)) : ''
    const type=verb?'feedback':'command'
    const state=body.length>(verb?verb[0].length+1004:96)||argument.length>1000?'overflow':
      complete ? 'confirmed' : !body?'verb':verb&&!argument?'argument':'confirmation'
    return {type,state,body,argument,end}
  }
  function indicate(tree,partial=false) {
    const label={idle:'等待唤名',verb:'等待指令',argument:'等待反馈内容',confirmation:'等待确认',
      confirmed:partial?'等待定稿':'已确认',overflow:'命令过长',sending:'正在投送',panic:'已取消 · 等待唤名'}
    const view=document.getElementById?.('command-state')
    if(view){
      if(view.dataset.phase!==tree.state)view.dataset.phase=tree.state
      const display=(tree.type==='feedback'?'发送反馈 · ':'')+label[tree.state]+
        (tree.state==='confirmation'?'「'+tree.end+'」':'')
      if(view.textContent!==display)view.textContent=display
    }
    return tree
  }
  // Panic unwinds to the parent (idle) without replaying any argument.
  function panic(reason,message) {
    dropFrame()
    firstCall=null
    composing=null
    cue=null
    indicate({state:'panic'})
    document.dispatchEvent(new CustomEvent('tab-dictation:command-panic',{detail:reason}))
    status(message)
  }
  function dropFrame() {
    if (frame) onPending?.(frame,'')
    clearTimeout(frame?.timer)
    frame = null
    indicate({state:'idle'})
  }
  // Read-only: partial ASR can change its mind on every revision.
  function prefix(line,msg,draft) {
    const nickname=node('name')?.value?.trim() || ''
    const word=/^[a-z]{2,16}$/i.test(nickname)?nickname:'Otoji'
    const match=!draft && namedPrefix(line)
    const name=match?.name
    // A pause can finalize the first half of a double wake word alone.
    const previous = firstCall && now()-firstCall.at<=12000 ? firstCall : null
    const words = commandWords()
    const head = commandHead(word,line,!!(draft||name),msg,draft||previous,words)
    const single = !head && !frame && !draft && !name &&
      (words?.start.toLowerCase().startsWith(line.toLowerCase()) && [...line].length>=2 ||
       words?.defaults && (/^otoji$/i.test(line) || line.toLowerCase()===word.toLowerCase()))
    return {word,name,head,single,match}
  }
  // Only the mic owner has the complete set of bindings and open commands.
  // Never release a failed/stale command or a cancelled draft to the editor.
  function claimed(line,msg) {
    if (!line || frame || legacyCommand.test(line)) return true
    const draft = composing && now()-composing.at<=30000 ? composing : null
    const {name,head,single} = prefix(line,msg,draft)
    return !!(head || single || draft || (namedOn() && name))
  }
  sync.shouldSuppress=msg=>!local || !valid(epoch) || queued>0 ||
    typeof msg?.text!=='string' || claimed(trim(msg.text),msg)
  function acknowledge(name,msg) {
    if (cue?.name===name && cue.start===msg.start && cue.target===msg.target) return
    cue={name,start:msg.start,target:msg.target}
    tone('route')
  }
  function namedPart(task,raw,line,fresh,preview){
    let body=raw.trim()
    if(fresh)body=body.slice(body.indexOf(line)+(task.match?.length || nameLength(line,task.name))).replace(/^[\s，。！？、,.!?:：；;]+/u,'')
    if(task.first && trim(body)){
      const repeat=task.match?.approximate && namedPrefix(body)
      const second=nameLength(body,task.name,true) ||
        (repeat && !repeat.ambiguous && repeat.name===task.name ? repeat.length : 0)
      if(preview && !second && compactName(task.name).startsWith(compactName(body)))return ''
      task.first=false
      if(second){
        task.send=!task.match?.approximate
        body=body.slice(second).replace(/^[\s，。！？、,.!?:：；;]+/u,'')
      }
    }
    return task.text+(/[a-z0-9]$/i.test(task.text) && /^[a-z0-9]/i.test(body)?' ':'')+body
  }
  // Hold incomplete control words across revisions and sentence breaks. This
  // matcher is deliberately display-only. Only route() can authorize a send.
  function liveText(task){
    const text=trim(task.text)
    const markers=['立即发送','完毕完毕','overover',task.end,commandWords()?.start,'OtojiOtoji']
    const nick=node('name')?.value?.trim()
    if(nick)markers.push(nick+nick)
    const compact=s=>compactName(s).replaceAll('發','发').replaceAll('畢','毕')
    const words=markers.filter(Boolean).map(compact)
    for(let i=Math.max(0,text.length-96);i<text.length;i++){
      if(!/[\p{L}\p{N}]/u.test(text[i]) ||
        (/[a-z0-9]/i.test(text[i]) && i && /[a-z0-9]/i.test(text[i-1])))continue
      const tail=compact(text.slice(i))
      if(tail && words.some(word=>word.startsWith(tail)))
        return quietVoice(text.slice(0,i).replace(/[\s，,、]+$/u,''))
    }
    return quietVoice(text)
  }
  const sameInput=(a,b)=>a.target===b.target && a.start===b.start ||
    /^no-target-\d+$/.test(a.target) && /^no-target-\d+$/.test(b.target) &&
    b.start>=a.start && b.start-a.start<=30000
  function releaseStream(){
    const item=streaming
    streaming=null
    clearTimeout(item?.timer)
    return item
  }
  async function retract(n){
    const item=releaseStream()
    if(item?.written && valid(n))
      await call({...item.dest,action:'write',token:item.token,text:''},n)
  }
  async function streamPart(task,msg,n){
    if(!previewDraft || !valid(n) || bindings.get(task.name)!==task.dest || !task.dest)return
    if(streaming && (streaming.dest!==task.dest || !sameInput(streaming,msg)))await retract(n)
    if(!valid(n))return
    const text=task.text.length<=2048 ? liveText(task) : ''
    if(!text)return retract(n)
    const item=streaming??={dest:task.dest,target:msg.target,start:msg.start,token:id(),armed:task.armed}
    if(item.failed || item.unsupported || item.text===text)return
    clearTimeout(item.timer)
    item.timer=setTimeout(()=>{
      sequence=sequence.then(async()=>{
        if(valid(n) && streaming===item){
          composing=null
          await retract(n)
        }
      }).catch(()=>{})
    },30000)
    item.text=text
    const ok=await call({...task.dest,action:'preview',token:item.token,text},n)
    if(ok===true)item.written=true
    else if(ok==='unsupported')item.unsupported=true
    else item.failed=true
  }
  function queueDraft(msg){
    const version=++previewVersion, n=epoch
    // The dashboard publishes a pending hypothesis just before the preceding
    // final(s) in the same snapshot. Serialize on the existing encrypted bus.
    Promise.resolve().then(()=>{
      if(!valid(n) || version!==previewVersion)return
      sequence=sequence.then(async()=>{
        if(!valid(n) || version!==previewVersion)return
        if(Number.isSafeInteger(msg.index) && msg.index!==(seen.get(msg.target+'/'+msg.start)||0))return
        const line=trim(msg.text)
        if(!line || frame || !namedOn() || legacyCommand.test(line) ||
           ['sensitive','paused','edited','cancelled'].includes(msg.reason))return retract(n)
        const draft=composing && now()-composing.at<=30000 ? composing : null
        if(draft && !sameInput(draft,msg))return retract(n)
        const {name,head,single,match}=prefix(line,msg,draft)
        if(head || single || match?.approximate || (!draft && !name))return retract(n)
        if(!draft){
          const full=compactName(line)
          if([...bindings.keys()].some(other=>other!==name && compactName(other).startsWith(full)))return retract(n)
          // A Latin name must be a complete word before insertion.
          const len=nameLength(line,name)
          if(/[a-z0-9]$/i.test(name) && /^[a-z0-9]/i.test(line.slice(len)))return retract(n)
        }
        const task=draft ? {...draft} : {name,dest:bindings.get(name),first:true,text:'',
          end:trim(node('end')?.value||'')||'完毕',armed:maySend()}
        task.text=namedPart(task,msg.text,line,!draft,true)
        await streamPart(task,msg,n)
      }).catch(()=>{if(valid(n))status('无法预览，请检查输入框')})
    })
  }
  sync.preview=(msg,audible=false)=>{
    if(!local||!valid(epoch)||typeof msg?.text!=='string')return ''
    if(audible && previewDraft && typeof msg.target==='string' && Number.isFinite(msg.start))
      queueDraft({index:seen.get(msg.target+'/'+msg.start)||0,...msg})
    const line=trim(msg.text)
    if(!line)return ''
    const draft=composing && now()-composing.at<=30000 ? composing : null
    const {name,head,match}=prefix(line,msg,draft)
    const continuing=frame && (frame.target===msg.target && frame.start===msg.start || continuesFeedback(frame,msg,line))
    if(head?.stale)return ''
    if(head||continuing||legacyCommand.test(line)){
      if(!commandsOn())return ''
      if(!head&&!continuing)return '语音指令'
      const extend=continuing && (!head||feedbackVerb.test(frame.body))
      const tree=parseCommand(trim(extend?frame.body+' '+line:head.body),extend?frame.end:head.end)
      if(audible)indicate(tree,true)
      if(tree.type==='feedback')return '发送反馈 · '+(tree.state==='confirmed'?'等待定稿':tree.argument?'等待确认':'听取内容')
      return '语音指令'
    }
    if(audible && !frame)indicate({state:'idle'})
    if(match?.ambiguous && namedOn())return '近音重名 · 请核对'
    if(audible && name && namedOn()) acknowledge(name,msg)
    const dest=name||draft?.name
    if(match?.approximate&&namedOn())return '近音投送 · '+name+'（仅草稿）'
    return namedOn() && dest ? '指名投送 · '+dest : ''
  }
  async function route(raw,msg,n) {
    if (!valid(n)) return
    const line = trim(raw)
    if (!line) return
    const end = trim(node('end')?.value || '') || '完毕'
    if (end.length > 24) return status('结束词过长，请使用 24 个字符以内的词')
    if (composing && now()-composing.at > 30000) composing = null
    const {name,head,word,single,match}=prefix(line,msg,composing)
    if (single) {
      firstCall = {at:now(),last:line,target:msg.target,start:msg.start}
      return
    }
    let op
    if (!head && !frame && legacyCommand.test(line)) {
      dropFrame()
      composing = null
      return status('请同时使用语音指令前缀和执行口令')
    }
    // Turning off command execution must not turn the same reserved phrase
    // into the rest of a named draft. Consume it and abandon both buffers.
    if ((head || frame) && !commandsOn()) {
      dropFrame()
      composing = null
      return
    }
    if (head || frame) {
      const literal=frame && feedbackVerb.test(frame.body)
      if (head && !literal) {
        dropFrame()
        tone('command')
        composing = null
        if (head.stale) return status('输入目标已变更，已取消命令')
        frame = {target:msg.target,start:msg.start,latest:msg.start,floating:floatingCommand(msg),body:'',end:head.end}
        const active=frame
        active.deadline=now()+12000
        active.timer=setTimeout(()=>{
          if(epoch===n && frame===active)panic('timeout','命令超时，已取消。请重新唤名。')
        },12000)
      }
      if (now()>=frame.deadline)return panic('timeout','命令超时，已取消。请重新唤名。')
      if ((frame.target !== msg.target || frame.start !== msg.start) && !continuesFeedback(frame,msg,line))
        return panic('target','输入目标已变更，已取消命令')
      frame.latest=msg.start
      const part=head&&!literal?head.body:line
      frame.body=trim(frame.body+(/[a-z0-9]$/i.test(frame.body)&&/^[a-z0-9]/i.test(part)?' ':'')+part)
      const ast=indicate(parseCommand(frame.body,frame.end))
      if (ast.state==='overflow')return panic('overflow','命令过长，已取消')
      if (ast.state!=='confirmed') {
        onPending?.(frame,ast.type==='feedback'?'发送反馈':frame.body||'等待指令')
        return status('命令已激活，请说「' + frame.end + '」确认')
      }
      let body=ast.body
      dropFrame()
      if(ast.type==='feedback'){
        if(!ast.argument)return panic('empty','缺少反馈内容，未发送')
        chat('发送反馈 · '+[...ast.argument].length+' 字')
        if(!sendFeedback)return panic('unavailable','当前版本不支持发送反馈，请更新脚本。')
        indicate({state:'sending',type:'feedback'})
        // Network work must not hold the local routing queue hostage.
        const row=answer
        answer=null
        reporting=false
        const finish=message=>{
          if(!valid(n))return
          if(row)row.textContent=message
          if(!frame)status(message)
        }
        Promise.resolve().then(()=>valid(n)&&commandsOn()?sendFeedback(ast.argument):false).then(ok=>{
          if(!valid(n))return
          if(!frame)indicate({state:'idle'})
          finish(ok?'反馈已送达':'未确认反馈送达，未自动重试')
        }).catch(error=>{
          if(!valid(n))return
          const timeout=error?.name==='TimeoutError'
          if(!frame)indicate({state:'panic'})
          document.dispatchEvent(new CustomEvent('tab-dictation:command-panic',{detail:timeout?'feedback-timeout':'feedback-error'}))
          finish(timeout?'反馈投送超时，送达状态未知，未自动重试':'反馈投送失败，未自动重试')
        })
        return
      }
      chat(body || '…')
      let adapters = {}
      try { adapters = JSON.parse(node('adapters')?.value || '{}') } catch {}
      if (!body) return status('缺少命令名称')
      const clean = text => text.normalize('NFKC').replace(/\s+/g,' ').trim()
      body = clean(body)
      const fullCommand = body
      const title = typeof msg.title==='string' ? msg.title.trim() : ''
      const environments = [...bindings].map(([name,dest])=>({name,dest}))
      if (title) environments.push({name:title,title})
      const env = environments.sort((a,b)=>b.name.length-a.name.length).find(({name})=>{
        const label = clean(name)
        return folded(body).startsWith(folded(label)) && body.length>label.length &&
          !(/[a-z0-9]$/i.test(label) && /^[a-z0-9]/i.test(body.slice(label.length)))
      })
      if (env) body=trim(body.slice(clean(env.name).length))
      const scope = env?.dest ? {name:env.name,ref:env.dest.ref} : env?.title ? {title} : {}
      if (/^(?:发送|發送|send)$/i.test(body)) return status('请说完整的「发送草稿」')
      if (/^(?:清除草稿|clear draft|发送草稿|發送草稿|send draft)$/i.test(body)) {
        const sending = /^(?:发送草稿|發送草稿|send draft)$/i.test(body)
        if(msg.typed && sending)return status('手动发送请使用输入框名、正文和「立即发送」')
        const dest = env?.dest || {tab:msg.tab,page:msg.page,target:msg.target}
        if (!dest.tab || !dest.page || (!dest.ref && !dest.target)) return status('请先聚焦输入框或指定绑定名称')
        const ok = await call({...dest,...scope,action:sending?'send-draft':'clear-draft'},n)
        if (valid(n)) status(ok===true ? (sending?'已请求发送':'已清除草稿') : '未操作，请确认输入框及听写草稿没有变化')
        return
      }
      const find = (rules,normalized) => Object.keys(rules || {}).sort((a,b)=>b.length-a.length).find(alias=>
        normalized === alias || normalized.endsWith(' '+alias) ||
        (/^[\u3400-\u9fff]/u.test(alias) && normalized.endsWith(alias)) || normalized.startsWith(alias+' ') ||
        (/[\u3400-\u9fff]$/u.test(alias) && normalized.startsWith(alias)))
      let site = msg
      if (!msg.origin && Object.values(adapters).some(rules=>find(rules,body.toLowerCase()) || find(rules,fullCommand.toLowerCase())))
        site = await call({tab:'selection',action:'identify'},n)
      if (!valid(n) || !commandsOn()) { reporting = false; answer = null; return }
      const rules = site?.origin && Object.hasOwn(adapters,site.origin) ? adapters[site.origin] : null
      const qualified = env && find(rules,fullCommand.toLowerCase())
      const alias = qualified || find(rules,body.toLowerCase())
      if (qualified) body = fullCommand
      if (env?.dest && (site?.tab!==env.dest.tab || site?.page!==env.dest.page || !msg.target))
        return status('请先聚焦指定输入框')
      if (alias) {
        const task = rules[alias]
        const args = trim(body.toLowerCase().endsWith(alias) ? body.slice(0,-alias.length) : body.slice(alias.length))
        if (typeof task === 'string') body = trim(task + ' ' + args)
        else {
          if (!task?.enabled || !site.tab || !site.page) return status('此脚本未启用或网页不可用')
          const result = await call({...scope,tab:site.tab,page:site.page,origin:site.origin,target:site===msg ? msg.target : '',
            action:'script',code:task.code,args},n)
          if (!valid(n)) return
          if (result === 'off') {
            status('已关闭麦克风')
            document.dispatchEvent(new Event('tab-dictation:stop'))
            return
          }
          return status(result === true ? '脚本已执行' : '未确认执行。请检查焦点、网站脚本限制和代码，不会重试。')
        }
      }
      if (/^(列表|列出唤醒词|列出喚醒詞|list)$/i.test(body))
        return status(bindings.size ? '已绑定：' + [...bindings.keys()].join('、') : '暂无绑定')
      if (/^(帮助|幫助|help)$/i.test(body))
        return status('绑定 名称、解绑 名称、列表、取消。示例：小音小音，绑定输入框 tata，立即执行。')
      if (/^(取消|cancel)$/i.test(body)) return status('已取消本次听写')
      if (/^(?:[绑綁]定\s*[选選][区區]\s*朗[读讀]|bind selection reading|read selection)$/i.test(body)) {
        const ok = await call({tab:'selection',action:'read'},n)
        if (valid(n)) status(ok ? '请确认朗读区域' : '未绑定。请开启网页朗读并在目标页选中文字。')
        return
      }
      const postfix=/^([\p{L}\p{N}]{1,24})[\s，,]*?(解绑|解綁|绑定|綁定|unbind|bind)(?:[输輸]入框)?$/iu.exec(fullCommand)
      op = binding.exec(body) || (postfix && [fullCommand,postfix[2],postfix[1]])
      if (!op) return status('不支持此命令。说「小音小音，帮助，立即执行」查看命令。')
    }
    if (op) {
      composing = null
      const name = [...bindings.keys()].find(w=>folded(w) === folded(op[2])) || op[2]
      if (/^(解|unbind)/i.test(op[1])) {
        const dest = bindings.get(name)
        if (!dest) return status('未找到此唤醒词')
        lost([name])
        forget(dest)
        draw()
        return status('已解绑 ' + name)
      }
      if (conflict(name)) return status('已存在重名或同音名，请换一个名字')
      if (reserved(name)) return status('请避开命令唤醒词')
      if (name === end || (!bindings.has(name) && bindings.size >= maxBindings))
        return status('唤醒词与结束词重复，或已达到 '+maxBindings+' 个绑定上限')
      if (!msg.tab || !msg.page || !msg.target || !['input','textarea','rich'].includes(msg.field))
        return status('请先聚焦要绑定的普通输入框')
      const dest = {ref:id(),tab:msg.tab,page:msg.page}
      const ok = await call({...dest,name,target:msg.target,action:'bind'},n)
      if (!valid(n)) return
      if (!ok) { forget(dest); return status('未绑定，请确认焦点和输入框没有变化') }
      forget(bindings.get(name))
      bindings.set(name,dest)
      draw()
      return status('已绑定 ' + name)
    }
    // 5b can receive only text not claimed by a command above.
    if (!namedOn()) { composing = null; return }
    if(match?.suggestion){
      await retract(n)
      return status(match.ambiguous?'有多个近音输入框，未发送。请核对名字':
        '可能是「'+name+'」，近音未发送。请说「'+name+'立即发送」')
    }
    const fresh=!composing
    if (!composing) {
      if (!name) return
      acknowledge(name,msg)
      cue=null
      composing = {name,dest:bindings.get(name),at:now(),text:'',end,armed:!match.approximate && maySend(),match,first:true}
    }
    const task = composing
    task.at=now()
    task.last = line
    task.target = msg.target
    task.start = msg.start
    task.text=namedPart(task,raw,line,fresh,false)
    if (task.text.length > 2048) {
      composing = null
      await retract(n)
      return status('内容过长，已取消写入')
    }
    const normalized = trim(task.text)
    // Match across ASR sentence boundaries, including punctuation and mixed scripts.
    const finish=/(?:立[\s\p{P}]*即[\s\p{P}]*[发發][\s\p{P}]*送|完[\s\p{P}]*[毕畢][\s\p{P}]*完[\s\p{P}]*[毕畢]|(?<![a-z0-9])over[\s\p{P}]*over)$/iu.exec(normalized)
    const legacy=task.end==='完毕'
    const suffix=finish?.[0] || (legacy && /(?:^|[^a-z0-9])over$/i.test(normalized) ? normalized.slice(-4) :
      legacy && normalized.endsWith('完畢') ? '完畢' : task.end)
    if (!normalized.endsWith(suffix)) {
      if(msg.typed){
        composing=null
        return status('请用「'+task.end+'」结束写入，或用「立即发送」确认发送')
      }
      await streamPart(task,msg,n)
      if(valid(n))status('正在听取 ' + task.name + '，说「立即发送」或「' + task.end + '」结束')
      return
    }
    if (msg.typed) task.send=!task.match?.approximate && !!finish && /^立/u.test(finish[0])
    else if (finish) task.send=task.armed && maySend() && option('named-send')!==false && node('send')?.checked
    composing = null
    const text = quietVoice(normalized.slice(0,-suffix.length).replace(/[\s，,、]+$/u,'').trim())
    const dest = bindings.get(task.name)
    if(streaming && streaming.dest!==dest)await retract(n)
    if(!valid(n))return
    if(!text && !trim(normalized.slice(0,-suffix.length)) && !streaming && !msg.typed &&
       finish && /^立/u.test(finish[0]) && !task.match?.approximate && dest && dest===task.dest){
      if(!task.send || !task.armed || !maySend())return status('指名发送未开启，未发送')
      const sent=await call({...dest,name:task.name,action:'send-draft',namedDraft:true},n)
      if(valid(n))status(sent?'已请求发送 '+task.name+' 的草稿':'没有可安全发送的听写草稿，请检查 '+task.name)
      return
    }
    if(dest!==task.dest || !dest || !text || streaming?.failed){
      await retract(n)
      return status(!text?'没有需要写入的内容':'目标已改变，已取消投送')
    }
    if (task.send) {
      const check = new CustomEvent('tab-dictation:check-wake-send',{cancelable:true,detail:text})
      if (!task.armed || streaming?.armed===false || !maySend() || option('named-send') === false || !node('send')?.checked || document.dispatchEvent(check)){
        await retract(n)
        return status('指名发送未开启或内容需要核对，未写入或发送')
      }
    }
    const item=releaseStream()
    const ok = await call({...dest,action:task.send ? 'send' : 'write',text,
      ...(item?.written?{token:item.token}:{})},n)
    if (!valid(n)) return
    // A named write is confirmed separately from the site's send receipt.
    if (ok === true || ok === 'draft' || ok === 'sent') tone('named')
    if (ok === 'sent') {
      tone('send')
      return status('已发送至 ' + task.name + '（输入框已清空）')
    }
    if (ok === 'draft') return status('找不到唯一可用的发送按钮，已保留草稿')
    if (!ok || ok === 'uncertain') {
      if(bindings.get(task.name)===dest)lost([task.name])
      forget(dest)
      draw()
    }
    if (task.send) return status('未确认发送，不会重试。请核对目标后重新绑定')
    status(ok ? '已写入 ' + task.name + '，未发送' : '未确认写入，不会重试。请核对目标后重新绑定')
  }
  // Text input is a complete transaction. It must never finish an unfinished
  // spoken command, bind to the dashboard, or leave a partial frame behind.
  if(local)sync.typed=text=>{
    const n=epoch
    if(!valid(n))return status('连接已失效，请重新打开测试面板')
    if(typeof text!=='string' || !trim(text) || text.length>2048 || /[\r\n]/.test(text))
      return status('请输入一条完整指令或指名投送')
    const line=trim(text)
    const msg={typed:true,target:'typed-'+id(),start:now()}
    sequence=sequence.then(async()=>{
      if(!valid(n))return
      if(frame || streaming || (composing && now()-composing.at<=30000) ||
        (firstCall && now()-firstCall.at<=12000))return status('请先完成正在听取的指令或指名投送')
      const {name,head,word}=prefix(line,msg,null)
      if(head){
        if(!commandsOn())return status('请启用语音指令')
        const direct=commandHead(word,line,false,msg,null,commandWords())
        if(!direct || parseCommand(trim(direct.body),direct.end).state!=='confirmed')
          return status('请输入完整的指令前缀、命令和执行口令')
      }else{
        if(!namedOn())return status('请启用指名投送')
        if(!name || legacyCommand.test(line))return status('请输入已绑定的输入框名或完整指令')
        if(/[a-z0-9]$/i.test(name) && /^[a-z0-9]/i.test(line.slice(nameLength(line,name))))
          return status('请在输入框名和正文之间留空格')
      }
      await route(text,msg,n)
    }).catch(()=>{if(valid(n))status('未确认执行，请检查目标。不会重试。')})
    return sequence
  }
  if (local) {
    on(document,'tab-dictation:typed-session',e=>{if(e.detail==='open')draw()})
    on(document,'tab-dictation:ready',() => { sync(); draw() })
    on(document,'input',event=>{
      if (['command-prefix','command-end'].includes(event.target?.id)) {
        firstCall = null
        dropFrame()
      }
    })
    on(document,'change',event=>{
      if (event.target?.id === 'command-input' && !commandsOn()) dropFrame()
      if (event.target?.id === 'named-input' && !namedOn()){
        composing=null
        const n=epoch
        sequence=sequence.then(()=>valid(n)&&retract(n)).catch(()=>{})
      }
      if (event.target?.id === 'named-send' && option('named-send') === false){
        if(composing)composing.armed=false
        if(streaming)streaming.armed=false
      }
    })
    on(document,'tab-dictation:wake-log',event => {
      const n = epoch
      if (!valid(n)) return
      let msg
      try { msg = JSON.parse(event.detail) } catch { return }
      if (typeof msg?.target !== 'string' || !msg.target || !Number.isFinite(msg.start) ||
          !Array.isArray(msg.sentences) || !Number.isSafeInteger(msg.finalized) ||
          msg.finalized < 0 || msg.finalized > msg.sentences.length) return
      const token = msg.target + '/' + msg.start
      if(['sensitive','paused','edited','cancelled'].includes(msg.reason)){
        // A delayed normal receipt must never resurrect this protected slice.
        previewVersion++
        seen.set(token,Infinity)
        if(seen.size>1024)seen.delete(seen.keys().next().value)
        sequence=sequence.then(async()=>{
          if(!valid(n))return
          if(composing && sameInput(composing,msg))composing=null
          if(streaming && sameInput(streaming,msg))await retract(n)
        }).catch(()=>{})
        return
      }
      const from = seen.get(token) || 0
      if (msg.finalized <= from) return
      seen.set(token,msg.finalized)
      if (seen.size > 1024) seen.delete(seen.keys().next().value)
      for (let index=from; index<msg.finalized; index++) {
        const raw = msg.sentences[index]
        const flag=msg.voiceFlags?.[index]
        const routed=flag==='block' || flag==='dictate'
        if(routed)previewVersion++
        else if (typeof raw !== 'string' || !raw || raw.length > 2048) continue
        queued++
        // Earlier sentences may still be awaiting a cross-tab bind. Decide
        // here, in finalization order, before route mutates the open frame.
        sequence = sequence.then(async()=>{
          if (!valid(n) || seen.get(token)===Infinity) return
          if(routed){
            composing=firstCall=null
            if(frame)dropFrame()
            try { if(streaming)await retract(n) }
            finally {
              if(valid(n) && seen.get(token)!==Infinity)
                onDecision?.(msg,index,flag!=='dictate' || typeof raw!=='string' || !trim(raw) || raw.length>2048)
            }
            return
          }
          const line=trim(raw)
          const draft=composing && now()-composing.at<=30000 ? composing : null
          const {head,name}=prefix(line,msg,draft)
          const interrupted=draft && !sameInput(draft,msg) && !head
          if(streaming && (frame || head || interrupted || msg.radioIndices?.includes(index) ||
             legacyCommand.test(line) || !namedOn() || !sameInput(streaming,msg) ||
             streaming.dest!==bindings.get(draft?.name||name)))await retract(n)
          if(!valid(n))return
          if(interrupted){
            composing=null
            onDecision?.(msg,index,true)
            return status('输入目标已变更，已取消投送')
          }
          // Preserve receipt indices without executing local radio content.
          if (msg.radioIndices?.includes(index)) {
            onDecision?.(msg,index,true)
            return
          }
          const suppress = claimed(trim(raw),msg)
          onDecision?.(msg,index,suppress)
          const previous = firstCall
          if (suppress) await route(raw,msg,n)
          if (firstCall===previous) firstCall = null
        }).catch(()=>{ if (valid(n)) status('无法写入，请重新绑定') })
          .finally(()=>{ if (epoch===n) queued-- })
      }
    })
    on(document,'click',event => {
      if (!event.isTrusted) return
      if (event.target === node('chat-clear')) return node('chat')?.replaceChildren()
      if (event.target !== node('clear') || !valid(epoch)) return
      const all = [...bindings.values()]
      reset(true)
      if(all.length)tone('disconnect')
      all.forEach(forget)
      status('已清除全部唤醒词')
    },true)
  }
  const busyForSwap=()=>!!(receiving || queued || pending || managing || writing || frame || streaming ||
    (firstCall && now()-firstCall.at<=12000) || (composing && now()-composing.at<=30000) ||
    [...fields.values()].some(dest=>dest.clicked || dest.draft))
  hot?.guard?.(()=>!busyForSwap())
  hot?.dispose(data=>{
    if(data && !hot.production) {
      // Transfer only document-local handles and replay cursors, never
      // an open command or an unconfirmed write into the next instance.
      data.preferredNames=preferred
      data.wakeRoutes=key && !busyForSwap() ? {key,page:pageId(),href:location.href,
        fields:new Map(fields),bindings:new Map(bindings),seen:new Map(seen),received:new Set(received),version} : null
    }
    disposed = true
    sync()
    badges?.dispose?.()
  })
  return sync
}

// Closed shadow UI outside the editor, with one badge for all its aliases.
function wakeBadges(fields,unchanged,manage,idleFields,activateLabel) {
  const overlays=new Map()
  let raf=0, nextCheck=0, settled=0, disposed=false
  // Scroll events are captured for nested chat panes as well as the page.
  // Do not interrupt a rename, a scrolling textarea or the fixed live toast.
  function scrolling(event){
    if(!overlays.size || overlays.has(event.target) || event.target?.isContentEditable)return
    if(!settled){
      if(raf)cancelAnimationFrame(raf)
      raf=0
      for(const item of overlays.values())item.suspend()
    }
    clearTimeout(settled)
    settled=setTimeout(()=>{
      settled=0
      nextCheck=0
      if(!disposed && overlays.size && !raf)raf=requestAnimationFrame(update)
    },120)
  }
  window.addEventListener('scroll',scrolling,{capture:true,passive:true})
  window.visualViewport?.addEventListener('scroll',scrolling,{passive:true})
  function dispose(){
    disposed=true
    window.removeEventListener('scroll',scrolling,true)
    window.visualViewport?.removeEventListener('scroll',scrolling)
    clearTimeout(settled)
    if(raf)cancelAnimationFrame(raf)
    for(const item of overlays.values())item.remove()
    overlays.clear()
  }
  // A visible editor can fill the entire viewport. Prefer the outside edges,
  // then move along the viewport edge instead of hiding the name.
  function position(r,width,view,occupied,editors) {
    const left=x=>Math.max(view.left,Math.min(view.right-width,x))
    const top=y=>Math.max(view.top,Math.min(view.bottom-24,y))
    const overlaps=(x,y,b)=>x<b.right+1 && x+width+1>b.left && y<b.bottom+1 && y+25>b.top
    const below=r.bottom+2, above=r.top-26
    const x=left(r.left), y=top(below+24<=view.bottom?below:above)
    const outside=[[x,below],[x,above],[r.right+2,top(r.top)],[r.left-width-2,top(r.top)]]
    for(const [a,b] of outside){
      if(left(a)===a && top(b)===b && !occupied.some(box=>overlaps(a,b,box)) &&
          !editors.some(box=>overlaps(a,b,box)))return [a,b]
    }
    // Pack adjacent tags into free horizontal gaps, including for tall
    // editors where the only usable space is inside the editor itself.
    for(let step=0;step<=occupied.length;step++){
      for(const row of new Set([top(y+step*26),top(y-step*26)])){
        const blocks=occupied.filter(box=>row<box.bottom+1 && row+25>box.top)
        const xs=[x,left(r.right-width),...blocks.flatMap(box=>[left(box.right+2),left(box.left-width-2)])]
        const free=xs.find(col=>!blocks.some(box=>overlaps(col,row,box)))
        if(free!==undefined)return [free,row]
      }
    }
    return [x,y]
  }
  function overlay(el,items) {
    const host=document.createElement('div')
    for(const attr of ['data-otoji-bound','data-no-dictation','data-no-reading','data-private'])host.setAttribute(attr,'')
    host.style.cssText='all:initial!important;position:fixed!important;z-index:2147483646!important;width:max-content!important;max-width:min(240px,96vw)!important;height:24px!important;pointer-events:none!important;visibility:hidden!important'
    const root=host.attachShadow({mode:'closed'})
    function add(parent,tag,id,text) {
      const node=document.createElement(tag)
      if(id)node.id=id
      if(tag==='button')node.type='button'
      if(text)node.textContent=text
      parent.append(node)
      return node
    }
    add(root,'style','',`
      *{box-sizing:border-box;pointer-events:auto;font:13px/1.4 system-ui,sans-serif;color:#14382c}
      button,input{border:1px solid #c0d9ce;border-radius:7px;background:white;padding:4px 7px;min-width:0}
      button{cursor:pointer;white-space:nowrap}
      button:hover,button:focus-visible{background:#dcf3e7}
      #td-bound-icon{display:flex;align-items:center;gap:4px;padding:1px 8px 1px 1px;max-width:100%;height:24px;border-radius:14px;box-shadow:0 1px 4px #122c2026}
      #td-bound-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none;font:600 12px/1.3 system-ui,sans-serif}
      img{display:block;flex:none;width:20px;height:20px;pointer-events:none}
      section{position:absolute;background:#fff;border:1px solid #c0d9ce;border-radius:10px;box-shadow:0 4px 16px #17372a2b;padding:6px;width:min(272px,94vw);overflow:auto;overscroll-behavior:contain}
      div{display:flex;align-items:center;gap:4px;padding:3px}
      [hidden]{display:none!important}
      span,input{flex:1;min-width:0;overflow-wrap:anywhere}
      #td-bound-remove,output{color:#963925}
    `)
    const icon=add(root,'button','td-bound-icon')
    icon.setAttribute('aria-label','管理 OTOJI 唤醒词')
    const image=add(icon,'img')
    image.alt='音'
    image.src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAjgSURBVGhD7ZgLjF1FGYD//585r7n3PGfOOb23tasLltIi9oFVLKVP+kKgLCh9U2ntQ9pCte/SLtqWFoECpa3V0opWUkFCosQYQYNRQRN8hhCtCUgkEUPQAFGMUan5755d7x62ZdvYxMT7JSebe2bmn/n/+V9nAVq0aNGiRYv/Q2IAeC8AYHmg30j5YSJaAQD18tBZh4hWCqITRPQsES0qj/cHIrqhkPFnIvpEefxsUyNCPjwfgJ8zUQIJ8XvdMiTAuPKEswoi7v+PAvjj8ng/8AnxV01G2FgaP3P3fAccIcSVRLSOiG4mot8R0RuE+A0i6gSASnlBHzhENJuIFiDiLlZAIH6FiDYJxGNE+BQRHkfEneWF/y3YOilvSEQvd1ux8On55cmMEDABAHTp9RBE/FLDAIQ/EIhfRcQ7EfE2Ivwby0TEh3h5ad0ZwVnnHAFwBSJ+jQjfbLr+F4noFgkwhl2jvJDpsiqt5wxGRDcR0S8baxG/CQDn9Z5Lq4noH03yVzaPnw6yW3si2twksPthK20AgKHlQ5RQRPQmIj7BGYcInyai54hoYXkix0KT/FeJ6CUi+nh5Xr/IsmxrnpvZxU+LfRIRv0OELxDR7wHgIgBoR8TDhTUfBQCvJIYPtajLvfBH5bGC89hAiLi9UOA6IcQUAMgBwC1P7jfGmANpqldorZvdQhPhb4hoLj/8G7sCsGE1ABjcNJchQvx5oeATpbEpiPit3rcKS0tzzow8z99jTLI1TdP1Wus9aZoO4PcC8QEifB27rP1uABhRbP4vIcQ1ZTkMEXKm4oDcz26JiPcT4g97Do34DBH9s/j9TFtbW1SWcTqQ1voDxphHU603GGO2JEmyz2j9gDFmJGJPAVvTmEx4nIheIYI5HORFatxDiI/zQQFgABEtJaLXC7cAROCUyzLYDUcj4sGu3/iyUmrkoEG1eSZJtoVhuCQMQ25b+g9bWmu9wiTJ7lTrnanWG7VODiVJ4zbO6Upx9EcAuAARP19s/CoRclA2uQJ2/32uEN24QUZrPctxnN2Fjw8p1vy1iKkGbW1tbhRFu3zff9j33Yu73/cbrfVErfVnTZIczLLssqahYQLxy0T4fLHxX4qYeI0Qn0cEtuYqy6IlALAbEe/rrqpKqQGVSmW71vrGtra2EXmeZ4j4MyJ8zbKsUbVabSjvG0URx92sKIoO+r6vPc87qpR6f9MZ+k+9nk0Jw5B9fQ4RfrfJwi9xVioqKmeqUaNHj1bDhg1L2tvbB9fr9eX1er3HcpZlDXdd92AYhtcaY0blWk8Iw3AUIr5RpONl7e3tYZIkY+I4Xh7H0ZEwDG+OoujKarU6znXtL7KY3qc7OZz7OZDOB4CthPiH7oMj4mNCQMOXC4wQMBERv8CFKsuyuWma3s+HzDLT2TZw4EyODVvKw77vX26MGccPW7pWq40SAqYRNqruWwBwLmc8pVQtiqLr4zieHQXBI0EQXGfb9i22bV/RtO8psREbxabHpznQAGB4MV6TEj7ESiLiEc5ARPT3wu+fNCZZbYz5VGHRhUKIfewCaZpOjeN4bJokU2u12ug4DubEcTxDSskBf0IIcUee54s9z9uBAm+zhNhnWdbIKIrGK+VuVMrdWzpn33AAua47l32aW17OFM3jXJAaBaehJL7A44UrNZRlESdOnMAgCMYg4gEAGMjrjDGXZlk2pVKpTBFC7BJC7KhWq1dJKZc11iI+3rRNAAAdQuBRx3GmcexVlPopdHZS05y+McbMTNOUv5b6aqI+yJsJAZOKL7Ne7xHxT2EYdvi+fzEi3m5Z1gUmSbZorT/Nk6SUy/k2hYCexCAAphZx9WyTvG5UHAQbPc+70fO8b3fXo1MSRdGCMAyPld8zRSPGlubAjbk4ISJf7cTu1CmlvMSyrANSyovyPB9ukuRolmWzAGCtEOL2skwhREehwPGTfQfYUj7o+/4hXa1y33Vq2Od8v/Lrvvqaog7wZi8SYXf1ZMvfSoSvNHp6Ie4CgPfV6/V3aa1/kqbxWADg1nttlmXzfd/vFYyI+JlC5m/ZRs1jBdfbtn00CPwnPM8bVB58G5wFlFJPep7zyfIYu0Vx4KcR8XNcgIQAbiESIlrMCnA24blpmo7N85wz1CEiWp7n+QWcFpVS+6SUXMn5w4Y/it4qFHiqtB0rs1pKcTgIgqmO43x/0KBBbzNqX5DnOdtdx9njum6vlhcRjxYKPGIDDBVCsGsAEcy1pTzked6YujEj0zT9aLFkg+vaBwYOHHihMeYjXKDCMJxg23anEHgfEdyMiPcQ4tcBYHKxhit0ByvuWNbdea4nKqUWCCG4FvQP27avcV13rVJqiW3bmzidsbs2YgDxF9xGAMAlADBDCNwDANdyD6WT5CGt40e4qBHAegLYVq/XRwRB9WgURZcbE8/QWk8yxoz3fX+BZVk7pZSdUjba6PV8w0KI/ZbVyFBX8y0OHjxgmG3LzpN97Z0M6br2Ya2jq3y/Mt+27XVSys1SynVS0jZWhDd1HIt7mkbgxXG8P0mSx9I0XUUEqxGxx2K2bXc4tv0QK5FlerKJ45l8I5xakyTp4Art+/6iIGjUhulcCNM4nsYZsVp1xxXpWPU64TvhOM65nuM8GEXRvCiKNlWr1bG2bQ9xXbetUqlwzzIvDIN7wzC8OgzDNcXGo6WUR0TXhr0QQkwTQhxTyllcq9XGpWk6XWs9mZ8sSy5L03h6kiTXGhONNya6dMAAMyMIgo8JIR7m5rEsr18oZY3yPPdwEFRWBUGwMgiC2aHvrwmC4J4wDA8GQXBnGIa7i/zMrfERIripLKcJ/oLbK4S4t+K6s7XWE7hZzHM9Ic/1JK7W7F5x7M90HOf2oiW/sCzktPA8r+553q1Kqc2VSmVytVo9v1qtDq1WqyuUUossohsQ8S7uh/gDp7y+LwTAZdwMCsS9lhB3cyxYlrXDsqw7hBAHEXEfESw7bbc5FUqpEUqppa7rcmO1rYiFLUTArfOZXTFABgCXEsBsAlgoADoKI/A/FFq0aNGiRYsW/9P8G3GLqBB6EnNAAAAAAElFTkSuQmCC'
    const names=items.map(([,dest])=>dest.name).join(' · ')
    const idle=items[0][1].idle
    add(icon,'span','td-bound-label',names)
    if(idle)icon.title='点击开启 OTOJI 麦克风'
    icon.setAttribute('aria-label',(idle?'开启 OTOJI 麦克风 ':'管理 OTOJI 唤醒词 ')+names)
    const menu=add(root,'section')
    const notice=add(menu,'output')
    notice.setAttribute('role','status')
    let timer
    const show=open=>{
      clearTimeout(timer)
      host.style.setProperty('z-index',open?'2147483647':'2147483646','important')
      menu.hidden=idle||!open
      if(!idle)icon.setAttribute('aria-expanded',String(open))
    }
    show(false)
    host.onmouseenter=()=>show(true)
    host.onmouseleave=()=>{timer=setTimeout(()=>{if(!root.activeElement)show(false)},160)}
    root.addEventListener('focusin',()=>show(true))
    root.addEventListener('focusout',()=>queueMicrotask(()=>{if(!root.activeElement&&!host.matches(':hover'))show(false)}))
    root.addEventListener('keydown',e=>{
      e.stopPropagation()
      if(e.key==='Escape'){root.activeElement?.blur();show(false)}
    })
    icon.onclick=e=>{
      if(!e.isTrusted || !host.isConnected)return
      activateLabel(el,items[0][1])
      if(!idle)show(true)
    }
    if(!idle)for(const [i,[ref,dest]] of items.entries()){
      const suffix=i?'-'+i:''
      const row=add(menu,'div')
      add(row,'span','td-bound-name'+suffix,dest.name)
      const rename=add(row,'button','td-bound-rename'+suffix,'改名')
      const remove=add(row,'button','td-bound-remove'+suffix,'解绑')
      const edit=add(menu,'div')
      edit.hidden=true
      const input=add(edit,'input','td-bound-input'+suffix)
      input.setAttribute('aria-label','新唤醒词')
      input.autocomplete='off'
      const save=add(edit,'button','td-bound-save'+suffix,'保存')
      const cancel=add(edit,'button',null,'取消')
      rename.onclick=e=>{
        if(!e.isTrusted)return
        row.hidden=true
        edit.hidden=false
        input.value=dest.name
        input.focus()
        input.select()
      }
      cancel.onclick=e=>{if(e.isTrusted){edit.hidden=true;row.hidden=false;rename.focus()}}
      async function change(e,action){
        if(!e.isTrusted||!host.isConnected||fields.get(ref)!==dest)return
        notice.textContent='处理中…'
        try{
          await manage(action,action==='rename'?input.value:dest.name,el,ref)
          notice.textContent=''
        }catch(error){notice.textContent=error.message}
      }
      remove.onclick=e=>change(e,'unbind')
      save.onclick=e=>change(e,'rename')
      input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)void change(e,'rename')}
    }
    document.documentElement.append(host)
    let clipped=false, prior=''
    const visible=typeof IntersectionObserver==='function'?new IntersectionObserver(([entry])=>{
      clipped=!entry.isIntersecting
    }):null
    visible?.observe(el)
    return {items,suspend(){
      if(root.activeElement)return
      show(false)
      prior=''
      host.style.setProperty('visibility','hidden','important')
    },remove(){visible?.disconnect();clearTimeout(timer);host.remove()},place(r,view,occupied,editors){
      if(!host.isConnected)document.documentElement.append(host)
      const hide=clipped||!r.width||!r.height||r.right<=view.left||r.left>=view.right||
        r.bottom<=view.top||r.top>=view.bottom
      const width=host.offsetWidth
      const [x,y]=hide?[0,0]:position(r,width,view,occupied,editors)
      if(!hide)occupied.push({left:x,right:x+width,top:y,bottom:y+24})
      const pos=[hide,x,y,view.left,view.right,view.top,view.bottom].join()
      if(pos===prior)return
      prior=pos
      host.style.setProperty('visibility',hide?'hidden':'visible','important')
      host.style.setProperty('left',x+'px','important')
      host.style.setProperty('top',y+'px','important')
      menu.style.left=Math.max(view.left-x,Math.min(0,view.right-x-272))+'px'
      const up=y>(view.top+view.bottom)/2
      menu.style.bottom=up?'100%':'auto'
      menu.style.top=up?'auto':'100%'
      menu.style.maxHeight=(up?y-view.top:view.bottom-y-24)+'px'
    }}
  }
  function refresh(){
    if(disposed)return
    const groups=new Map()
    for(const [ref,dest] of fields){
      if(!dest.name||!unchanged(dest))continue
      if(!groups.has(dest.el))groups.set(dest.el,[])
      groups.get(dest.el).push([ref,dest])
    }
    for(const [el,item] of idleFields){
      if(!groups.has(el) && unchanged(item))groups.set(el,[[item,item]])
    }
    for(const [el,item] of overlays){
      const group=groups.get(el)
      if(group?.length===item.items.length&&group.every(([ref],i)=>item.items[i][0]===ref))continue
      item.remove()
      overlays.delete(el)
    }
    for(const [el,items] of groups)if(!overlays.has(el))overlays.set(el,overlay(el,items))
    if(!settled&&!raf&&overlays.size)raf=requestAnimationFrame(update)
  }
  function update(time){
    if(time>=nextCheck){nextCheck=time+400;refresh()}
    const viewport=window.visualViewport
    const left=viewport?.offsetLeft||0, top=viewport?.offsetTop||0
    const view={left,top,right:left+(viewport?.width||innerWidth),bottom:top+(viewport?.height||innerHeight)}
    const editors=Array.from(overlays.keys(),el=>el.getBoundingClientRect())
    const occupied=typeof badge!=='undefined'&&badge?.isConnected?[badge.getBoundingClientRect()]:[]
    let index=0
    for(const item of overlays.values())item.place(editors[index++],view,occupied,editors)
    raf=overlays.size?requestAnimationFrame(update):0
  }
  return {refresh,dispose}
}
