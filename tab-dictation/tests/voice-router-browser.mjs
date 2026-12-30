import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
const site=await serveSite()
const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||chromium.executablePath(),
 args:['--disable-gpu','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--mute-audio']})
try {
  const p=await b.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(5000)
  const errors=[],unexpected=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>{
    const url=route.request().url()
    if(!url.startsWith(site.root)){unexpected.push(url);return route.abort()}
    if(url.endsWith('/worker.js'))return route.fulfill({contentType:'text/javascript',body:
      "onmessage=({data})=>postMessage(data.type==='prepare'?{type:'ready'}:{type:'result',id:data.id,text:'明天上午九点，林小雨在上海测试 Otoji 语音识别。'})"})
    if(url.endsWith('/offline-model.js'))return route.fulfill({contentType:'text/javascript',body:"postMessage({done:true})"})
    return route.continue()
  })

  await p.addInitScript(()=>{
    let api
    Object.defineProperty(window,'OtojiVoiceRouter',{get:()=>api,set:v=>{
      api={mount:o=>window.router=v.mount(o)}
    }})
  })
  await p.setViewportSize({width:375,height:800})
  await p.goto(site.root+'#popup=sleep-dialog')
  await p.locator('#routing-mode').selectOption('exclude')
  assert.deepEqual(await p.evaluate(()=>{
    const msg={target:'a',start:1,sentences:['Hey Siri, weather','小音听写，hello'],finalized:2}
    const a=router.route(msg),b=router.route(msg)
    return [a.voiceFlags,b.voiceFlags,b.sentences[1],!!document.querySelector('#vad-compare')]
  }),[['block','dictate'],['block','dictate'],'hello',true])
  await p.reload()
  await p.waitForFunction(()=>window.router)
  assert.equal(await p.locator('#routing-mode').inputValue(),'exclude')
  await p.locator('#routing-mode').selectOption('ptt')
  await p.evaluate(()=>document.activeElement.blur())
  await p.keyboard.down('F8')
  assert.equal(await p.evaluate(()=>router.consume(new ArrayBuffer(648),Date.now())),false)
  await p.keyboard.up('F8')
  assert.equal(await p.evaluate(()=>router.consume(new ArrayBuffer(648),Date.now())),true)
  assert.deepEqual(errors,[])
  console.log('routing, persistence and PTT passed')
}finally{await b.close();site.close()}
