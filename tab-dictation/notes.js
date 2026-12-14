import * as Y from 'yjs'

// Persist visible text only. Session IDs, revision history, destinations,
// deleted text and microphone data never enter the notebook snapshot.
export function notebook(doc = new Y.Doc()) {
  const body=doc.getText('notes')
  const edited=doc.getMap('edited')
  const manual={}
  const undo=new Y.UndoManager(body,{trackedOrigins:new Set([manual])})
  function runs(){
    let pos=0
    return body.toDelta().map(({insert,attributes})=>{
      const from=pos
      pos+=insert.length
      return {id:attributes?.source,from,to:pos,text:insert}
    })
  }
  function change(from,to,insert){
    const parts=runs()
    doc.transact(()=>{
      for(const r of parts){
        if(r.id && r.from<to && r.to>from)edited.set(r.id,true)
      }
      if(to>from)body.delete(from,to-from)
      if(insert)body.insert(from,insert,{source:null})
    },manual)
  }
  const seen=new Map()
  function revise(items){
    if(seen.size>items.length) {
      const ids=new Set(items.map(item=>item.id))
      for(const key of seen.keys())if(!ids.has(key) && !edited.has(key)){
        const part=runs().find(item=>item.id===key)
        if(part)body.delete(part.from,part.to-part.from)
        seen.delete(key)
      }
    }
    const pending=items.filter(item=>seen.get(item.id)!==item.text && !edited.has(item.id))
    if(!pending.length)return
    doc.transact(()=>{
      const parts=runs()
      const positions=new Map(parts.map(r=>[r.id,r]))
      const changed=new Set(pending)
      let anchor=body.length
      for(let i=items.length-1;i>=0;i--){
        const item=items[i], old=positions.get(item.id)
        if(old)anchor=old.from
        if(!changed.has(item))continue
        if(old)body.delete(old.from,old.to-old.from)
        if(item.text)body.insert(anchor,item.text,{source:item.id})
        seen.set(item.id,item.text)
      }
    },'speech')
  }
  function reset(){
    doc.transact(()=>{body.delete(0,body.length);edited.clear()},'clear')
    seen.clear()
    undo.clear()
  }
  return {body,runs,change,revise,reset,undo}
}

function diff(before,after,caret=after.length){
  let a=0,b=before.length,c=after.length
  while(a<b && a<c && a<caret && before[a]===after[a])a++
  while(b>a && c>a && before[b-1]===after[c-1]){b--;c--}
  if(a && /[\uD800-\uDBFF]/.test(before[a-1]))a--
  if(b<before.length && /[\uDC00-\uDFFF]/.test(before[b])){b++;c++}
  return [a,b,after.slice(a,c)]
}

export function mount(history,listen,signal){
  const field=document.getElementById('notes')
  if(!field)return
  const key='otoji.notes.v1'
  const fresh=!history.notebook
  const book=history.notebook??=notebook()
  const status=document.getElementById('notes-storage')
  let saved
  function failed(){
    if(status)status.textContent='本机保存失败，请复制笔记后再刷新。'
  }
  try {
    saved=localStorage.getItem(key)||''
    if(fresh && saved){
      book.body.insert(0,saved)
      history.notePrefix=saved
    }
  }catch{failed()}
  function save(value){
    if(saved===value)return
    try {
      if(value)localStorage.setItem(key,value)
      else localStorage.removeItem(key)
      saved=value
      if(status)status.textContent='笔记自动保存到此浏览器，清空时删除。'
    }catch{failed()}
  }
  const mirror=document.getElementById('notes-mirror')
  const toggle=document.getElementById('notes-mode')
  const panel=field.closest('.log-panel')
  const copy=document.getElementById('notes-copy')
  const labels=new Map()
  let composing=false,dirty=true,waiting
  function paint(){
    if(composing)return
    const value=book.body.toString()
    if(field.value!==value){
      const [from,to,text]=diff(field.value,value)
      const pinned=field.scrollHeight-field.clientHeight-field.scrollTop<20 && document.activeElement!==field
      const top=field.scrollTop
      field.setRangeText(text,from,to,'preserve')
      field.scrollTop=pinned?field.scrollHeight:top
    }
    dirty=true
    copy.disabled=!value
    save(value)
  }
  function input(){
    if(composing)return
    const before=book.body.toString()
    if(before!==field.value)book.change(...diff(before,field.value,field.selectionStart))
    paint()
  }
  listen(field,'compositionstart',()=>{composing=true})
  listen(field,'compositionend',()=>{
    composing=false
    input()
    if(waiting)sync(waiting)
  })
  listen(field,'input',input)
  listen(field,'keydown',e=>{
    if(composing || !(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase()!=='z')return
    e.preventDefault()
    if(e.shiftKey)book.undo.redo()
    else book.undo.undo()
    paint()
  })
  listen(toggle,'click',()=>{
    history.notesDetail=!history.notesDetail
    mode()
  })
  function mode(){
    panel.classList.toggle('details',!!history.notesDetail)
    toggle.textContent=history.notesDetail?'笔记':'详情'
    toggle.setAttribute('aria-pressed',String(!!history.notesDetail))
  }
  listen(copy,'click',async event=>{
    if(!event.isTrusted || !field.value)return
    let message='已复制笔记。'
    try {await navigator.clipboard.writeText(field.value)} catch {message='无法复制，请手动选择文字。'}
    if(!signal.aborted)document.getElementById('log-notice').textContent=message
  })
  // Mirror only on hover. Use native textarea selection, keyboard and IME.
  listen(field,'pointermove',event=>{
    if(event.pointerType==='touch')return
    if(dirty || mirror.offsetWidth!==field.clientWidth){
      mirror.style.width=field.clientWidth+'px'
      mirror.replaceChildren()
      for(const run of book.runs()){
        const span=document.createElement('span')
        span.textContent=run.text
        span.dataset.tip=labels.get(run.id)||''
        mirror.append(span)
      }
      dirty=false
    }
    const rect=field.getBoundingClientRect(), base=mirror.getBoundingClientRect()
    const x=base.left+event.clientX-rect.left, y=base.top+event.clientY-rect.top+field.scrollTop
    let tip=''
    for(const span of mirror.children){
      if([...span.getClientRects()].some(r=>x>=r.left && x<r.right && y>=r.top && y<r.bottom)){
        tip=span.dataset.tip
        break
      }
    }
    if(field.title!==tip)field.title=tip
  })
  function sync(entries){
    if(composing){waiting=entries;return}
    waiting=null
    const items=[]
    let previous=history.notePrefix||''
    labels.clear()
    for(const entry of entries){
      for(let i=0;i<entry.sentences.length;i++){
        const id=entry.key+'/'+i
        const raw=entry.sentences[i]
        const gap=/[A-Za-z0-9.,!?:;%)\]]$/.test(previous) && /^[A-Za-z0-9(\[]/.test(raw)
        labels.set(id,entry.tip)
        items.push({id,text:(gap?' ':'')+raw})
        previous=raw
      }
    }
    book.revise(items)
    paint()
  }
  mode()
  paint()
  return {sync,clear(){waiting=null;history.notePrefix='';book.reset();labels.clear();mirror.replaceChildren();paint()}}
}
if(typeof window!=='undefined')window.otojiNotes={mount}
