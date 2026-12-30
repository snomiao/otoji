// Private benchmark clips. Keep labels and reference text out of metric/cache IDs.
;(()=>{
  const name='otoji-personal-samples-v1'
  const environments=['家里','办公室','户外']
  const validText=s=>typeof s==='string'&&s.length<=512&&/[\p{L}\p{N}]/u.test(s)
  const validPlace=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=24
  const validPcm=p=>p instanceof Int16Array&&p.length>=8000&&p.length<=160000
  const kindOf=row=>row.kind==='wake'?'wake':'speech'
  const seconds=n=>(n/16000).toFixed(1)+' 秒'
  function open(){
    return new Promise((resolve,reject)=>{
      const request=indexedDB.open(name,1)
      request.onupgradeneeded=()=>{
        const db=request.result
        db.createObjectStore('settings')
        db.createObjectStore('samples',{keyPath:'id'})
        db.createObjectStore('audio')
      }
      request.onerror=()=>reject()
      let blocked=false
      request.onblocked=()=>{blocked=true;reject()}
      request.onsuccess=()=>blocked?request.result.close():resolve(request.result)
    })
  }
  function transaction(db,mode,fn){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(['settings','samples','audio'],mode)
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject()
      const store=key=>tx.objectStore(key)
      try{fn(store('settings'),store('samples'),store('audio'))}
      catch{tx.abort();reject()}
    })
  }
  // Disabled clips and other environments stay on disk until explicitly played.
  async function load(db){
    let place,rows
    const data=new Map()
    await transaction(db,'readonly',(settings,samples,audio)=>{
      const current=settings.get('place')
      const all=samples.getAll()
      all.onsuccess=()=>{
        place=validPlace(current.result)?current.result:environments[0]
        rows=all.result.filter(s=>s && typeof s.id==='string' && validPlace(s.place) &&
          validText(s.reference)).sort((a,b)=>b.at-a.at)
        for(const row of rows)if(row.place===place && row.enabled===true){
          const get=audio.get(row.id)
          get.onsuccess=()=>{if(validPcm(get.result))data.set(row.id,get.result)}
        }
      }
    })
    return {place,rows,data}
  }
  window.otojiPersonalSamples=({root,signal,record,changed=()=>{}})=>{
    function add(parent,tag,text='',cls=''){
      const node=document.createElement(tag)
      if(cls)node.className=cls
      if(text)node.textContent=text
      parent.append(node)
      return node
    }
    function button(parent,text,fn){
      const node=add(parent,'button',text)
      node.type='button'
      node.onclick=event=>{if(event.isTrusted && !node.disabled && !external && !closed)fn()}
      return node
    }
    function input(parent,label,maxLength){
      const field=add(parent,'input')
      field.setAttribute('aria-label',label)
      field.placeholder=label
      field.maxLength=maxLength
      field.autocomplete='off'
      field.size=15
      return field
    }
    const details=add(root,'details')
    details.setAttribute('data-no-dictation','')
    details.setAttribute('data-no-reading','')
    const summary=add(details,'summary','个人样音','polish-heading')
    add(details,'small','最长 10 秒。录音和校对文本保存在此浏览器。勾选用于当前环境的智能路由，远端测试需另行同意。开麦时正常听写仍可能输入或发送你说的话。')
    const controls=add(details,'div','','sample-row')
    add(controls,'span','当前环境')
    const environment=add(controls,'select')
    environment.setAttribute('aria-label','当前环境')
    const custom=button(controls,'新环境',()=>{
      naming=true
      render()
      placeName.focus()
    })
    const kind=add(controls,'select')
    kind.setAttribute('aria-label','样音类型')
    add(kind,'option','日常语句').value='speech'
    add(kind,'option','唤醒词').value='wake'
    const capture=button(controls,'录制样音',start)
    const cancel=button(controls,'取消录制',stop)
    const customBox=add(details,'div')
    const create=add(customBox,'div','','sample-row')
    const placeName=input(create,'环境名称',24)
    button(create,'切换',()=>choose(placeName.value.trim()))
    button(create,'取消',stop)
    const draftBox=add(details,'div')
    const edit=add(draftBox,'div','','sample-row')
    const reference=input(edit,'输入准确的原话',512)
    const review=button(edit,'试听',()=>play(draft))
    const save=button(edit,'保存并启用',persist)
    const discard=button(edit,'放弃',stop)
    const hint=add(details,'small')
    const state=add(details,'small')
    state.setAttribute('role','status')
    const list=add(details,'div')
    let db,channel,external=false,closed=false,writing=true,naming=false,recording,playing,draft
    let place=environments[0],rows=[],data=new Map(),dirty=false
    const busy=()=>!!(recording || playing || writing)
    const visible=()=>rows.filter(row=>row.place===place)
    const selected=()=>visible().filter(row=>data.has(row.id))
    const ids=()=>closed||dirty?[]:selected().map(row=>row.revision||row.id)
    function clips(){
      if(closed||writing||dirty)return []
      return selected().map(row=>({
        id:row.revision||row.id,kind:kindOf(row),reference:row.reference,pcm:data.get(row.id).slice()
      }))
    }
    function render(){
      if(closed)return
      const lock=external || busy() || !db
      const disabled=lock || !!draft || naming
      const shown=visible()
      summary.textContent='个人样音 · '+place+' · 已启用 '+data.size+'/'+shown.length
      environment.replaceChildren()
      for(const p of new Set([...environments,place,...rows.map(row=>row.place)]))add(environment,'option',p).value=p
      environment.value=place
      environment.disabled=custom.disabled=disabled
      kind.disabled=lock || naming
      hint.textContent=kind.value==='wake'?'请单独朗读唤醒词，并按原话校对。':''
      reference.placeholder=kind.value==='wake'?'填写唤醒词':'输入准确的原话'
      capture.textContent=recording?'结束录制':'录制样音'
      capture.disabled=recording?!recording.finish || external:disabled
      cancel.hidden=!recording
      customBox.hidden=!naming
      draftBox.hidden=!draft
      for(const field of create.children)field.disabled=lock
      review.textContent=playing?.row===draft?'停止试听':'试听'
      review.disabled=playing?.row===draft?external:lock
      save.textContent=draft?.id?'保存校对':'保存并启用'
      save.disabled=lock
      reference.disabled=discard.disabled=lock
      list.replaceChildren()
      for(const row of shown){
        const line=add(list,'div','','sample-row')
        const label=add(line,'label')
        const check=add(label,'input')
        check.type='checkbox'
        check.checked=data.has(row.id)
        check.disabled=disabled
        check.onchange=e=>{
          if(!e.isTrusted || check.disabled){check.checked=data.has(row.id);return}
          modify(row,s=>({...s,enabled:check.checked}))
        }
        add(label,'span',row.reference)
        add(line,'small',(kindOf(row)==='wake'?'唤醒词 · ':'')+seconds(row.size))
        const preview=button(line,playing?.row===row?'停止试听':'试听',()=>play(row))
        preview.disabled=playing?.row===row?external:disabled
        button(line,'校对',()=>{
          draft=row
          kind.value=kindOf(row)
          reference.value=row.reference
          render()
          reference.focus()
        }).disabled=disabled
        button(line,'删除',()=>{
          if(confirm('从本浏览器删除这段录音和校对文本？'))modify(row,()=>null)
        }).disabled=disabled
      }
    }
    function notify(){
      if(closed)return
      if(dirty && !busy() && !draft && !naming){dirty=false;refresh();return}
      render()
      changed()
    }
    function clearDraft(){
      draft?.pcm?.fill(0)
      draft=undefined
      naming=false
      placeName.value=reference.value=''
    }
    function stop(){
      const active=!!(recording||playing)
      recording?.abort.abort()
      recording=undefined
      playing?.ctx.close().catch(()=>{})
      playing=undefined
      clearDraft()
      state.textContent=''
      if(active||dirty)notify()
      else render()
    }
    async function refresh(write){
      if(closed)return
      writing=true
      notify()
      try{
        if(write){
          await transaction(db,'readwrite',write)
          channel?.postMessage('reload')
          clearDraft()
        }
        const current=await load(db)
        if(closed)return
        for(const pcm of data.values())pcm.fill(0)
        ;({place,rows,data}=current)
        state.textContent=''
      }catch{
        state.textContent='无法读写个人样音。请检查浏览器存储权限与剩余空间。'
      }finally{
        writing=false
        notify()
      }
    }
    function choose(next){
      if(!validPlace(next)){state.textContent='请填写环境名称。';return}
      refresh(settings=>settings.put(next,'place'))
    }
    environment.onchange=e=>{
      if(e.isTrusted && !environment.disabled)choose(environment.value)
      else environment.value=place
    }
    kind.onchange=render
    function modify(row,update){
      refresh((_,samples,audio)=>{
        const read=samples.get(row.id)
        read.onsuccess=()=>{
          if(!read.result)return
          const next=update(read.result)
          if(next)samples.put(next)
          else{samples.delete(row.id);audio.delete(row.id)}
        }
      })
    }
    function persist(){
      const text=reference.value.trim()
      if(!validText(text)){state.textContent='请填写与录音一致的原话。';reference.focus();return}
      const type=kind.value==='wake'?'wake':'speech'
      if(draft.id){
        const revision=crypto.randomUUID()
        modify(draft,row=>row.reference===text && kindOf(row)===type?row:{...row,reference:text,kind:type,revision})
      }else{
        const id=crypto.randomUUID(),pcm=draft.pcm
        refresh((_,samples,audio)=>{
          samples.add({id,place,at:Date.now(),kind:type,reference:text,size:pcm.length,enabled:true})
          audio.add(pcm,id)
        })
      }
    }
    async function start(){
      if(recording){recording.finish?.();return}
      const job=recording={abort:new AbortController()}
      state.textContent='正在准备录音…'
      notify()
      try{
        const result=await record(job.abort.signal,finish=>{
          if(job!==recording)return
          job.finish=finish
          state.textContent='正在录音，最长 10 秒。'
          render()
        })
        const pcm=result?.pcm||result
        if(recording!==job){pcm?.fill?.(0);return}
        if(!validPcm(pcm)){
          state.textContent='没有可用语音。请录制 0.5 到 10 秒。'
          return
        }
        draft={pcm}
        state.textContent=seconds(pcm.length)+' · 试听后填写原话，保存才会写入本机。'
      }catch{
        if(recording===job)state.textContent='无法录音，请检查麦克风权限。'
      }finally{
        if(recording===job){
          recording=undefined
          notify()
          if(draft)reference.focus()
        }
      }
    }
    async function play(row){
      if(playing){playing.ctx.close().catch(()=>{});playing=undefined;notify();return}
      let job
      try{
        const ctx=new AudioContext()
        job=playing={ctx,row}
        notify()
        await ctx.resume()
        if(job!==playing)return
        let pcm=row.pcm||data.get(row.id)
        if(!pcm)await transaction(db,'readonly',(_,__,audio)=>{
          const read=audio.get(row.id)
          read.onsuccess=()=>{pcm=read.result}
        })
        if(job!==playing)return
        if(!validPcm(pcm))throw Error()
        const node=ctx.createBufferSource()
        node.buffer=ctx.createBuffer(1,pcm.length,16000)
        node.buffer.copyToChannel(Float32Array.from(pcm,x=>x/32768),0)
        node.connect(ctx.destination)
        node.onended=()=>{if(playing===job){playing=undefined;ctx.close().catch(()=>{});notify()}}
        node.start()
      }catch{
        if(job!==playing)return
        playing=undefined
        job?.ctx.close().catch(()=>{})
        state.textContent='无法试听，请检查音频输出。'
        notify()
      }
    }
    function sync(){
      // A different tab may have deleted a sample. Suspend new trials until
      // storage is re-read, but preserve recordings and unfinished corrections.
      if(busy() || draft || naming){dirty=true;changed();return}
      refresh()
    }
    details.addEventListener('toggle',()=>{if(!details.open)stop()})
    signal.addEventListener('abort',()=>{
      closed=true
      stop()
      channel?.close()
      db?.close()
      for(const pcm of data.values())pcm.fill(0)
      data.clear()
      rows=[]
      details.remove()
    },{once:true})
    render()
    open().then(database=>{
      if(closed){database.close();return}
      db=database
      db.onversionchange=()=>{
        db.close()
        db=undefined
        stop()
        data.clear()
        rows=[]
        state.textContent='个人样音存储已变更，请重新打开页面后使用。'
        notify()
      }
      if(typeof BroadcastChannel==='function'){
        channel=new BroadcastChannel(name)
        channel.onmessage=sync
      }
      refresh()
    }).catch(()=>{
      if(closed)return
      writing=false
      state.textContent='无法访问 IndexedDB。请允许本浏览器保存个人样音。'
      notify()
    })
    return {clips,ids,busy,stop,setBusy(value){
      if(external===!!value)return
      external=!!value
      render()
    }}
  }
})()
