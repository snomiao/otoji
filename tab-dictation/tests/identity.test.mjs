import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const source = readFileSync(new URL('../public/identity.js',import.meta.url),'utf8')
const page = readFileSync(new URL('../public/index.html',import.meta.url),'utf8')

function fixture(data = {}) {
  let now = 1800000000000
  const document = new EventTarget()
  const timers = new Map()
  const dataset = {version:'1.19.43',updatedAt:String(now - 30000),...data}
  document.documentElement = {dataset}
  document.getElementById = name => name === 'identity' ? document.node : null
  document.node = {}
  runInNewContext(source,{
    document, Date:class extends Date { static now() { return now } },
    setTimeout(fn,ms) { const id = Symbol(); timers.set(id,{fn,ms}); return id },
    clearTimeout(id) { timers.delete(id) },
  })
  return {document,timers,dataset,
    fire: name => document.dispatchEvent(new Event(name)),
    tick(ms) {
      assert.equal(timers.size,1)
      const [key,{fn}] = [...timers][0]
      timers.delete(key)
      now += ms
      fn()
    }}
}

test('identity uses local build time, compact elapsed units and one aligned timer',()=>{
  const {document,timers,tick,fire} = fixture()
  const node = document.node
  assert.equal(node.textContent,'OTOJI.org v1.19.43 · 30s 前更新')
  assert.equal(node.title,'更新于 ' + new Date(1799999970000).toLocaleString('zh-CN',{hour12:false}))
  tick(30000)
  assert.match(node.textContent,/1m 前更新$/)
  assert.equal([...timers.values()][0].ms,60000)
  tick(59 * 60000)
  assert.match(node.textContent,/1h 前更新$/)
  tick(23 * 3600000)
  assert.match(node.textContent,/1d 前更新$/)
  document.hidden = true
  fire('visibilitychange')
  assert.equal(timers.size,0)
  document.hidden = false
  fire('visibilitychange')
  assert.equal(timers.size,1)
})

test('hot reload uses the replacement footer and accepts only version and timestamp metadata',()=>{
  const {document,dataset,timers,fire,tick} = fixture({version:'<b>',updatedAt:'invalid'})
  assert.equal(document.node.textContent,'OTOJI.org v1.19.43')
  assert.equal(timers.size,0)
  document.node = {}
  dataset.version = '1.19.43'
  dataset.updatedAt = '1799999995000'
  fire('tab-dictation:ready')
  assert.equal(document.node.textContent,'OTOJI.org v1.19.43 · 5s 前更新')
  document.node = {}
  fire('tab-dictation:updated')
  assert.equal(document.node.textContent,'OTOJI.org v1.19.43 · 刚刚更新')
  tick(1000)
  assert.match(document.node.textContent,/1s 前更新$/)
})

test('current model is visible outside the optional model picker and identity lives in the footer',()=>{
  assert.match(page,/<h1 class="brand"><img src="\.\/icon-512\.png" [^>]*>OTOJI\.org<\/h1>/)
  assert.equal(page.match(/id="model"/g)?.length,1)
  assert.match(page,/<header>[\s\S]*?浏览器麦克风 → .*id="asr-location".*id="model"[\s\S]*?id="polish-path"[\s\S]*?<br><span id="speaker-path" hidden><\/span> → <span id="write-path">其他标签页的输入框[\s\S]*?<\/header>/)
  assert.match(page,/<footer><span id="identity">OTOJI\.org/)
  assert.match(page,/script defer src="\.\/identity\.js"/)
})

test('only a strictly newer build offers an update, without navigating',async()=>{
  for(const version of ['1.9.9','1.19.43','1.19.44','2.0.0','bad']) {
    const document = new EventTarget()
    const dataset = {version:'1.19.43'}
    document.documentElement = {dataset}
    document.getElementById = () => ({})
    let offered = 0, options
    document.addEventListener('tab-dictation:refresh-required',()=>offered++)
    runInNewContext(source,{document,Event,AbortSignal,clearTimeout,setInterval(){},
      async fetch(url,init) {
        options = init
        return {ok:true,text:async()=>'<html data-version="'+version+'">'}
      }})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(options.cache,'no-store')
    assert.equal(options.mode,'same-origin')
    assert.equal(offered,Number(['1.19.44','2.0.0'].includes(version)))
  }
  assert.match(page,/id="identity"[^<]*<\/span><button [^>]*id="refresh-app" hidden>立即更新/)
})
