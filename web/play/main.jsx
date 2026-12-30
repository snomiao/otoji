import React,{useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {SandpackProvider,SandpackCodeEditor,useSandpack} from '@codesandbox/sandpack-react'
import {examples} from '../../tab-dictation/public/playground-examples.js'
import {launchEditor} from '../../tab-dictation/public/playground-platforms.js'
import {validateChain} from '../../tab-dictation/public/chain-config.js'
import OtojiDictation from '../../cli/dictation.mjs'
import helper from './helper.js?raw'
import './style.css'

const params=new URLSearchParams(location.search)
const settings={}
const drafts=new Map()
const samples=['明天十点，记得给花浇水。','你好，我们下午三点见。','小音小音，完成第一项，立即执行。','刚刚收到一条新回复。','次の meeting 在星期三，see you then.']
let initial=examples.findIndex(e=>e.id===params.get('demo'))
if(initial<0)initial=0
let incoming
try{incoming=JSON.parse(decodeURIComponent(location.hash.slice(1)))}catch{}
for(const part of ['dictation','ext']){
  settings[part]={schema:'otoji.chain.v1',part,settings:{}}
  try{
    const config=validateChain(incoming?.[part])
    if(config.part===part)settings[part]=config
  }catch{}
}
const modes=settings.dictation.settings
const model=[].concat(modes['asr-model']||'browser-lite')[0]
const preset={...settings.dictation,settings:{'asr-model':model,'endpoint-ms':modes['endpoint-ms']||200}}
const editors=['StackBlitz','CodeSandbox','CodePen','JSFiddle']
function script(i,source,local=false){
  return helper+'\nconst otoji=createOtojiDemo('+JSON.stringify(settings[examples[i].part])+','+JSON.stringify(samples[i])+','+local+','+JSON.stringify(examples[i].id)+');\n'+source
}
function documentFor(i,source){
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><div id="app"></div><script>'+
    script(i,source,true).replace(/<\/script/gi,'<\\/script')+'</script></html>'
}
function Playground({index,select}){
  const {sandpack}=useSandpack()
  const example=examples[index],code=sandpack.files['/index.js'].code
  const [run,setRun]=useState({code,version:0})
  const [status,notice]=useState('')
  const [mic,setMic]=useState('off')
  const [mobile,tab]=useState('preview')
  const preview=useRef(),channel=useRef(),capture=useRef()
  const names={'browser-lite':'SenseVoice','browser-qwen':'Qwen3-ASR','browser-whisper-tiny':'Whisper Tiny','browser-whisper-base':'Whisper Base','browser-whisper-tiny-gpu':'Tiny GPU'}
  const locked=mic!=='off'
  function execute(source){
    if(locked)return
    setRun({code:source,version:run.version+1})
    notice('')
    tab('preview')
  }
  useEffect(()=>{
    document.querySelector('nav [aria-pressed=true]')?.scrollIntoView({inline:'nearest',block:'nearest'})
    const request=e=>{
      if(e.source===preview.current?.contentWindow && e.data==='otoji.open' && navigator.userActivation.isActive)
        openDashboard()
    }
    function openDashboard(){
      window.open('https://otoji.org/#chain='+encodeURIComponent(JSON.stringify(settings[example.part])),'_blank','noopener,noreferrer')
    }
    const cleanup=()=>{capture.current?.abort();channel.current?.close()}
    window.addEventListener('message',request)
    window.addEventListener('pagehide',cleanup)
    return ()=>{cleanup();window.removeEventListener('message',request);window.removeEventListener('pagehide',cleanup)}
  },[])
  async function microphone(){
    if(locked){
      const active=capture.current
      if(!active)return
      if(mic==='starting'){active.abort();notice('已取消加载')}
      else{
        setMic('stopping')
        try{await active.mic.stop();notice('已停止录音')}catch(e){notice(e.message)}
      }
      setMic('off')
      return
    }
    if(!channel.current)return notice('请先运行示例。')
    const active=capture.current=new AbortController()
    const update=fn=>value=>{if(capture.current===active&&!active.signal.aborted)fn(value)}
    setMic('starting')
    notice('正在准备本机模型…')
    try{
      const instance=active.mic=await OtojiDictation(preset).create({
        baseURL:'/dictation/',signal:active.signal,
        onText:(text,meta)=>channel.current?.postMessage({text,meta}),
        onProgress:update(notice),onError:update(e=>{notice(e.message);setMic('off')})
      })
      await instance.start()
      update(()=>{setMic('live');notice('本机识别中，文字送往当前预览')})()
    }catch(e){update(()=>{setMic('off');notice(e.message)})()}
  }
  const detached=params.get('preview')==='1'
  function standalone(){
    const id=crypto.randomUUID()
    const bus=new BroadcastChannel(id)
    const timeout=setTimeout(()=>bus.close(),30000)
    bus.onmessage=e=>{
      if(e.data!=='ready')return
      bus.postMessage({code})
      clearTimeout(timeout)
      bus.close()
    }
    const next=new URL(location.href)
    next.searchParams.set('preview','1')
    next.searchParams.set('session',id)
    window.open(next.href,'_blank','noopener,noreferrer')
  }
  function exportTo(e,name){
    if(!e.isTrusted)return
    try{launchEditor(name.toLowerCase(),script(index,code));notice('已请求打开 '+name+'，若未出现请检查弹窗设置。')}
    catch(error){notice(error.message)}
  }
  return <main className={detached?'detached':''} data-tab={mobile}>
    <header><b>OTOJI<span> / </span>Playground</b>
      {!detached&&<button onClick={standalone}>独立预览 ↗</button>}
    </header>
    {!detached&&<nav>{examples.map((item,i)=><button key={item.id} disabled={locked} aria-pressed={index===i}
      onClick={()=>{drafts.set(index,code);select(i)}}><small>0{i+1}</small>{item.title}</button>)}</nav>}
    {!detached&&<div className="tabs"><button onClick={()=>tab('code')}>编辑代码</button><button onClick={()=>tab('preview')}>预览</button></div>}
    <div className="workspace">
      {!detached&&<section className="editor">
        <div className="bar"><b>index.js</b><span>Sandpack</span><button disabled={locked} onClick={()=>{sandpack.updateFile('/index.js',example.code);execute(example.code)}}>重置</button>
        <button className="primary" disabled={locked} onClick={()=>execute(code)}>▷ 运行{code!==run.code?' *':''}</button></div>
        <SandpackCodeEditor showLineNumbers showTabs={false} wrapContent showRunButton={false} initMode="immediate"/>
      </section>}
      <section className="result">
        <div className="bar"><b>{example.title}</b><span>{names[model]}</span>
          <button className="primary" disabled={mic==='stopping'} onClick={microphone}>{{off:'开启麦克风',starting:'取消加载',live:'停止录音',stopping:'收尾中'}[mic]}</button></div>
        <p className="hint" role="status">{status||'可直接模拟。开麦时下载本地模型，识别文字会交给当前运行的代码。'}</p>
        <iframe key={run.version} title="运行结果" sandbox="allow-scripts" referrerPolicy="no-referrer"
          srcDoc={documentFor(index,run.code)} ref={preview} onLoad={()=>{
            channel.current?.close()
            const pair=new MessageChannel()
            channel.current=pair.port1
            preview.current.contentWindow.postMessage({type:'otoji.live'},'*',[pair.port2])
          }}/>
      </section>
    </div>
    {!detached&&<footer><b>在外部编辑</b>{editors.map(name=><button key={name} onClick={e=>exportTo(e,name)}>{name} ↗</button>)}
      <small>仅点击时提交当前代码、模拟器和本例配置。外部示例用模拟语音，编辑器可能公开保存代码。</small></footer>}
  </main>
}
function App(){
  const [index,change]=useState(initial)
  function select(i){
    const url=new URL(location.href)
    url.searchParams.set('demo',examples[i].id)
    history.replaceState(null,'',url)
    change(i)
  }
  const files=React.useMemo(()=>({'/index.js':drafts.get(index)??examples[index].code}),[index])
  return <SandpackProvider template="vanilla" key={index} files={files} options={{activeFile:'/index.js',autorun:false}}>
    <Playground index={index} select={select}/>
  </SandpackProvider>
}
const root=createRoot(document.getElementById('root'))
const sync=params.get('session')
if(params.get('preview')==='1' && sync && /^[a-f0-9-]{36}$/.test(sync)){
  const bus=new BroadcastChannel(sync)
  function start(code){
    bus.close()
    clearTimeout(timer)
    if(typeof code==='string')drafts.set(initial,code)
    root.render(<App/>)
  }
  const timer=setTimeout(()=>start(),1600)
  bus.onmessage=e=>start(e.data?.code)
  bus.postMessage('ready')
}else root.render(<App/>)
