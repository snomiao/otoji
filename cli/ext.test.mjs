import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import OtojiExtension from 'otoji/ext'
import adapter from '../web/extension/otoji-ext.mjs'
import {buildExtension} from './build-ext-runtime.mjs'

const chain = settings => OtojiExtension({schema:'otoji.chain.v1', part:'ext', settings})

test('extension and npm adapter ship the exact userscript clients and current schema', async () => {
  assert.equal(adapter, OtojiExtension)
  const read = async file => (await readFile(new URL(file,import.meta.url),'utf8')).replaceAll('\r\n','\n')
  const runtime = await read('ext-runtime.mjs')
  assert.equal(runtime === await buildExtension(), true, 'Run npm run build:ext')
  for (const name of ['wake','reading']) {
    assert.ok(runtime.includes(await read('../tab-dictation/'+name+'-client.js')))
  }
  assert.doesNotMatch(runtime,/\beval\s*\(|new Function\s*\(/)
  const {files} = JSON.parse(await read('package.json'))
  for (const module of ['ext','dictation']) assert.ok(files.includes(module+'-runtime.mjs'))
})

test('attach validates before setup, skips inactive clients and disposes the host signal', async () => {
  let current
  const host = {local:true,configure(settings,signal){current={settings,signal}}}
  await assert.rejects(chain({'reply-reading':'yes'}).attach(host), TypeError)
  await assert.rejects(chain({'named-input':true}).attach(host), /GM_getValue/)
  assert.equal(current, undefined)
  const attached = await chain({'reply-reading':false}).attach(host)
  assert.equal(current.settings['reply-reading'],false)
  assert.equal(attached.reading,undefined)
  assert.equal(attached.wake,undefined)
  attached.dispose()
  assert.ok(current.signal.aborted)
})

test('a trusted dashboard can install both clients and release all hooks without starting a session', async t => {
  const listeners = new Map(), events = new Set()
  const controls = new Map()
  globalThis.window = new EventTarget()
  window.top = window
  globalThis.location = new URL('https://example.test/')
  globalThis.document = Object.assign(new EventTarget(), {getElementById:key=>controls.get(key)})
  t.after(()=>{for(const key of ['window','document','location'])delete globalThis[key]})
  let next = 0, signal
  const fail = ()=>assert.fail('No communication without a session')
  const host = {
    local:true, tabId:'tab', pageId:()=> 'page', session:()=>'', owner:()=>'',
    now:Date.now, id:()=>String(++next), keyFor:fail, seal:fail, openBox:fail,
    GM_getValue:(_key,fallback)=>fallback, GM_setValue:fail, GM_deleteValue:fail,
    GM_addValueChangeListener(key){listeners.set(++next,key);return next},
    GM_removeValueChangeListener(token){assert.ok(listeners.delete(token))},
    configure(settings,s){
      signal=s
      for(const [key,checked] of Object.entries(settings))controls.set(key,{checked})
    },
    on(node,type,handler,opts,s){
      assert.equal(s,signal)
      events.add(type)
      node.addEventListener(type,handler,{capture:opts===true,signal:s})
    }
  }
  const result=await chain({'command-input':true,'named-input':false,'named-send':false,'reply-reading':true}).attach(host)
  assert.equal(typeof result.wake.typed,'function')
  assert.equal(typeof result.reading,'function')
  assert.ok(events.has('tab-dictation:wake-log'))
  assert.ok(events.has('tab-dictation:reading-config'))
  assert.ok(listeners.size>=3)
  result.dispose()
  result.dispose()
  assert.equal(listeners.size,0)
  assert.ok(signal.aborted)
})
