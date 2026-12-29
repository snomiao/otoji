// Exercise the dashboard lifecycle without a microphone, model or external server.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext, runInContext} from 'node:vm'

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
const defaultChecks = new Set(page.match(/<input[^>]*>/g).filter(tag=>/\bchecked\b/.test(tag)).map(tag=>tag.match(/id="([^"]+)"/)?.[1]))
const flush = () => new Promise(resolve => setImmediate(resolve))

class Element extends EventTarget {
  constructor(name) {
    super()
    this.name = this.id = name
    this.defaultChecked = page.match(/<input[^>]*>/g).some(tag=>tag.includes('id="'+name+'"') && /\bchecked\b/.test(tag))
    this.value = name === 'scope' ? 'site' : name === 'top' ? '128' : ''
    this.checked = false
    this.hidden = true
    this.dataset = {}
    this.style = {}
    this.childNodes = []
  }
  appendChild(el) { el.parent = this; this.childNodes.push(el); return el }
  replaceChildren(...children) { this.childNodes = children }
  contains(node) { return node === this || this.childNodes.some(child => child.contains(node)) }
  insertBefore(node, before) {
    node.remove()
    node.parent = this
    this.childNodes.splice(this.childNodes.indexOf(before), 0, node)
  }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter(node => node !== this) }
  setAttribute(name, value) { this[name] = value }
  setSelectionRange(start, end, direction) {
    this.selectionStart = start
    this.selectionEnd = end
    this.selectionDirection = direction
  }
  showModal() { this.open = true }
  close() { this.open = false }
  focus() { this.focused = true }

  // Call just this fake control's listeners. No browser events or keys are sent.
  addEventListener(type, handler, options) {
    if (type !== 'click') return super.addEventListener(type, handler, options)
    this.clicks ??= new Set()
    this.clicks.add(handler)
    options.signal.addEventListener('abort', () => this.clicks.delete(handler), {once:true})
  }
  click(isTrusted = true) {
    const event = {isTrusted, target:this, stopPropagation() { this.stopped = true }}
    for (let node = this; node && !event.stopped; node = node.parent)
      for (const callback of node.clicks || []) callback(event)
  }
}

function fixture({hash='',vad,controller,privateBrowser=false,fp16,metrics=false,fresh=false, host='unit.test', locations, activity, playing, sessionStorage, navigation='navigate', storage, multiSession = false, dev = true, loader = false, browser = false, deferMedia = false, polish = false} = {}) {
  const location = new URL('https://'+host+'/dictation/'+hash)
  const state = {requests:[], sockets:[], nodes:[], timers:new Map(), loads:[], updates:[], ready:0, contexts:[]}
  state.copies = []
  state.polishes = []
  const module = () => ({
    mount(options) {
      const api = {
        options, updates:[], restored:[],
        ready() { this.started = options.send({type:'polish', enabled:true}) },
        update(msg, section, key) { this.updates.push({msg, section, key}) },
        restore(target, section, key) { this.restored.push({target, section, key}) },
        clear() { this.cleared = true },
        stop() { this.stopped = true },
        dispose() { this.disposed = true },
      }
      state.polishes.push(api)
      return api
    }
  })
  const permission = new Element('permission')
  permission.state = 'granted'
  const document = new Element('document')
  document.documentElement = {dataset:{tabDictation:'1', tabDictationProtocol:'2', browser:String(browser),
    dev:String(dev), ...(fresh?{tabDictationAuto:'1'}:{}), tabDictationDev:loader ? '1' : ''}}
  function layout() {
    const body = new Element('body')
    body.dataset.mode = 'off'
    for (const id of ids) body.appendChild(new Element(id))
    body.querySelector = () => null
    return {body, getElementById:id => body.childNodes.find(node => node.name === id)}
  }
  Object.assign(document, layout())
  document.hasFocus = () => true
  document.createElement = name => new Element(name)
  document.head = new Element('head')
  const styles = () => document.head.childNodes.filter(node => node.rel === 'stylesheet')
  document.querySelectorAll = styles
  document.head.appendChild(Object.assign(new Element('link'),
    {rel:'stylesheet', href:location.href + 'style.css'}))
  state.idleNames=[]
  document.addEventListener('tab-dictation:idle-names', event=>state.idleNames.push(JSON.parse(event.detail)))
  document.addEventListener('tab-dictation:ready', () => state.ready++)
  document.addEventListener('tab-dictation:updated', event => state.updates.push(JSON.parse(event.detail)))

  const mic = () => {
    const track = Object.assign(new Element('track'), {
      readyState:'live', enabled:true, stop() { this.readyState = 'ended' },
      getSettings:() => ({echoCancellation:true})
    })
    const stream = {getTracks:() => [track], getAudioTracks:() => [track]}
    state.requests.push(track)
    if (deferMedia) return new Promise(resolve => {state.resolveMedia = () => resolve(stream)})
    return Promise.resolve(stream)
  }
  class Socket extends EventTarget {
    static OPEN = 1
    static CLOSED = 3
    constructor(url) {
      super()
      this.url = url?.href
      this.readyState = 1
      this.sent = []
      state.sockets.push(this)
    }
    send(data) { this.sent.push(data) }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); this.onclose?.() }
    log(row) {
      const data = {type:'log', target:'A', start:1000, version:1, done:false, ...row}
      this.onmessage?.({data:JSON.stringify(data)})
    }
    message(type) {
      this.onmessage?.({data:JSON.stringify({type, key:'a'.repeat(48), vocabulary:true})})
    }
  }
  class AudioContext {
    constructor() {
      state.contexts.push(this)
      this.audioWorklet = {addModule:async url => {this.module = url}}
      this.currentTime = 0
    }
    async resume() {}
    async close() { this.closed = true }
    createMediaStreamSource() { return {connect() {}, disconnect() {}} }
  }
  class AudioWorkletNode {
    constructor() {
      state.nodes.push(this)
      this.port = {close() { this.closed = true }}
    }
    connect() {}
    disconnect() { this.disconnected = true }
  }
  const engine = () => ({modelStatus:async()=>state.cached||{},prepareApi:async (config,signal)=>{
    state.apiEndpoint=config.endpoint
    return engine().prepare(null,signal,'byok')
  },prepare:async (_progress, signal, mode) => {
    state.requestedModel = mode
    if (state.waitModel) await state.waitModel
    signal.addEventListener('abort', () => {state.workerAborted = true})
    return {model:mode, connect:opts => {state.relay=opts.relayEnabled; return new Socket()}, close:() => {state.workerClosed = true}}
  }})
  let timer = 0
  const remember = (fn, delay) => {
    if (delay === 15000) state.expireAsset = fn
    if (delay === 3000) state.beat = fn
    if ([1800,10000,15000].includes(delay)) state.retry=fn
    state.timers.set(++timer, delay)
    return timer
  }
  const cancel = id => state.timers.delete(id)
  location.reload=()=>{state.reloaded=true}
  const context = createContext({
    MessageChannel, crypto,
    localStorage:{
      getItem:key=>storage?.getItem(key) ?? (!fresh && (key==='otoji.speaker.v1' || key.startsWith('otoji.route.')) ? 'off' : null),
      setItem:(key,value)=>storage?.setItem(key,value)
    }, sessionStorage, document, location, window:new Element('window'), WebSocket:Socket, AudioContext, AudioWorkletNode,
    Event, CustomEvent, TextEncoder, URL, DOMParser:class { parseFromString() { return layout() } },
    navigator:{serviceWorker:{controller},mediaDevices:{getUserMedia:mic}, permissions:{query:async () => permission},
      clipboard:{writeText:async text => {state.copies.push(text)}}},
    TabDictationBrowser:browser || privateBrowser ? engine() : undefined,
    Worker:class {
      constructor(url){state.workerURL=url.href;queueMicrotask(()=>this.onmessage?.({data:{done:true}}))}
      terminate(){}
    },
    AbortController, performance:{timeOrigin:performance.timeOrigin,now:()=>state.now??performance.now(),getEntriesByType:()=>[{type:navigation}]}, setTimeout:remember, clearTimeout:cancel, setInterval:remember, clearInterval:cancel,
    fetch:async (url, options) => {
      state.loads.push(url.href)
      return {ok:true, json:async () => ({active:multiSession, multiSession, vocabulary:true, loader:true, modelSelection:true}),
        text:async () => page}
    }
  })

  if(vad){
    state.workers=[]
    context.Worker=class {
      constructor(url,options){this.url=url;this.options=options;state.workers.push(this)}
      submit(data){this.onmessage({data})}
      terminate(){this.closed=true}
      postMessage(packet){
        this.last=packet
        if(!this.stalled)this.submit({type:'vad',stamp:packet.stamp,prob:vad.probability})
      }
    }
    context.window.mountSleep=(_,change)=>{
      state.configure=values=>{Object.assign(vad,values);change(vad)}
      return {get:()=>({...vad}),status:value=>{state.phase=value},destroy(){},setBrowser:v=>{state.release=v}}
    }
  }
  if (fp16!==undefined) {
    context.Float16Array=class {}
    context.navigator.gpu={requestAdapter:async()=>({features:new Set(fp16?['shader-f16']:[])})}
  }
  if (metrics) context.window.TabDictationLatency={mount(options){
    state.metrics=options
    return {refresh(){},stop(){},log(){},best:ids=>ids.find(id=>JSON.parse(id)[0]===state.bestMode)}
  }}
  if (locations) context.window.TabDictationLocations={mount:()=>locations}
  if (activity) context.window.TabDictationReading = {mount:()=>({activity,playing,start(){},stop(){}})}
  if (polish) context.window.TabDictationPolish = module()
  document.head.append = tag => {
    document.head.appendChild(tag)
    state.loads.push(tag.src || tag.href)
    const load = () => {
      if (state.failLoad) return tag.onerror()
      if (tag.src?.includes('app.js')) {
        document.currentScript = tag
        runInContext(app, context)
        document.currentScript = null
      }
      if (tag.src?.includes('engine.js')) context.TabDictationBrowser = engine()
      if (tag.src?.includes('polish.js')) context.window.TabDictationPolish = module()
      tag.onload?.()
    }
    if (state.deferLoad) state.resolveLoad = load
    else queueMicrotask(load)
  }
  const emit = (name, detail) => document.dispatchEvent(new CustomEvent('tab-dictation:' + name,
    {detail:JSON.stringify(detail)}))
  const update = (revision, ...files) => emit('update', {revision, files})
  const field = document.getElementById
  runInContext(app, context)
  return Object.assign(state, {
    window:context.window, document, permission, field, emit, update, styles, hide:()=>context.window.dispatchEvent(new Event('pagehide')),
    async start() {
      field('toggle').click()
      await flush()
      state.sockets.at(-1).message('ready')
    }
  })
}

