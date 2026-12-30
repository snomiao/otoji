import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../public/locations.js',import.meta.url),'utf8')

test('Whisper presets prefill only the intended service and clear prior credentials and consent',()=>{
  const fields=new Map()
  const $=id=>{
    if(!fields.has(id))fields.set(id,{})
    return fields.get(id)
  }
  const make=(tag,className,textContent)=>({tag,className,textContent,children:[],
    append(...children){this.children.push(...children)},
    addEventListener(name,fn){this[name]=fn}})
  const modal={showModal(){this.open=true},close(){this.open=false}}
  const on=(node,type,fn)=>{node[type]=fn}
  const context={$,make,on,entry:{stage:'asr'},info:{asr:['ASR','']},modal,select:{},button:{}}
  const fill=runInNewContext(
    source.slice(source.indexOf('    let configuring'),source.indexOf("    on(modal,'cancel'"))+
    source.slice(source.indexOf('    function configurePreset('),source.indexOf('    // One selectable cell'))+
    '\nfillPresets',context)
  const dialog=make('dialog')
  dialog.close=()=>{}
  fill(dialog,{})
  const rows=dialog.children[0].children
  for(const [model,url] of [
    ['whisper-large-v3','https://api.groq.com/openai/v1/audio/transcriptions'],
    ['whisper-large-v3-turbo','https://api.groq.com/openai/v1/audio/transcriptions'],
    ['whisper-1','https://api.openai.com/v1/audio/transcriptions'],
    ['gpt-transcribe','https://api.openai.com/v1/audio/transcriptions'],
    ['Qwen/Qwen3-ASR-1.7B','']
  ]){
    const row=rows.find(item=>item.value===model)
    modal.close()
    $('provider-key').value='previous-key'
    $('provider-consent').checked=true
    row.click({isTrusted:false})
    assert.equal(modal.open,false)
    row.click({isTrusted:true})
    assert.equal(modal.open,true)
    assert.equal($('provider-url').value,url)
    assert.equal($('provider-model').value,model)
    assert.equal($('provider-key').value,'')
    assert.equal($('provider-consent').checked,false)
    assert.equal($('provider-warning').textContent.includes('2027-02-26'),model==='whisper-1')
    $('provider-key').value='current-key'
    $('provider-consent').checked=true
    $('provider-url').input()
    assert.equal($('provider-key').value,'')
    assert.equal($('provider-consent').checked,false)
  }
})

test('live activity overrides only its matching cell and restores the latest status',()=>{
  class Node {
    dataset={}
    children=[]
    setAttribute(k,v){this[k]=v}
    removeAttribute(k){delete this[k]}
    append(child){this.children.push(child)}
    replaceChildren(...items){this.children=items}
  }
  const document={createElementNS:()=>new Node()}
  const definitions=source.slice(source.indexOf('  const statuses='),source.indexOf('  const $=id'))
  const render=runInNewContext(definitions+'\nstatusIcon',{document})
  const slot=new Node(), paths=new Set()
  for(const state of ['disabled','pending','idle','ready','saved','download','downloading','loading','running','cloud','disconnected','error','clock','edit','context','tag','speaker']){
    render(slot,state)
    assert.equal(slot.dataset.state,state)
    assert.equal(slot['aria-label'],slot.title)
    assert.ok(slot.title)
    const d=slot.children[0].children[0].d
    assert.ok(!paths.has(d))
    paths.add(d)
  }
  for(const id of ['browser','qwen3:4b','api','byok','campp','browser-native']){
    const target=new Node(), other=new Node()
    const slots=new Map([[target,{id}],[other,{id:'other'}]])
    const env={slots,document,modelName:key=>'model '+key,live:{id,state:'loading'}}
    const draw=runInNewContext(definitions+source.slice(source.indexOf('    function displayState('),
      source.indexOf('    function activity('))+'\n;({icon,paintSlot})',env)
    draw.icon(target,'saved','已下载')
    draw.icon(other,'saved','已下载')
    assert.equal(target.dataset.state,'loading')
    assert.equal(target.title,'model '+id+' · 正在载入内存')
    draw.icon(target,'downloading')
    assert.equal(target.dataset.state,'downloading')
    assert.equal(other.dataset.state,'saved')
    env.live={id,state:'running',label:'Selected model'}
    draw.icon(target,'ready','已就绪')
    assert.equal(target['aria-label'],'Selected model · 运行中')
    env.live=null
    draw.paintSlot(target,slots.get(target))
    assert.equal(target.dataset.state,'ready')
    assert.equal(target.title,'已就绪')
  }
})

