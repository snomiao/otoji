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
  const hub=await ctx.newPage(), editor=await ctx.newPage()
  const src=await (await fetch(site.root+'tab-dictation.user.js')).text()
  for(const page of [hub,editor]){
    page.setDefaultTimeout(5000)
    page.on('pageerror',e=>console.error(e.message))
    await page.goto(site.root+(page===editor?'editor':''))
    await page.addScriptTag({content:src})
  }
  await hub.bringToFront()
  await hub.click('#connection-status')
  await hub.waitForTimeout(300)
  const status=()=>hub.textContent('#typed-status')
  assert.ok(await status())
  await editor.bringToFront()
  await editor.focus('textarea')
  await hub.waitForFunction(()=>/^[\p{Script=Han}]{4}$/u.test(document.querySelector('#typed-targets').textContent) &&
    document.querySelector('#typed-targets').textContent!=='暂无绑定')
  const name=await hub.textContent('#typed-targets')
  await hub.bringToFront()
  await hub.fill('#typed-command','小音小音列表立即执行')
  await hub.click('#typed-submit')
  await hub.waitForFunction(n=>document.querySelector('#typed-status').textContent.includes(n),name)
  await hub.fill('#typed-command',name+'，你好，完毕完毕')
  await hub.press('#typed-command','Enter')
  await editor.waitForFunction(()=>document.querySelector('textarea').value==='你好')
  assert.ok(await status())
  assert.equal(await editor.inputValue('textarea'),'你好')
  await hub.keyboard.press('Escape')
  await hub.waitForFunction(()=>!GM_getValue('tab-dictation.typed.v1'))
  assert.ok(!await hub.evaluate(()=>GM_getValue('tab-dictation.live.v1')?.key))
}finally{await browser.close();site.close()}