for (const browser of [true,false]) for (const legacy of [true,false]) {
  test('a late compatible script joins a running journal without restarting or delivering old speech '+browser+'/'+legacy, async () => {
    const h=fixture({browser})
    const data=h.document.documentElement.dataset
    delete data[legacy?'tabDictationProtocol':'tabDictation']
    const events=[]
    for (const name of ['claim','started','state','final','wake-log'])
      h.document.addEventListener('tab-dictation:'+name,()=>events.push(name))
    h.emit('installed')
    assert.equal(h.field('toggle').disabled,false)
    assert.equal(h.field('auto-input').disabled,false)
    assert.equal(h.field('named-input').disabled,false)
    assert.match(h.field('delivery-note').textContent,/安装/)
    await h.start()
    assert.equal(h.requests.length,1)
    assert.match(h.field('state').textContent,/仅记录/)
    assert.deepEqual(events,[])
    if(browser)assert.equal(h.relay(),false)
    data.tabDictation='1'
    data.tabDictationProtocol='2'
    h.emit('installed')
    await flush()
    assert.ok(events.includes('state'))
    if(browser)assert.equal(h.relay(),true)
    assert.equal(h.requests.length,1)
    assert.equal(h.sockets.length,1)
    assert.equal(h.requests[0].readyState,'live')
    assert.doesNotMatch(h.field('connect-hint').textContent,/重新开麦/)
    assert.equal(h.field('auto-input').disabled,false)
    h.sockets[0].log({target:'no-target-1',text:'test',sentences:['test'],finalized:1,reason:'no-target'})
    assert.equal(h.field('log-list').childNodes.length,1)
    h.emit('stop')
    assert.ok(events.every(name=>name==='state'))
    assert.equal(h.field('auto-input').disabled,false)
    assert.equal(h.field('auto-input').checked,true)
    assert.equal(h.requests[0].readyState,'ended')
  })
}

test('the old installer keeps dictation available and prompts for a vocabulary upgrade', () => {
  const h = fixture({browser:true})
  assert.equal(h.field('toggle').disabled,false)
  assert.match(h.field('install').textContent,/128/)
  h.document.documentElement.dataset.tabDictationWords = '128'
  h.emit('installed')
  assert.equal(h.field('install').textContent,'重新安装脚本')
})

test('installation card distinguishes missing, old and current client versions numerically', () => {
  const h = fixture({browser:true, dev:false})
  const data = h.document.documentElement.dataset
  data.tabDictationWords = '128'
  const row = h.field('script-version')
  assert.match(row.textContent, /当前版本未知，建议更新 · 最新 1\.19\.80/)
  assert.equal(h.field('loader-version').hidden, true)
  data.tabDictationVersion = '1.9.9'
  h.emit('installed')
  assert.match(row.textContent, /当前 1\.9\.9 · 最新 1\.19\.80 · 有更新/)
  assert.equal(h.field('install').textContent, '更新用户脚本')
  assert.equal(h.field('toggle').disabled, false)
  data.tabDictationVersion = '1.19.80'
  h.emit('installed')
  assert.equal(row.dataset.status, 'current')
  data.tabDictationVersion = '1.19.81'
  h.emit('installed')
  assert.equal(row.dataset.status, 'newer')
  delete data.tabDictation
  h.emit('installed')
  assert.match(row.textContent, /未检测到/)
  assert.equal(h.field('toggle').disabled, false)
})

test('a current Dev client can report an older installed loader separately', () => {
  const h = fixture({browser:true,loader:true})
  const data = h.document.documentElement.dataset
  const row = h.field('loader-version')
  assert.equal(row.hidden,false)
  assert.match(row.textContent,/当前版本未知/)
  data.tabDictationVersion = '1.19.80'
  data.tabDictationLoaderVersion = '1.4.0'
  h.emit('installed')
  assert.equal(h.field('script-version').dataset.status,'current')
  assert.equal(h.field('installed').dataset.status,'outdated')
  assert.match(row.textContent,/当前 1\.4\.0 · 最新 1\.4\.4 · 有更新/)
  assert.equal(h.field('dev').textContent,'更新开发版加载器')
  data.tabDictationLoaderVersion = '1.4.4'
  h.emit('installed')
  assert.equal(h.field('installed').textContent,'脚本已连接')
  assert.equal(row.dataset.status,'current')
})

test('production ignores updates and personal words, even with arbitrary URL payloads', async () => {
  const h = fixture({dev:false, browser:true})
  h.emit('personal', ['Name'])
  h.update('a', 'public/app.js', 'https://other.example/script.js')
  await flush()
  assert.equal(h.field('dev').hidden, true)
  assert.equal(h.field('words').value, '')
  assert.deepEqual(h.loads, [])
  assert.equal(h.ready, 1)
})

test('private terms cannot be injected by a legacy loader', async () => {
  const h = fixture({browser:true})
  const field = h.field('words')
  assert.equal(h.field('dev').hidden, false)
  assert.equal(h.field('edition').hidden, false)
  field.value = 'Manual, Cardamom'
  field.setSelectionRange(2, 6, 'backward')
  h.emit('personal', ['NewName'])
  assert.equal(field.value, 'Manual, Cardamom')
  h.document.documentElement.dataset.tabDictationDev = '1'
  h.emit('personal', ['NewName','manual','newname','<bad>',null,'山茶花'])
  assert.equal(field.value, 'Manual, Cardamom')
  assert.deepEqual([field.selectionStart,field.selectionEnd,field.selectionDirection],[2,6,'backward'])

})

test('stylesheet swaps without detaching the current track or accepting other filenames', async () => {
  const {h,frames} = await quietFixture({dev:false, loader:true})
  const old = h.styles()[0]
  h.update('a', 'loader.js','client.user.js','common-words.bloom','browser/relay.js','//other.example/app.js')
  h.update('../unsafe?path', 'public/style.css')
  await flush()
  assert.equal(h.styles()[0],old)
  frames(101)
  await flush()
  assert.equal(h.styles().length, 1)
  assert.notEqual(h.styles()[0], old)
  const css = new URL(h.styles()[0].href)
  assert.equal(css.origin, 'https://unit.test')
  assert.equal(css.pathname, '/dictation/style.css')
  assert.equal(h.sockets[0].readyState, 1)
  assert.equal(h.requests[0].enabled, true)
  assert.equal(h.nodes.length, 1)
  assert.equal(h.updates.length, 1)
  assert.equal(h.ready, 1)
  h.emit('stop')
})

test('a quiet mic keeps the socket and applies pending dashboard code after manual stop',async()=>{
  const {h,frames}=await quietFixture()
  h.update('one','public/app.js')
  h.update('two','public/app.js')
  frames(120)
  await flush()
  assert.match(h.field('refresh-app').textContent,/停麦后/)
  assert.equal(h.ready,1)
  assert.equal(h.sockets[0].readyState,1)
  h.emit('stop')
  await flush()
  assert.equal(h.ready,2)
  assert.equal(h.sockets.length,1)
  assert.equal(h.requests.length,1)
})

test('a code update never disconnects a live session or forces a reload', async () => {
  const h = fixture()
  await h.start()
  h.update('next','public/app.js','public/meter.js','public/index.html')
  await flush()
  assert.equal(h.ready,1)
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].enabled,true)
  assert.equal(h.sockets.length,1)
  assert.equal(h.sockets[0].readyState,1)
  assert.equal(h.field('refresh-app').hidden,false)
  assert.equal(h.field('refresh-app').disabled,false)
  assert.match(h.field('refresh-app').title,/短暂断麦/)
  h.emit('stop')
  assert.equal(h.field('refresh-app').disabled,false)
  assert.equal(h.requests[0].readyState,'ended')
  for (const fn of h.field('refresh-app').clicks) fn({isTrusted:false})
  assert.equal(h.ready,1)
})

test('markup rebuild preserves textarea, range, focus, hotwords and settings', async () => {
  const h = fixture()
  const old = h.field('test')
  old.value = 'draft'
  old.setSelectionRange(1, 3, 'forward')
  h.document.activeElement = old
  h.field('scope').value = 'page'
  h.field('context').checked = true
  h.field('words').value = 'Otoji'
  h.field('top').value = '12'
  h.update('html', 'public/index.html')
  await flush()
  const field = h.field('test')
  assert.notEqual(field, old)
  assert.equal(field.value, 'draft')
  assert.equal(field.focused, true)
  assert.equal(field.selectionStart, 1)
  assert.equal(field.selectionEnd, 3)
  assert.equal(h.field('words').value, 'Otoji')
  assert.equal(h.field('scope').value, 'page')
  assert.equal(h.field('context').checked, true)
  assert.equal(h.field('top').value, '12')
  assert.equal(h.requests.length, 0)
})

test('failed replacement offers a manual update and can be retried while idle', async () => {
  const h = fixture()
  h.failLoad = true
  h.update('bad','public/app.js')
  await flush()
  assert.equal(h.ready, 1)
  assert.equal(h.field('refresh-app').hidden,false)
  h.failLoad = false
  h.deferLoad = true
  h.update('later', 'public/app.js')
  h.resolveLoad()
  await flush()
  assert.equal(h.ready, 2)
  assert.equal(h.requests.length,0)
  assert.equal(h.sockets.length,0)
  assert.equal(h.timers.size, 0)
})

test('a detached replacement that executes after timeout cannot install a second app', async () => {
  const h = fixture()
  h.deferLoad = true
  h.update('slow', 'public/app.js')
  await h.start()
  h.expireAsset()
  await flush()
  h.resolveLoad()
  await flush()
  assert.equal(h.ready, 1)
  assert.equal(h.field('toggle').clicks.size, 1)
  assert.equal(h.field('wave').childNodes.length, 34)
  assert.equal(h.requests[0].enabled, true)
  assert.equal(h.sockets.length, 1)
  h.emit('stop')
})

test('late permission grant after a cancelled start only stops the late media stream', async () => {
  const h = fixture({deferMedia:true})
  h.field('toggle').click()
  await flush()
  h.update('during-start', 'public/app.js')
  h.emit('stop')
  await flush()
  h.resolveMedia()
  await flush()
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.sockets.length, 0)
  assert.equal(h.timers.size, 0)
})

test('browser worker changes leave the live engine untouched', async () => {
  const h = fixture({browser:true})
  await h.start()
  h.update('web', 'browser/worker.js', 'browser/engine.js')
  await flush()
  assert.ok(!h.workerClosed && !h.workerAborted)
  assert.equal(h.field('refresh-app').disabled,false)
  assert.match(h.field('refresh-app').title,/短暂断麦/)
  assert.equal(h.sockets.length, 1)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].enabled, true)
  h.emit('stop')
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.timers.size, 0)
})

function choose(h, mode) {
  const selector = h.field('asr-model')
  selector.value = mode
  selector.dispatchEvent(new Event('change'))
}

test('browser selection preloads a replacement and survives HMR', async () => {
  const h = fixture({browser:true})
  assert.equal(h.field('asr-picker').hidden, false)
  choose(h, 'lite')
  assert.equal(h.requestedModel, undefined)
  await h.start()
  assert.equal(h.requestedModel, 'lite')
  choose(h, 'qwen')
  assert.equal(h.requestedModel, 'lite')
  assert.match(h.field('asr-note').textContent, /正在准备新模型/)
  assert.equal(h.sockets.length, 1)
  h.update('asr', 'public/index.html')
  await flush()
  assert.equal(h.field('asr-model').value, 'qwen')
  assert.equal(h.requestedModel, 'qwen')
  h.sockets.at(-1).message('ready')
  h.emit('stop')
  await h.start()
  assert.equal(h.requestedModel, 'qwen')
})

test('native model choice is sent only on a new connection', async () => {
  const h = fixture()
  await flush()
  assert.equal(h.field('asr-picker').hidden, false)
  choose(h,'lite')
  await h.start()
  assert.match(h.sockets[0].url, /live\?model=lite$/)
  choose(h,'qwen')
  assert.equal(h.sockets.length, 1)
  h.emit('stop')
  await h.start()
  assert.match(h.sockets[1].url, /live\?model=qwen$/)
})

