// Exercise the dashboard lifecycle without a microphone, model or external server.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createContext, runInContext} from 'node:vm'

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1])
const flush = () => new Promise(resolve => setImmediate(resolve))

class Element extends EventTarget {
  constructor(name) {
    super()
    this.name = name
    this.value = name === 'scope' ? 'site' : name === 'top' ? '48' : ''
    this.checked = false
    this.hidden = true
    this.dataset = {}
    this.style = {}
    this.childNodes = []
  }
  appendChild(el) { el.parent = this; this.childNodes.push(el); return el }
  replaceChildren(...children) { this.childNodes = children }
  remove() { if (this.parent) this.parent.childNodes = this.parent.childNodes.filter(node => node !== this) }
  setAttribute(name, value) { this[name] = value }
  setSelectionRange(start, end, direction) {
    this.selectionStart = start
    this.selectionEnd = end
    this.selectionDirection = direction
  }
  focus() { this.focused = true }

  // Call just this fake control's listeners. No browser events or keys are sent.
  addEventListener(type, handler, options) {
    if (type !== 'click') return super.addEventListener(type, handler, options)
    this.clicks ??= new Set()
    this.clicks.add(handler)
    options.signal.addEventListener('abort', () => this.clicks.delete(handler), {once:true})
  }
  click() { for (const callback of this.clicks) callback({isTrusted:true}) }
}

function fixture({dev = true, loader = false, browser = false, deferMedia = false} = {}) {
  const location = new URL('https://unit.test/dictation/')
  const state = {requests:[], sockets:[], nodes:[], timers:new Map(), loads:[], updates:[], ready:0, contexts:[]}
  const permission = new Element('permission')
  permission.state = 'granted'
  const document = new Element('document')
  document.documentElement = {dataset:{tabDictation:'1', browser:String(browser),
    dev:String(dev), tabDictationDev:loader ? '1' : ''}}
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
    constructor() {
      super()
      this.readyState = 1
      this.sent = []
      state.sockets.push(this)
    }
    send(data) { this.sent.push(data) }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); this.onclose?.() }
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
  const engine = () => ({prepare:async (_progress, signal) => {
    signal.addEventListener('abort', () => {state.workerAborted = true})
    return {connect:() => new Socket(), close:() => {state.workerClosed = true}}
  }})
  let timer = 0
  const remember = (fn, delay) => {
    if (delay === 15000) state.expireAsset = fn
    state.timers.set(++timer, delay)
    return timer
  }
  const cancel = id => state.timers.delete(id)
  const context = createContext({
    document, location, window:new Element('window'), WebSocket:Socket, AudioContext, AudioWorkletNode,
    Event, CustomEvent, URL, DOMParser:class { parseFromString() { return layout() } },
    navigator:{mediaDevices:{getUserMedia:mic}, permissions:{query:async () => permission}},
    TabDictationBrowser:browser ? engine() : undefined,
    AbortController, performance, setTimeout:remember, clearTimeout:cancel, setInterval:remember, clearInterval:cancel,
    fetch:async (url, options) => {
      state.loads.push(url.href)
      return {ok:true, json:async () => ({active:false, vocabulary:true, loader:true}),
        text:async () => page}
    }
  })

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
    document, permission, field, emit, update, styles,
    async start() {
      field('toggle').click()
      await flush()
      state.sockets.at(-1).message('ready')
    }
  })
}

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

test('personal terms require the loader and append without losing the manual draft or caret', async () => {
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
  assert.equal(field.value, 'Manual, Cardamom,NewName,山茶花')
  assert.deepEqual([field.selectionStart,field.selectionEnd,field.selectionDirection],[2,6,'backward'])
  h.emit('personal', Array.from({length:100}, (_,i) => 'LongName' + i))
  assert.ok(field.value.length <= 256)
  assert.ok(field.value.split(',').length <= 48)
})

test('stylesheet swaps without detaching the current track or accepting other filenames', async () => {
  const h = fixture({dev:false, loader:true})
  await h.start()
  const old = h.styles()[0]
  h.update('a', 'loader.js','client.user.js','common-words.bloom','browser/relay.js','//other.example/app.js')
  h.update('../unsafe?path', 'public/style.css')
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

test('hot code switch transfers one live track and lockstep cleanup leaves a single listener', async () => {
  const h = fixture()
  await h.start()
  h.update('next', 'public/app.js','public/meter.js')
  await flush()
  assert.equal(h.ready, 2)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].enabled, false)
  assert.equal(h.contexts[0].closed, true)
  assert.equal(h.contexts[1].module.searchParams.get('v'), 'next')
  assert.equal(h.nodes[0].port.closed, true)
  assert.equal(h.nodes[0].port.onmessage, null)
  assert.equal(h.sockets[0].readyState, 3)
  assert.equal(h.sockets[0].onmessage, null)
  assert.equal(h.sockets[0].sent.at(-1), 'stop')
  assert.equal(h.field('toggle').clicks.size, 1)
  assert.equal(h.field('wave').childNodes.length, 34)
  h.sockets[1].message('ready')
  assert.equal(h.requests[0].enabled, true)
  assert.deepEqual([...h.timers.values()], [5000])
  h.permission.state = 'denied'
  h.permission.dispatchEvent(new Event('change'))
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.sockets[1].readyState, 3)
  h.update('again', 'public/app.js')
  await flush()
  assert.equal(h.requests.length, 1)
  assert.equal(h.sockets.length, 2)
  assert.equal(h.timers.size, 0)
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

test('failed replacement keeps the old app running, manual stop during reload never revives it', async () => {
  const h = fixture()
  await h.start()
  h.failLoad = true
  h.update('bad','public/app.js')
  await flush()
  assert.equal(h.ready, 1)
  assert.equal(h.requests[0].enabled, true)
  assert.equal(h.sockets[0].readyState, 1)
  h.failLoad = false
  h.deferLoad = true
  h.update('later', 'public/app.js')
  h.field('toggle').click()
  h.resolveLoad()
  await flush()
  assert.equal(h.ready, 2)
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.sockets.length, 1)
  assert.equal(h.timers.size, 0)
})

test('a detached replacement that executes after timeout cannot install a second app', async () => {
  const h = fixture()
  await h.start()
  h.deferLoad = true
  h.update('slow', 'public/app.js')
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
  h.update('during-start', 'public/app.js')
  await flush()
  h.resolveMedia()
  await flush()
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.sockets.length, 0)
  assert.equal(h.timers.size, 0)
})

test('browser worker reload closes the old engine and preserves one microphone', async () => {
  const h = fixture({browser:true})
  await h.start()
  h.update('web', 'browser/worker.js', 'browser/engine.js')
  await flush()
  assert.equal(h.workerClosed, true)
  assert.equal(h.workerAborted, true)
  assert.equal(h.sockets.length, 2)
  h.sockets[1].message('ready')
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].enabled, true)
  h.emit('stop')
  assert.equal(h.requests[0].readyState, 'ended')
  assert.equal(h.timers.size, 0)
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
  assert.deepEqual([...h.timers.values()], [5000])
  h.emit('stop')
  assert.equal(h.timers.size, 0)
})