test('ASR speeds flag slow history, draw the 1× line and leave unchanged cells alone',()=>{
  class Node {
    dataset={}
    children=[]
    setAttribute(k,v){this[k]=v}
    set textContent(value){this.text=value;this.children=[]}
    append(child){this.children.push(child)}
  }
  const document={createElementNS:()=>new Node()}
  const draw=runInNewContext(source.slice(source.indexOf('  function paintSpeed('),
    source.indexOf('  // The select remains'))+'\npaintSpeed',{document})
  const slot=new Node()
  draw(slot,null)
  assert.equal(slot.text,'未测')
  const fast={rate:2.1,at:1000,source:'test'}
  const slow={rate:0.5,at:5000,source:'usage'}
  draw(slot,{...fast,points:[fast]})
  assert.equal(slot.text,'2.1×')
  assert.equal(slot.children.length,0)
  const report={...slow,stale:true,points:[fast,{rate:1,at:2000,source:'probe'},slow]}
  draw(slot,report)
  assert.equal(slot.text,'历史 慢 0.50×')
  assert.equal(slot.dataset.slow,'true')
  assert.match(slot.title,/实际听写.*低于实时速度/)
  assert.match(slot.title,/模型测试[\s\S]*自动探测[\s\S]*实际听写/)
  assert.match(slot['aria-label'],/历史数据.*1× 实时速度/)
  const svg=slot.children[0]
  assert.equal(svg.children[0].d,'M0 12H72')
  assert.equal(svg.children[1].d,'M1 2 L19 12 L71 16')
  draw(slot,structuredClone(report))
  assert.equal(slot.children[0],svg)
  draw(slot,{...slow,rate:0.999})
  assert.equal(slot.text,'慢 <1×')
  assert.equal(slot.children.length,0)
  draw(slot,{...fast,rate:NaN})
  assert.equal(slot.text,'未测')
})

function fixture(url,browser=false,fetch,localStorage) {
  const ids=new Map(),rows=[],opened=[],confirmed=[]
  let choice='',allow=false
  class Element {
    constructor(){this.listeners={};this.dataset={};this.value='';this.children=[]}
    setAttribute(name,value){this[name]=value}
    append(...items){this.children.push(...items)}
    after(...items){rows.push(...items)}
    remove(){
      const list=this.parent?.options || rows
      if(list.includes(this))list.splice(list.indexOf(this),1)
    }
    add(item){item.parent=this;this.options.push(item)}
    addEventListener(name,fn,{signal}){
      const group=this.listeners[name]??=new Set()
      group.add(fn)
      signal.addEventListener('abort',()=>group.delete(fn),{once:true})
    }
    pick(value,trusted=true) {
      this.value=value
      for(const fn of this.listeners.change)fn({isTrusted:trusted,stopImmediatePropagation(){}})
    }
  }
  class Option extends Element {
    constructor(text,value){super();this.textContent=text;this.value=value}
  }
  for(const field of ['dialog','url','model','consent','key','error','cancel','apply'])
    ids.set('provider-'+field,new Element())
  const select=new Element()
  select.options=[]
  select.add(new Option('自动','auto'))
  select.add(new Option('CAM++ · 中英','campp'))
  select.value='auto'
  ids.set('speaker-model',select)
  ids.set('speaker-record',new Element())
  if(fetch){
    const asr=new Element()
    asr.options=[]
    asr.add(new Option('自动','auto'))
    asr.value='auto'
    ids.set('asr-model',asr)
    ids.set('native-connect',new Element())
    ids.set('native-status',new Element())
  }
  const document={documentElement:{dataset:{browser:String(browser)}},
    getElementById:id=>ids.get(id),createElement:()=>new Element()}
  const window={prompt:()=>choice,confirm:text=>{confirmed.push(text);return allow},
    alert(){},open:(...args)=>opened.push(args)}
  runInNewContext(source,{AbortSignal,navigator:{},fetch,localStorage,document,location:new URL(url),window,Option,URL})
  function mount(){
    const ctrl=new AbortController()
    window.TabDictationLocations.mount(ctrl.signal,()=>{})
    return ctrl
  }
  const signal=mount()
  return {ids,select,rows,opened,confirmed,mount,signal,option:k=>select.options.find(o=>o.value===k),
    setURL:v=>choice=v,approve:()=>allow=true}
}

test('CAM++ uses the actual execution location and never opens a URL on mount',()=>{
  for(const [url,browser,label,here] of [
    ['https://otoji.org/dictation/',true,'浏览器','browser'],
    ['http://127.0.0.1:17860/',false,'本机 Otoji App','app'],
    ['http://[::1]:17860/',false,'本机 Otoji App','app'],
    ['https://jr.example.org/dictation/',false,'远端 JR','remote']
  ]){
    const h=fixture(url,browser)
    assert.ok(h.option('campp').textContent.includes(label))
    assert.ok(h.option('campp').textContent.includes('CAM++'))
    assert.equal(h.option(here),undefined)
    assert.equal(h.option('byok').disabled,false)
    h.select.pick('campp')
    assert.equal(h.select.value,'campp')
    assert.deepEqual(h.opened,[])
  }
})

test('cross-location selection requires a trusted action, compatible URL and separate confirmation',()=>{
  const h=fixture('https://otoji.org/dictation/',true)
  h.select.pick('campp')
  for(const bad of ['http://host.test/', 'javascript:alert(1)', 'https://x:y@host.test/', 'https://host.test/?key=x','https://host.test/#x','https://localhost/']){
    h.setURL(bad)
    h.select.pick('remote')
  }
  h.setURL('https://host.test/dictation/')
  h.select.pick('remote',false)
  h.select.pick('app')
  assert.equal(h.confirmed.length,0)
  h.select.pick('remote')
  assert.equal(h.confirmed.length,1)
  assert.equal(h.opened.length,0)
  h.approve()
  h.select.pick('remote')
  assert.deepEqual(h.opened,[['https://host.test/dictation/','_blank','noopener,noreferrer']])
  assert.equal(h.select.value,'campp')
  h.setURL('http://127.0.0.1:17860/')
  h.select.pick('app')
  assert.equal(h.opened.at(-1)[0],'http://127.0.0.1:17860/')
})