test('only a complete log revision signals the terminal and carries no transcript', async () => {
  const h = fixture()
  const signals = []
  h.document.addEventListener('tab-dictation:final', e => signals.push(JSON.parse(e.detail)))
  await h.start()
  const socket = h.sockets[0]
  socket.log({sentences:['first','second'],finalized:1})
  assert.deepEqual(signals, [])
  socket.log({sentences:['first','second'],finalized:2,version:2})
  assert.deepEqual(signals, [{target:'A',version:2}])
})

test('lazy native service receives a two-minute startup budget until ready', async () => {
  const h = fixture()
  h.field('toggle').click()
  await flush()
  const socket = h.sockets[0]
  assert.deepEqual([...h.timers.values()], [6000])
  socket.message('loading')
  assert.equal(h.field('state').textContent, '正在加载本机识别模型')
  assert.deepEqual([...h.timers.values()], [120000])
  socket.message('ready')
  assert.deepEqual([...h.timers.values()], [3000,5000])
  h.emit('stop')
  assert.equal(h.timers.size, 0)
})

function find(node, name) {
  if (node.className === 'log-' + name) return node
  for (const child of node.childNodes) {
    const match = find(child, name)
    if (match) return match
  }
}

test('activation titles match only their target and stay local across revisions and reloads', async () => {
  const h = fixture({polish:true})
  await h.start()
  const socket = h.sockets[0], list = h.field('log-list')
  const ids = {tab:'a'.repeat(16),page:'b'.repeat(32),target:'c'.repeat(32)}
  const log = {...ids,site:'unit.test',field:'textarea',text:'hello',reason:'written'}
  const address = i => find(h.field('log-list').childNodes[i],'destination')
  h.emit('title',{...ids,title:'<Alpha>\n工作区'})
  socket.log(log)
  socket.log({...log,version:2,text:'new'})
  assert.equal(address(0).textContent,'<Alpha> 工作区')
  assert.equal(address(0).childNodes.length,0)
  assert.match(address(0).title,/unit.test · Tab aaaaaaaa · 多行文本框/)
  const other = {...ids,target:'d'.repeat(32)}
  socket.log({...log,...other})
  h.emit('title',{...other,tab:'f'.repeat(16),title:'wrong'})
  assert.match(address(1).textContent,/unit.test/)
  h.emit('title',{...other,title:'Beta'})
  assert.equal(address(1).textContent,'Beta')
  const masked = {...ids,target:'e'.repeat(32)}
  h.emit('title',{...masked,title:'hidden'})
  socket.log({...log,...masked,reason:'sensitive'})
  h.emit('title',{...masked,title:'hidden'})
  assert.ok(!address(2).title.includes('hidden'))
  assert.equal(list.childNodes.length,3)
  assert.ok(!JSON.stringify(h.polishes[0].updates.map(u => u.msg)).includes('Alpha'))
  assert.ok(!JSON.stringify(socket.sent).includes('Alpha'))
  h.update('titles','public/app.js')
  await flush()
  assert.equal(address(0).textContent,'<Alpha> 工作区')
  assert.equal(address(1).textContent,'Beta')
  h.emit('stop')
})

test('sentence revisions update in place and copy preserves whitespace without touching the draft', async () => {
  const h = fixture()
  await h.start()
  const socket = h.sockets[0]
  h.field('test').value = 'untouched draft'
  socket.log({site:'https://user:pw@blog.example.test:8443/path?private=true', tab:'aabbccdd0123',
    field:'textarea', sentences:['First', 'Sec'], text:'First Sec', reason:'waiting'})
  const list = h.field('log-list'), entry = list.childNodes[0]
  const lines = find(entry, 'sentences').childNodes
  const text = find(lines[1], 'text')
  assert.equal(lines.length, 2)
  assert.equal(find(entry, 'destination').textContent, 'blog.example.test · Tab aabbccdd · 多行文本框')
  assert.equal(find(entry, 'status').textContent, '等待原框')
  const final = '  第二句\n <strong>Otoji</strong>\t'
  socket.log({version:2, sentences:['First', final], text:'First' + final, delivered:'First  第二句',
    reason:'written', done:true})
  socket.log({version:1, sentences:['stale'], text:'stale'})
  assert.equal(list.childNodes.length, 1)
  assert.equal(find(lines[1], 'text'), text)
  assert.equal(text.textContent, final)
  assert.equal(text.childNodes.length, 0)
  assert.equal(find(entry, 'status').textContent, '已写入')
  assert.equal(find(entry, 'delivered').textContent, 'First  第二句')
  assert.equal(find(entry, 'version').textContent, '已定稿 · 第 2 版')
  find(lines[0], 'copy').click(false)
  find(lines[1], 'copy').click()
  await flush()
  assert.deepEqual(h.copies, [final])
  assert.equal(h.field('test').value, 'untouched draft')
  assert.equal(h.field('log-count').textContent, '2 句')
  assert.equal(h.requests.length, 1)
  h.emit('stop')
})

test('missing and blocked targets are retained, ordered by start and never rendered as links', async () => {
  const h = fixture()
  await h.start()
  const socket = h.sockets[0]
  for (const [i, reason] of ['no-target','sensitive','paused','edited','cancelled'].entries()) {
    socket.log({start:5000 - i * 500, target:'slot-' + i, reason, text:'example',
      site:'<script>secret</script>', tab:'?secret', field:'<script>', done:true})
  }
  const rows = h.field('log-list').childNodes
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map(row => find(row, 'status').dataset.state),
    ['cancelled','edited','paused','sensitive','no-target'])
  assert.ok(rows.every(row => find(row, 'destination').textContent === '无目标'))
  assert.equal(h.field('log-count').textContent, '5 句')
  h.emit('stop')
  assert.equal(rows.length, 5)
})

test('clear also suppresses earlier sentences from the same target’s next full snapshot', async () => {
  const h = fixture()
  await h.start()
  const socket = h.sockets[0]
  socket.log({sentences:['Old', 'retracted draft'], text:'Old retracted draft'})
  socket.log({sentences:['Old'], text:'Old', version:2})
  assert.equal(h.field('log-count').textContent, '1 句')
  h.field('log-clear').click()
  assert.equal(h.field('log-count').textContent, '0 句')
  assert.equal(h.field('log-list').hidden, true)
  socket.log({sentences:['Old'], text:'Old', version:2})
  assert.equal(h.field('log-list').childNodes.length, 0)
  socket.log({sentences:['Old','New'], text:'Old New', delivered:'Old N', version:3})
  const entry = h.field('log-list').childNodes[0]
  assert.equal(find(entry, 'text').textContent, 'New')
  assert.equal(find(entry, 'delivered').textContent, ' N')
  assert.equal(h.field('log-count').textContent, '1 句')
  h.emit('stop')
  await h.start()
  h.sockets[1].log({target:'A', text:'New session'})
  assert.equal(h.field('log-count').textContent, '2 句')
  assert.equal(find(h.field('log-list').childNodes[1], 'text').textContent, 'New session')
  h.emit('stop')
})

test('log history and polish state survive hot updates with distinct keys after every restart', async () => {
  const h = fixture({polish:true})
  const before = h.polishes[0]
  assert.equal(before.options.send({type:'polish'}), false)
  assert.equal(before.options.root, h.field('polish-settings'))
  await h.start()
  assert.equal(before.started, true)
  assert.ok(h.sockets[0].sent.includes('{"type":"polish","enabled":true}'))
  h.sockets[0].log({target:'A', reason:'waiting', text:'First recording'})
  const first = before.updates[0]
  assert.equal(first.section, h.field('log-list').childNodes[0])
  h.emit('stop')
  h.update('next', 'public/index.html','public/app.js','public/polish.js')
  await flush()
  const after = h.polishes[1]
  assert.equal(before.disposed, true)
  assert.equal(before.stopped, true)
  assert.equal(after.options.state, before.options.state)
  assert.equal(after.restored[0].key, first.key)
  assert.equal(after.restored[0].target, 'A')
  assert.equal(after.restored[0].section, h.field('log-list').childNodes[0])
  assert.equal(after.updates.length, 0)
  await h.start()
  h.sockets[1].log({target:'A', text:'Second recording', done:true})
  assert.notEqual(after.updates[0].key, first.key)
  const list = h.field('log-list')
  assert.equal(list.childNodes.length, 2)
  assert.equal(find(list.childNodes[0], 'text').textContent, 'First recording')
  assert.equal(find(list.childNodes[1], 'text').textContent, 'Second recording')
  find(list.childNodes[0], 'copy').click()
  await flush()
  assert.deepEqual(h.copies, ['First recording'])
  h.field('log-clear').click()
  assert.equal(after.cleared, true)
  assert.equal(list.childNodes.length, 0)
  h.emit('stop')
  assert.equal(after.stopped, true)
})

test('an active microphone in another profile does not block a new session', async () => {
  const h = fixture({multiSession:true})
  await flush()
  assert.doesNotMatch(h.field('state').textContent || '', /另一页面/)
  assert.equal(h.field('toggle').disabled, false)
  await h.start()
  assert.equal(h.sockets.length, 1)
  assert.equal(h.field('action').textContent, '关闭麦克风')
})

const managerCode = readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
test('only the owning dashboard can open activation titles and delivery headers omit them', async () => {
  const source = managerCode.slice(managerCode.indexOf('  const decoder ='),managerCode.indexOf('  // The hosted build')) +
    managerCode.slice(managerCode.indexOf('  function showTitle('),managerCode.indexOf('  // Report only the version')) +
    '\nheadersFor'
  const session = 'a'.repeat(48), tabId = 'b'.repeat(16)
  const written = Promise.withResolvers()
  let receive
  const titles = []
  const env = {
    crypto, TextDecoder, encoder:new TextEncoder(), atob, btoa, hot:null, tabId, session,
    TITLE:'tab-dictation.title.v1', local:false, now:()=>1234, location:new URL('https://unit.test'),
    CustomEvent, document:{title:'Private title',dispatchEvent:event=>titles.push(JSON.parse(event.detail))},
    GM_setValue:(_name,box)=>written.resolve(box), setTimeout:()=>{},
    GM_addValueChangeListener:(_name,handler)=>{receive = handler}
  }
  const headers = runInContext(source,createContext({...env}))
  const slice = {id:'c'.repeat(32),page:'d'.repeat(32),key:session,start:1234,version:0,field:'input'}
  const masked = {...slice,mode:'sensitive'}
  headers(masked,1234)
  assert.equal(masked.titleAnnounced,undefined)
  const fields = headers(slice,1234)
  env.document.title = 'Changed'
  assert.ok(!JSON.stringify(fields).includes('Private title'))
  const box = await written.promise
  assert.deepEqual(Object.keys(box).sort(),['data','iv'])
  const dashboard = createContext({...env,local:true,micOwner:''})
  runInContext(source,dashboard)
  await receive(null,null,box)
  assert.equal(titles.length,0)
  dashboard.micOwner = session
  await receive(null,null,box)
  assert.deepEqual(titles,[{target:slice.id,tab:tabId,page:slice.page,title:'Private title',at:1234}])
})

const handoffCode = managerCode.slice(managerCode.indexOf('  const onMicPage'),managerCode.indexOf('  const local = onMicPage')) + managerCode.slice(managerCode.indexOf('  function handoff()'),
  managerCode.indexOf('  if (local) {\n    const noteOwner')) + '\nhandoff()'

