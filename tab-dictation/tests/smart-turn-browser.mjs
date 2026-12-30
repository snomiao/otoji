import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
import assert from 'node:assert/strict'
const site=await serveSite()
const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH})
try{
 const p=await b.newPage({serviceWorkers:'block'})
 let downloads=0
 await p.route('**/*',route=>{
   const url=route.request().url()
   if(url.startsWith(site.root))return route.continue()
   if(url.endsWith('/smart-turn-v3.2-cpu.onnx')){
     downloads++
     if(process.env.TURN_MODEL)return route.fulfill({path:process.env.TURN_MODEL,headers:{'Access-Control-Allow-Origin':'*'}})
     return route.fulfill({body:'corrupt',headers:{'Access-Control-Allow-Origin':'*'}})
   }
   return route.abort()
 })
 await p.goto(site.root+'#popup=sleep-dialog')
 await p.locator('#smart-turn').waitFor()
 assert.equal(downloads,0)
 await p.locator('#smart-turn').check()
 await p.waitForFunction(()=>/就绪|不可用/.test(document.getElementById('smart-turn-state').textContent))
 if(process.env.TURN_MODEL){
   assert.match(await p.locator('#smart-turn-state').innerText(),/就绪/)
   const scores=await p.evaluate(async()=>{
     const w=new Worker(new URL('worker.js?mode=smart-turn',document.baseURI),{type:'module'})
     const next=()=>new Promise((resolve,reject)=>{w.onmessage=e=>resolve(e.data);w.onerror=reject})
     if((await next()).type!=='ready')throw Error('worker load')
     const [clip]=await otojiDemoAudio(0)
     const scores=[]
     for(const fraction of [.5,1]){
       const pcm=new Float32Array(128000),n=Math.floor(clip.pcm.length*fraction)
       pcm.set(Float32Array.from(clip.pcm.slice(0,n),n=>n/32768),pcm.length-n)
       const start=performance.now()
       w.postMessage({id:1,pcm})
       scores.push([(await next()).prob,Math.round(performance.now()-start)])
     }
     w.terminate()
     return scores
   })
   console.log(scores)
   assert.ok(scores[0][0]<.5 && scores[1][0]>.5)
 }else assert.match(await p.locator('#smart-turn-state').innerText(),/不可用/)
 assert.equal(downloads,1)
 await p.locator('#smart-turn').uncheck()
 assert.equal(await p.evaluate(()=>!!window.otojiTurn),false)
}finally{await b.close();site.close()}
