import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source = readFileSync(new URL('../public/latency.js',import.meta.url),'utf8')
class Node {
  constructor(tag) { this.tag=tag; this.children=[]; this.style={} }
  appendChild(item) { this.children.push(item) }
  replaceChildren() { this.children.length=0 }
  setAttribute(name,value) { this[name]=value }
  get text() { return [this.textContent,...this.children.map(c=>c.text)].join(' ') }
  find(tag) { return this.tag===tag ? this : this.children.map(c=>c.find(tag)).find(Boolean) }
}
function setup() {
  const root = new Node('div'), document = new EventTarget(), window = {}
  document.createElement = tag=>new Node(tag)
  let now = 10000, active = 0
  const paths = [{id:'a',label:'A',polish:false},{id:'b',label:'B',polish:true}]
  const controller = new AbortController(), choices = []
  runInNewContext(source,{window,document,Date:{now:()=>now}})
  const api = window.TabDictationLatency.mount({root,signal:controller.signal,
    paths:()=>paths, current:()=>paths[active], choose:id=>{choices.push(id);return true}})
  function write(target='x') {
    document.dispatchEvent(new CustomEvent('tab-dictation:delivered',
      {detail:JSON.stringify({target,origin:'private.invalid',text:'private text'})}))
  }
  function log(extra={}) {
    api.log({target:'x',speechStart:8500,speechEnd:9500,recognizedAt:9800,
      reason:'waiting',finalized:1,text:'private text',...extra})
  }
  const row = i=>root.find('tbody').children[i]
  return {root,api,write,log,choices,row,controller,at:t=>{now=t},active:i=>{active=i;api.refresh()}}
}

test('real output can precede the log, acknowledgements and revisions do not double count',()=>{
  const {root,api,write,log,row,at}=setup()
  write()
  at(10100)
  log()
  log({reason:'written',delivered:'private text'})
  write()
  assert.equal(api.best(['a']),'a')
  assert.equal(api.best(['a','b']),undefined)
  assert.match(row(0).text,/A 1 500 ms 1500 ms/)
  assert.doesNotMatch(root.text,/private/)
  at(12000)
  log({finalized:2,speechEnd:11000,recognizedAt:11500})
  assert.match(row(0).text,/A 1 /)
  write()
  assert.match(row(0).text,/A 2 750 ms 2500 ms/)
})

test('median ranks only after every path has writes and polish completed, in either order',()=>{
  const {api,write,log,row,at,active}=setup()
  for (const [i,d] of [400,500,6000].entries()) {
    at(9500+d)
    log({target:'a'+i,reason:'written',delivered:'private text'})
  }
  assert.match(row(0).text,/A 3 500 ms/)
  api.stop()
  active(1)
  at(20000)
  write()
  log({speechStart:18000,speechEnd:19700,recognizedAt:19900})
  assert.equal(api.best(['a','b']),undefined)
  at(20100)
  api.polished('x')
  api.polished('x')
  assert.equal(api.best(['a','b']),'b')
  at(21000)
  api.polished('y')
  log({target:'y',speechStart:20000,speechEnd:20500,recognizedAt:20900})
  at(21600)
  write('y')
  assert.match(row(1).text,/B 2 750 ms/)
  assert.equal(api.best(['a','b']),'a')
})

test('invalid clocks, unmatched writes, partials, stale sessions and failed writes never rank',()=>{
  const {api,log,write,row,controller,at}=setup()
  log({recognizedAt:null})
  log({speechEnd:10001})
  log({finalized:0})
  log({sentences:['a','b']})
  log({reason:'cancelled'})
  log({reason:'written',delivered:'private'})
  write('other')
  assert.equal(api.best(['a']),undefined)
  api.stop()
  write()
  api.stop()
  log()
  at(135000)
  write()
  assert.match(row(0).text,/A 0 /)
  controller.abort()
  log({speechStart:134000,speechEnd:134500,recognizedAt:134800})
  write()
  assert.equal(api.best(['a']),undefined)
})

test('actions only select when stopped and never start or change an active mic',()=>{
  const {row,root,active,choices,write,log}=setup()
  const toggle = root.find('button')
  assert.equal(toggle.textContent,'测试延迟')
  toggle.onclick()
  assert.ok(row(1).find('button').disabled)
  row(0).find('button').onclick()
  assert.deepEqual(choices,[])
  active(-1)
  row(1).find('button').onclick()
  assert.deepEqual(choices,['b'])
  assert.match(root.text,/手动开启/)
  active(1)
  log({speechStart:9000,speechEnd:10000,recognizedAt:10000})
  write()
  assert.doesNotMatch(root.text,/本次说完/)
})
