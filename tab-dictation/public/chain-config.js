// Portable settings are a closed set. Never enumerate the form or read storage.
const schema='otoji.chain.v1'
const languages='zh en ja ko fr de es it pt ru ar hi th vi id'.split(' ')
const range=(min,max,step=1)=>({min,max,step})
const fields={
  dictation:{
    'asr-model':['browser-lite','browser-qwen','browser-whisper-tiny','browser-whisper-base','browser-whisper-tiny-gpu'],
    'second-model':['browser-qwen'],'second-rule':['auto','always'],'second-threshold':range(0,1,.05),
    'sleep-enabled':Boolean,'sleep-mode':['auto','always','eco','wake','privacy'],
    // Changing mode resets timers, so always apply them afterwards.
    'sleep-light':range(3,86400),'sleep-deep':range(0,86400),'sleep-off':range(0,86400),
    'sleep-vad':['auto','silero','webrtc','adaptive','energy'],'sleep-threshold':range(.05,.95,.05),
    'sleep-pre':range(0,2000,20),'sleep-post':range(0,2000,20),
    'sleep-voice':Boolean,'sleep-focus':Boolean,'sleep-click':Boolean,'sleep-tones':Boolean,'sleep-memory':Boolean,
    'wake-filter':Boolean,'wake-model':['auto','match'],'endpoint-ms':range(100,1500,20),
    'polish-model':['browser'],'polish-range':['auto','page','sentence'],'polish-display':['live','wait'],
    'notes-auto':Boolean,'translate-from':languages,'translate-to':languages
  },
  ext:{
    'routing-mode':['all','exclude','prefix','session','ptt'],'routing-seconds':range(1,3600),
    'routing-key':['F8','F9','Space','KeyV'],'routing-notes':Boolean,'routing-phonetic':Boolean,
    'command-input':Boolean,'command-echo':Boolean,'command-speak':Boolean,
    'named-input':Boolean,'name-style':['zh','kana','en'],'named-send':Boolean,
    'auto-input':Boolean,'phrase-send':Boolean,'local-polish':Boolean,'send-delay':range(500,5000,100),
    'focus-time':Boolean,'route-sound':Boolean,'reply-reading':Boolean,
    'reply-mode':['auto','rules'],'reply-priority':['interrupt','queue','insert']
  }
}
export const unsupportedChain=Object.freeze([
  '麦克风与模型启停、下载及授权','测速记录、非浏览器模型、服务器、API 与密钥',
  '自定义热词、口令、前缀、输入框名称与绑定','网站脚本、朗读选区与规则',
  '声纹、录音、笔记内容与历史记录'
])
function valid(rule,v){
  if(rule===Boolean)return typeof v==='boolean'
  if(Array.isArray(rule))return rule.includes(v)
  if(!Number.isFinite(v)||v<rule.min||v>rule.max)return false
  const n=(v-rule.min)/rule.step
  return Math.abs(n-Math.round(n))<1e-9
}
function record(x){
  return x!==null && typeof x==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(x)) &&
    Reflect.ownKeys(x).every(k=>typeof k==='string' && Object.hasOwn(Object.getOwnPropertyDescriptor(x,k),'value'))
}
function rules(part){
  if(part!=='dictation' && part!=='ext')throw TypeError('未知配置分区')
  return fields[part]
}
export function validateChain(config){
  if(!record(config) || Reflect.ownKeys(config).length!==3 ||
     !['schema','part','settings'].every(k=>Object.hasOwn(config,k)) ||
     config.schema!==schema || !record(config.settings))throw TypeError('听写配置格式无效')
  const {part}=config,allowed=rules(part),settings={}
  for(const id of Reflect.ownKeys(config.settings)){
    if(!Object.hasOwn(allowed,id))throw TypeError('配置包含不支持的项目')
    const value=config.settings[id]
    if(id==='asr-model' && Array.isArray(value) && value.length>=2 &&
       value.length<=allowed[id].length && new Set(value).size===value.length &&
       value.every(item=>valid(allowed[id],item)))continue
    if(!valid(allowed[id],value))throw TypeError('配置值无效 '+id)
  }
  for(const id of Object.keys(allowed))if(Object.hasOwn(config.settings,id))settings[id]=config.settings[id]
  return {schema,part,settings}
}
function model(document,id,value,exporting){
  if(id!=='asr-model'||document.documentElement?.dataset?.browser!=='true')return value
  // JR's bare qwen/lite IDs run on the server. Only map on the static site.
  if(exporting && ['lite','qwen'].includes(value))return 'browser-'+value
  if(!exporting && ['browser-lite','browser-qwen'].includes(value))return value.slice(8)
  return value
}
export function captureChain(document,part='dictation',matrix){
  const settings={}
  for(const [id,rule] of Object.entries(rules(part))){
    const el=document.getElementById(id)
    if(!el)continue
    if(id==='asr-model' && el.value==='auto' && matrix?.portable){
      const selected=matrix.portable()||[]
      const local=selected.map(v=>model(document,id,v,true)).filter(v=>valid(rule,v))
      if(local.length)settings[id]=local.length===1?local[0]:local
      continue
    }
    const value=rule===Boolean?el.checked:Array.isArray(rule)?model(document,id,el.value,true):
      el.value===''?NaN:Number(el.value)
    if(valid(rule,value))settings[id]=value
  }
  return {schema,part,settings}
}
export function applyChain(document,config,matrix){
  const {part,settings}=validateChain(config)
  const applied=[],skipped=[]
  const Change=document.defaultView?.Event??Event
  for(const [id,value] of Object.entries(settings)){
    const el=document.getElementById(id),rule=fields[part][id]
    if(id==='asr-model' && (matrix?.importModels || Array.isArray(value))){
      const models=[].concat(value).map(v=>model(document,id,v,false))
      ;(matrix?.importModels?.(models)?applied:skipped).push(id)
      continue
    }
    const prop=rule===Boolean?'checked':'value'
    const next=rule===Boolean?value:String(model(document,id,value,false))
    // A portable "always" setting must never expand use of an existing API.
    const externalSecond=(id==='second-rule'||id==='second-threshold') &&
      document.getElementById('second-model')?.value!=='browser-qwen'
    if(externalSecond || !el || el.disabled || (Array.isArray(rule) &&
        !Array.from(el.options||[]).some(o=>o.value===next && !o.disabled))){
      skipped.push(id)
      continue
    }
    if(el[prop]!==next){
      el[prop]=next
      el.dispatchEvent(new Change('change',{bubbles:true}))
    }
    ;(el[prop]===next?applied:skipped).push(id)
  }
  return {applied,skipped}
}
export function yamlChain(config){
  const {part,settings}=validateChain(config)
  const lines=Object.entries(settings).map(([k,v])=>'  '+k+': '+JSON.stringify(v))
  return ['schema: '+schema,'part: '+part,lines.length?'settings:':'settings: {}',...lines,''].join('\n')
}