function profile() {
  const storage = new Map(), handlers = new Map()
  const write = (name,value) => {
    const old = storage.get(name)
    storage.set(name,value)
    for (const fn of handlers.get(name) || []) queueMicrotask(() => fn(name,old,value))
  }
  return () => {
    const h = fixture({multiSession:true})
    const context = createContext({
      document:h.document,window:{close(){h.closed=true}},hot:null,Event,
      location:{origin:'https://test.invalid',pathname:'/'},HUB:'https://test.invalid',
      now:Date.now,id:()=>crypto.randomUUID().replaceAll('-',''),STATE:'live',
      GM_getValue:name=>storage.get(name),GM_setValue:write,
      GM_addValueChangeListener(name,fn) {
        if (!handlers.has(name)) handlers.set(name,[])
        handlers.get(name).push(fn)
      },
      on:(node,...args)=>node.addEventListener(...args),setTimeout:fn=>queueMicrotask(fn)
    })
    const note = runInContext(handoffCode,context)
    h.document.addEventListener('tab-dictation:state',event=>{
      const state = JSON.parse(event.detail)
      note(state)
      write('live',state)
    })
    return h
  }
}

test('trusted same-profile handoff stops only the owner and closes it only on successor ready', async () => {
  const open = profile()
  const old = open(), next = open(), bystander = open(), independent = profile()()
  await old.start()
  await independent.start()
  next.field('toggle').click(false)
  await flush()
  assert.equal(old.requests[0].readyState,'live')
  next.field('toggle').click()
  assert.equal(next.requests.length,0)
  await flush()
  assert.equal(old.requests[0].readyState,'ended')
  assert.equal(old.sockets[0].readyState,3)
  assert.equal(next.requests.length,1)
  assert.ok(!old.closed)
  next.sockets[0].message('ready')
  await flush()
  assert.ok(old.closed)
  assert.ok(!bystander.closed && !independent.closed)
  assert.equal(next.requests[0].readyState,'live')
  assert.equal(independent.requests[0].readyState,'live')
})

test('failed handoff leaves the previous page available and a cancelled wait cannot reopen the mic', async () => {
  const open = profile(), old = open(), next = open()
  await old.start()
  next.field('toggle').click()
  await flush()
  next.sockets[0].close()
  await flush()
  assert.ok(!old.closed)
  assert.equal(next.requests[0].readyState,'live')
  next.emit('stop')
  await old.start()
  next.field('toggle').click()
  next.field('toggle').click()
  await flush()
  assert.equal(next.requests.length,1)
  assert.ok(!old.closed)
})

test('focus timing and endpoint apply live and persist across native and browser sessions', async () => {
  const map = new Map()
  const storage = {getItem:key=>map.get(key) ?? null,setItem:(key,value)=>map.set(key,value)}
  for (const browser of [false,true]) {
    const h = fixture({browser,storage}), states = []
    h.document.addEventListener('tab-dictation:state',event=>states.push(JSON.parse(event.detail)))
    const focus = h.field('focus-time'), endpoint = h.field('endpoint-ms')
    assert.equal(focus.checked,!browser)
    assert.equal(endpoint.value,browser ? '380' : '200')
    await h.start()
    const socket = h.sockets[0]
    assert.equal(states.at(-1).focusTime,!browser)
    assert.deepEqual(JSON.parse(socket.sent[0]),{type:'endpoint',ms:browser ? 380 : 200})
    focus.checked = browser
    focus.dispatchEvent(new Event('change'))
    assert.equal(states.at(-1).focusTime,browser)
    for (const [value,ms] of [['90',100],['9999',1500],['',200],['374',380]]) {
      endpoint.value = value
      endpoint.dispatchEvent(new Event('change'))
      assert.equal(endpoint.value,String(ms))
      assert.deepEqual(JSON.parse(socket.sent.at(-1)),{type:'endpoint',ms})
    }
    assert.equal(h.requests.length,1)
    assert.equal(h.sockets.length,1)
    h.emit('stop')
  }
})

test('a saved auto send opt-out follows page levels', async () => {
  const h = fixture(), states = []
  h.document.documentElement.dataset.tabDictationAuto='1'
  h.emit('installed')
  h.document.addEventListener('tab-dictation:state',e=>states.push(JSON.parse(e.detail)))
  await h.start()
  const checkbox = h.field('local-polish'), level = h.field('lock-level')
  assert.equal(states.at(-1).autoSend,false)
  level.value='2'
  level.dispatchEvent(new Event('change'))
  assert.equal(checkbox.checked,true)
  assert.equal(states.at(-1).autoSend,true)
  checkbox.checked=false
  checkbox.dispatchEvent(new Event('change'))
  assert.equal(level.value,'1')
  level.value='4'
  level.dispatchEvent(new Event('change'))
  assert.equal(states.at(-1).level,4)
  assert.equal(states.at(-1).autoSend,false)
  checkbox.checked=true
  checkbox.dispatchEvent(new Event('change'))
  assert.equal(states.at(-1).level,4)
  h.emit('stop')
  assert.equal(checkbox.checked,true)
})

test('route changes sound once, speech updates stay quiet, activation plays a pair and mute wins',async()=>{
  const h=fixture()
  await h.start()
  const notes=[],ctx=h.contexts[0]
  ctx.createOscillator=()=>({frequency:{},connect(){},start(){notes.push(this.frequency.value)},stop(){}})
  ctx.createGain=()=>({gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}})
  const status=(route,speech=false)=>h.sockets[0].log({type:'status',target:!!route,route,speech})
  status('')
  status('a')
  status('a',true)
  status('b',true)
  status('')
  h.field('wake-enabled').checked=true
  const activate=()=>h.document.dispatchEvent(new CustomEvent('tab-dictation:cue',{detail:'command'}))
  activate()
  h.field('route-sound').checked=false
  activate()
  assert.deepEqual(notes,[740,740,370,660,990])
})

test('offline suggestions stay on the native audio socket and correlate by id',async()=>{
  const h=fixture({polish:true})
  await h.start()
  const ws=h.sockets[0]
  const {localRequest}=h.polishes[0].options
  const request=new AbortController()
  const job=localRequest({text:'sample',context:[],history:Array(6).fill({user:'x'.repeat(500),assistant:'ok'})},request.signal)
  const raw=ws.sent.at(-1)
  const msg=JSON.parse(raw)
  assert.equal(msg.type,'local-polish')
  assert.ok(Buffer.byteLength(raw)<=4096)
  ws.log({type:msg.type,id:msg.id,text:'Sample.',model:'mock'})
  assert.equal((await job).text,'Sample.')
  const other=localRequest({text:'next',context:[],history:[]},request.signal)
  request.abort()
  await assert.rejects(other,/Cancelled/)
  assert.equal(fixture({polish:true,browser:true}).polishes[0].options.localRequest,undefined)
})

test('resource pressure warns without closing the active socket or changing the preference',async()=>{
  const h=fixture()
  await h.start()
  const ws=h.sockets[0]
  ws.log({type:'resources',model:'lite',lowMemory:true,highCpu:true})
  assert.match(h.field('resource-note').textContent,/SenseVoice.*CPU/)
  ws.log({type:'resources',model:'lite',lowMemory:false,highCpu:false})
  assert.equal(h.field('resource-note').hidden,true)
  assert.equal(h.field('asr-model').value,'auto')
  assert.equal(ws.readyState,1)
})

test('mic-off typed send checks popup lifetime, script capability, named consent and safe text',()=>{
  const h=fixture({fresh:true}), popup=h.field('connect-popup')
  const allowed=detail=>!h.document.dispatchEvent(new CustomEvent('tab-dictation:check-wake-send',{cancelable:true,detail}))
  for(const id of ['capability-script','wake-enabled','wake-send','named-input','named-send'])h.field(id).checked=true
  popup.matches=()=>!!popup.open
  assert.equal(allowed('hello'),false)
  popup.open=true
  popup.dispatchEvent(new Event('toggle'))
  assert.equal(allowed('hello'),true)
  assert.equal(allowed('password 123456'),false)
  for(const id of ['capability-script','wake-enabled','wake-send','named-input','named-send']){
    h.field(id).checked=false
    assert.equal(allowed('hello'),false,id)
    h.field(id).checked=true
  }
  popup.open=false
  assert.equal(allowed('hello'),false)
  popup.dispatchEvent(new Event('toggle'))
  assert.equal(h.sockets.length,0)
})

test('double wake sending needs live consent and a safe payload, reset when wake mode ends',async()=>{
  const h=fixture()
  await h.start()
  const wake=h.field('wake-enabled'),send=h.field('wake-send')
  const allowed=detail=>!h.document.dispatchEvent(new CustomEvent('tab-dictation:check-wake-send',{cancelable:true,detail}))
  wake.checked=true
  wake.dispatchEvent(new Event('change'))
  assert.equal(allowed('hello'),false)
  send.checked=true
  send.dispatchEvent(new Event('change'))
  assert.equal(allowed('hello'),true)
  assert.equal(allowed('password 123456'),false)
  wake.checked=false
  wake.dispatchEvent(new Event('change'))
  assert.equal(send.checked,false)
  assert.equal(allowed('hello'),false)
})

test('office filter is optional, requires a positive handshake and never falls back', async () => {
  const h=fixture()
  const check=h.field('speaker-filter')
  assert.equal(check.checked,false)
  check.checked=true
  check.dispatchEvent(new Event('change'))
  h.field('speaker-model').value='campp'
  h.field('toggle').click()
  assert.equal(h.field('speaker-dialog').open,true)
  assert.equal(h.requests.length,0)
  h.field('speaker-start').click()
  await flush()
  h.sockets[0].message('ready')
  assert.match(h.sockets[0].url,/speaker=1$/)
  assert.equal(h.requests[0].readyState,'ended')
  assert.equal(h.nodes.length,0)
  assert.match(h.field('detail').textContent,/声纹/)
})

test('speaker enrollment without a userscript blocks extra frames until the private service confirms', async () => {
  const h=fixture()
  delete h.document.documentElement.dataset.tabDictation
  h.emit('installed')
  const check=h.field('speaker-filter')
  check.checked=true
  check.dispatchEvent(new Event('change'))
  h.field('speaker-model').value='campp'
  h.field('speaker-record').click()
  h.field('speaker-start').click()
  await flush()
  const socket=h.sockets[0]
  socket.log({type:'ready',speaker:true,key:'a'.repeat(48)})
  assert.equal(check.disabled,true)
  const feed=()=>h.nodes[0].port.onmessage({data:{frame:new ArrayBuffer(648),start:0,peak:0}})
  for(let i=0;i<50;i++) feed()
  assert.equal(socket.sent.filter(item=>item.byteLength===648).length,0)
  for(let i=0;i<305;i++) feed()
  assert.equal(socket.sent.filter(item=>item.byteLength===648).length,300)
  socket.log({text:'discard',finalized:1})
  assert.equal(h.field('log-list').childNodes.length,0)
  socket.message('speaker-ready')
  assert.match(h.field('state').textContent,/仅记录/)
  assert.equal(h.field('speaker-dialog').open,false)
  feed()
  assert.equal(socket.sent.filter(item=>item.byteLength===648).length,301)
  socket.log({type:'speaker',ok:false})
  assert.match(h.field('speaker-path').textContent,/已拦截/)
  h.emit('stop')
  assert.equal(check.disabled,false)
  assert.match(h.field('speaker-path').textContent,/待登记/)
})

