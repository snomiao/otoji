import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {webcrypto} from 'node:crypto'

const source = readFileSync(new URL('../public/reading.js',import.meta.url),'utf8')
function fixture() {
  const doc = new EventTarget()
  const nodes = {}
  class El extends EventTarget {
    children = []
    classList = {add(){}}
    setAttribute() {}
    appendChild(el) { this.children.push(el); if(el.id) nodes[el.id] = el; return el }
    replaceChildren() { this.children = [] }
  }
  const mode=new El(),priority=new El()
  doc.getElementById=id=>id==='reply-mode'?mode:id==='reply-priority'?priority:null
  doc.createElement = () => new El()
  doc.createDocumentFragment = () => ({querySelector(s) { if(s === '[') throw Error() }})
  const synth = new EventTarget()
  const played = []
  const voices = [{name:'Remote',localService:false,lang:'en',voiceURI:'remote'}]
  synth.getVoices = () => voices
  synth.speak = u => played.push(u)
  const actions = []
  synth.paused = false
  synth.pause = () => { actions.push('pause'); synth.paused = true }
  synth.resume = () => { actions.push('resume'); synth.paused = false }
  synth.cancel = () => { actions.push('cancel') }
  const window = {speechSynthesis:synth,SpeechSynthesisUtterance:class { constructor(text){this.text=text} }}
  const ac = new AbortController()
  const storage = new Map()
  let config
  doc.addEventListener('tab-dictation:reading-config',e=>config=JSON.parse(e.detail))
  runInNewContext(source,{window,...window,document:doc,location:{pathname:'/dictation/'},URL,
    crypto:webcrypto,CustomEvent,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}})
  const api = window.TabDictationReading.mount({root:new El(),signal:ac.signal})
  const get = id => nodes['reading-'+id]
  const emit = (name,data) => doc.dispatchEvent(new CustomEvent('tab-dictation:'+name,{detail:JSON.stringify(data)}))
  const local = () => {
    voices.push({name:'Local',lang:'en',voiceURI:'device',localService:true})
    synth.dispatchEvent(new Event('voiceschanged'))
  }
  api.start()
  assert.equal(config.enabled,false)
  get('enabled').checked = true
  get('enabled').dispatchEvent(new Event('change'))
  return {mode,priority,get,emit,local,api,ac,played,storage,synth,actions,get config(){return config}}
}
const origin = 'https://example.test'
test('speech queue uses device voices, skips stale completions and stops with mic',()=>{
  const h=fixture()
  const read=text=>h.emit('read',{origin,id:'manual-123',text})
  read('remote refused')
  assert.equal(h.played.length,0)
  h.local()
  read('one')
  read('two')
  read('three')
  assert.equal(h.played.length,1)
  assert.equal(h.played[0].voice.localService,true)
  h.get('skip').onclick()
  h.played[0].onend()
  assert.equal(h.played.length,2)
  h.played[1].onend()
  assert.equal(h.played[2].text,'three')
  read('queued')
  h.get('clear').onclick()
  h.played[2].onend()
  assert.equal(h.played.length,3)
  h.api.stop()
  read('stopped')
  assert.equal(h.played.length,3)
  assert.equal(h.config.enabled,false)
})
test('microphone speech pauses once per edge and resumes the same native utterance',()=>{
  const h = fixture()
  h.local()
  const read = text=>h.emit('read',{origin,id:'manual-1',text})
  h.api.activity(true)
  read('first')
  assert.equal(h.played.length,0)
  assert.deepEqual(h.actions,[])
  h.api.activity(false)
  const first = h.played[0]
  h.api.activity(true)
  h.api.activity(true)
  first.onstart()
  read('next')
  assert.match(h.get('status').textContent,/暂停/)
  assert.deepEqual(h.actions,['pause'])
  h.api.activity(false)
  h.api.activity(false)
  assert.deepEqual(h.actions,['pause','resume'])
  assert.equal(h.played.length,1)
  assert.equal(h.played[0],first)
  first.onend()
  assert.equal(h.played[1].text,'next')
  h.api.activity(true)
  read('last')
  h.played[1].onend()
  assert.equal(h.played.length,2)
  h.api.activity(false)
  assert.deepEqual(h.played.map(u=>u.text),['first','next','last'])
})

test('playback guard follows native output, never queued or stale speech',()=>{
  const h=fixture()
  h.local()
  for (const text of ['one','two'])h.emit('read',{origin,id:'manual-1',text})
  const first=h.played[0]
  assert.equal(h.api.playing(),false)
  first.onstart()
  assert.equal(h.api.playing(),true)
  h.api.activity(true)
  assert.equal(h.api.playing(),false)
  h.api.activity(false)
  assert.equal(h.api.playing(),true)
  first.onend()
  first.onstart()
  assert.equal(h.api.playing(),false)
  h.played[1].onstart()
  assert.equal(h.api.playing(),true)
  h.api.stop()
  h.played[1].onstart()
  assert.equal(h.api.playing(),false)
})

test('failed pause does not expose output; stopped native playback does not block the mic',()=>{
  const h=fixture()
  h.local()
  h.emit('read',{origin,id:'manual-1',text:'output'})
  h.played[0].onstart()
  h.synth.pause=()=>{throw Error('not supported')}
  h.api.activity(true)
  assert.equal(h.api.playing(),true)
  h.synth.speaking=false
  assert.equal(h.api.playing(),false)
})

