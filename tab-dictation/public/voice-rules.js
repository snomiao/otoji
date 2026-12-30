// Per-microphone routing. Only the caller owns notes, audio and the PTT key.
;(()=>{
  'use strict'
  const rules=(action,seconds,prefixes)=>prefixes.map(prefix=>({prefix,action,seconds}))
  const defaults=[
    ...rules('resume',0,[
      '小音小音恢复听写立即执行','小音小音恢復聽寫立即執行','Otoji Otoji resume dictation over'
    ]),
    ...rules('private',0,[
      '小音小音隐私暂停立即执行','小音小音隱私暫停立即執行','Otoji Otoji private pause over'
    ]),
    ...rules('dictate',0,[
      '小音听写','小音聽寫','小音小音开始听写立即执行','小音小音開始聽寫立即執行',
      'Otoji dictate','Otoji Otoji start dictation over'
    ]),
    ...rules('ignore',15,[
      'Siri','Hey Siri','Hi Siri','ChatGPT','Hey ChatGPT','Skydive','Hey Skydive',
      'Google','Hey Google','OK Google','Okay Google','Gemini','Hey Gemini',
      'Alexa','Hey Alexa','Hey Alex','Copilot','Hey Copilot','Hi Bixby','Hey Bixby',
      'Hey Jarvis','Okay Nabu','OK Nabu','Hey Mycroft','Hey Sonos','Hey PlayStation',
      'Hey Celia','Hey Meta','Hi LG','Hi TV','Hey Cortana','Hello Jio','Hey Jio',
      'Hey NOMI','Hey XPENG','Hey Mercedes','Hey BMW','Hi BYD','Hello IDA','Hello Nissan',
      '小爱同学','小愛同學','Xiao Ai Tong Xue','小度小度','小艺小艺','小藝小藝',
      '天猫精灵','天貓精靈','你好小娜','小布小布','小薇小薇','小优小优','小鹏小鹏','你好小迪',
      '嘿 Siri','嗨 Siri','你好 Siri','嘿 Google','嘿 谷歌','嘿 ChatGPT',
      'ヘイシリ','ねえシリ','オーケーグーグル','ねえグーグル','ねえGoogle','アレクサ','チャットジーピーティー',
      '시리야','헤이 시리','오케이 구글','헤이 구글','하이 빅스비','헤이 클로바',
      'Алиса','Яндекс','Привет Сири','Окей Гугл','Oye Siri','Hola Google','Dis Siri',
      'Ehi Siri','Olá Siri','يا سيري','يا جوجل','हे सिरी','ओके गूगल','हेलो जियो'
    ]),
    ...rules('ignore',15,['Alex','Amazon','Echo','Computer','Ziggy','Jarvis','Bixby','Cortana','Салют','Сбер','Афина','Джой'])
      .map(rule=>({...rule,disabled:true}))
  ]

  // Retain offsets into the original sentence so normalization never changes
  // dictated names, punctuation, casing or spacing inside the payload.
  const fold=text=>text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
  const latinEnd=/[\p{Script=Latin}\p{Script=Cyrillic}\p{N}]$/u
  const han=/^\p{Script=Han}{2,}$/u
  const priorities=new Map(['private','ignore','resume','dictate'].map((name,i)=>[name,i]))
  function match(text,list,phonetic){
    const offsets=[]
    let head='',pos=0
    for(const c of text){
      pos+=c.length
      const part=fold(c)
      head+=part
      if(part)offsets[head.length]=pos
      if(pos>=512)break
    }
    if(!head)return
    let exact,similar,ambiguous=false
    const alternatives=[]
    for(const rule of list){
      if(!rule || rule.disabled || !priorities.has(rule.action) || typeof rule.prefix!=='string')continue
      const key=fold(rule.prefix)
      const end=offsets[key.length]
      if(!key || !end)continue
      // Do not trigger "Siri" inside "Sirius". Han and kana often follow
      // the assistant name directly, without a word separator.
      if(latinEnd.test(key) && /^[\p{Script=Latin}\p{Script=Cyrillic}\p{N}\p{M}_]/u.test(text.slice(end)))continue
      const candidate={rule,key,end}
      if(head.startsWith(key)){
        if(!exact || end>exact.end || (end===exact.end && priorities.get(rule.action)<priorities.get(exact.rule.action)))
          exact=candidate
      }else if(!exact && phonetic && han.test(key))alternatives.push(candidate)
    }
    if(exact)return exact
    for(const candidate of alternatives){
      const {rule,key,end}=candidate
      const spoken=head.slice(0,key.length)
      if(!han.test(spoken) || [...spoken].length!==[...key].length || !phonetic(spoken,key))continue
      if(!similar || end>similar.end){similar=candidate;ambiguous=false}
      else if(end===similar.end && rule.action!==similar.rule.action)ambiguous=true
    }
    return ambiguous?undefined:similar
  }

  function create({phonetic}={}){
    let active,mode
    function reset(){active=null}
    function status(now=Date.now()){
      if(active?.until && now>=active.until)reset()
      return active?{...active}:null
    }
    function decide(text,config={},now=Date.now()){
      if(typeof text!=='string')text=''
      if(config.mode!==mode){reset();mode=config.mode}
      const ordinary={allow:!!text.trim(),text,action:'ordinary'}
      const ignored={allow:false,text:'',action:'ignore'}
      if(!mode || mode==='all')return ordinary
      if(mode==='ptt')return config.ptt===true?ordinary:ignored
      const current=status(now)
      const list=Array.isArray(config.rules)?config.rules:defaults
      const candidate=match(text,list,config.phonetic===true && typeof phonetic==='function' && phonetic)
      if(current?.action==='private' && candidate?.rule.action!=='resume')
        return {...ignored,...current}
      if(candidate){
        const {action,prefix,seconds}=candidate.rule
        reset()
        const decision={allow:false,text:'',action,prefix}
        if(action==='resume')return decision
        const duration=Number.isFinite(seconds) && seconds>0 ? seconds : 0
        if(action==='dictate'){
          decision.text=text.slice(candidate.end).replace(/^[\s，。！？、：；,.!?:;]+/u,'').trimEnd()
          decision.allow=!!decision.text
          if(mode==='session'){
            const fallback=config.sessionSeconds
            const span=duration || (Number.isFinite(fallback) && fallback>0 ? fallback : 30)
            active={action,prefix,until:now+span*1000}
          }
        }else if(duration || action==='private'){
          // A zero-duration privacy pause requires explicit local resumption.
          active={action,prefix,until:duration?now+duration*1000:0}
        }
        if(active)decision.until=active.until
        return decision
      }
      if(current?.action==='ignore')return {...ignored,...current}
      if(mode==='exclude')return ordinary
      if(mode==='session' && current?.action==='dictate')return {...ordinary,...current}
      return ignored
    }
    return {decide,reset,status}
  }
  window.OtojiVoiceRules={defaults,create}
})()