test('microphone frames duck queued reading before ASR, tolerate a gap and resume once', async ()=>{
  const changes=[]
  const h=fixture({activity:v=>changes.push(v)})
  await h.start()
  const feed=(amp,count)=>{
    for(let n=0;n<count;n++) {
      const frame=new ArrayBuffer(648)
      const pcm=new Int16Array(frame,8)
      for(let i=0;i<320;i++) pcm[i]=Math.sin(i*.1)*amp
      h.nodes[0].port.onmessage({data:{frame,start:0,peak:.1}})
    }
  }
  feed(75,10)
  feed(5000,1)
  feed(0,2)
  assert.deepEqual(changes,[])
  feed(1500,2)
  assert.deepEqual(changes,[true])
  feed(0,17)
  feed(1500,4)
  feed(0,17)
  assert.deepEqual(changes,[true])
  feed(0,12)
  assert.deepEqual(changes,[true,false])
  h.emit('stop')
})

for (const browser of [true,false]) test('speaker bleed stays out of ASR; a near voice can still pause and resume TTS '+browser,async()=>{
  const changes=[]
  let playback=true, index=0
  const h=fixture({browser,playing:()=>playback,activity:v=>{changes.push(v); playback=!v}})
  await h.start()
  const send=(level,n=1)=>{
    while(n--){
      const frame=new ArrayBuffer(648)
      const pcm=new Int16Array(frame,8)
      for(let i=0;i<320;i++)pcm[i]=i%2?level:-level
      h.now=index*20
      h.contexts[0].currentTime=h.now/1000
      h.nodes[0].port.onmessage({data:{frame,start:index++*20,peak:level/32768}})
    }
  }
  // Vary the returned syllables above the normal mic attack threshold.
  for(let i=0;i<4;i++) for(const level of [0,900,1300,1200,950,1400,650,800,0,0,1250,1400])send(level)
  assert.deepEqual(changes,[])
  send(5500,4)
  assert.deepEqual(changes,[true])
  send(1100,10) // residual output, even after native pause
  const blocked=audioPackets(h)
  assert.equal(blocked.length,index)
  for(const frame of blocked)assert.ok(new Int16Array(frame,8).every(n=>n===0))
  assert.equal(new DataView(blocked[1]).getFloat64(0,true)-new DataView(blocked[0]).getFloat64(0,true),20)
  send(3900,6)
  assert.equal(packets(h.sockets[0]).at(-1),-3900)
  send(0,18)
  assert.deepEqual(changes,[true,false])
  send(1250,8)
  playback=false
  send(1250,10)
  assert.equal(packets(h.sockets[0]).at(-1),0)
  send(1300,2)
  assert.equal(packets(h.sockets[0]).at(-1),-1300)
  assert.deepEqual(changes,[true,false,true])
  h.emit('stop')
})
test('delayed ASR overlapping playback or tail cannot trigger named delivery',async()=>{
  let playback=false
  const h=fixture({playing:()=>playback,activity:()=>{}})
  const deliveries=[]
  h.field('wake-enabled').checked=true
  h.document.addEventListener('tab-dictation:wake-log',e=>deliveries.push(JSON.parse(e.detail)))
  await h.start()
  const send=i=>{
    const frame=new ArrayBuffer(648)
    h.now=i*20
    h.contexts[0].currentTime=h.now/1000
    h.nodes[0].port.onmessage({data:{frame,start:h.now,peak:0}})
    return new DataView(frame).getFloat64(0,true)
  }
  const before=send(0)
  playback=true
  const during=send(1)
  playback=false
  const tail=send(2)
  for(let i=3;i<=11;i++)send(i)
  const after=send(12)
  const recognize=(speechStart,speechEnd,text)=>h.sockets[0].log({
    target:'no-target-1',reason:'no-target',speechStart,speechEnd,text,sentences:[text],finalized:1
  })
  recognize(during,during,'播放中')
  recognize(tail,tail,'尾音中')
  recognize(before,during,'跨播放边界')
  recognize(before,before,'播放前')
  recognize(after,after,'尾音后')
  assert.deepEqual(deliveries.map(row=>row.text),['播放前','尾音后'])
  // A target keeps cumulative results. Silence between commands can contain
  // TTS, and a suppressed sentence must not return in a later snapshot.
  const snapshot=(sentences,stamps)=>h.sockets[0].log({
    target:'no-target-1',reason:'no-target',speechStart:before,speechEnd:after+20,
    sentences,text:sentences.join(' '),finalized:sentences.length,
    segments:stamps.map(start=>({start,end:start+20}))
  })
  snapshot(['播放前','恢复'],[before,after])
  snapshot(['播放前','尾音中','继续'],[before,tail,after])
  assert.deepEqual(deliveries.slice(2).map(row=>row.text),['播放前 恢复','播放前 继续'])
  assert.deepEqual(deliveries.at(-1).sentences,['播放前','','继续'])
  h.emit('stop')
})

test('headphone silence does not raise the barge-in threshold for a soft voice',async()=>{
  const changes=[]
  const h=fixture({playing:()=>true,activity:v=>changes.push(v)})
  await h.start()
  for(let i=0;i<15;i++)pcm(h,i)
  for(let i=15;i<19;i++){
    const frame=new ArrayBuffer(648), samples=new Int16Array(frame,8)
    for(let j=0;j<samples.length;j++)samples[j]=j%2?450:-450
    h.nodes[0].port.onmessage({data:{frame,start:i*20,peak:.02}})
  }
  assert.deepEqual(changes,[true])
  h.emit('stop')
})

test('log-only mode blocks wake and sending on a live mic with no audio restart',async()=>{
  const h=fixture(), states=[]
  const data=h.document.documentElement.dataset
  data.tabDictationAuto='1'
  h.emit('installed')
  h.document.addEventListener('tab-dictation:state',event=>states.push(JSON.parse(event.detail)))
  const check=(id,on)=>{
    const field=h.field(id)
    field.checked=on
    field.dispatchEvent(new Event('change'))
  }
  await h.start()
  assert.equal(states.at(-1).autoInput,true)
  check('local-polish',true)
  assert.equal(states.at(-1).autoSend,true)
  check('auto-input',false)
  assert.equal(states.at(-1).autoInput,false)
  assert.equal(states.at(-1).autoSend,false)
  assert.equal(h.field('local-polish').disabled,true)
  assert.equal(h.field('wake-enabled').disabled,true)
  assert.equal(h.requests[0].enabled,true)
  check('auto-input',true)
  assert.equal(states.at(-1).autoInput,true)
  assert.equal(states.at(-1).autoSend,false)
  assert.equal(h.sockets.length,1)
  h.field('send-delay').value='900'
  h.field('send-delay').dispatchEvent(new Event('change'))
  assert.equal(states.at(-1).sendDelay,900)
  h.emit('stop')
})

test('only floating speech is previewed and each row shows its route',async()=>{
  const h=fixture(), previews=[]
  h.document.addEventListener('tab-dictation:floating',e=>previews.push(JSON.parse(e.detail)))
  await h.start()
  const socket=h.sockets[0]
  socket.log({target:'no-target-2',reason:'no-target',speechStart:1030,text:'First. Next',sentences:['First.','Next']})
  socket.log({target:'B',start:1200,text:'Target',reason:'waiting',field:'textarea'})
  assert.deepEqual(previews,[{text:'Next',start:1030}])
  const rows=h.field('log-list').childNodes
  assert.equal(find(rows[0],'ordinal').textContent,'悬浮')
  assert.equal(find(rows[1],'ordinal').textContent,'已定向')
  h.emit('stop')
})

test('interim previews update on revisions without dispatching a wake command',async()=>{
  const h=fixture(), actions=[], previews=[]
  h.field('wake-enabled').checked=true
  h.document.addEventListener('tab-dictation:prefix',e=>{
    assert.equal(JSON.parse(e.detail).index,0)
    if(JSON.parse(e.detail).text.startsWith('小音小音'))h.document.dispatchEvent(
      new CustomEvent('tab-dictation:prefix-result',{detail:'语音指令'}))
  })
  h.document.addEventListener('tab-dictation:wake-log',e=>actions.push(e.detail))
  h.document.addEventListener('tab-dictation:floating',e=>previews.push(JSON.parse(e.detail).text))
  await h.start()
  for(const text of ['小音小音','小心'])h.sockets[0].log({target:'no-target-1',reason:'no-target',text,sentences:[text],finalized:0})
  assert.deepEqual(previews,['语音指令 › 小音小音','小心'])
  assert.deepEqual(actions,[])
  h.emit('stop')
})

test('radio dispatches only new finals and never exposes mic credentials',async()=>{
  const h=fixture(), calls=[], wakes=[]
  h.field('wake-enabled').checked=h.field('named-input').checked=true
  h.document.documentElement.dataset.tabDictationVersion='1.19.35'
  h.window.OtojiRadio={names:()=>['星辰云雀'],route:r=>{calls.push(r);return r.text.startsWith('星辰云雀')}}
  h.document.addEventListener('tab-dictation:wake-log',e=>wakes.push(JSON.parse(e.detail)))
  await h.start()
  const socket=h.sockets[0]
  h.emit('radio-peers')
  assert.ok(socket.sent.some(data=>typeof data==='string' && JSON.parse(data).manual?.includes('星辰云雀')))
  const line='星辰云雀，测试。'
  const row={sentences:[line],finalized:1}
  socket.log({...row,finalized:0})
  socket.log(row)
  socket.log(row)
  socket.log({sentences:[line,'继续本地听写。'],finalized:2})
  socket.log({...row,target:'B',reason:'sensitive'})
  socket.log({...row,target:'B',reason:'written'})
  assert.deepEqual(calls.map(r=>[r.text,r.final]),[[line,false],[line,true],['继续本地听写。',true]])
  assert.equal(calls[0].key,calls[1].key)
  assert.notEqual(calls[1].key,calls[2].key)
  assert.ok(!JSON.stringify(calls).includes('a'.repeat(48)))
  assert.deepEqual(wakes[2].radioIndices,[0])
  h.emit('stop')
})

function pcm(h,index) {
  const frame=new ArrayBuffer(648)
  new DataView(frame).setInt16(8,index,true)
  h.nodes[0].port.onmessage({data:{frame,start:index*20,peak:0}})
}
const packets=socket=>socket.sent.filter(p=>typeof p!=='string').map(p=>new DataView(p).getInt16(8,true))

function detector(mode='auto',overrides={}){
  return {enabled:true,vad:mode,probability:0,mode:'auto',voice:true,light:3,deep:0,
    off:0,pre:60,post:200,threshold:.5,click:true,focus:true,words:'Otoji',...overrides}
}
function sample(h,i){
  const frame=new ArrayBuffer(648)
  const pcm=new Int16Array(frame,8)
  for(let n=0;n<320;n++)pcm[n]=n%2 ? 16384 : -16384
  h.nodes[0].port.onmessage({data:{frame,start:i*20,peak:.5}})
}
const audioPackets=h=>h.sockets[0].sent.filter(p=>typeof p!=='string')

