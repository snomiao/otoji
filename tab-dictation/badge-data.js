// All requests use the active profile's recording key. The hub keeps delivery
// history and scoped hints in memory. Only its own editor persists scripts.
function pageData({local,on,hot,id,now,session,owner,pageId,seal,openBox,keyFor}) {
  const request = 'tab-dictation.page.v1', reply = request + '.reply'
  const pending = new Map(), sites = new Map()
  let token = '', generation = 0
  function sync(key) {
    if (key === token) return
    token = key
    generation++
    for (const finish of pending.values()) finish(null)
    sites.clear()
  }
  function alive(key) {
    return key && session() === key && token === key && !hot?.signal.aborted && (!local || owner() === key)
  }
  async function post(channel,data,key) {
    const box = await seal(await keyFor(key),channel,{...data,at:now()})
    if (!alive(key)) return
    GM_setValue(channel,box)
    setTimeout(()=>{
      if (GM_getValue(channel,null)?.iv === box.iv) GM_deleteValue(channel)
    },8000)
  }
  function listen(channel,fn) {
    GM_addValueChangeListener(channel,async (_name,_old,box)=>{
      const key = token
      if (!alive(key) || !box) return
      try {
        const data = await openBox(await keyFor(key),channel,box)
        if (alive(key) && Math.abs(now()-data.at)<6000) fn(data,key)
      } catch { /* other recording or malformed event */ }
    })
  }
  if (local) {
    on(document,'click',event=>{
      if (event.isTrusted && event.target?.id === 'log-clear')
        for (const site of sites.values()) site.history=[]
    },true)
    function scripts(origin) {
      const data = JSON.parse(document.getElementById('wake-adapters')?.value || '{}')
      return Object.entries(data[origin] || {}).filter(([,s])=>typeof s?.code==='string')
        .map(([alias,{code,enabled}])=>({alias,code,enabled}))
    }
    function handle({origin,page,action,scope,value}) {
      if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin ||
          !/^[a-f0-9]{32}$/.test(page)) return null
      if (!sites.has(origin)) {
        if (sites.size >= 64) sites.delete(sites.keys().next().value)
        sites.set(origin,{history:[],words:new Map()})
      }
      const state = sites.get(origin)
      const here = scope === 'page', slot = here ? page : '*'
      if (action === 'record') {
        if (!value?.text || !value.target) return
        state.history = state.history.filter(entry=>entry.target!==value.target)
        state.history.unshift({...value,page})
        state.history.length = Math.min(50,state.history.length)
        document.dispatchEvent(new CustomEvent('tab-dictation:cue',{detail:'write'}))
        document.dispatchEvent(new CustomEvent('tab-dictation:delivered',{detail:JSON.stringify({origin,
          target:value.target,page,text:value.text,visible:value.visible})}))
        return
      }
      if (action === 'clear') {
        state.history = here ? state.history.filter(row=>row.page!==page) : []
        document.dispatchEvent(new CustomEvent('tab-dictation:delivered',{detail:JSON.stringify({origin,clear:true})}))
      }
      if (action === 'words') {
        if (!Array.isArray(value) || value.length>128 || value.join(',').length>1024 ||
            value.some(w=>typeof w!=='string' || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .+#-]{0,23}$/u.test(w))) return null
        if (state.words.size>=128 && !state.words.has(slot)) state.words.delete(state.words.keys().next().value)
        state.words.set(slot,value)
      }
      if (action === 'script' || action === 'deleteScript') {
        if (here) return null
        document.dispatchEvent(new CustomEvent('tab-dictation:edit-adapter',
          {detail:JSON.stringify({origin,action,value})}))
        const entry = scripts(origin).find(s=>s.alias===(value.alias || value))
        if (action === 'deleteScript' ? !!entry : !entry || entry.enabled!==value.enabled || entry.code!==value.code) return null
      }
      if (action === 'hints') return [...(state.words.get(page)||[]),...(state.words.get('*')||[])]
      if (action !== 'load') return true
      return {history:state.history.filter(row=>!here || row.page===page)
          .map(({time,text,title})=>({time,text,title})),words:state.words.get(slot)||[],
        scripts:here ? [] : scripts(origin)}
    }
    listen(request,(data,key)=>{
      const result = handle(data)
      if (data.action !== 'record') void post(reply,{ticket:data.ticket,result},key).catch(()=>{})
    })
  } else listen(reply,({ticket,result})=>pending.get(ticket)?.(result))

  function ask(scope,action,value) {
    const key = token, page = pageId(), ticket = id(), round = generation
    if (!alive(key) || local || !crypto.subtle || !/^https?:$/.test(location.protocol))
      return Promise.reject(new Error('请使用 HTTPS 页面并开启麦克风'))
    const send = post(request,{ticket,page,origin:location.origin,scope,action,value},key)
    if (action === 'record') return send
    return new Promise((resolve,reject)=>{
      const finish = result=>{
        pending.delete(ticket)
        clearTimeout(timer)
        if (result == null || !alive(key) || generation !== round || page !== pageId())
          reject(new Error('请检查设置和麦克风页连接'))
        else resolve(result)
      }
      const timer = setTimeout(()=>finish(null),4000)
      pending.set(ticket,finish)
      send.catch(()=>finish(null))
    })
  }
  hot?.dispose(()=>sync(''))
  return {sync,ask}
}