test('remount cleans the old location controls and keeps a single navigation listener',()=>{
  const h=fixture('https://host.test/dictation/')
  assert.equal(h.rows.length,1)
  h.signal.abort()
  assert.equal(h.rows.length,0)
  h.mount()
  assert.equal(h.rows.length,1)
  h.approve()
  h.select.pick('browser')
  assert.deepEqual(h.opened,[['https://otoji.org/dictation/','_blank','noopener,noreferrer']])
  assert.equal(h.select.value,'auto')
})

test('Metal discovery requires a trusted click and verifies the loopback service',async()=>{
  const requests=[]
  const data={ok:true,service:'other',model:'Whisper Small',gpu:'Metal'}
  const h=fixture('https://jr.example.org/otoji/',false,async(url,init)=>{
    requests.push({url,init})
    return {ok:true,json:async()=>data}
  })
  const click=[...h.ids.get('native-connect').listeners.click][0]
  const options=()=>h.ids.get('asr-model').options.filter(o=>o.value==='browser-native')
  await click({isTrusted:false})
  assert.equal(requests.length,0)
  await click({isTrusted:true})
  assert.equal(options().length,0)
  assert.match(h.ids.get('native-status').textContent,/无法连接/)
  data.service='otoji-native'
  await click({isTrusted:true})
  assert.equal(requests[0].url,'http://127.0.0.1:17866/health')
  assert.equal(requests[1].url,'http://127.0.0.1:17869/health')
  assert.equal(requests[2].url,'http://127.0.0.1:17870/health')
  assert.equal(requests[3].url,'http://127.0.0.1:17871/health')
  assert.equal(requests[1].init.redirect,'error')
  assert.equal(requests[1].init.credentials,'omit')
  assert.equal(options().length,1)
  assert.equal(options()[0].dataset.export,'Metal')
  assert.equal(h.ids.get('asr-model').value,'auto')
  h.signal.abort()
})

test('Metal independently restores verified models and hides stale routes without changing selection',async()=>{
  const values=new Map()
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}
  const models=new Map([['17869','Qwen3-ASR 0.6B']])
  let calls=0
  const setup=()=>fixture('https://otoji.org/',true,async url=>{
    calls++
    const model=models.get(new URL(url).port)
    if(!model)throw Error()
    return {ok:true,json:async()=>({ok:true,model,gpu:'Metal',service:'otoji-native'})}
  },storage)
  const click=h=>[...h.ids.get('native-connect').listeners.click][0]({isTrusted:true})
  const visible=h=>h.ids.get('asr-model').options.filter(o=>o.value.startsWith('browser-native')&&!o.hidden).map(o=>o.value)
  const h=setup()
  await click(h)
  assert.deepEqual(visible(h),['browser-native-qwen'])
  models.set('17866','Whisper Small')
  await click(h)
  assert.equal(visible(h).length,2)
  const fresh=setup()
  assert.equal(calls,8)
  assert.equal(visible(fresh).length,2)
  const select=fresh.ids.get('asr-model')
  select.value='browser-native-qwen'
  models.delete('17869')
  await click(fresh)
  assert.deepEqual(visible(fresh),['browser-native'])
  assert.equal(select.value,'browser-native-qwen')
  assert.deepEqual(visible(setup()),['browser-native'])
})

test('Metal Q4 sizes require exact health identities and coexist with BF16',async()=>{
  const models=new Map([['17869','Qwen3-ASR 0.6B'],['17870','Qwen3-ASR 1.7B Q4'],['17871','Qwen3-ASR 0.6B Q4']])
  const h=fixture('https://otoji.org/',true,async url=>({ok:true,json:async()=>({
    ok:true,model:models.get(new URL(url).port),gpu:'Metal',service:'otoji-native'
  })}))
  const click=()=>[...h.ids.get('native-connect').listeners.click][0]({isTrusted:true})
  const visible=()=>h.ids.get('asr-model').options.filter(o=>o.value.startsWith('browser-native')&&!o.hidden)
    .map(o=>[o.value,o.dataset.export])
  const base=['browser-native-qwen','Metal · BF16']
  const small=['browser-native-qwen-q4','Metal · Q4']
  const large=['browser-native-qwen-17-q4','Metal · Q4']
  await click()
  assert.deepEqual(visible(),[base])
  models.set('17870','Qwen3-ASR 0.6B Q4')
  models.set('17871','Qwen3-ASR 1.7B Q4')
  await click()
  assert.deepEqual(visible(),[base,small,large])
  models.delete('17870')
  await click()
  assert.deepEqual(visible(),[base,large])
  h.signal.abort()
})