async function quietFixture(options={}) {
  const h=fixture(options)
  h.now=0
  const events=[]
  h.document.addEventListener('tab-dictation:quiet',event=>events.push(JSON.parse(event.detail)))
  if(options.standalone) delete h.document.documentElement.dataset.tabDictation
  await h.start()
  let index=0
  const frames=(count,talk=false)=>{
    for(let i=0;i<count;i++){
      h.now=index*20
      h.contexts[0].currentTime=h.now/1000
      if(index%8===0 && h.sockets[0].url)h.sockets[0].message("status")
      if(talk)sample(h,index)
      else pcm(h,index)
      index++
    }
  }
  return {h,frames,events,ws:h.sockets[0],last:()=>events.at(-1)?.quiet}
}

test('dev quiet snapshots require two seconds of fresh continuous samples and stop on the first sound',async()=>{
  const {h,frames,events,last}=await quietFixture()
  assert.deepEqual(events,[{key:'a'.repeat(48),quiet:false}])
  frames(100)
  assert.equal(events.length,1)
  frames(1)
  assert.equal(last(),true)
  frames(49)
  h.beat()
  assert.deepEqual(events.map(e=>e.quiet),[false,true,true])
  frames(1,true)
  assert.equal(last(),false)
  frames(101)
  assert.equal(last(),true)
  h.now+=500
  h.beat()
  assert.equal(last(),false,'stale audio clock')
  frames(101)
  assert.equal(last(),true)
  h.emit('stop')
  assert.equal(last(),false)
  assert.equal(h.timers.size,0)
  assert.ok(events.every(e=>Object.keys(e).join(',')==='key,quiet'))
})

test('quiet revokes on VAD, ASR speech, pending finals, transport backlog and polish',async()=>{
  const vad=detector('silero',{light:0})
  const {h,ws,frames,last}=await quietFixture({vad,polish:true})
  frames(120)
  assert.equal(last(),false,'worker loading')
  h.workers[0].submit({type:'ready'})
  frames(101)
  assert.equal(last(),true)
  vad.probability=.9
  frames(1)
  assert.equal(last(),false)
  vad.probability=0
  frames(101)
  assert.equal(last(),true)
  ws.log({type:'status',speech:true})
  assert.equal(last(),false)
  frames(101)
  assert.equal(last(),false)
  ws.log({type:'status',speech:false})
  frames(101)
  assert.equal(last(),true)
  ws.log({sentences:['draft'],finalized:0})
  assert.equal(last(),false)
  frames(101)
  assert.equal(last(),false)
  ws.log({sentences:['final'],finalized:1,version:2})
  frames(101)
  assert.equal(last(),true)
  ws.bufferedAmount=3000
  frames(1)
  assert.equal(last(),false)
  ws.bufferedAmount=0
  h.polishes[0].running=()=>true
  frames(101)
  assert.equal(last(),false)
  h.polishes[0].running=()=>false
  frames(101)
  assert.equal(last(),true)
  ws.running=()=>true
  frames(1)
  assert.equal(last(),false)
  ws.running=()=>false
  frames(101)
  assert.equal(last(),true)
  ws.close()
  assert.equal(last(),false)
  h.emit('stop')
})

test('production and unpaired microphones never publish quiet keys',async()=>{
  for(const options of [{dev:false},{standalone:true}]){
    const {h,events,frames}=await quietFixture(options)
    frames(110)
    h.emit('stop')
    assert.deepEqual(events,[])
  }
})

for(const method of ['auto','silero','webrtc']){
  test(method+' worker gates noisy AFK, keeps pre/post-roll, and releases on stop',async()=>{
    const vad=detector(method)
    const h=fixture({vad,browser:true})
    await h.start()
    h.document.hidden=false
    h.field('sleep-dialog').open=true
    const worker=h.workers[0]
    assert.equal(worker.options.type,'module')
    assert.equal(worker.url.search,method==='webrtc'?'?mode=vad-webrtc':'?mode=vad')
    assert.equal(h.release,true)
    worker.submit({type:'ready'})
    for(let i=0;i<250;i++)sample(h,i)
    assert.equal(audioPackets(h).length,0)
    assert.match(h.phase,/浅眠/)
    assert.equal(h.field('sleep-current').textContent,'0.00')
    assert.equal(worker.last.samples.length,320)
    assert.equal(worker.last.samples[1],.5)
    vad.probability=1
    sample(h,250); sample(h,251)
    assert.equal(audioPackets(h).length,0)
    sample(h,252)
    const packets=audioPackets(h)
    assert.equal(packets.length,6)
    assert.equal(new DataView(packets[5]).getFloat64(0,true),worker.last.stamp)
    assert.equal(new DataView(packets[0]).getFloat64(0,true),worker.last.stamp-100)
    vad.probability=0
    for(let i=253;i<263;i++)sample(h,i)
    assert.equal(audioPackets(h).length,16)
    for(let i=263;i<510;i++)sample(h,i)
    const tail=audioPackets(h).slice(16)
    assert.ok(tail.length>0 && tail.length<120)
    assert.ok(tail.every(frame=>new Int16Array(frame,8).every(n=>n===0)))
    for(let i=510;i<520;i++)sample(h,i)
    assert.equal(audioPackets(h).length,16+tail.length)
    h.emit('stop')
    assert.ok(worker.closed)
    assert.equal(h.field('sleep-vad-status').textContent,'—')
    assert.equal(h.field('sleep-current').textContent,'—')
  })
}

test('wake mode suppresses AFK noise and explicit detector errors pause ASR until switched',async()=>{
  const vad=detector('silero',{mode:'wake'})
  const h=fixture({vad})
  await h.start()
  const worker=h.workers[0]
  worker.submit({type:'ready'})
  for(let i=0;i<250;i++)sample(h,i)
  assert.equal(audioPackets(h).length,0)
  assert.match(h.phase,/等待唤醒/)
  worker.submit({type:'error'})
  for(let i=250;i<260;i++)sample(h,i)
  assert.ok(worker.closed)
  assert.equal(audioPackets(h).length,0)
  assert.match(h.field('sleep-vad-status').textContent,/已暂停/)
  h.configure({vad:'energy'})
  sample(h,260);sample(h,261)
  assert.equal(audioPackets(h).length,2)
  assert.equal(h.field('sleep-current').textContent,'—')
  h.emit('stop')
})

test('stalled auto detector bounds its queue, warns and resumes using adaptive energy',async()=>{
  const h=fixture({vad:detector()})
  await h.start()
  const worker=h.workers[0]
  worker.submit({type:'ready'})
  worker.stalled=true
  for(let i=0;i<60;i++)sample(h,i)
  assert.equal(audioPackets(h).length,0)
  sample(h,60)
  assert.equal(audioPackets(h).length,61)
  assert.ok(worker.closed)
  assert.match(h.field('sleep-vad-status').textContent,/回退/)
  h.configure({vad:'webrtc'})
  h.workers[1].submit({type:'ready'})
  assert.match(h.field('sleep-vad-status').textContent,/WebRTC/)
  worker.submit({type:'error'})
  assert.match(h.field('sleep-vad-status').textContent,/WebRTC/)
  h.emit('stop')
})

test('browser captures before download and drains only the newest 15000 frames in order',async()=>{
  const h=fixture({browser:true})
  let finish
  h.waitModel=new Promise(r=>{finish=r})
  h.field('toggle').click()
  await flush()
  assert.equal(h.requests[0].readyState,'live')
  assert.equal(h.sockets.length,0)
  for(let i=0;i<15000;i++)pcm(h,i)
  assert.match(h.field('detail').textContent,/300\/300 秒/)
  assert.doesNotMatch(h.field('detail').textContent,/覆盖/)
  for(let i=15000;i<15003;i++)pcm(h,i)
  assert.match(h.field('detail').textContent,/覆盖/)
  finish()
  await flush()
  const ws=h.sockets[0]
  ws.message('ready')
  assert.deepEqual(packets(ws),[3,4,5,6,7])
  for(let i=15003;i<18760;i++)pcm(h,i)
  assert.deepEqual(packets(ws),Array.from({length:18757},(_,i)=>i+3))
  assert.equal(h.requests.length,1)
  h.emit('stop')
})

test('low memory and a dropped connection keep the same mic and retry only unsent PCM',async()=>{
  const h=fixture()
  h.field('toggle').click()
  await flush()
  pcm(h,1)
  h.sockets[0].log({type:'model-error',lowMemory:true})
  assert.equal(h.requests[0].readyState,'live')
  assert.match(h.field('detail').textContent,/内存不足/)
  pcm(h,2)
  h.retry()
  h.sockets[1].message('ready')
  assert.deepEqual(packets(h.sockets[1]),[1,2])
  h.sockets[1].close()
  pcm(h,3)
  h.retry()
  h.sockets[2].message('ready')
  assert.deepEqual(packets(h.sockets[2]),[3])
  assert.equal(h.requests.length,1)
  h.sockets[2].close()
  pcm(h,4)
  h.emit('stop')
  h.retry()
  assert.equal(h.requests[0].readyState,'ended')
  assert.equal(h.sockets.length,3)
  await h.start()
  assert.deepEqual(packets(h.sockets[3]),[])
  h.emit('stop')
})

test('badge launch fragment hints without restoring or acquiring mic until a separate request',async()=>{
  const map=new Map([['otoji.mic.reload.v1:/dictation/','live']])
  const sessionStorage={getItem:k=>map.get(k),removeItem:k=>map.delete(k)}
  const h=fixture({hash:'#otoji-mic-'+'a'.repeat(32),sessionStorage,navigation:'reload'})
  await flush()
  assert.equal(h.requests.length,0)
  assert.equal(h.field('toggle').dataset.micHint,'true')
  h.permission.state='prompt'
  h.emit('hint-mic')
  assert.equal([...h.timers.values()].filter(ms=>ms===3000).length,1)
  h.emit('request-mic')
  h.emit('request-mic')
  h.emit('hint-mic')
  await flush()
  assert.equal(h.requests.length,1)
  assert.equal(h.field('toggle').dataset.micHint,'true')
  h.sockets[0].message('ready')
  h.emit('request-mic')
  await flush()
  assert.equal(h.requests.length,1)
  assert.equal(h.requests[0].readyState,'live')
  h.hide()
  assert.equal(h.field('toggle').dataset.micHint,undefined)
})

test('script mic start respects existing owner, permission, cancellation and external API consent', async()=>{
  for (const reason of ['denied','busy','blocked','disabled','cancel','api']){
    const locations=reason==='api'?{
      apiOnly:key=>key==='asr',config:()=>({endpoint:'https://test.example.org/v1/audio/transcriptions',model:'test'}),
      refresh(){},active(){}
    }:undefined
    const h=fixture({locations})
    if(reason==='denied')h.permission.state=reason
    if(reason==='busy')h.document.addEventListener('tab-dictation:check-owner',e=>e.preventDefault())
    if(reason==='blocked')delete h.document.documentElement.dataset.tabDictationProtocol
    if(reason==='disabled')h.field('capability-script').checked=false
    h.emit('request-mic')
    if(reason==='cancel')h.emit('stop')
    await flush()
    assert.equal(h.requests.length,0,reason)
    assert.equal(h.sockets.length,0,reason)
    if(['denied','busy','api'].includes(reason))assert.equal(h.field('toggle').dataset.micHint,'true',reason)
    h.hide()
  }
  // Explicit badge activation starts capture without the optional first-use survey.
  const h=fixture({fresh:true})
  h.emit('request-mic')
  await flush()
  assert.ok(!h.field('speaker-dialog').open)
  assert.equal(h.requests.length,1)
  h.hide()
})

