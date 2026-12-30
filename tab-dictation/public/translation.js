// Only finalized, non-sensitive sentences enter this browser-only stage.
;(()=>{
  const languages={zh:'中文',en:'英语',ja:'日语',ko:'韩语',fr:'法语',de:'德语',es:'西班牙语',it:'意大利语',pt:'葡萄牙语',ru:'俄语',ar:'阿拉伯语',hi:'印地语',th:'泰语',vi:'越南语',id:'印尼语'}
  const storage='otoji.translation.v1'
  function mount(signal,history){
    const $=id=>document.getElementById(id)
    const enable=$('translate-enable')
    if(!enable)return
    const from=$('translate-from'),to=$('translate-to'),apply=$('translate-apply'),menu=$('translate-menu')
    const status=$('translate-status'),output=$('translation-output'),pane=$('translation-pane')
    const spinners=document.querySelectorAll('.translation-spinner')
    const on=(node,type,fn)=>node.addEventListener(type,fn,{signal})
    const api=window.Translator
    let saved
    try{saved=JSON.parse(localStorage.getItem(storage))}catch{}
    const valid=code=>Object.hasOwn(languages,code)
    for(const select of [from,to]){
      select.replaceChildren()
      for(const [code,name] of Object.entries(languages))select.add(new Option(name,code))
    }
    from.value=valid(saved?.from)?saved.from:'zh'
    to.value=valid(saved?.to)?saved.to:'en'
    const pair=()=>({sourceLanguage:from.value,targetLanguage:to.value})
    const rows=history.translations??=new Map()
    let model,controller,busy=false,loading=false,downloading=false,failed=false,filtered=new Map(),generation=0
    function show(){
      const text=Array.from(rows.values(),r=>r.output).filter(Boolean).join(' ')
      if(output.textContent!==text){output.textContent=text;pane.scrollTop=pane.scrollHeight}
      pane.hidden=!text
    }
    function reflect(){
      const name='Chrome · '+languages[from.value]+' → '+languages[to.value]
      $('translate-name').textContent=name
      const state=requests.size?'running':downloading?'downloading':loading?'loading':
        failed?'error':model?'ready':'disabled'
      const hint={running:'正在翻译',downloading:'正在下载语言包',loading:'正在准备语言包',
        error:'翻译失败',ready:'已加载',disabled:api?'翻译未开启':'当前浏览器未提供 Translator API'}
      const paint=window.TabDictationLocations?.statusIcon
      for(const icon of spinners){
        icon.hidden=!paint && !(requests.size||loading)
        paint?.(icon,state,name+' · '+hint[state])
      }
      apply.textContent=loading?'正在准备…':model?'关闭翻译':'启用翻译'
      apply.disabled=loading||!api||from.value===to.value
      enable.disabled=!api||from.value===to.value
    }
    function save(){
      try{localStorage.setItem(storage,JSON.stringify({from:from.value,to:to.value,on:enable.checked}))}catch{}
    }
    function stop(){
      generation++
      requests.clear()
      controller?.abort()
      controller=null
      model?.destroy?.()
      model=null
      busy=loading=downloading=failed=false
      enable.checked=false
      for(const row of rows.values())row.queued=false
      status.textContent=''
      reflect()
    }
    async function start(restore=false){
      stop()
      if(enable.disabled)return
      const id=generation
      controller=new AbortController()
      const options=pair()
      enable.checked=loading=true
      reflect()
      status.textContent='正在准备 Chrome 翻译…'
      try{
        const state=await api.availability(options)
        if(id!==generation)return
        if(state==='unavailable')throw Error()
        if(restore && state!=='available'){
          stop()
          status.textContent='请点击翻译以准备语言包。'
          return
        }
        const result=await api.create({...options,signal:controller.signal,monitor(m){
          m.addEventListener('downloadprogress',e=>{
            if(id!==generation||!loading)return
            downloading=e.loaded<1
            status.textContent=downloading?'下载语言包 '+Math.round(e.loaded*100)+'%':'正在准备 Chrome 翻译…'
            reflect()
          })
        }})
        if(id!==generation){result.destroy?.();return}
        model=result
        loading=downloading=false
        status.textContent=''
        reflect()
        save()
        drain()
      }catch{
        if(id!==generation)return
        stop()
        failed=true
        reflect()
        status.textContent='无法准备此语言对，请检查 Chrome 语言包或换一组语言。'
        save()
      }
    }
    function changed(){
      stop()
      status.textContent=!api?'当前浏览器未提供 Translator API。':from.value===to.value?'请选择不同语言。':''
      save()
    }
    function toggle(){
      if(model||loading){stop();save()}
      else void start()
    }
    on(enable,'change',toggle)
    on(apply,'click',()=>{toggle();menu.hidePopover?.()})
    on(from,'change',changed)
    on(to,'change',changed)
    on($('translate-swap'),'click',()=>{const old=from.value;from.value=to.value;to.value=old;changed()})
    on($('translation-copy'),'click',async()=>{
      try{await navigator.clipboard.writeText(output.textContent);status.textContent='译文已复制。'}
      catch{status.textContent='请手动选择译文复制。'}
    })
    const requests=new Map()
    function translate(input){
      if(!model)return Promise.reject(Error('Translator not ready'))
      if(requests.has(input))return requests.get(input)
      const id=generation
      const task=model.translate(input,{signal:controller.signal}).then(text=>{
        if(id!==generation || !text?.trim())throw Error('Invalid translation')
        return text.trim()
      }).catch(error=>{
        if(id===generation)failed=true
        throw error
      }).finally(()=>{
        if(requests.get(input)===task){requests.delete(input);reflect()}
      })
      failed=false
      requests.set(input,task)
      reflect()
      return task
    }
    async function drain(){
      if(!model||busy)return
      const id=generation
      for(const [key,row] of rows){
        if(!row.queued || row.pending)continue
        row.queued=false
        const input=row.input
        busy=true
        reflect()
        try{
          const result=await translate(input)
          if(id!==generation)return
          if(rows.get(key)===row && row.input===input && !row.pending){
            row.output=result
            status.textContent=''
            show()
          }
        }catch{
          if(id===generation)status.textContent='翻译失败，已保留原句。'
        }finally{
          if(id===generation){busy=false;reflect()}
        }
        if(id!==generation)return
      }
      if(Array.from(rows.values()).some(r=>r.queued&&!r.pending))queueMicrotask(drain)
    }
    function record(key,msg){
      if(!enable.checked||!Array.isArray(msg.sentences)||!Number.isSafeInteger(msg.finalized))return
      const blocked=['sensitive','paused','edited','cancelled'].includes(msg.reason)
      for(const [id,row] of rows)if(row.key===key && (blocked || row.index>=msg.sentences.length))rows.delete(id)
      if(!blocked)for(let index=0;index<Math.min(msg.sentences.length,msg.finalized);index++){
        const id=key+'/'+index
        const raw=msg.sentences[index]
        const input=filtered.get(id)??raw
        if(typeof input!=='string'||!input.trim()){rows.delete(id);continue}
        if(rows.get(id)?.raw===raw)continue
        rows.set(id,{key,index,raw,input,queued:true})
      }
      while(rows.size>200)rows.delete(rows.keys().next().value)
      show()
      // The polish stage reports pending synchronously in the same journal update.
      queueMicrotask(drain)
    }
    function polished(key,index,result){
      const row=rows.get(key+'/'+index)
      if(!row||!enable.checked)return
      row.pending=!!result.pending
      if(row.pending){row.output='';show();return}
      row.input=result.text||filtered.get(key+'/'+index)||row.raw
      row.queued=true
      queueMicrotask(drain)
    }
    function filter(items){
      if(!enable.checked||!items)return
      filtered=new Map(items.map(i=>[i.id,i.text]))
      for(const [id,row] of rows)if(filtered.has(id)&&!filtered.get(id))rows.delete(id)
      show()
    }
    signal.addEventListener('abort',stop,{once:true})
    show()
    enable.checked=false
    reflect()
    if(!api)$('translate-trigger').title='当前浏览器未提供 Translator API。'
    else if(saved?.on)void start(true)
    return {record,polished,filter,translate,enabled:()=>enable.checked,clear(){rows.clear();filtered.clear();show()}}
  }
  window.OtojiTranslation={mount}
})()
