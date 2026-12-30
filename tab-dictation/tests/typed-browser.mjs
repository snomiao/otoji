import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
import assert from 'node:assert/strict'
const site=await serveSite()
const chatgpt=process.argv.includes('--chatgpt-fixture')
// This is a disposable same-origin harness: the official hostname is needed
// to test the adapter, but Chromium never contacts that service.
const root=chatgpt?'https://chatgpt.com/dictation/':site.root
const composer=`<!doctype html><meta charset="utf-8">
<form data-chatgpt-composer>
  <input type="file" style="display:none"><input type="file" style="display:none">
  <button type="button" data-composer-navigation-target aria-label="添加文件等内容" aria-expanded="false">+</button>
  <div contenteditable="true" role="textbox" data-composer-markdown style="min-height:2em;border:1px solid"></div>
  <button type="button" aria-label="听写">Dictate</button>
  <button type="submit" aria-label="发送" disabled>Send</button>
</form>
<script>
const field=document.querySelector('[role=textbox]'), send=document.querySelector('[type=submit]')
window.submissions=[]
field.addEventListener('input',()=>{send.disabled=!field.textContent.trim()})
document.querySelector('form').addEventListener('submit',event=>{
  event.preventDefault()
  window.submissions.push(field.textContent)
  field.textContent=''
  send.disabled=true
})
</script>`
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try{
  const ctx=await browser.newContext({serviceWorkers:'block'})
  await ctx.route('**/*',async r=>{
    const url=r.request().url()
    if(r.request().method()!=='GET' || !url.startsWith(root))return r.abort()
    if(url===root+'editor')return r.fulfill({contentType:'text/html',body:chatgpt?composer:'<textarea></textarea>'})
    if(!chatgpt)return r.continue()
    const response=await fetch(site.root+url.slice(root.length))
    return r.fulfill({status:response.status,contentType:response.headers.get('content-type')||'text/plain',
      body:Buffer.from(await response.arrayBuffer())})
  })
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
  const src=(await (await fetch(site.root+'tab-dictation.user.js')).text()).replaceAll(site.root.slice(0,-1),root.slice(0,-1))
  for(const page of [hub,editor]){
    page.setDefaultTimeout(5000)
    page.on('pageerror',e=>console.error(e.message))
    await page.goto(root+(page===editor?'editor':''))
    await page.addScriptTag({content:src})
  }
  await hub.bringToFront()
  await hub.click('#connection-status')
  await hub.waitForTimeout(300)
  const status=()=>hub.textContent('#typed-status')
  assert.ok(await status())
  await editor.bringToFront()
  await editor.focus(chatgpt?'[role=textbox]':'textarea')
  await hub.waitForFunction(()=>/^[\p{Script=Han}]{4}$/u.test(document.querySelector('#typed-targets').textContent) &&
    document.querySelector('#typed-targets').textContent!=='暂无绑定')
  const name=await hub.textContent('#typed-targets')
  await hub.bringToFront()
  await hub.fill('#typed-command','小音小音列表立即执行')
  await hub.click('#typed-submit')
  await hub.waitForFunction(n=>document.querySelector('#typed-status').textContent.includes(n),name)
  if(chatgpt){
    await hub.fill('#typed-command',name+'，你好，立即发送')
    await hub.press('#typed-command','Enter')
    await hub.waitForFunction(()=>document.querySelector('#typed-status').textContent.includes('已发送')).catch(async error=>{
      console.error('Local test status:',await status(),'draft:',await editor.textContent('[role=textbox]'))
      throw error
    })
    assert.deepEqual(await editor.evaluate(()=>window.submissions),['你好'])
    assert.equal(await editor.textContent('[role=textbox]'),'')
    // Selecting a file must preserve the draft instead of sending it.
    await editor.locator('input[type=file]').first().setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('test')})
    await hub.fill('#typed-command',name+'，不可发送附件，立即发送')
    await hub.press('#typed-command','Enter')
    await hub.waitForFunction(()=>document.querySelector('#typed-status').textContent.includes('已保留草稿'))
    assert.deepEqual(await editor.evaluate(()=>window.submissions),['你好'])
    assert.equal(await editor.textContent('[role=textbox]'),'不可发送附件')
    console.log('Typed immediate send clicked once in the isolated ChatGPT composer and withheld a draft with a selected file')
  }else{
    await hub.fill('#typed-command',name+'，你好，完毕完毕')
    await hub.press('#typed-command','Enter')
    await editor.waitForFunction(()=>document.querySelector('textarea').value==='你好')
    assert.ok(await status())
    assert.equal(await editor.inputValue('textarea'),'你好')
  }
  await hub.keyboard.press('Escape')
  await hub.waitForFunction(()=>!GM_getValue('tab-dictation.typed.v1'))
  assert.ok(!await hub.evaluate(()=>GM_getValue('tab-dictation.live.v1')?.key))
}finally{await browser.close();site.close()}
