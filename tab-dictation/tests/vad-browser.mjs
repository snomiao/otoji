import {chromium} from 'playwright-core'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'

// Test the real offline workers and UI in a disposable browser, never using
// a microphone, network model host, or a user's active service worker.
const root=resolve(process.env.SITE_DIST||'../web/dist/dictation','..')
const mime={js:'text/javascript',mjs:'text/javascript',wasm:'application/wasm',html:'text/html',css:'text/css',png:'image/png',webmanifest:'application/manifest+json'}
const server=createServer((req,res)=>{
  let file=req.url.split('?')[0]
  if(file.endsWith('/'))file+='index.html'
  if(!/^\/(dictation\/)?[\w.-]+$/.test(file)){res.writeHead(404);return res.end()}
  try{
    const data=readFileSync(resolve(root,'.'+file))
    res.writeHead(200,{'Content-Type':mime[file.split('.').pop()]||'application/octet-stream'})
    res.end(data)
  }catch{res.writeHead(404);res.end()}
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath(),args:['--disable-gpu','--disable-background-networking']})
try{
  const ctx=await browser.newContext()
  const p=await ctx.newPage()
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(15000)
  await p.goto('http://127.0.0.1:'+server.address().port+'/')
  await p.waitForFunction(()=>navigator.serviceWorker.controller!=null)
  await p.click('#sleep-config')
  for(const id of ['energy','adaptive','webrtc','silero']){
    await p.selectOption('#sleep-vad',id)
    assert.equal(await p.locator('#sleep-threshold-row').isVisible(),id!=='webrtc')
  }
  for(const width of [320,1280]){
    await p.setViewportSize({width,height:800})
    assert.ok(await p.locator('#sleep-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(process.env.VAD_SHOTS)await p.screenshot({path:process.env.VAD_SHOTS+'/vad'+width+'.png'})
  }
  await p.click('#sleep-close')
  await ctx.setOffline(true)
  const response=await p.reload()
  assert.ok(response.fromServiceWorker())
  await p.click('#sleep-config')
  assert.equal(await p.inputValue('#sleep-vad'),'silero')
  for(const mode of ['vad','vad-webrtc']){
    const result=await p.evaluate(mode=>new Promise((resolve,reject)=>{
      const w=new Worker(new URL('worker.js?mode='+mode,document.baseURI),{type:'module'})
      const t=setTimeout(()=>{w.terminate();reject(Error('Timeout '+mode))},12000)
      let count=0, max=0
      w.onerror=e=>reject(Error(e.message))
      w.onmessage=({data})=>{
        if(data.type==='ready')return send()
        if(data.type!=='vad'||data.stamp!==20*count)return reject(Error(JSON.stringify(data)))
        max=Math.max(max,data.prob)
        if(++count<50)return send()
        clearTimeout(t)
        w.terminate()
        resolve(max)
      }
      function send(){w.postMessage({type:'frame',samples:new Float32Array(320),stamp:count*20})}
    }),mode)
    assert.ok(result<0.5)
    console.log('Offline',mode,'50 silent frames, max',result)
  }
  assert.deepEqual(errors,[])
}finally{await browser.close();server.close();server.closeAllConnections()}
