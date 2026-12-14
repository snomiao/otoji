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
  doc.createElement = () => new El()
  doc.createDocumentFragment = () => ({querySelector(s) { if(s === '[') throw Error() }})
  const synth = new EventTarget()
  const played = []
  const voices = [{name:'Remote',localService:false,lang:'en',voiceURI:'remote'}]
  synth.getVoices = () => voices
  synth.speak = u => played.push(u)
  synth.cancel = () => {}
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
  return {get,emit,local,api,ac,played,storage,get config(){return config}}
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
  assert.equal(rule.initial,true)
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
