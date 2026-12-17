// A disposable loopback chat and an isolated microphone-page manager share
// synchronous GM-style storage. No real website, microphone, account, OS key
// handler or network AI service is used. All events stay inside headless Chromium.
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
const source = name => readFileSync(new URL('../'+name,import.meta.url),'utf8')
const hosted = process.argv.includes('--site')
const script = hosted
  ? readFileSync(resolve(process.env.SITE_DIST || '../web/dist/dictation','tab-dictation.user.js'),'utf8')
    .replaceAll('https://otoji.org/dictation','http://127.0.0.1:17860')
  : source('public/tab-dictation.user.js')
assert.ok(script.includes('function createRelay('))
const app = source('public/app.js')
assert.ok(script.includes('function toggleLock('))
const local = app.slice(app.indexOf('  function localPolish('),app.indexOf('  function newJournal()'))
assert.ok(local.includes('function localSuggestions('))
const base = 'http://127.0.0.1:17860/'
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || chromium.executablePath(),
  args:['--disable-gpu','--disable-background-networking']})
const ctx = await browser.newContext({viewport:{width:1000,height:680},permissions:[]})
const errors = []
const page = await ctx.newPage()
page.on('pageerror',e=>errors.push(e.message))
try {
  await page.route('**/*',route=>{
    assert.equal(route.request().url(),base+'chat/')
    return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html>
      <meta charset="utf-8"><link rel="icon" href="data:,"><title>Dictation chat fixture</title>
      <style>textarea,button{margin:12px;min-height:32px}textarea{width:260px;height:64px}</style>
      <form id="chat"><textarea id="message"></textarea><button type="button">Send</button></form>
      <textarea id="second"></textarea>`})
  })
  await page.goto(base+'chat/')
  // The native installer and the browser build share all the target code.
  // Exercise two instances with separate documents, one fake manager and
  // deterministic native inference replies. The hub has no focus or input.
  await page.evaluate(({script,local,base,micPage})=>{
    if (location.href !== base+'chat/') throw Error('Expected loopback fixture')
    const hub = micPage ? document : document.implementation.createHTMLDocument('Test microphone')
    let remoteBadge
    const create = hub.createElement.bind(hub)
    hub.createElement = name => {
      const el = create(name)
      const attach = el.attachShadow.bind(el)
      el.attachShadow = options => (remoteBadge = attach(options))
      return el
    }
    const store = new Map(), handlers = new Map()
    const LOCK = 'tab-dictation.lock.v1'
    const STATE = 'tab-dictation.live.v1'
    const f = window.fixture = {sent:[],acks:[],skipClear:false,version:0,text:'',requests:[],stored:[]}
    const roots=new WeakMap()
    const attachRoot=Element.prototype.attachShadow
    Element.prototype.attachShadow=function(options){
      const root=attachRoot.call(this,options)
      roots.set(this,root)
      return root
    }
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{f.copied=text}}})
    f.roots=roots
    f.rootFor=selector=>[...document.documentElement.children].map(el=>roots.get(el)).find(root=>root?.querySelector(selector))
    f.speaking=start=>hub.dispatchEvent(new CustomEvent('tab-dictation:speech-window',{detail:start}))
    f.caption=(draft,version)=>hub.dispatchEvent(new CustomEvent('tab-dictation:floating',{
      detail:JSON.stringify({text:'',start:Date.now(),target:f.lastFocus['X-TD-Target'],draft,version})}))
    f.floating=start=>hub.dispatchEvent(new CustomEvent('tab-dictation:floating',{
      detail:JSON.stringify({text:'Unassigned sample',start})}))
    const set = (key,value) => {
      const old = store.get(key)
      if (value == null) store.delete(key)
      else store.set(key,value)
      f.stored.push([key,value])
      for (const fn of handlers.get(key)||[]) fn(key,old,value,true)
    }
    const listen = (key,fn) => {
      if (!handlers.has(key)) handlers.set(key,[])
      handlers.get(key).push(fn)
      return {key,fn}
    }
    const unlisten = ({key,fn}) => {
      const others = handlers.get(key).filter(other=>other!==fn)
      if (others.length) handlers.set(key,others)
      else handlers.delete(key)
    }
    const noop=()=>{}
    const answer = (headers,url) => {
      const key=headers['X-TD-Target']
      const enabled=store.get(LOCK)?.target === key || f.mockFocus===key
      const old=url.endsWith('/release')
      if (!old) f.lastFocus = headers
      if (old && f.late === key) return {version:1,text:'Late result',finalLength:11,done:true,closed:true}
      const version=enabled && !old ? f.version : 0
      const text=enabled && !old ? f.text : ''
      if (enabled && !old) f.requests.push(headers)
      return {version,text,speech:!!f.speech,refining:!!f.refining,hotwordSpans:f.partial ? [[0,5]] : [],finalLength:f.partial ? 0 : text.length,hotwords:[],manual:0,done:old || (enabled && f.fault==='done'),
        closed:enabled && f.fault==='closed',polish:store.get(STATE)?.sendMode==='cloud'}
    }
    const drop = headers => f.fault==='silent' && store.get(LOCK)?.target===headers['X-TD-Target']
    const request = ({headers,url,onload}) => {
      if (drop(headers)) return
      const response=answer(headers,url)
      queueMicrotask(()=>onload({status:200,responseText:JSON.stringify(response)}))
    }
    hub.addEventListener('tab-dictation:request',event=>{
      const {ticket,path,headers} = JSON.parse(event.detail)
      if (drop(headers)) return
      const result = {status:200,body:answer(headers,path)}
      hub.dispatchEvent(new CustomEvent('tab-dictation.reply.'+ticket,{detail:JSON.stringify(result)}))
    })
    const mount = new Function('document','location','GM_getValue','GM_setValue','GM_deleteValue',
      'GM_addValueChangeListener','GM_registerMenuCommand','GM_openInTab','GM_xmlhttpRequest','GM_removeValueChangeListener',script)
    const gm = [(key,d)=>store.get(key)??d,set,key=>set(key,null),listen,noop,noop,request,unlisten]
    mount(hub,new URL(base),...gm)
    if(!micPage)mount(document,location,...gm)
    const {localSuggestions,deliveryCandidate} = new Function('document',local+';return {localSuggestions,deliveryCandidate}')(hub)
    hub.addEventListener('tab-dictation:ordinary-final',e=>{
      const row=JSON.parse(e.detail)
      deliveryCandidate({...row,raw:row.text,text:row.text},'local')
    })
    f.mode = 'local'
    const advertise = () => hub.dispatchEvent(new CustomEvent('tab-dictation:state',
      {detail:JSON.stringify({key:'1'.repeat(48),at:Date.now(),context:false,wake:!!f.wake,ordinary:true,autoNames:!!f.automatic,focusSend:!!f.focusSend,phraseSend:!!f.phrase,sendPhrase:f.phrase||'',wakeSend:!!f.wakeSend,sendMode:f.mode,holdPolish:!!f.hold,level:f.level??4,autoSend:!!f.mode&&!f.phrase,
        wakePhase:f.phase,sleeping:['light','deep','word'].includes(f.phase),voicePTT:f.ptt,voiceRoute:f.route,voiceRouting:!!f.route})}))
    f.phaseChange=phase=>{f.phase=phase;advertise()}
    f.holds=[]
    hub.addEventListener('tab-dictation:route-ptt',e=>f.holds.push(JSON.parse(e.detail)))
    f.routed=()=>{
      const h=f.lastFocus
      f.mockFocus=h['X-TD-Target']
      f.text='Ignored. Dictate approved.'
      f.version=2
      const detail=JSON.stringify({sentences:['','approved.'],finalized:2,
        voiceFlags:['block','dictate'],voiceOriginal:['','Dictate approved.'],voiceLength:f.text.length,
        target:h['X-TD-Target'],tab:h['X-TD-Tab'],page:h['X-TD-Page'],start:+h['X-TD-Start'],version:2,
        origin:h['X-TD-Origin'],field:'textarea'})
      hub.dispatchEvent(new CustomEvent('tab-dictation:wake-log',{detail}))
    }
    f.nameAll=()=>{f.automatic=true;advertise()}
    f.heartbeat = setInterval(advertise,1700)
    f.enableWake = () => {
      f.wake=true
      f.mode=''
      f.lastFocus=null
      const status = hub.createElement('p')
      status.id='wake-status'
      const settings = hub.createElement('input')
      settings.id='wake-adapters'
      settings.value=JSON.stringify({[location.origin]:{
        format:{enabled:true,code:'await otoji.sleep(1); document.title = args + input.id; otoji.input.transform(text => text.toUpperCase())'},
        stop:{enabled:true,code:'otoji.mic.off()'},
        skip:{enabled:false,code:'document.title = "disabled"'},
        point:'bind'
      }})
      const send=hub.createElement('input')
      send.type='checkbox'
      send.id='wake-send'
      hub.body.append(status,settings,send)
      hub.addEventListener('tab-dictation:check-wake-send',event=>event.preventDefault())
      f.enableWakeSend = () => {
        f.skipClear=false
        f.wakeSend=send.checked=true
        advertise()
      }
      hub.addEventListener('tab-dictation:stop',()=>{f.stopped=true})
      let stamp=0
      f.voice = (line,duplicate=false)=>{
        const h=f.lastFocus
        status.textContent=''
        const detail=JSON.stringify({
          sentences:[line],finalized:1,target:h['X-TD-Target'],tab:h['X-TD-Tab'],page:h['X-TD-Page'],
          start:stamp=Math.max(Date.now(),stamp+1),title:document.title,origin:h['X-TD-Origin'],field:'textarea'
        })
        hub.dispatchEvent(new CustomEvent('tab-dictation:wake-log',{detail}))
        if (duplicate) hub.dispatchEvent(new CustomEvent('tab-dictation:wake-log',{detail}))
      }
      f.mixed=()=>{
        const h=f.lastFocus
        if(f.focusSend){
          f.mockFocus=h['X-TD-Target']
          f.text='Otoji Otoji skip over Just a sentence.'
          f.version=2
        }
        const detail=JSON.stringify({sentences:['Otoji Otoji skip over','Just a sentence.'],finalized:2,
          target:h['X-TD-Target'],tab:h['X-TD-Tab'],page:h['X-TD-Page'],start:+h['X-TD-Start'],version:2,
          origin:h['X-TD-Origin'],field:'textarea'})
        for(let i=0;i<2;i++)hub.dispatchEvent(new CustomEvent('tab-dictation:wake-log',{detail}))
      }
      f.status=()=>status.textContent
      advertise()
    }
    f.selection = () => {
      const attach=Element.prototype.attachShadow
      let pillRoot=f.rootFor('#td-pill')
      Element.prototype.attachShadow=function(options){
        const root=attach.call(this,options)
        if(this.hasAttribute('data-otoji-reading-picker')) f.picker=root
        else if(this.hasAttribute('data-otoji-panel')) f.panel=root
        else if(this.ownerDocument===document&&!this.hasAttribute('data-otoji-bound')) pillRoot=root
        return root
      }
      document.activeElement?.blur()
      hub.addEventListener('tab-dictation:read',e=>{f.read=JSON.parse(e.detail).text})
      hub.dispatchEvent(new CustomEvent('tab-dictation:reading-config',{detail:JSON.stringify({enabled:true,rules:[]})}))
      const p = document.createElement('p')
      p.textContent='Sample reading area'
      f.feed=p
      document.body.append(p)
      const range=document.createRange()
      range.selectNodeContents(p)
      document.getSelection().removeAllRanges()
      document.getSelection().addRange(range)
      f.point=selector=>{
        const r=pillRoot?.querySelector(selector)?.getBoundingClientRect()
        return r?.width ? [r.x+r.width/2,r.y+r.height/2] : null
      }
    }
    f.discover = () => {
      const feed=document.createElement('div')
      document.body.append(feed)
      f.answers=[]
      f.appendMessage=text=>{
        const row=document.createElement('div')
        row.textContent=text
        feed.append(row)
      }
      f.appendMessage('Older history')
      hub.addEventListener('tab-dictation:read',e=>f.answers.push(JSON.parse(e.detail).text))
      hub.dispatchEvent(new CustomEvent('tab-dictation:reading-config',{detail:JSON.stringify({enabled:true,auto:true,rules:[]})}))
    }
    f.scope = level=>{f.level=level;advertise()}
    f.beacon = flag=>set('tab-dictation.foreground.v1',flag?{tab:'other',tag:'1'.repeat(12),at:Date.now()}:null)
    f.setting = mode=>{f.mode=mode;advertise()}
    f.active = ()=>!!store.get(LOCK)
    f.matches = ()=>Array.from(remoteBadge.querySelectorAll('mark'),el=>el.textContent)
    f.stream = ()=>remoteBadge?.querySelector('[aria-hidden=true]')?.textContent || ''
    f.destination = ()=>remoteBadge?.querySelector('[role=status]')?.textContent || ''
    f.raw = text=>{ f.text=text; f.version++ }
    f.process = (raw,text,index=0,extra={})=>{
      const h=f.processFocus
      deliveryCandidate({target:h['X-TD-Target'],tab:h['X-TD-Tab'],page:h['X-TD-Page'],
        raw,text,index,processed:true,...extra},'cloud')
    }
    f.fresh = ()=>{f.text='';f.version=0;f.requests=[];f.fault=f.onPreview=''}
    f.reply = (raw,index=0,text=null,extra={})=>{
      const lock=store.get(LOCK)
      if (!lock) throw Error('Fixture expected an active lock')
      const {target,tab,page,mode} = lock
      if (mode==='local') {
        const sentences = Array.isArray(raw)? raw : [raw]
        return localSuggestions({target,tab,page,text:f.text,delivered:f.text,field:'textarea',
          reason:'written',sentences,finalized:sentences.length,...extra},index)
      }
      deliveryCandidate({target,tab,page,index,raw,text,...extra},mode)
    }
    hub.addEventListener('tab-dictation:receipt',event=>{
      const receipt=JSON.parse(event.detail)
      f.acks.push(receipt)
      if (receipt.result==='preview' && f.onPreview) f.fault=f.onPreview
    })
    hub.addEventListener('tab-dictation:lock-status',event=>{f.indicator=event.detail})
    f.expireMarker = ()=>set(LOCK,{mode:f.mode,tag:'1'.repeat(12),until:Date.now()+150})
    document.querySelector('button').addEventListener('click',()=>{
      const field = document.querySelector('#message')
      f.sent.push(field.value)
      f.appendMessage?.(field.value)
      if (!f.skipClear) {
        field.value=''
        field.dispatchEvent(new InputEvent('input',{bubbles:true}))
      }
    })
    advertise()
  },{script,local,base,micPage:process.argv.includes('--mic-page')})
  const field = page.locator('#message')
  const chord = async (modifier='Meta') => {
    assert.equal(page.url(),base+'chat/')
    await page.keyboard.press(modifier+'+Shift+Enter')
  }
  const wait = (fn,arg) => page.waitForFunction(fn,arg,{timeout:9000})
  const value = text => wait(t=>document.getElementById('message').value===t,text)
  if(process.argv.includes('--mic-page')){
    await page.evaluate(()=>{
      document.getElementById('message').id='test'
      window.fixture.enableWake()
      window.fixture.focusSend=true
      window.fixture.setting('local')
    })
    await page.locator('#test').focus()
    await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
    await page.evaluate(()=>window.fixture.mixed())
    await wait(()=>document.getElementById('test').value==='Just a sentence.')
    await page.waitForTimeout(1700)
    assert.equal(await page.locator('#test').inputValue(),'Just a sentence.')
    assert.deepEqual(await page.evaluate(()=>window.fixture.sent),[])
    console.log('Mic page test field receives ordinary text once and never sends')
  }else{
  const locked = (expected=true) => wait(e=>window.fixture.active()===e,expected)
  const start = async (mode='local',modifier='Meta')=>{
    await page.evaluate(mode=>{window.fixture.fresh();window.fixture.setting(mode)},mode)
    await field.fill('')
    await field.blur()
    await field.focus()
    await wait(()=>document.hasFocus()&&document.activeElement.id==='message')
    await wait(()=>!!document.documentElement.querySelector(':scope > div:not([data-otoji-bound])'))
    await chord(modifier)
    await locked()
  }
  const hear = async text=>{
    await page.evaluate(t=>window.fixture.raw(t),text)
    await wait(()=>window.fixture.requests.some(h=>+h['X-TD-Written']===window.fixture.version))
  }
  const reply = (...args)=>page.evaluate(args=>window.fixture.reply(...args),args)
  const sent = ()=>page.evaluate(()=>window.fixture.sent)
  const preview = async (text,index=0)=>{
    await value(text)
    await wait(i=>window.fixture.acks.some(r=>r.result==='preview' && r.index===i),index)
  }
  await wait(()=>window.fixture.rootFor('#td-pill')?.textContent.includes('OTOJI'))
  async function copyCaption(expected) {
    const box=await page.evaluate(()=>{
      const el=window.fixture.rootFor('#td-copy-caption').querySelector('#td-copy-caption')
      const {x,y,width,height}=el.getBoundingClientRect()
      return {x:x+width/2,y:y+height/2}
    })
    await page.mouse.click(box.x,box.y)
    await wait(text=>window.fixture.copied===text,expected)
  }
  await page.evaluate(()=>window.fixture.floating(Date.now()))
  await wait(()=>window.fixture.rootFor('#td-pill')?.textContent.includes('Unassigned sample'))
  assert.equal(await field.inputValue(),'')
  await copyCaption('Unassigned sample')
  for(const [phase,label] of [['light','浅眠'],['deep','深眠'],['loading','正在唤醒'],['word','等待唤醒口令'],['disabled','唤醒规则已关闭'],['on','清醒']]){
    await page.evaluate(v=>window.fixture.phaseChange(v),phase)
    await wait(s=>window.fixture.rootFor('#td-wake-state')?.querySelector('#td-wake-state').getAttribute('aria-label')===s,label)
  }
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.stored).includes('Unassigned sample')),false)
  const onset=await page.evaluate(()=>{
    const at=Date.now()
    window.fixture.speaking(at)
    return at
  })
  await page.waitForTimeout(45)
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Start'])
  assert.equal(await page.evaluate(()=>Number(window.fixture.lastFocus['X-TD-Start'])),onset)
  assert.equal(await field.inputValue(),'')
  for(const [draft,version] of [['Live',1],['Live caption',2]]){
    await page.evaluate(([d,v])=>window.fixture.caption(d,v),[draft,version])
    await wait(d=>window.fixture.rootFor('#td-pill')?.textContent.includes(d),draft)
    await copyCaption(draft)
    assert.ok(await field.evaluate(el=>el===document.activeElement))
    assert.equal(await field.inputValue(),'')
  }
  await field.blur()
  await page.evaluate(()=>{window.fixture.speaking(0);window.fixture.lastFocus=null})
  await page.waitForTimeout(50)
  const after=await page.evaluate(()=>Date.now())
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Start'])
  assert.ok(await page.evaluate(()=>Number(window.fixture.lastFocus['X-TD-Start']))>=after)
  await page.evaluate(()=>{window.fixture.typingRoot=window.fixture.rootFor('#td-pill')})
  for(const letter of 'hello'){
    await page.keyboard.type(letter)
    assert.ok(await page.evaluate(()=>window.fixture.typingRoot?.host.isConnected))
  }
  await page.waitForTimeout(500)
  assert.ok(await page.evaluate(()=>window.fixture.typingRoot===window.fixture.rootFor('#td-pill')))
  assert.equal(await field.inputValue(),'hello')
  await field.fill('')
  await page.waitForTimeout(500)
  console.log('Stable pill throughout manual input and recovery')
  console.log('Floating preview stays out of unfocused inputs and only ongoing speech bridges into focus')
  const processing=async(hold,phrase='')=>{
    await field.blur()
    await page.evaluate(([hold,phrase])=>{
      const f=window.fixture
      Object.assign(f,{hold,phrase,lastFocus:null,mockFocus:null,edits:[]})
      f.fresh()
      f.setting('cloud')
      const el=document.getElementById('message')
      el.value=''
      el.oninput=e=>f.edits.push([e.inputType,e.data,el.value])
    },[hold,phrase])
    await field.focus()
    await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
    await page.evaluate(()=>{
      const f=window.fixture
      f.processFocus=f.lastFocus
      f.mockFocus=f.lastFocus['X-TD-Target']
    })
  }
  const processText=(...args)=>page.evaluate(args=>window.fixture.process(...args),args)
  const waitPoll=async()=>{
    const previous=await page.evaluate(()=>window.fixture.requests.length)
    await wait(n=>window.fixture.requests.length>=n+3,previous)
  }
  await processing(true)
  await page.evaluate(()=>window.fixture.raw('Draft alpha. Draft beta.'))
  await waitPoll()
  assert.equal(await field.inputValue(),'')
  await processText('Draft beta.','Second result.',1)
  await processText('Draft alpha.','Wrong destination.',0,{page:'a'.repeat(32)})
  await waitPoll()
  assert.equal(await field.inputValue(),'')
  await processText('Draft alpha.','First result.')
  await value('First result. Second result.')
  await wait(()=>window.fixture.requests.some(h=>h['X-TD-Length']===String(window.fixture.text.length)))
  assert.deepEqual(await page.evaluate(()=>window.fixture.edits.map(e=>e[2])),['First result. Second result.'])
  const boxes=await page.evaluate(()=>window.fixture.stored.filter(([k,v])=>k.startsWith('tab-dictation.out.edit-') && v))
  assert.equal(boxes.length,3)
  assert.ok(boxes.every(([,v])=>!!v.iv))
  assert.doesNotMatch(JSON.stringify(boxes),/Draft alpha|Draft beta|First result|Second result/)
  await processing(false,'立即发送')
  await hear('Write blue today.')
  await processText('Write blue today.','Write green today.')
  await value('Write green today.')
  assert.deepEqual(await page.evaluate(()=>window.fixture.edits.slice(-2).map(e=>e.slice(0,2))),
    [['deleteContentBackward',null],['insertText','green']])
  await hear('Write blue today. Second draft.')
  await value('Write green today. Second draft.')
  await processText('Second draft.','Second revision.',1)
  await value('Write green today. Second revision.')
  assert.equal((await sent()).length,0)
  await processing(true,'立即发送')
  let transcript=''
  for(const [i,word] of ['First','Second'].entries()){
    const raw=word+' phrase 立即发送'
    transcript+=(i?' ':'')+raw
    await page.evaluate(t=>window.fixture.raw(t),transcript)
    await waitPoll()
    await processText(raw,word+' polished 立即发送',i)
    await wait(n=>window.fixture.sent.length===n,i+1)
    await value('')
  }
  assert.deepEqual(await sent(),['First polished','Second polished'])
  await page.evaluate(()=>{window.fixture.sent.length=0;window.fixture.acks.length=0})
  await processing(false)
  await hear('Keep this draft.')
  await field.fill('Manual edit')
  await processText('Keep this draft.','Unwanted change.')
  await page.waitForTimeout(650)
  assert.equal(await field.inputValue(),'Manual edit')
  await processing(true)
  await page.evaluate(()=>window.fixture.raw('Previous field.'))
  await waitPoll()
  await page.locator('#second').focus()
  await processText('Previous field.','Late correction.')
  await page.waitForTimeout(550)
  assert.equal(await field.inputValue(),'')
  assert.equal(await page.locator('#second').inputValue(),'')
  assert.equal((await sent()).length,0)
  await page.evaluate(()=>{window.fixture.lastFocus=null})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Target'])
  assert.equal(await field.inputValue(),'')
  assert.deepEqual(await page.evaluate(()=>window.fixture.edits),[])
  await field.blur()
  await page.evaluate(()=>{
    const f=window.fixture
    Object.assign(f,{hold:false,phrase:'',mockFocus:null})
    document.getElementById('message').oninput=null
    f.fresh()
    f.setting('local')
  })
  console.log('Encrypted wait mode, ordered results and focused backspace revisions preserve ASR offsets and manual edits')
  await field.fill('')
  await field.blur()
  await page.evaluate(()=>{window.fixture.lastFocus=null})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Target'])
  await page.evaluate(()=>{window.fixture.late=window.fixture.lastFocus['X-TD-Target']})
  await page.locator('#second').focus()
  await value('Late result')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  assert.equal(await page.locator('#second').inputValue(),'')
  console.log('Late final delivered to original composer without changing focus')
  await field.fill('')
  await field.blur()
  // A protected focus must emit only a mask. Treating it as an unassigned
  // utterance would still put private speech into the microphone journal.
  await page.evaluate(()=>{
    const section = document.createElement('section')
    section.id = 'privacy-cases'
    section.innerHTML = `
      <div data-private><textarea id="marked"></textarea></div>
      <input id="described" aria-description="One-time code">
      <span id="note">Editor</span><span hidden id="pay">Payment PIN</span>
      <input id="reference" aria-describedby="note pay">
      <form id="external" data-private></form><input form="external" id="outside">
      <div id="box" data-no-dictation></div>
      <div id="slot-parent"><input id="projected"></div>`
    document.body.appendChild(section)
    section.querySelector('#box').attachShadow({mode:'open'}).innerHTML = '<textarea id="nested"></textarea>'
    section.querySelector('#slot-parent').attachShadow({mode:'open'}).innerHTML =
      '<div data-private><slot></slot></div>'
  })
  for (const id of ['marked','described','reference','outside','nested','projected']) {
    const previous = await page.evaluate(()=>window.fixture.lastFocus?.['X-TD-Target'])
    await page.locator('#'+id).focus()
    await wait(last=>window.fixture.lastFocus?.['X-TD-Target'] !== last, previous)
    const masked = await page.evaluate(()=>window.fixture.lastFocus)
    assert.equal(masked['X-TD-Mode'],'sensitive',id)
    const keys = ['X-TD-At','X-TD-Mode','X-TD-Start','X-TD-Target','X-TD-Version']
    if (!hosted) keys.push('X-TD-Session') // Loopback transport authentication.
    assert.deepEqual(Object.keys(masked).sort(),keys.sort())
  }
  await page.locator('#privacy-cases').evaluate(section=>section.remove())
  console.log('Private fields, accessible descriptions, form owners, shadow hosts and slots send anonymous masks')
  await field.focus()
  await page.evaluate(()=>{
    const event=new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,ctrlKey:true,bubbles:true,cancelable:true})
    document.activeElement.dispatchEvent(event)
  })
  await locked(false)
  await page.evaluate(()=>window.fixture.setting(''))
  await chord()
  await locked(false)
  await page.evaluate(()=>window.fixture.scope(0))
  await field.dblclick()
  await locked(false)
  await page.evaluate(()=>window.fixture.scope(1))
  await field.dblclick()
  await locked()
  await wait(()=>window.fixture.destination().includes('仅写入'))
  await page.evaluate(()=>{
    Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false})
    window.dispatchEvent(new Event('blur'))
  })
  await wait(()=>window.fixture.destination().includes('已暂停'))
  await page.evaluate(()=>{window.fixture.scope(3);window.fixture.beacon(true)})
  await wait(()=>window.fixture.destination().includes('仅写入'))
  await page.evaluate(()=>window.fixture.beacon(false))
  await wait(()=>window.fixture.destination().includes('已暂停'))
  await page.evaluate(()=>{
    delete document.hasFocus
    window.dispatchEvent(new Event('focus'))
    window.fixture.scope(4)
  })
  await wait(()=>window.fixture.destination().includes('仅写入'))
  await page.evaluate(()=>{window.fixture.partial=true;window.fixture.raw('Draft only')})
  await wait(()=>window.fixture.stream().includes('Draft only'))
  assert.deepEqual(await page.evaluate(()=>window.fixture.matches()),['Draft'])
  assert.equal(await field.inputValue(),'')
  await page.evaluate(()=>{window.fixture.partial=false})
  await value('Draft only')
  await page.keyboard.press('Escape')
  await locked(false)
  await page.evaluate(()=>{window.fixture.fresh();window.fixture.setting('local')})
  await field.fill('Existing draft')
  await field.dblclick({position:{x:20,y:10}})
  await locked(false)
  await field.blur()
  await field.focus()
  await wait(()=>!!document.documentElement.querySelector(':scope > div:not([data-otoji-bound])'))
  await chord()
  await locked(false)
  assert.equal(await field.inputValue(),'Existing draft')
  console.log('Untrusted shortcut, no polishing provider and preexisting text cannot arm the lock')
  await page.evaluate(()=>{window.fixture.phrase='立即发送'})
  await start()
  await hear('草稿正文。')
  await reply('草稿正文。')
  await value('草稿正文。')
  assert.deepEqual(await sent(),[])
  await hear('草稿正文。立即发送。')
  await reply(['草稿正文。','立即发送。'],1)
  await wait(()=>window.fixture.sent.length===1)
  assert.deepEqual(await sent(),['草稿正文。'])
  await value('')
  await page.keyboard.press('Escape')
  await locked(false)
  await page.evaluate(()=>{const f=window.fixture;f.sent.pop();f.phrase='';f.fresh();f.setting('local')})
  console.log('Explicit phrase sends a verified spoken draft with timer off')

  await field.fill('')
  await field.blur()
  await field.focus()
  await field.dblclick()
  await locked()
  await wait(()=>window.fixture.destination().includes('Dictation chat fixture'))
  await page.locator('#second').focus()
  await locked()
  await page.evaluate(()=>{
    Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false})
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
    window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await hear('First utterance')
  assert.equal(await reply('First utterance',0,null,{finalized:0}),0)
  assert.equal(await reply('First utterance',0,null,{delivered:'First'}),0)
  assert.equal(await reply('Not the acknowledged sentence'),0)
  assert.deepEqual(await sent(),[])
  await reply('First utterance')
  await preview('First utterance.')
  await page.evaluate(()=>{window.fixture.refining=true})
  await page.waitForTimeout(1850)
  assert.deepEqual(await sent(),[])
  await page.evaluate(()=>{window.fixture.refining=false})
  await reply('First utterance')
  await wait(()=>window.fixture.sent.length===1)
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  await page.evaluate(()=>{
    delete document.hasFocus
    delete document.visibilityState
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await value('')
  await hear('First utterance Second utterance Third utterance')
  await value('Second utterance Third utterance')
  await reply(['First utterance','Second utterance','Third utterance'],1)
  await preview('Second utterance.',1)
  await preview('Third utterance.',2)
  await wait(()=>window.fixture.sent.length===3)
  await value('')
  await locked()
  await page.keyboard.press('Escape')
  await locked(false)
  assert.deepEqual(await sent(),['First utterance.','Second utterance.','Third utterance.'])
  console.log('Local sentences were sent once each and cumulative ASR did not replay an earlier message')

  await start('cloud','Control')
  await hear('Open oto ji')
  await reply('Open oto ji',0,'Do not deliver.',{page:'a'.repeat(32)})
  await reply('Open oto ji',0,'Open Otoji.')
  await preview('Open Otoji.')
  await wait(()=>window.fixture.sent.length===4)
  await value('')
  await hear('Open oto ji More words')
  await reply('More words',1,'')
  await locked(false)
  assert.equal(await field.inputValue(),'More words')
  assert.equal((await sent()).at(-1),'Open Otoji.')
  console.log('Ctrl shortcut, private suggestions, matching destination and no raw fallback on failure')

  for (const reason of ['escape','edit','button','revoke','provider','hidden']) {
    await start()
    await hear('Cancel this sentence')
    await reply('Cancel this sentence')
    await preview('Cancel this sentence.')
    if (reason==='escape') await page.keyboard.press('Escape')
    if (reason==='edit') await field.fill('Rewritten by hand')
    if (reason==='button') await page.locator('button').evaluate(b=>{b.innerText='Buy'})
    if (reason==='hidden') await page.locator('button').evaluate(b=>{b.hidden=true})
    if (reason==='revoke') await page.evaluate(()=>{window.fixture.setting('')})
    if (reason==='provider') await page.evaluate(()=>{window.fixture.setting('cloud')})
    await locked(false)
    await page.locator('button').evaluate(b=>{b.innerText='Send';b.hidden=false})
    if (reason==='edit') assert.equal(await field.inputValue(),'Rewritten by hand')
    assert.equal((await sent()).length,4,reason)
  }
  await start()
  await hear('Password 123456')
  await reply('Password 123456')
  await locked(false)
  assert.equal((await sent()).length,4)
  console.log('Escape, edits, changed or hidden controls, provider changes and private text cancel sending')

  for (const reason of ['closed','done','silent']) {
    await start()
    await hear('Delayed confirmation')
    await page.evaluate(reason=>{window.fixture.onPreview=reason},reason)
    await reply('Delayed confirmation')
    await locked(false)
    assert.equal(await field.inputValue(),'Delayed confirmation.')
    assert.equal(await page.evaluate(()=>window.fixture.acks.at(-1).result),'interrupted',reason)
    assert.equal((await sent()).length,4,reason)
  }
  await start()
  await hear('Another draft')
  await page.evaluate(()=>{window.fixture.fault='done'})
  await locked(false)
  assert.equal(await field.inputValue(),'Another draft')
  assert.equal(await page.evaluate(()=>window.fixture.acks.at(-1).result),'interrupted')
  assert.equal((await sent()).length,4)
  console.log('A closed, finished or silent interval cancels the preview and preserves the draft')

  await start()
  await hear('Private draft')
  await reply('Private draft')
  await preview('Private draft.')
  await page.locator('#chat').evaluate(form=>form.setAttribute('data-private',''))
  await locked(false)
  await page.waitForTimeout(1500)
  assert.equal(await field.inputValue(),'Private draft.')
  assert.equal((await sent()).length,4)
  await page.locator('#chat').evaluate(form=>form.removeAttribute('data-private'))
  console.log('Marking a composer private during preview cancels delivery and keeps the draft')

  await page.evaluate(()=>{window.fixture.skipClear=true})
  await start()
  await hear('One attempt')
  await reply('One attempt')
  await locked(false)
  assert.equal((await sent()).length,5)
  assert.equal((await sent()).at(-1),'One attempt.')
  assert.equal(await field.inputValue(),'One attempt.')
  assert.equal(await page.evaluate(()=>{window.fixture.expireMarker();return window.fixture.indicator}),'local')
  await wait(()=>window.fixture.indicator==='')
  console.log('The dashboard drops a stale marker even if its owner cannot delete it')
  await field.fill('')
  await field.focus()
  await page.evaluate(()=>window.fixture.enableWake())
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  const voice = async (phrase,result) => {
    await page.evaluate(s=>window.fixture.voice(s),phrase)
    await wait(s=>window.fixture.status().includes(s),result).catch(async err=>{
      console.error('Voice status',await page.evaluate(()=>window.fixture.status()))
      throw err
    })
  }
  await page.evaluate(()=>window.fixture.mixed())
  await value('Just a sentence.')
  await field.fill('')
  await field.blur()
  await page.evaluate(()=>{window.fixture.lastFocus=null})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await field.blur()
  await page.evaluate(()=>{const f=window.fixture;f.fresh();f.focusSend=true;f.skipClear=false;f.lastFocus=null;f.setting('local')})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await page.evaluate(()=>window.fixture.mixed())
  await wait(()=>window.fixture.sent.length===6)
  assert.equal((await sent()).at(-1),'Just a sentence.')
  await field.blur()
  await page.evaluate(()=>{
    const f=window.fixture
    f.fresh(); f.sent.pop(); f.lastFocus=null; f.ptt='F8'; f.route='Paused'; f.setting('local')
    window.dispatchEvent(new KeyboardEvent('keydown',{code:'F8'}))
  })
  await page.keyboard.down('F8')
  await wait(()=>window.fixture.holds.length>=2)
  await page.keyboard.up('F8')
  await wait(()=>window.fixture.holds.at(-1)?.held===false)
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await wait(()=>window.fixture.rootFor('#td-pill')?.querySelector('#td-pill')?.textContent.includes('Paused'))
  const holds=await page.evaluate(()=>window.fixture.holds)
  assert.ok(holds.every(h=>h.tab===holds[0].tab && Object.keys(h).length===2))
  await page.keyboard.press('F8')
  await page.evaluate(()=>window.fixture.routed())
  await wait(()=>window.fixture.sent.length===6)
  assert.equal((await sent()).at(-1),'approved.')
  assert.deepEqual(await page.evaluate(()=>window.fixture.holds),holds)
  await field.blur()
  await page.evaluate(()=>{window.fixture.route='';window.fixture.ptt=''})
  await page.evaluate(()=>{const f=window.fixture;f.sent.pop();f.mockFocus=null;f.focusSend=false;f.lastFocus=null;f.setting('')})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  console.log('Mixed command and dictation delivered only the ordinary final once')
  await page.evaluate(()=>window.fixture.discover())
  await voice('Otoji Otoji skip over','未启用')
  await page.evaluate(()=>window.fixture.enableWakeSend())
  await voice('小音小音 bind orbit 立即执行','已绑定')
  const pillHas=(text,shown=true)=>wait(([name,want])=>{
    const pill=window.fixture.rootFor('#td-pill')?.querySelector('#td-pill')
    return pill && pill.textContent.includes(name)===want
  },[text,shown])
  await pillHas('🎙 → orbit')
  const second=page.locator('#second')
  await second.focus()
  await pillHas('orbit',false)
  await page.evaluate(()=>window.fixture.voice('orbit orbit send me over',true))
  await wait(()=>window.fixture.status().includes('已发送'))
  assert.deepEqual((await sent()).slice(5),['send me'])
  assert.equal(await field.inputValue(),'')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  await voice('orbit orbit send again over','已发送')
  assert.deepEqual((await sent()).slice(5),['send me','send again'])
  assert.equal(await field.inputValue(),'')
  assert.equal(await second.inputValue(),'')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  await page.evaluate(()=>window.fixture.appendMessage('Only the new answer'))
  await wait(()=>window.fixture.answers.length>0)
  assert.deepEqual(await page.evaluate(()=>window.fixture.answers),['Only the new answer'])
  console.log('Two confirmed voice sends located their shared history and only the new reply was queued')
  await voice('orbit draft only over','已写入')
  assert.equal(await field.inputValue(),'draft only')
  assert.equal((await sent()).length,7)
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  const bound=async selector=>{
    await wait(s=>window.fixture.rootFor(s)?.querySelector(s).getBoundingClientRect().width>0,selector)
    return page.evaluate(s=>{
      const rect=window.fixture.rootFor(s).querySelector(s).getBoundingClientRect()
      return [rect.x+rect.width/2,rect.y+rect.height/2]
    },selector)
  }
  const label=()=>page.evaluate(()=>window.fixture.rootFor('#td-bound-label')?.querySelector('#td-bound-label')?.innerText)
  assert.match(await label(),/orbit/)
  const icon=await bound('#td-bound-icon')
  const rect=await field.boundingBox()
  assert.ok(icon[1]>rect.y+rect.height)
  await page.mouse.move(...icon)
  await page.mouse.click(...await bound('#td-bound-rename'))
  await page.keyboard.type('nova')
  await page.mouse.click(...await bound('#td-bound-save'))
  await wait(()=>window.fixture.rootFor('#td-bound-name')?.querySelector('#td-bound-name').textContent==='nova')
  await page.mouse.move(0,0)
  assert.equal(await label(),'nova')
  await field.focus()
  await pillHas('🎙 → nova')
  await pillHas('orbit',false)
  await page.mouse.move(...await bound('#td-bound-icon'))
  await page.mouse.click(...await bound('#td-bound-remove'))
  await wait(()=>!document.querySelector('[data-otoji-bound]'))
  await field.focus()
  await pillHas('nova',false)
  assert.equal(await field.inputValue(),'draft only')
  console.log('Floating binding icon renamed and removed without altering the draft')
  console.log('Double wake sent once per final log without moving focus; a single wake kept the draft')
  await field.fill('')
  await field.blur()
  await page.evaluate(()=>{window.fixture.lastFocus=null})
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await voice('Otoji Otoji Dictation chat fixture format Cue over','脚本已执行')
  assert.equal(await page.title(),'Cuemessage')
  await voice('Otoji Otoji point delta over','已绑定')
  await voice('delta hello 完毕','已写入')
  assert.equal(await field.inputValue(),'HELLO')
  await voice('小音小音发送立即执行','请说完整')
  assert.equal(await field.inputValue(),'HELLO')
  await voice('小音小音清除草稿立即执行','已清除草稿')
  assert.equal(await field.inputValue(),'')
  await voice('delta hello 完毕','已写入')
  await second.focus()
  await voice('小音小音 delta 发送草稿立即执行','已请求发送')
  assert.equal(await field.inputValue(),'')
  assert.equal((await sent()).at(-1),'HELLO')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  console.log('Full command cleared an owned draft and sent a named draft without stealing focus')
  await page.evaluate(()=>window.fixture.selection())
  const pill='button[aria-label*="语音预览与页面设置"]'
  await wait(s=>!!window.fixture.point(s),pill)
  await page.mouse.move(...await page.evaluate(s=>window.fixture.point(s),pill))
  await wait(()=>!!window.fixture.point('#td-bind-selection'))
  const coords=await page.evaluate(()=>window.fixture.point('#td-bind-selection'))
  await page.mouse.move(...coords,{steps:8})
  await page.mouse.click(...coords)
  await wait(()=>window.fixture.picker?.querySelector('#td-confirm-reading')?.disabled===false)
  const confirm=await page.evaluate(()=>{
    const box=window.fixture.picker.querySelector('#td-confirm-reading').getBoundingClientRect()
    return [box.x+box.width/2,box.y+box.height/2]
  })
  assert.equal(await page.evaluate(()=>window.fixture.read),undefined)
  await page.mouse.click(...confirm)
  await wait(()=>!document.querySelector('[data-otoji-reading-picker]'))
  assert.equal(await page.evaluate(()=>getSelection().toString()),'Sample reading area')
  await page.evaluate(()=>window.fixture.feed.append(' Only new sentences.'))
  await wait(()=>window.fixture.read==='Only new sentences.')
  console.log('Explicit confirmation preserved the selection and spoke only new messages')
  for(const [side,x] of [['left',1],['right',999]]){
    const p=await page.evaluate(()=>window.fixture.point('#td-pill'))
    await page.mouse.move(...p)
    await page.mouse.down()
    await page.mouse.move(x,350,{steps:12})
    await page.mouse.up()
    await wait(side=>!!window.fixture.point('#td-pill[data-dock='+side+']'),side)
    await page.mouse.click(...await page.evaluate(()=>window.fixture.point('#td-pill')))
    await wait(()=>!!window.fixture.point('#td-pill:not([data-dock])'))
  }
  await page.mouse.move(...await page.evaluate(()=>window.fixture.point('#td-pill')))
  console.log('Dragged to both edges, collapsed and restored the badge')
  const tap=async selector=>{
    await wait(s=>!!window.fixture.point(s),selector)
    const xy=await page.evaluate(s=>window.fixture.point(s),selector)
    await page.mouse.click(...xy)
  }
  await tap('#td-panel')
  await wait(()=>window.fixture.panel?.querySelector('main')?.textContent.includes('send me'))
  const panelTap=async label=>{
    const xy=await page.evaluate(name=>{
      const button=[...window.fixture.panel.querySelectorAll('button')].find(b=>b.textContent===name)
      const r=button.getBoundingClientRect()
      return [r.x+r.width/2,r.y+r.height/2]
    },label)
    await page.mouse.click(...xy)
  }
  await panelTap('热词')
  await page.evaluate(()=>window.fixture.panel.querySelector('textarea').value='ExampleToken')
  await panelTap('保存热词')
  await wait(()=>window.fixture.panel.querySelector('footer').textContent.includes('已保存'))
  await page.keyboard.press('Escape')
  await wait(()=>!window.fixture.panel.host.isConnected)
  console.log('Encrypted delivery history and hotword popup opened and closed')
  await page.evaluate(()=>{ getSelection().removeAllRanges(); window.fixture.lastFocus=null })
  await field.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await page.evaluate(()=>{
    for(const tag of ['input','textarea']){
      const el=document.createElement(tag)
      el.style='display:block;margin:38px 10px;width:200px;height:28px'
      document.body.append(el)
    }
    window.fixture.nameAll()
  })
  await wait(()=>[...document.querySelectorAll('[data-otoji-bound]')].filter(el=>getComputedStyle(el).visibility==='visible').length>=4)
  const names=await page.evaluate(()=>[...document.querySelectorAll('[data-otoji-bound]')].map(el=>window.fixture.roots.get(el).querySelector('#td-bound-label').textContent))
  assert.equal(new Set(names).size,names.length)
  assert.ok(names.every(Boolean))
  assert.equal(await page.evaluate(()=>document.activeElement.id),'message')
  console.log('Visible distinct labels on all four fields including unfocused controls')
  await page.evaluate(()=>{
    const el=document.createElement('textarea')
    el.id='mobile-composer-prompt'
    el.style='display:block;width:619px;height:24px'
    document.body.prepend(el)
  })
  await wait(()=>document.querySelectorAll('[data-otoji-bound]').length>=5)
  await page.evaluate(()=>{
    const el=document.createElement('div')
    window.fixture.beforeSwap=new Set(document.querySelectorAll('[data-otoji-bound]'))
    el.id='prompt-textarea'
    el.className='ProseMirror'
    el.contentEditable='true'
    el.style='width:500px;height:30px'
    document.querySelector('#mobile-composer-prompt').replaceWith(el)
  })
  await wait(()=>[...document.querySelectorAll('[data-otoji-bound]')].some(el=>!window.fixture.beforeSwap.has(el)&&getComputedStyle(el).visibility==='visible'))
  console.log('Late mobile textarea and rich composer discovery passed')
  // Run after the badge lifecycle assertions; the case leaves its own
  // draft and does not alter another test's bound editor.
  const rich=page.locator('#prompt-textarea')
  await page.evaluate(()=>{window.fixture.lastFocus=null})
  await rich.focus()
  await wait(()=>!!window.fixture.lastFocus?.['X-TD-Tab'])
  await voice('小音小音绑定输入框青杉白云立即执行','已绑定')
  await second.focus()
  await voice('青山白云，测试投送，完毕完毕','已写入')
  assert.equal(await rich.innerText(),'测试投送')
  assert.equal(await second.inputValue(),'')
  assert.equal((await sent()).length,8)
  assert.equal(await page.evaluate(()=>document.activeElement.id),'second')
  console.log('A Han ASR variation reached the unfocused bound rich composer as a draft only')
  await voice('Otoji Otoji stop over','已关闭')
  assert.ok(await page.evaluate(()=>window.fixture.stopped))
  assert.equal((await sent()).length,8)
  console.log('Origin-bound page script, disabled script, alias, draft transform and mic stop passed')
  const events = await page.evaluate(()=>{
    clearInterval(window.fixture.heartbeat)
    return {stored:JSON.stringify(window.fixture.stored),results:window.fixture.acks.map(r=>r.result)}
  })
  assert.ok(events.results.includes('stalled'))
  assert.equal(events.stored.includes('tab-dictation.focus'),hosted)
  assert.doesNotMatch(events.stored,/Dictation chat fixture|Draft only|One attempt|Otoji|utterance|123456|Cancel this sentence|Rewritten by hand|Delayed confirmation|Another draft|otoji.input.transform|Cuemessage|send me|send again|orbit|Sample reading area|ExampleToken|Late result/)
  assert.deepEqual(errors,[])
  console.log('No second click after uncertain delivery and no plaintext in manager messages')
  }
} catch (error) {
  console.error('Fixture state',await page.evaluate(()=>({
    focus:document.activeElement?.id, current:document.querySelector('#message')?.value,
    locked:window.fixture?.active?.(), reasons:window.fixture?.acks.map(r=>r.result),
    sent:window.fixture?.sent, responses:window.fixture?.requests?.length
  })).catch(()=>null),errors)
  throw error
} finally { await browser.close() }