test('skipping a paused utterance waits for silence and ignores stale native events',()=>{
  const h = fixture()
  h.local()
  for (const text of ['skip','keep']) h.emit('read',{origin,id:'manual-1',text})
  h.api.activity(true)
  h.get('skip').onclick()
  h.played[0].onend()
  h.played[0].onstart()
  assert.equal(h.played.length,1)
  h.api.activity(false)
  assert.deepEqual(h.played.map(u=>u.text),['skip','keep'])
  assert.equal(h.synth.paused,false)
  h.synth.paused = true
  const before = h.actions.length
  h.api.activity(true)
  h.api.activity(false)
  assert.equal(h.actions.length,before)
})

for (const action of ['clear','disable','stop','abort']) {
  test(action + ' while paused discards pending speech and releases only our native pause',()=>{
    const h = fixture()
    h.local()
    const read = text => h.emit('read',{origin,id:'manual-1',text})
    read('current')
    read('pending')
    h.api.activity(true)
    if (action === 'clear') h.get('clear').onclick()
    if (action === 'disable') {
      h.get('enabled').checked = false
      h.get('enabled').dispatchEvent(new Event('change'))
    }
    if (action === 'stop') h.api.stop()
    if (action === 'abort') h.ac.abort()
    assert.deepEqual(h.actions,['pause','cancel','resume'])
    const before = h.actions.length
    h.api.activity(false)
    h.played[0].onend()
    assert.equal(h.actions.length,before)
    assert.equal(h.played.length,1)
    if (action === 'stop') {
      h.api.start()
      read('new')
      assert.deepEqual(h.played.map(u=>u.text),['current','new'])
    }
  })
}
test('picker requires confirmation and automatic messages match the exact site and rule',()=>{
  const h=fixture()
  h.local()
  const submit=()=>h.get('form').dispatchEvent(new Event('submit'))
  h.emit('reading-picked',{origin,selector:'.answer'})
  assert.equal(h.config.rules.length,0)
  h.get('origin').value = origin+'/path'
  submit()
  assert.equal(h.config.rules.length,0)
  h.get('origin').value = origin
  submit()
  const [rule]=h.config.rules
  assert.equal(rule.initial,false)
  const data={origin,id:rule.id,text:'private words'}
  h.emit('read',{...data,origin:origin+'.invalid'})
  h.emit('read',{...data,id:'nope'})
  assert.equal(h.played.length,0)
  h.emit('read',data)
  assert.equal(h.played.length,1)
  assert.ok(!Array.from(h.storage.values()).join('').includes(data.text))
  h.ac.abort()
  h.emit('read',data)
  assert.equal(h.config.enabled,false)
  assert.equal(h.played.length,1)
})

test('automatic discoveries are accepted only in automatic mode',()=>{
  const h=fixture()
  h.local()
  assert.equal(h.config.auto,true)
  h.emit('read',{origin,id:'auto-123',text:'New response'})
  assert.equal(h.played.length,1)
  h.mode.value='rules'
  h.mode.dispatchEvent(new Event('change'))
  assert.equal(h.config.auto,false)
  h.emit('read',{origin,id:'auto-123',text:'Ignored'})
  assert.equal(h.played.length,1)
})

test('insert resumes nested messages at reported boundaries and ignores cancelled callbacks',()=>{
  const h=fixture()
  h.local()
  h.priority.value='insert'
  h.priority.dispatchEvent(new Event('change'))
  const read=text=>h.emit('read',{origin,id:'manual-1',text})
  read('第一句，第二句。')
  assert.equal(h.played[0].text,'第一句，')
  h.played[0].onboundary({charIndex:2})
  read('Second voice')
  h.played[1].onboundary({charIndex:7})
  read('Third')
  h.played[0].onend()
  h.played[1].onend()
  assert.equal(h.played.length,3)
  h.played[2].onend()
  h.played[3].onend()
  h.played[4].onend()
  assert.deepEqual(h.played.map(u=>u.text),['第一句，','Second voice','Third','voice','句，','第二句。'])
})
test('interrupt discards earlier speech while microphone activity still gates new playback',()=>{
  const h=fixture()
  h.local()
  const read=text=>h.emit('read',{origin,id:'manual-1',text})
  read('old')
  read('queued')
  h.priority.value='interrupt'
  h.api.activity(true)
  read('new')
  read('newest')
  assert.equal(h.played.length,1)
  h.api.activity(false)
  h.played[1].onend()
  assert.deepEqual(h.played.map(u=>u.text),['old','newest'])
})

for(const policy of ['queue','insert']) test(policy+' limits waiting replies to ten',()=>{
  const h=fixture()
  h.local()
  h.priority.value=policy
  for(let i=0;i<15;i++) h.emit('read',{origin,id:'manual-1',text:String(i)})
  for(let i=0;i<h.played.length;i++)h.played[i].onend()
  const played=h.played.map(u=>u.text)
  if(policy==='queue')assert.deepEqual(played,Array.from({length:11},(_,i)=>String(i)))
  else assert.deepEqual(played.slice(10),Array.from({length:11},(_,i)=>String(10-i)))
})
