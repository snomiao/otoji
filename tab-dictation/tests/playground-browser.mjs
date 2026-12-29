import {chromium} from 'playwright-core'
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {resolve,sep,extname} from 'node:path'
import assert from 'node:assert/strict'
import {mockWorker} from './site.mjs'

const dir=resolve(process.env.PLAY_DIST||'../web/dist')
const site=createServer(async(req,res)=>{
  try{
    const name=new URL(req.url,'http://localhost').pathname
    const file=resolve(dir,'.'+name+(name.endsWith('/')?'index.html':''))
    if(!file.startsWith(dir+sep))throw Error()
    const body=await readFile(file)
    res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html','.png':'image/png'})[extname(file)]||'application/octet-stream')
    res.end(body)
  }catch{res.writeHead(404);res.end()}
})
await new Promise(ok=>site.listen(0,'127.0.0.1',ok))
const root=process.env.PLAY_SITE||'http://127.0.0.1:'+site.address().port
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--mute-audio','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-gpu']})
try{
  const ctx=await browser.newContext({viewport:{width:1280,height:820}})
  const errors=[],network=[]
  ctx.setDefaultTimeout(8500)
  ctx.on('page',page=>page.on('pageerror',err=>errors.push(err.message)))
  await ctx.route('**/*',r=>{
    const url=r.request().url()
    if(!url.startsWith(root+'/')){network.push(url.slice(0,100));return r.abort()}
    if(url.endsWith('/registerSW.js'))errors.push('Unexpected graph worker')
    if(url.endsWith('/worker.js'))return r.fulfill({contentType:'text/javascript',body:mockWorker})
    return r.continue()
  })
  await ctx.addInitScript(()=>{
    window.posts=[]
    HTMLFormElement.prototype.submit=function(){
      window.posts.push({target:this.action,fields:[...new FormData(this).keys()]})
    }
  })
  const p=await ctx.newPage()
  await p.goto(root+'/play/')
  const result=p.frameLocator('iframe[title="运行结果"]')
  await result.locator('#app textarea').waitFor()
  await p.locator('.cm-content').waitFor()
  if(process.env.SHOTS)await p.screenshot({path:process.env.SHOTS+'/play.jpg'})
  await result.getByText('播放文字').click()
  await result.getByText('已定稿',{exact:false}).waitFor()
  assert.match(await result.locator('#app textarea').inputValue(),/浇水/)
  for(const platform of ['StackBlitz','CodeSandbox','CodePen','JSFiddle'])
    await p.getByText(platform,{exact:false}).first().click()
  assert.equal((await p.evaluate(()=>posts)).length,4)
  assert.deepEqual(network,[])
  await p.locator('.cm-content').click()
  await p.keyboard.press('Control+a')
  await p.keyboard.insertText("document.querySelector('#app').textContent='edited preview'")
  await p.locator('.bar button.primary').first().click()
  await result.getByText('edited preview').waitFor()
  const standalone=ctx.waitForEvent('page')
  await p.getByText('独立预览',{exact:false}).click()
  const other=await standalone
  await other.frameLocator('iframe').getByText('edited preview').waitFor()
  await other.close()
  await p.getByText('重置').click()
  await result.locator('#app textarea').waitFor()
  for(let i=1;i<5;i++){
    const before=await result.locator('h2').innerText()
    await p.locator('nav button').nth(i).click()
    await result.locator('h2').filter({hasNotText:before}).waitFor()
  }
  await p.setViewportSize({width:375,height:780})
  await p.getByText('编辑代码',{exact:true}).click()
  await p.locator('.cm-content').waitFor()
  await p.getByText('预览',{exact:true}).click()
  assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1))
  if(process.env.SHOTS)await p.screenshot({path:process.env.SHOTS+'/play-mobile.jpg'})
  await p.goto(root+'/#popup=chain-dialog')
  await p.locator('#chain-run').click()
  const inner=p.frameLocator('#play-window iframe')
  await inner.locator('nav').waitFor()
  await inner.getByText('开启麦克风',{exact:true}).click()
  await inner.getByText('停止录音',{exact:true}).waitFor()
  await inner.getByText('停止录音',{exact:true}).click()
  await inner.getByText('开启麦克风',{exact:true}).waitFor()
  await p.locator('#play-window button').click()
  assert.deepEqual(errors,[])
  console.log('5 demos, editable preview, four intercepted exports, standalone, mobile, dashboard and fake mic passed')
}finally{await browser.close();site.close()}
