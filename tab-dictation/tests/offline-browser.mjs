// Run against an isolated built site. The optional PCM fixture and model
// directory are local inputs. Nothing is sent to a speech service.
import {createServer} from 'node:http'
import {createReadStream,readFileSync,statSync} from 'node:fs'
import {resolve,extname} from 'node:path'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'

const dir=resolve(process.env.OFFLINE_DIST || '../web/dist')
const model=process.env.SENSE_DIR
const sample=process.argv[2]
let down=false,updated=false
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname
  if(down){res.writeHead(502).end();return}
  const fixture=model && ['/tokens.txt','/model.int8.onnx'].includes(path)
  const file=resolve(fixture?model:dir,'.'+path+(path.endsWith('/')?'index.html':''))
  const type={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.wasm':'application/wasm','.css':'text/css','.webmanifest':'application/manifest+json','.png':'image/png'}[extname(file)]||'application/octet-stream'
  if(!statSync(file,{throwIfNoEntry:false})?.isFile())return res.writeHead(404).end()
  res.writeHead(200,{'content-type':type,'cache-control':'no-store'})
  if(updated && type==='text/html')return res.end(readFileSync(file,'utf8').replace('<html ','<html data-changed="yes" '))
  createReadStream(file).pipe(res)
})
await new Promise(done=>server.listen(0,'127.0.0.1',done))
const root='http://127.0.0.1:'+server.address().port
const browser=await chromium.launch({channel:process.env.CHROME_PATH?undefined:'chrome',executablePath:process.env.CHROME_PATH,headless:true,args:['--disable-gpu','--disable-background-networking','--renderer-process-limit=1']})
try{
  const ctx=await browser.newContext()
  const page=await ctx.newPage()
  page.setDefaultTimeout(15000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(root+'/')
  await page.locator('#offline-status').waitFor({state:'attached'})
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  // Exercise the real worker lifetime across navigation without a microphone.
  const token=await page.evaluate(async()=>{
    const token=crypto.randomUUID(), channel=new MessageChannel()
    const frames=[new ArrayBuffer(648),new ArrayBuffer(648)]
    new DataView(frames[1]).setUint16(8,42)
    const saved=new Promise(resolve=>channel.port1.onmessage=e=>resolve(e.data))
    navigator.serviceWorker.controller.postMessage({type:'otoji:mic-handoff',token,frames},[channel.port2])
    if(!await saved)throw Error('audio not staged')
    return token
  })
  await page.reload()
  assert.deepEqual(await page.evaluate(async token=>{
    const read=()=>new Promise(resolve=>{
      const channel=new MessageChannel()
      channel.port1.onmessage=e=>resolve(e.data)
      navigator.serviceWorker.controller.postMessage({type:'otoji:mic-handoff',token},[channel.port2])
    })
    const frames=await read()
    return [frames.length,new DataView(frames[1]).getUint16(8),await read()]
  },token),[2,42,null])
  console.log('One-time in-memory audio handoff passed')
  if(model && sample)await page.evaluate(async()=>{
    const cache=await caches.open('otoji-models-v1')
    for(const file of ['tokens.txt','model.int8.onnx']){
      const response=await fetch('/'+file)
      if(!response.ok) throw Error('missing fixture')
      await cache.put('https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'+file,response)
    }
  })
  down=true
  await ctx.setOffline(true)
  for(const path of ['/dictation/','/']){
    const response=await page.goto(root+path,{waitUntil:'domcontentloaded'})
    assert.equal(response.status(),200)
    assert.equal(response.fromServiceWorker(),true)
    await page.locator('#screen-nav').waitFor()
    assert.equal(await page.evaluate(()=>navigator.onLine),false)
    console.log('Offline',path)
  }
  if(model && sample){
    const wave=readFileSync(sample)
    const data=wave.indexOf('data')
    assert.ok(data>=0 && wave.readUInt32LE(24)===16000 && wave.readUInt16LE(22)===1 && wave.readUInt16LE(34)===16)
    const text=await page.evaluate(async pcm=>{
      const worker=new Worker('./worker.js',{type:'module'})
      try{
        const call=payload=>new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>reject(Error('worker timeout')),60000)
          worker.onerror=e=>reject(Error(e.message))
          worker.onmessage=({data})=>{
            if(data.type==='progress')return
            clearTimeout(timeout)
            if(data.type==='error')reject(Error(data.message))
            else resolve(data)
          }
          worker.postMessage(payload)
        })
        await call({type:'prepare',mode:'lite'})
        const bytes=Uint8Array.from(atob(pcm),c=>c.charCodeAt(0))
        const samples=Float32Array.from(new Int16Array(bytes.buffer),n=>n/32768)
        return (await call({type:'decode',id:1,samples,final:true})).text
      }finally{worker.terminate()}
    },wave.subarray(data+8,data+8+wave.readUInt32LE(data+4)).toString('base64'))
    assert.ok(text.length>0)
    console.log('Offline recognition',text.length,'characters')
  }
  await ctx.setOffline(false)
  assert.equal((await page.goto(root+'/')).status(),200)
  down=false
  updated=true
  await page.goto(root+'/')
  assert.equal(await page.locator('html').getAttribute('data-changed'),'yes')
  assert.deepEqual(errors,[])
  console.log('502 fallback and online update passed')
}finally{await browser.close();server.close()}
