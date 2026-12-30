import {captureChain,applyChain,validateChain,yamlChain,unsupportedChain} from './chain-config.js'

function mount(signal,running,matrix){
  const el=name=>document.getElementById('chain-'+name)
  const dialog=el('dialog')
  if(!dialog)return false
  const on=(node,type,fn)=>node.addEventListener(type,fn,{signal})
  let incoming=null,format='js'
  const status=text=>{el('status').textContent=text}
  const save=(name,type,content)=>{
    const url=URL.createObjectURL(new Blob([content],{type}))
    const a=document.createElement('a')
    a.href=url
    a.download=name
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),30000)
  }
  function render(){
    const part=el('part').value,ext=part==='ext'
    const config=incoming||captureChain(document,part,matrix)
    const embed=format==='js' && el('embed').checked
    const symbol=ext?'OtojiExtension':'OtojiDictation'
    const summary=ext?'语音指令、投送和朗读':'听写、唤醒和文本处理'
    if(embed&&!ext){
      const settings=config.settings
      config.settings={'asr-model':[].concat(settings['asr-model']||'browser-lite')[0],'endpoint-ms':settings['endpoint-ms']||200}
    }
    el('run').hidden=!!incoming
    el('part').disabled=!!incoming
    el('embed-row').hidden=format!=='js'
    el('formats').hidden=!!incoming
    el('confirm').hidden=!incoming
    el('title').textContent=incoming?'检查导入配置':'接入应用'
    el('summary').textContent=summary+' · '+Object.keys(config.settings).length+' 项。'+(incoming?'请核对下方设置。':
      !embed?'仅导出可移植设置，私人词表、密钥和录音均不包含在内。':
      ext?'宿主需提供页面编辑、朗读和存储适配器。':'仅嵌入本地语音识别和断句。需在同源 /otoji/ 部署浏览器运行文件，多选时取首个浏览器模型，缺省使用 SenseVoice。')
    for(const button of el('formats').children)
      button.setAttribute('aria-pressed',String(button.dataset.format===format))
    const json=JSON.stringify(config,null,2)
    let code=json
    if(format==='yaml')code=yamlChain(config)
    if(format==='js'){
      const call=symbol+'('+json+')'
      const action=!embed?'// 在点击事件中打开并确认配置\n'+call+'.open()':
        ext?'// host 提供扩展或用户脚本的页面适配器\nconst extension = await '+call+'.attach(host)':
        'const mic = await '+call+'.create({\n  baseURL: "/otoji/",\n  onText: console.log\n})\n// 在用户点击后调用\nawait mic.start()\n// 结束时调用 await mic.stop()'
      code='import '+symbol+' from "otoji/'+part+'"\n\n'+action
    }
    el('code').value=code
    el('copy').textContent=format==='js'?'复制代码':'复制 '+format.toUpperCase()
    el('save').textContent='下载 .'+format
    status('')
  }
  function open(){
    render()
    if(!dialog.open)dialog.showModal()
  }
  function preview(raw){
    try{
      if(raw.length>16384 || new TextEncoder().encode(raw).length>16384)throw Error()
      incoming=validateChain(JSON.parse(raw))
      el('part').value=incoming.part
      format='json'
      open()
    }catch{
      incoming=null
      open()
      status('无法导入。请检查配置格式、版本和内容。')
    }
  }
  el('omitted').textContent='不包含 '+unsupportedChain.join('、')+'。'
  const play=document.getElementById('play-window')
  const frame=play.querySelector('iframe')
  on(play,'close',()=>frame.removeAttribute('src'))
  on(el('run'),'click',e=>{
    if(!e.isTrusted || incoming)return
    const portable={dictation:captureChain(document,'dictation',matrix),ext:captureChain(document,'ext',matrix)}
    const local=document.documentElement.dataset.browser==='true'
    const url=new URL('/play/',local?location.origin:'https://otoji.org')
    url.searchParams.set('demo',el('part').value==='ext'?'commands':'dictation')
    url.hash=encodeURIComponent(JSON.stringify(portable))
    if(local){
      frame.src=url.href
      play.showModal()
    }else window.open(url.href,'_blank','noopener,noreferrer')
  })
  on(el('open'),'click',open)
  on(el('formats'),'click',e=>{
    if(!e.target.dataset.format||incoming)return
    format=e.target.dataset.format
    render()
  })
  on(el('part'),'change',render)
  on(el('embed'),'change',render)
  on(el('copy'),'click',async()=>{
    try{await navigator.clipboard.writeText(el('code').value);status('已复制')}
    catch{el('code').select();status('已选中，请手动复制。')}
  })
  on(el('save'),'click',()=>save('otoji-'+el('part').value+'.'+format,'text/plain;charset=utf-8',el('code').value))
  on(el('sdk'),'click',()=>{
    const bytes=Uint8Array.from(atob(OTOJI_BROWSER_PACKAGE),x=>x.charCodeAt(0))
    save('otoji-browser.tgz','application/gzip',bytes)
    el('info').open=true
    status('安装命令为 npm install ./otoji-browser.tgz')
  })
  on(el('import'),'click',()=>el('file').click())
  on(el('file'),'change',async()=>{
    const file=el('file').files[0]
    el('file').value=''
    if(!file)return
    if(file.size>16384)return status('配置文件不能超过 16 KiB。')
    try{const raw=await file.text();if(!signal.aborted && dialog.open)preview(raw)}
    catch{status('读取失败。')}
  })
  on(el('discard'),'click',()=>{incoming=null;render()})
  on(el('apply'),'click',e=>{
    if(!e.isTrusted || !incoming)return
    if(running())return status('请在听写结束后应用。当前麦克风和识别任务将继续运行。')
    const {applied,skipped}=applyChain(document,incoming,matrix)
    incoming=null
    render()
    status('已应用 '+applied.length+' 项。'+(skipped.length?'未应用 '+skipped.join('、'):''))
  })
  on(dialog,'close',()=>{incoming=null;el('code').value='';status('')})
  if(!location.hash.startsWith('#chain='))return false
  const raw=location.hash.slice(7)
  history.replaceState(history.state,'',location.pathname+location.search)
  try{preview(decodeURIComponent(raw))}catch{preview('')}
  return true
}
window.OtojiChain={mount}