test('idle naming preferences stay independent of mic state and never expose a key', async()=>{
  const h=fixture()
  assert.deepEqual(h.idleNames,[{autoNames:false,nameStyle:'zh'}])
  const set=(id,k,v)=>{
    const field=h.field(id)
    field[k]=v
    field.dispatchEvent(new Event('change'))
  }
  set('named-input','checked',true)
  set('name-style','value','kana')
  assert.deepEqual(h.idleNames.at(-1),{autoNames:true,nameStyle:'kana'})
  set('capability-script','checked',false)
  assert.deepEqual(h.idleNames.at(-1),{autoNames:false,nameStyle:'kana'})
  set('capability-script','checked',true)
  assert.equal(h.requests.length,0)
  await h.start()
  const before=h.idleNames.length
  h.emit('request-idle-names')
  h.emit('installed')
  assert.equal(h.idleNames.length,before+2)
  assert.deepEqual(h.idleNames.at(-1),{autoNames:true,nameStyle:'kana'})
  h.emit('stop')
  set('wake-enabled','checked',false)
  assert.deepEqual(h.idleNames.at(-1),{autoNames:false,nameStyle:'kana'})
})

for (const browser of [false,true]) test('refresh restores only a live microphone in its tab, without claiming another owner '+browser,async()=>{
  const map=new Map()
  const sessionStorage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
  const h=fixture({browser,sessionStorage})
  await h.start()
  h.hide()
  assert.equal(h.requests[0].readyState,'ended')
  const cloned=new Map(map)
  const next=fixture({browser,sessionStorage,navigation:'reload'})
  await flush()
  assert.equal(next.requests.length,1)
  next.sockets[0].message('ready')
  next.field('toggle').click()
  next.hide()
  const off=fixture({browser,sessionStorage,navigation:'reload'})
  await flush()
  assert.equal(off.requests.length,0)
  for(const [k,v] of cloned) map.set(k,v)
  const duplicate=fixture({browser,sessionStorage})
  await flush()
  assert.equal(duplicate.requests.length,0)
  assert.equal(map.size,0)
})

test('hotword options stay short while page details and history retain separate titles',async()=>{
  const h=fixture()
  await h.start()
  const ids={tab:'a'.repeat(16),page:'b'.repeat(32),target:'c'.repeat(32)}
  h.field('words-auto-label').textContent='自动'
  h.field('words-page-label').textContent='仅激活页'
  h.field('scope-page-label').textContent='激活页'
  h.emit('title',{...ids,title:'First',at:101})
  assert.equal(h.field('words-auto-label').textContent,'自动')
  h.emit('title',{...ids,title:'Updated',at:102,changed:true})
  h.sockets[0].log({...ids,site:'unit.test',field:'textarea',text:'ok',reason:'written'})
  assert.equal(find(h.field('log-list').childNodes[0],'destination').textContent,'First')
  assert.equal(h.field('words-page-label').textContent,'仅激活页')
  assert.equal(h.field('scope-page-label').textContent,'激活页')
  assert.ok(!h.field('words-rule').title)
  h.emit('title',{...ids,target:'e'.repeat(32),title:'New page',at:103})
  h.emit('title',{...ids,title:'Late',at:100})
  assert.equal(h.field('active-page-title').textContent,'激活页 · New page')
  h.emit('stop')
  assert.equal(h.field('active-page-title').textContent,'')
  assert.equal(h.field('words-page-label').textContent,'仅激活页')
})

test('connector selection persists and live opt-out releases routing without stopping capture',async()=>{
  const map=new Map()
  const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}
  const h=fixture({storage,browser:true}),states=[]
  h.document.addEventListener('tab-dictation:state',e=>states.push(JSON.parse(e.detail)))
  await h.start()
  const field=h.field('capability-script')
  assert.equal(field.checked,true)
  const change=enabled=>{field.checked=enabled;field.dispatchEvent(new Event('change'))}
  change(false)
  assert.equal(states.at(-1).key,'')
  assert.equal(h.requests[0].readyState,'live')
  assert.equal(fixture({storage}).field('capability-script').checked,false)
  change(true)
  assert.ok(states.at(-1).key)
  assert.equal(h.requests.length,1)
  h.emit('stop')
})

test('targeted captions push each interim revision without publishing sensitive drafts',async()=>{
  const h=fixture(), events=[]
  h.document.addEventListener('tab-dictation:floating',e=>events.push(JSON.parse(e.detail)))
  await h.start()
  const target='a'.repeat(32)
  let version=0
  for(const [text,reason,finalized] of [['One','waiting',0],['One two','waiting',0],['One two.','waiting',1],['Hidden','sensitive',0]])
    h.sockets[0].log({target,start:1000,version:++version,text,reason,sentences:[text],finalized})
  assert.deepEqual(events.map(e=>[e.draft,e.version]),[['One',1],['One two',2]])
  h.emit('stop')
})

test('first and subsequent mic starts never prompt for voiceprint without opt-in',async()=>{
  const map=new Map(), storage={getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)}
  const h=fixture({fresh:true,storage})
  for(const id of ['command-input','named-input','named-send','command-speak','command-echo','auto-input','phrase-send'])
    assert.equal(h.field(id).checked,true,id)
  h.field('command-input').checked=false
  h.field('command-input').dispatchEvent(new Event('change'))
  assert.equal(h.field('named-send').checked,true)
  assert.equal(h.field('speaker-filter').checked,false)
  h.field('toggle').click()
  assert.ok(!h.field('speaker-dialog').open)
  assert.equal(map.has('otoji.speaker.v1'),false)
  await flush()
  assert.equal(h.requests.length,1)
  assert.ok(!h.field('speaker-dialog').open)
  h.emit('stop')
  const next=fixture({fresh:true,storage})
  await next.start()
  assert.equal(next.requests.length,1)
  next.emit('stop')
})

test('voiceprint opt-in requires explicit enrollment again on next visit',()=>{
  const h=fixture({fresh:true,storage:{getItem:key=>key==='otoji.speaker.v1'?'on':null}})
  h.field('toggle').click()
  assert.equal(h.field('speaker-dialog').open,true)
  assert.equal(h.requests.length,0)
})

test('processing badges distinguish execution sites from page hosting and only show enabled stages',()=>{
  const visible=h=>['local','lan','official','byok'].filter(key=>!h.field('service-'+key).hidden)
  const stages=new Set(['speaker','wake'])
  const locations={apiOnly:key=>stages.has(key),refresh(){},config:()=>({endpoint:'https://test.invalid/',model:'test'})}
  const h=fixture({host:'otoji.org',browser:true,polish:true,locations})
  assert.deepEqual(visible(h),['local'])
  assert.equal(h.field('service-local').textContent,'纯本地')
  h.field('speaker-filter').checked=true
  h.document.dispatchEvent(new Event('change'))
  assert.deepEqual(visible(h),['local','byok'])
  assert.equal(h.field('service-local').textContent,'本地')
  assert.equal(h.field('service-byok').title,'声纹筛选')
  h.field('speaker-filter').checked=false
  h.polishes[0].isEnabled=()=>true
  h.document.dispatchEvent(new Event('change'))
  assert.equal(h.field('service-byok').title,'润稿')
  h.polishes[0].isEnabled=()=>false
  stages.add('asr')
  h.document.dispatchEvent(new Event('change'))
  assert.deepEqual(visible(h),['byok'])
  assert.deepEqual(visible(fixture({host:'localhost'})),['local'])
  assert.deepEqual(visible(fixture({host:'jr.example.ts.net'})),['lan'])
  assert.deepEqual(visible(fixture({host:'otoji.org'})),['official'])
})

test('ASR off retains the track without delivering audio and reuses it on re-enable',async()=>{
  const h=fixture()
  await h.start()
  const check=h.field('asr-enabled')
  const change=async enabled=>{check.checked=enabled;check.dispatchEvent(new Event('change'));await flush()}
  await change(false)
  assert.equal(h.field('state').textContent,'仅音量')
  assert.equal(h.requests[0].readyState,'live')
  assert.equal(h.sockets[0].readyState,3)
  assert.equal(h.sockets.length,1)
  await change(true)
  assert.equal(h.requests.length,1)
  assert.equal(h.sockets.length,2)
  h.emit('stop')
})

test('managed browser Qwen is separate from native Qwen, uses mirrored cache and relays only browser ASR',async()=>{
  const h=fixture({privateBrowser:true,host:'remote.example',fp16:true,metrics:true})
  h.document.documentElement.dataset.tabDictationBrowser='1'
  h.document.documentElement.dataset.managed='true'
  const states=[]
  h.document.addEventListener('tab-dictation:state',e=>states.push(JSON.parse(e.detail)))
  const rows=h.metrics.paths()
  assert.deepEqual(Array.from(rows.filter(p=>p.enabled),p=>p.mode),['qwen','lite','browser-qwen','browser-lite','browser-whisper-tiny-gpu','browser-whisper-tiny','browser-whisper-base'])
  assert.match(rows.find(p=>p.mode==='qwen').label,/remote\.example/)
  assert.equal(rows.find(p=>p.mode==='qwen').remote,true)
  const qwen=rows.find(p=>p.mode==='browser-qwen')
  assert.ok(qwen.browser && qwen.safe && !qwen.remote)
  const model=h.field('asr-model')
  model.value='browser-qwen'
  model.dispatchEvent(new Event('change'))
  assert.equal(h.workerURL,undefined)
  assert.equal(h.requestedModel,undefined)
  assert.deepEqual(Array.from(h.metrics.paths().filter(p=>p.enabled),p=>p.mode),['browser-qwen'])
  await h.start()
  const source=new URL(h.workerURL)
  assert.equal(source.searchParams.get('v'),'mirror')
  assert.equal(source.searchParams.get('model'),'qwen')
  assert.equal(h.requestedModel,'qwen')
  assert.equal(h.sockets[0].url,undefined)
  assert.equal(h.metrics.current().mode,'browser-qwen')
  assert.ok(states.some(s=>s.browserSession))
  assert.equal(h.field('service-lan').hidden,true)
  h.emit('stop')
})

test('missing FP16 blocks private browser Qwen before any model download or ASR fallback',async()=>{
  const h=fixture({privateBrowser:true,fp16:false})
  const model=h.field('asr-model')
  model.value='browser-qwen'
  model.dispatchEvent(new Event('change'))
  h.field('toggle').click()
  await flush()
  assert.equal(h.workerURL,undefined)
  assert.equal(h.requestedModel,undefined)
  assert.equal(h.sockets.length,0)
  assert.match(h.field('detail').textContent,/WebGPU/)
  h.emit('stop')
})

test('auto considers a browser path only when checked, even with prior latency measurements',async()=>{
  for(const optIn of [false,true]){
    const locations={refresh(){},active(){},config(){},apiOnly(){return false},
      allowed(key){return key==='asr' ? (optIn ? ['lite','browser-lite'] : ['qwen','lite']) : undefined}}
    const h=fixture({privateBrowser:true,locations,metrics:true})
    h.bestMode='browser-lite'
    await h.start()
    if(optIn)assert.equal(h.requestedModel,'lite')
    else {
      assert.equal(h.workerURL,undefined)
      assert.ok(h.sockets[0].url)
    }
    h.emit('stop')
  }
})

