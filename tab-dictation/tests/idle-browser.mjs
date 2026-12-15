import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
import assert from 'node:assert/strict'
const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try{
  const ctx=await browser.newContext({serviceWorkers:'block'})
  await ctx.route('**/*',r=>r.request().url()===site.root+'editor'?
    r.fulfill({contentType:'text/html',body:'<textarea></textarea>'}):
    r.request().url().startsWith(site.root)?r.continue():r.abort())
  await ctx.addInitScript(()=>{
    const listeners=new Map()
    window.GM_getValue=(k,d)=>JSON.parse(localStorage.getItem('gm:'+k))??d
    window.GM_setValue=(k,v)=>localStorage.setItem('gm:'+k,JSON.stringify(v))
    window.GM_deleteValue=k=>localStorage.removeItem('gm:'+k)
    window.GM_addValueChangeListener=(k,f)=>listeners.set(f,k)
    window.GM_registerMenuCommand=()=>{}
    window.GM_removeValueChangeListener=()=>{}
    addEventListener('storage',e=>{
      for(const [f,k] of listeners)if(e.key==='gm:'+k)f(k,JSON.parse(e.oldValue),JSON.parse(e.newValue),true)
    })
  })
  await ctx.addInitScript(()=>{
    const attach=Element.prototype.attachShadow
    Element.prototype.attachShadow=function(options){
      return attach.call(this,this.hasAttribute('data-otoji-bound')?{mode:'open'}:options)
    }
    window.GM_openInTab=url=>{window.opened=url}
    window.requests=0
    document.addEventListener('tab-dictation:request-mic',()=>window.requests++)
    window.attempts=0
    if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{window.attempts++;throw new DOMException('Mock microphone','NotAllowedError')}
  })
  const src=await (await fetch(site.root+'tab-dictation.user.js')).text()
  const editor=await ctx.newPage()
  async function install(page,url){
    page.setDefaultTimeout(5000)
    page.on('pageerror',e=>console.error(e.message))
    await page.goto(url)
    await page.addScriptTag({content:src})
  }
  await install(editor,site.root+'editor')
  await editor.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input type="password"><textarea data-private></textarea><input type="text">'))
  const names=editor.locator('[data-otoji-bound] #td-bound-label')
  await names.nth(1).waitFor()
  const labels=await names.allTextContents()
  assert.equal(labels.length,2)
  assert.equal(new Set(labels).size,2)
  await editor.evaluate(()=>{
    document.body.style.minHeight='220vh'
    document.body.style.paddingTop='160px'
  })
  await editor.evaluate(()=>new Promise(requestAnimationFrame))
  assert.equal(await editor.evaluate(()=>new Promise(resolve=>{
    const host=document.querySelector('[data-otoji-bound]')
    addEventListener('scroll',()=>resolve(getComputedStyle(host).visibility),{once:true})
    scrollBy(0,60)
  })),'hidden')
  await names.first().waitFor({state:'visible'})
  assert.deepEqual(await names.allTextContents(),labels)
  assert.equal(await editor.evaluate(()=>{
    document.querySelector('textarea').dispatchEvent(new Event('scroll'))
    return getComputedStyle(document.querySelector('[data-otoji-bound]')).visibility
  }),'visible')
  await names.first().evaluate(el=>el.click())
  assert.ok(!await editor.evaluate(()=>GM_getValue('tab-dictation.mic-probe.v1')))
  await names.first().click()
  await editor.waitForFunction(()=>window.opened)
  const url=await editor.evaluate(()=>window.opened)
  assert.match(url,/#otoji-mic-[a-f0-9]{32}$/)
  const hub=await ctx.newPage()
  await install(hub,url)
  await hub.waitForFunction(()=>window.requests===1 && window.attempts===1)
  assert.equal(await hub.evaluate(()=>location.hash),'')
  await hub.reload()
  await hub.addScriptTag({content:src})
  assert.equal(await hub.evaluate(()=>window.requests),0)
  await editor.bringToFront()
  await editor.evaluate(()=>{window.opened=null})
  await names.first().click()
  await hub.waitForFunction(()=>window.requests===1 && window.attempts===1)
  await editor.waitForTimeout(850)
  assert.equal(await editor.evaluate(()=>window.opened),null)
  assert.deepEqual(await names.allTextContents(),labels)
  await hub.goto("about:blank")
  await install(hub,url)
  assert.equal(await hub.evaluate(()=>window.requests),0)
  console.log('Idle names, protected fields, trusted clicks, one-shot launch, reuse and replay rejection passed')
}finally{await browser.close();site.close()}
