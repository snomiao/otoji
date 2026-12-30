import * as Y from 'yjs'

// Preserve finalized speech separately from editable notes. No session IDs,
// destinations, manual edit history or audio enter the original journal.
export function notebook(doc = new Y.Doc()) {
  const body=doc.getText('notes')
  const edited=doc.getMap('edited')
  const generations=doc.getMap('generations')
  const manual={}
  const undo=new Y.UndoManager(body,{trackedOrigins:new Set([manual])})
  function runs(){
    let pos=0
    return body.toDelta().map(({insert,attributes})=>{
      const from=pos
      pos+=insert.length
      const source=attributes?.source
      // Earlier, manually edited copies are plain notes, even after undo.
      const id=source && attributes.generation===generations.get(source) ? source : undefined
      return {id,from,to:pos,text:insert}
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
  const seen=new Map(), originals=new Map(), written=new Map()
  function revise(items,spaceWords=false){
    const current=new Map(),changes=new Map()
    for(const {id,text,raw=text} of items){
      current.set(id,text)
      if(seen.get(id)!==text && (!edited.has(id) || (text && raw!==originals.get(id))))
        changes.set(id,text)
      if(text)originals.set(id,raw)
    }
    for(const id of seen.keys()){
      if(!current.has(id)){
        if(!edited.has(id))changes.set(id,'')
        seen.delete(id)
      }
    }
    if(!changes.size)return

    // Snapshot order can change as late ASR intervals arrive. Only a revision
    // may replace an existing run. New text always follows the actual Y.Text
    // tail, including pasted text and any manually inserted line breaks.
    function spaced(left,text){
      return spaceWords && /[A-Za-z0-9.,!?:;%)\]]$/.test(left) && /^[A-Za-z0-9(\[]/.test(text)
        ? ' '+text : text
    }
    const parts=runs()
    const intact=new Set(parts.filter(r=>r.id && written.get(r.id)===r.text).map(r=>r.id))
    doc.transact(()=>{
      for(const [id,text] of changes){
        if(!edited.has(id) && (!written.has(id) || intact.has(id)))continue
        // Fork only on changed speech. Repainting, changing filters and
        // repeated snapshots must never resurrect an edited sentence.
        if(!text){changes.delete(id);continue}
        generations.set(id,(generations.get(id)||0)+1)
        edited.delete(id)
        intact.delete(id)
      }
      const attributes=id=>({source:id,generation:generations.get(id)??null})
      let left='',shift=0
      for(const run of parts){
        if(!changes.has(run.id) || !intact.has(run.id)){
          left=run.text
          continue
        }
        const from=run.from+shift
        const text=spaced(left,changes.get(run.id))
        body.delete(from,run.text.length)
        if(text){
          body.insert(from,text,attributes(run.id))
          written.set(run.id,text)
        }else written.delete(run.id)
        shift+=text.length-run.text.length
        if(text)left=text
        changes.delete(run.id)
      }
      for(const [id,raw] of changes){
        if(!raw)continue
        const text=spaced(left,raw)
        body.insert(body.length,text,attributes(id))
        written.set(id,text)
        left=text
      }
    },'speech')
    seen.clear()
    for(const [id,text] of current)seen.set(id,text)
  }
  // One timestamp pair belongs to the whole speech interval. Never infer
  // sentence boundaries from character counts or search for repeated text.
  const journal=[], recorded=new Set()
  let pending=[]
  function record(entries){
    pending=[]
    for(const entry of entries){
      const {key,speechStart,speechEnd,sentences}=entry
      const start=Number.isFinite(speechStart)?speechStart:entry.start
      const timed=Number.isFinite(speechStart) && Number.isFinite(speechEnd) && speechEnd>speechStart
      const end=timed?speechEnd:null
      if(!entry.done && !entry.stopped){pending.push({start,end});continue}
      if(recorded.has(key) || !Number.isFinite(start))continue
      let text=''
      const ids=[]
      for(const [i,part] of sentences.entries()){
        if(!part)continue
        const id=key+'/'+i
        ids.push({id,generation:generations.get(id)})
        if(/[A-Za-z0-9.,!?:;%)\]]$/.test(text) && /^[A-Za-z0-9(\[]/.test(part))text+=' '
        text+=part
      }
      if(!text.trim())continue
      recorded.add(key)
      journal.push({row:Object.freeze({start,end,text}),ids:timed && entry.done && !entry.skipped ? ids : []})
    }
  }
  function anchors(){
    const byID=new Map()
    for(const r of runs()){
      if(r.id)byID.set(r.id,byID.has(r.id)?null:r)
    }
    return journal.map(({row,ids})=>{
      let from,to,text=''
      for(const {id,generation} of ids){
        const r=byID.get(id)
        if(!r || edited.has(id) || generation!==generations.get(id) || r.text!==written.get(id) ||
            (to!==undefined && r.from!==to))return row
        from??=r.from
        to=r.to
        text+=r.text
      }
      if(text===' '+row.text)return {...row,from:from+1,space:true}
      return text===row.text ? {...row,from} : row
    })
  }
  const originalsView=()=>Object.freeze(journal.map(({row})=>row))
  function restore(value,rows){
    if(body.length || journal.length)throw Error('仅空白笔记可恢复')
    body.insert(0,value)
    if(!Array.isArray(rows))return
    for(const item of rows){
      if(!item || !Number.isFinite(item.start) || typeof item.text!=='string' || !item.text.trim())continue
      const {start,end,text,from}=item
      const ids=[]
      if(Number.isFinite(end) && end>start && Number.isSafeInteger(from) && from>=0 && value.slice(from,from+text.length)===text){
        const id='saved/'+journal.length
        const gap=Number(item.space===true && value[from-1]===' ')
        body.format(from-gap,text.length+gap,{source:id})
        written.set(id,value.slice(from-gap,from+text.length))
        ids.push({id})
      }
      journal.push({row:Object.freeze({start,end,text}),ids})
    }
  }
  function patch(start,end,text){
    if(!Number.isFinite(start) || !Number.isFinite(end) || end<=start || typeof text!=='string' || !text.trim())return false
    const overlaps=r=>r.start<end && (r.end==null ? r.start>=start : r.end>start)
    if(pending.some(overlaps))return false
    const rows=anchors().filter(overlaps).sort((a,b)=>a.start-b.start)
    if(!rows.length)return false
    const value=body.toString()
    let to
    for(const [i,row] of rows.entries()){
      if(row.from==null || row.start<start || row.end>end)return false
      if(i && (rows[i-1].end>row.start || row.from<to || value.slice(to,row.from)!==(row.space?' ':'')))return false
      to=row.from+row.text.length
    }
    const from=rows[0].from
    if(value.slice(from,to)===text.trim())return false
    undo.stopCapturing()
    change(from,to,text.trim())
    undo.stopCapturing()
    return true
  }
  function reset(){
    pending=[]
    journal.length=0
    recorded.clear()
    doc.transact(()=>{body.delete(0,body.length);edited.clear();generations.clear()},'clear')
    seen.clear()
    originals.clear()
    written.clear()
    undo.clear()
  }
  return {body,runs,change,revise,reset,undo,record,patch,restore,anchors,originals:originalsView,hasOriginals:()=>!!journal.length}
}

function diff(before,after,caret=after.length){
  let a=0,b=before.length,c=after.length
  while(a<b && a<c && a<caret && before[a]===after[a])a++
  while(b>a && c>a && before[b-1]===after[c-1]){b--;c--}
  if(a && /[\uD800-\uDBFF]/.test(before[a-1]))a--
  if(b<before.length && /[\uDC00-\uDFFF]/.test(before[b])){b++;c++}
  return [a,b,after.slice(a,c)]
}

// Shared with the input projection. Keep source IDs even for empty
// passages so a later ASR correction or disabling filtering restores order.
const filler=/^(?:yeah|yea|yep|uh|um|umm|hmm|mm|oh|ah|the|okay|ok|and|嗯+|唔+|呃+|啊+|哦+|えー|あの)$/u
const affirmative=/^(?:yes|yeah|yep|yea)$/u
const fragment=/^(?:maybe|no|[a-z]|[mh]+|我|你|他|她|它)$/u
const protectedWord=/^(?:no|yes|stop|help|send|over|cancel|otoji|好|是|不|对|對|停|发送|發送|完毕|完畢)$/u
export function quietNotes(items){
  const window=[]
  let count=0,previous
  function omit(p){
    if(!p.omit){p.omit=true;count++}
  }
  const rows=items.map(item=>{
    if(previous && (previous.session!==item.session || item.start-previous.start>15000))window.length=0
    previous=item
    return item.text.split(/(?<=[。！？.!?\n])(?=[^。！？.!?\n])/u).map(text=>{
      const part={text}
      const key=text.trim().replace(/[。！？.!?]+$/u,'').trim().normalize('NFKC').toLowerCase()
      if(!key)return part
      if(key==='the' && /[。！？.!?]\s*$/u.test(text))omit(part)
      // Humming often arrives as one ASR token. Preserve short acknowledgements
      // and never strip these syllables out of ordinary words or quoted speech.
      const hum=/^\s*(?:[嗯唔][\s,，、…~～—-]*){3,}/u.exec(text)?.[0]
      if(hum && /[\s,，、…~～—-]$/u.test(hum) && /[\p{L}\p{N}]/u.test(text.slice(hum.length))){
        count++
        part.text=text.slice(hum.length)
        part.trimmed=true
        return part
      }
      if(hum && /^[\s。！？.!?]*$/u.test(text.slice(hum.length))){
        omit(part)
        return part
      }
      if(/^(?:yeah|uh|um|okay|the|嗯)(?:[\s,，]+(?:yeah|uh|um|okay|the|嗯)){3,}$/u.test(key)){
        omit(part)
        return part
      }
      part.key=key
      part.filler=filler.test(key)
      // A repeated affirmative interleaved with fillers is a common
      // hallucination. Only extend a confirmed run over adjacent fragments.
      part.short=part.filler || affirmative.test(key) || fragment.test(key)
      if(part.short){
        const run=[part]
        for(let i=window.length-1;i>=0 && run.length<6 && window[i].short;i--)run.unshift(window[i])
        if(run.filter(w=>affirmative.test(w.key)).length>=4 && run.some(w=>w.filler && !affirmative.test(w.key))){
          for(const w of run)omit(w)
          part.tail=8
        }else if(window.at(-1)?.tail){
          omit(part)
          part.tail=window.at(-1).tail-1
        }
      }
      window.push(part)
      if(window.length>10)window.shift()
      // Three fillers in a tight burst, or an alternating loop among
      // otherwise sparse speech. Do not blacklist an isolated answer.
      if(part.filler){
        let hits=0,repeats=0
        for(let i=window.length-1;i>=0;i--){
          const w=window[i]
          if(w.filler)hits++
          if(w.key===key)repeats++
          const span=window.length-i
          if((repeats>=3 && hits*2>span) || (hits>=4 && repeats>=2 && hits*3>=2*span)){
            for(let j=i;j<window.length;j++)if(window[j].filler)omit(window[j])
          }
        }
      }
      // Unknown short loops retain the first occurrence. Protect names,
      // numbers, confirmations and whole sentences from fuzzy deletion.
      if(!part.filler && !protectedWord.test(key) && /^(?:[a-z]{1,6}|[\p{Script=Han}]{1,2})$/u.test(key)){
        const same=window.filter(w=>w.key===key)
        if(same.length>=4 && window.indexOf(same.at(-4))>=window.length-7)
          for(const w of same.slice(-3))omit(w)
      }
      return part
    })
  })
  const texts=rows.map((parts,i)=>{
    if(!parts.some(p=>p.omit || p.trimmed))return items[i].text
    const kept=parts.filter(p=>!p.omit).map(p=>p.text).join('')
    return parts[0].omit ? kept.trimStart() : kept
  })
  return {texts,count}
}

export function mount(history,listen,signal){
  const field=document.getElementById('notes')
  if(!field)return
  const key='otoji.notes.v1'
  const fresh=!history.notebook
  const book=history.notebook??=notebook()
  const status=document.getElementById('notes-storage')
  const journalKey='otoji.notes.originals.v1'
  // Retain the baseline across HMR. Another tab may have written to the
  // same profile while this editor was open or while a review was running.
  const saved=history.notesBaseline??={value:'',rows:''}
  function failed(){
    if(status)status.textContent='本机保存失败，请复制笔记后再刷新。'
  }
  if(fresh)try{
    saved.value=localStorage.getItem(key)||''
    saved.rows=localStorage.getItem(journalKey)||''
    history.notePrefix=saved.value
    let rows=[]
    try {if(saved.rows)rows=JSON.parse(saved.rows)}catch{failed()}
    book.restore(saved.value,rows)
  }catch{failed()}
  function unchanged(){
    try{
      if((localStorage.getItem(key)||'')===saved.value && (localStorage.getItem(journalKey)||'')===saved.rows)return true
      if(status)status.textContent='其他标签页已修改笔记，自动保存和回填已暂停。请先复制本页笔记。'
    }catch{failed()}
    return false
  }
  function save(value){
    const rows=book.hasOriginals()?JSON.stringify(book.anchors()):''
    if(saved.value===value && saved.rows===rows)return
    if(!unchanged())return
    try {
      if(rows!==saved.rows){
        if(rows)localStorage.setItem(journalKey,rows)
        else localStorage.removeItem(journalKey)
        saved.rows=rows
      }
      if(value!==saved.value){
        if(value)localStorage.setItem(key,value)
        else localStorage.removeItem(key)
        saved.value=value
      }
      if(status)status.textContent='笔记与听写原稿保存在此浏览器，清空时一起删除。'
    }catch{failed()}
  }
  const mirror=document.getElementById('notes-mirror')
  const toggle=document.getElementById('notes-mode')
  const panel=field.closest('.log-panel')
  const filter=document.getElementById('notes-filter')
  const enabled=document.getElementById('notes-auto')
  const clean=document.getElementById('notes-clean')
  let old=history.notePrefix||''
  let prior=quietNotes([{text:old}])
  let last=[]
  try {history.quietNotes??=localStorage.getItem('otoji.shortFilter')!=='off'}catch{}
  enabled.checked=history.quietNotes!==false
  listen(enabled,'change',()=>{
    history.quietNotes=enabled.checked
    try {localStorage.setItem('otoji.shortFilter',enabled.checked?'on':'off')}catch{}
    sync(last)
  })
  listen(clean,'click',()=>{
    if(!prior.count || composing || !book.body.toString().startsWith(old))return
    book.undo.stopCapturing()
    book.change(0,old.length,prior.texts[0])
    book.undo.stopCapturing()
    document.getElementById('notes-options').hidePopover()
    field.focus()
    paint()
  })
  const copy=document.getElementById('notes-copy')
  const originalButton=document.createElement('button')
  originalButton.type='button'
  originalButton.id='notes-originals'
  originalButton.textContent='原稿'
  originalButton.setAttribute('aria-haspopup','dialog')
  toggle.before(originalButton)
  let dialog
  function showOriginals(){
    if(!book.hasOriginals() || signal.aborted)return
    dialog?.remove()
    dialog=document.createElement('dialog')
    dialog.id='notes-journal'
    dialog.dataset.noDictation=dialog.dataset.noReading=''
    dialog.setAttribute('aria-label','听写原稿')
    dialog.style.cssText='width:min(92vw,48rem);border:1px solid #bed7cb;border-radius:14px;color:inherit'
    const close=document.createElement('button')
    close.type='button'
    close.textContent='关闭'
    close.onclick=()=>dialog.close()
    const title=document.createElement('strong')
    title.textContent='听写原稿 · 只读　'
    const text=document.createElement('textarea')
    text.readOnly=true
    text.setAttribute('aria-label','未修改的听写原文')
    text.style.cssText='display:block;width:100%;box-sizing:border-box;height:55dvh;margin-top:12px;font:inherit;line-height:1.6'
    text.value=book.originals().map(r=>new Date(r.start).toLocaleString()+'　'+r.text).join('\n')
    const current=dialog
    current.onclose=()=>current.remove()
    dialog.append(title,close,text)
    document.body.append(dialog)
    dialog.showModal()
  }
  listen(originalButton,'click',showOriginals)
  signal.addEventListener('abort',()=>{originalButton.remove();dialog?.remove()},{once:true})
  const labels=new Map()
  let composing=false,dirty=true,waiting
  function paint(){
    if(composing)return
    const value=book.body.toString()
    if(field.value!==value){
      const [from,to,text]=diff(field.value,value)
      const tail=field.selectionStart===field.value.length && field.selectionEnd===field.value.length
      const pinned=field.scrollHeight-field.clientHeight-field.scrollTop<20 && (document.activeElement!==field || tail)
      const top=field.scrollTop
      field.setRangeText(text,from,to,tail && to===field.value.length?'end':'preserve')
      field.scrollTop=pinned?field.scrollHeight:top
    }
    dirty=true
    clean.disabled=!prior.count || !value.startsWith(old)
    clean.textContent=clean.disabled?'旧笔记无待清理项':'清理旧笔记 · '+prior.count+' 处'
    originalButton.disabled=!book.hasOriginals()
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
    last=entries
    const items=[]
    labels.clear()
    for(const entry of entries){
      for(let i=0;i<entry.sentences.length;i++){
        const id=entry.key+'/'+i
        const raw=entry.sentences[i]
        labels.set(id,entry.tip)
        items.push({id,text:raw,raw,start:entry.start,session:entry.session})
      }
    }
    if(enabled.checked){
      const {texts,count}=quietNotes(items)
      filter.textContent=count?'已过滤 '+count+' 处 · 笔记与输入':'笔记与语音输入'
      items.forEach((item,i)=>{item.text=texts[i]})
    }else filter.textContent='已关闭 · 笔记与输入'
    book.revise(items,true)
    book.record(entries)
    paint()
    return items
  }
  mode()
  paint()
  function patch(start,end,text){
    if(enabled.checked && typeof text==='string')text=quietNotes([{text}]).texts[0]
    if(signal.aborted || composing || field.value!==book.body.toString() || saved.value!==field.value ||
        !unchanged() || !book.patch(start,end,text))return false
    paint()
    return true
  }
  return {sync,patch,originals:book.originals,hasOriginals:book.hasOriginals,showOriginals,
    clear(){dialog?.remove();waiting=null;history.notePrefix=old='';prior={count:0};book.reset();labels.clear();mirror.replaceChildren();sync([])}}
}
if(typeof window!=='undefined')window.otojiNotes={mount}