test('private dashboard can select the browser worker without a native ASR connection',async()=>{
  const h=fixture({privateBrowser:true})
  h.document.documentElement.dataset.tabDictationBrowser='1'
  const model=h.field('asr-model')
  model.value='browser-lite'
  model.dispatchEvent(new Event('change'))
  assert.equal(h.workerURL,undefined)
  await h.start()
  assert.match(h.workerURL,/offline-model.js$/)
  assert.equal(h.requestedModel,'lite')
  assert.equal(h.sockets[0].url,undefined)
  assert.equal(h.field('service-local').hidden,false)
  h.emit('stop')
})
test('profile names lead vocabulary in supplied visibility order without mutating the custom list',async()=>{
  const h=fixture({fresh:true,storage:{getItem:key=>key==='otoji.speaker.v1'?'off':null}})
  h.field('words').value='Pine,Oak'
  await h.start()
  const emit=names=>h.document.dispatchEvent(new CustomEvent('tab-dictation:binding-words',{detail:JSON.stringify(names)}))
  emit(['Oak','Maple'])
  const latest=()=>h.sockets[0].sent.filter(s=>typeof s==='string'&&s.includes('vocabulary')).map(s=>JSON.parse(s)).at(-1)
  assert.deepEqual(latest().manual,['Oak','Maple','Pine'])
  assert.equal(latest().bindingCount,2)
  assert.equal(h.field('binding-list').textContent,'Oak、Maple')
  assert.equal(h.field('words').value,'Pine,Oak')
  const change=(id,checked)=>{
    h.field(id).checked=checked
    h.field(id).dispatchEvent(new Event('change'))
  }
  change('auto-input',false)
  emit(['Oak','Maple'])
  assert.equal(latest().bindingCount,2)
  change('named-input',false)
  emit(['Late'])
  assert.equal(latest().bindingCount,0)
  assert.deepEqual(latest().manual,['Pine','Oak'])
  change('named-input',true)
  emit(['Maple'])
  assert.equal(latest().bindingCount,1)
  emit([])
  assert.deepEqual(latest().manual,['Pine','Oak'])
  h.emit('stop')
})

test('a missing userscript does not clear the default send preference or arm delivery',async()=>{
  const h=fixture({fresh:true,storage:{getItem:k=>k==='otoji.speaker.v1'?'off':null}})
  delete h.document.documentElement.dataset.tabDictation
  h.emit('installed')
  const states=[]
  h.document.addEventListener('tab-dictation:state',event=>states.push(event.detail))
  await h.start()
  assert.equal(h.field('local-polish').checked,false)
  assert.equal(h.field('phrase-send').checked,true)
  assert.deepEqual(states,[])
  h.emit('stop')
})

test('legacy auto-send cannot enable a timer on upgrade',async()=>{
  const h=fixture({fresh:true,storage:{getItem:k=>({'otoji.speaker.v1':'off','otoji.route.local-polish':'on'})[k]??null}})
  const states=[]
  h.document.documentElement.dataset.tabDictationAuto='1'
  h.emit('installed')
  h.document.addEventListener('tab-dictation:state',e=>states.push(JSON.parse(e.detail)))
  await h.start()
  const state=states.at(-1)
  assert.equal(state.autoInput,true)
  assert.equal(state.phraseSend,true)
  assert.equal(state.focusSend,false)
  assert.equal(state.autoSend,false)
  assert.equal(state.sendMode,'local')
  h.emit('stop')
})

test('explicit live update hands off only queued PCM before new microphone audio',async()=>{
  const map=new Map()
  const sessionStorage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}
  let pending
  const controller={postMessage({frames},[port]){
    if(frames){pending=frames;port.postMessage(true)}
    else port.postMessage(pending)
    port.close()
  }}
  const h=fixture({browser:true,sessionStorage,controller})
  h.waitModel=new Promise(()=>{})
  h.field('toggle').click()
  await flush()
  pcm(h,12)
  pcm(h,13)
  h.update('web','browser/worker.js')
  await flush()
  for(const fn of h.field('refresh-app').clicks)fn({isTrusted:true})
  await new Promise(r=>setTimeout(r,20))
  assert.equal(h.reloaded,true)
  h.hide()
  const next=fixture({browser:true,sessionStorage,controller,navigation:'reload'})
  await new Promise(r=>setTimeout(r,20))
  assert.equal(next.requests.length,1)
  pcm(next,14)
  next.sockets[0].message('ready')
  assert.deepEqual(packets(next.sockets[0]),[12,13,14])
  next.emit('stop')
})

test('a late userscript cannot take over another owner or override disabled connectors',async()=>{
  const h=fixture({browser:true})
  const data=h.document.documentElement.dataset
  delete data.tabDictation
  const states=[]
  h.document.addEventListener('tab-dictation:state',e=>states.push(JSON.parse(e.detail)))
  await h.start()
  h.document.addEventListener('tab-dictation:check-owner',e=>e.preventDefault(),{once:true})
  data.tabDictation='1'
  h.emit('installed')
  await flush()
  assert.equal(h.relay(),false)
  h.field('capability-script').checked=false
  h.emit('installed')
  await flush()
  assert.equal(h.relay(),false)
  assert.deepEqual(states,[])
  h.emit('stop')
})

test('private BYOK uses the browser relay without a local download or server ASR socket', async()=>{
  const endpoint='https://provider.example.org/v1/audio/transcriptions'
  const locations={apiOnly:k=>k==='asr', config:k=>k==='asr'?{endpoint,model:'test'}:null, refresh(){},active(){}}
  const h=fixture({privateBrowser:true,locations})
  h.document.documentElement.dataset.tabDictationBrowser='1'
  const events=[]
  h.document.addEventListener('tab-dictation:state',e=>events.push(JSON.parse(e.detail)))
  await h.start()
  assert.equal(h.apiEndpoint,endpoint)
  assert.equal(h.workerURL,undefined)
  assert.equal(h.sockets[0].url,undefined)
  assert.equal(h.relay(),true)
  assert.ok(events.some(e=>e.browserSession===true))
  h.emit('stop')
})

test('Metal ASR uses the local engine without downloading or opening a JR ASR socket',async()=>{
  for(const browser of [true,false])for(const mode of ['native','native-qwen','native-qwen-q4','native-qwen-17-q4']){
    const h=fixture({browser,privateBrowser:!browser})
    h.document.documentElement.dataset.tabDictationBrowser='1'
    const model=h.field('asr-model')
    model.value='browser-'+mode
    model.dispatchEvent(new Event('change'))
    await h.start()
    assert.equal(h.requestedModel,mode)
    assert.equal(h.workerURL,undefined)
    assert.equal(h.sockets[0].url,undefined)
    assert.equal(h.field('service-local').hidden,false)
    assert.equal(h.field('model').textContent,{
      native:'Whisper Small · Metal','native-qwen':'Qwen3-ASR 0.6B BF16 · Metal',
      'native-qwen-q4':'Qwen3-ASR 0.6B Q4 · Metal','native-qwen-17-q4':'Qwen3-ASR 1.7B Q4 · Metal'
    }[mode])
    h.emit('stop')
  }
})

test('lost JR socket switches to cached ASR without recapturing, replaying sent audio or changing preferences',async()=>{
  const h=fixture({privateBrowser:true})
  h.cached={lite:{downloaded:true}}
  h.document.documentElement.dataset.tabDictationBrowser='1'
  await h.start()
  const selected=h.field('asr-model').value
  pcm(h,1)
  assert.deepEqual(packets(h.sockets[0]),[1])
  h.sockets[0].close()
  pcm(h,2)
  await flush()
  assert.equal(h.requestedModel,'lite')
  assert.equal(h.sockets[1].url,undefined)
  h.sockets[1].message('ready')
  pcm(h,3)
  assert.deepEqual(packets(h.sockets[1]),[2,3])
  assert.equal(h.requests.length,1)
  assert.equal(h.field('asr-model').value,selected)
  assert.match(h.field('asr-note').textContent,/自动切换/)
  assert.equal(h.reloaded,undefined)
  h.emit('stop')
})
test('offline uses connected Metal first then cached browser ASR if the local connector disappears',async()=>{
  const locations={nativeKnown:new Set(['browser-native-qwen']),allowed:()=>['lite','browser-native-qwen'],apiOnly:()=>false,config:()=>null,refresh(){},active(){}}
  const h=fixture({privateBrowser:true,locations})
  h.document.documentElement.dataset.tabDictationBrowser='1'
  h.cached={lite:{downloaded:true}}
  await h.start()
  h.window.dispatchEvent(new Event('offline'))
  await flush()
  assert.equal(h.requestedModel,'native-qwen')
  h.sockets[1].message('ready')
  h.sockets[1].close()
  await flush()
  assert.equal(h.requestedModel,'lite')
  assert.equal(h.sockets[2].url,undefined)
  assert.equal(h.requests.length,1)
  h.emit('stop')
})
test('no local model keeps JR retry active; stop cancels an in-flight local handoff',async()=>{
  const h=fixture({privateBrowser:true})
  await h.start()
  h.sockets[0].close()
  await flush()
  assert.equal(h.requests[0].readyState,'live')
  h.retry()
  h.sockets[1].message('ready')
  let finish
  h.waitModel=new Promise(resolve=>{finish=resolve})
  h.cached={lite:{downloaded:true}}
  h.sockets[1].close()
  await flush()
  h.emit('stop')
  finish()
  await flush()
  assert.equal(h.sockets.length,2)
  assert.equal(h.workerClosed,true)
  assert.equal(h.requests[0].readyState,'ended')
})
test('a failed external API switches only to local ASR and retains pending PCM',async()=>{
  const locations={apiOnly:k=>k==='asr',config:k=>k==='asr'?{endpoint:'https://provider.example.org/audio/transcriptions',model:'test'}:null,refresh(){},active(){}}
  const h=fixture({privateBrowser:true,locations})
  h.document.documentElement.dataset.tabDictationBrowser='1'
  h.cached={lite:{downloaded:true}}
  await h.start()
  h.sockets[0].close()
  pcm(h,4)
  await flush()
  h.sockets[1].message('ready')
  assert.deepEqual(packets(h.sockets[1]),[4])
  assert.equal(h.requestedModel,'lite')
  assert.equal(h.requests.length,1)
  h.emit('stop')
})

test('continuous writes without JR status trigger local handoff, isolated pauses do not',async()=>{
  const h=fixture({privateBrowser:true})
  h.cached={lite:{downloaded:true}}
  await h.start()
  h.now=0
  pcm(h,1)
  h.now=9000
  pcm(h,2)
  assert.equal(h.sockets[0].readyState,1)
  for(let i=1;i<=6;i++){
    h.now+=800
    pcm(h,2+i)
  }
  await flush()
  assert.equal(h.sockets[0].readyState,3)
  assert.equal(h.requestedModel,'lite')
  h.sockets[1].message('ready')
  assert.deepEqual(packets(h.sockets[1]),[8])
  h.emit('stop')
})

test('default backup prefers lightweight Metal and escalates on local decode failure',async()=>{
  const locations={nativeKnown:new Set(['browser-native','browser-native-qwen']),apiOnly:()=>false,config:()=>null,refresh(){},active(){}}
  const h=fixture({privateBrowser:true,locations})
  await h.start()
  h.sockets[0].close()
  await flush()
  assert.equal(h.requestedModel,'native')
  h.sockets[1].message('ready')
  h.sockets[1].onerror()
  await flush()
  assert.equal(h.requestedModel,'native-qwen')
  assert.equal(h.sockets[2].url,undefined)
  assert.equal(h.requests.length,1)
  h.emit('stop')
})
