import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {serveSite} from './site.mjs'
const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--mute-audio','--disable-gpu']})
try{
 const p=await browser.newPage({serviceWorkers:'block'})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>{
   const url=r.request().url()
   if(!url.startsWith(site.root))return r.abort()
   if(url.endsWith('/worker.js'))return r.fulfill({contentType:'text/javascript',body:"onmessage=e=>postMessage(e.data.type==='prepare'?{type:'ready'}:{type:'result',id:e.data.id,text:'test'})"})
   return r.continue()
 })
 await p.addInitScript(()=>{
   window.sources=[]
   window.calls=[]
   const devices=navigator.mediaDevices
   devices.enumerateDevices=async()=>['studio','headset'].map(deviceId=>({deviceId,label:deviceId,kind:'audioinput'}))
   function audio(id){
     const ctx=new AudioContext()
     const osc=ctx.createOscillator(),dest=ctx.createMediaStreamDestination()
     osc.frequency.value={studio:440,headset:880,display:1320}[id]||220
     osc.connect(dest);osc.start()
     const t=dest.stream.getAudioTracks()[0]
     sources.push({id,t,ctx,osc})
     return t
   }
   devices.getUserMedia=async({audio:opts})=>{
     const id=opts.deviceId?.exact||'default'
     calls.push(id)
     return new MediaStream([audio(id)])
   }
   devices.getDisplayMedia=async opts=>{
     calls.push('display')
     if(!navigator.userActivation.isActive||!opts.video||!opts.audio)throw Error()
     const t=document.createElement('canvas').captureStream().getVideoTracks()[0]
     sources.push({id:'video',t})
     return new MediaStream(window.noSound?[t]:[t,audio('display')])
   }
 })
 p.setDefaultTimeout(7000)
 await p.goto(site.root)
 await p.locator('#sleep-enabled').uncheck()
 await p.locator('#asr-model-trigger').click()
 await p.locator('.asr-matrix button[value="lite"]').click()
 const btn=p.locator('#toggle')
 const stopped=()=>p.waitForFunction(()=>sources.every(({t})=>t.readyState==='ended')&&document.querySelector('#toggle').getAttribute('aria-pressed')==='false')
 const start=async()=>{
   await btn.click()
   await p.waitForFunction(()=>document.querySelector('#state').textContent.includes('仅记录'))
 }
 await p.locator('#input-mics').uncheck()
 assert.ok(await p.locator('#input-display').isChecked())
 await start()
 assert.deepEqual(await p.evaluate(()=>calls),['display'])
 assert.ok(await p.evaluate(()=>!sources[0].t.enabled))
 await p.evaluate(()=>sources[0].t.dispatchEvent(new Event('ended')))
 await stopped()
 await p.evaluate(()=>window.noSound=true)
 await btn.click()
 await stopped()
 assert.match(await p.locator('#detail').innerText(),/没有共享音轨/)
 assert.deepEqual(await p.evaluate(()=>calls),['display','display'])
 await p.evaluate(()=>window.noSound=false)
 await p.locator('#input-mics').check()
 await p.locator('#mic-devices').click()
 for(const name of ['studio','headset'])await p.locator('#mic-device-list label').filter({hasText:name}).click()
 await p.keyboard.press('Escape')
 await start()
 assert.deepEqual(await p.evaluate(()=>calls.slice(-3)),['display','studio','headset'])
 assert.equal(await p.locator('#mic-devices').isDisabled(),true)
 await btn.click()
 await stopped()
 await p.locator('#input-display').uncheck()
 await start()
 assert.deepEqual(await p.evaluate(()=>calls.slice(-2)),['studio','headset'])
 await btn.click()
 await stopped()
 // Check actual mixed signal in Web Audio, including all three sources.
 const peaks=await p.evaluate(async()=>{
   const context=new AudioContext()
   await context.resume()
   const lease=await OtojiAudioInputs.open({context,deviceIds:['studio','headset'],display:true})
   const analyser=context.createAnalyser()
   analyser.fftSize=4096
   analyser.smoothingTimeConstant=0
   context.createMediaStreamSource(lease.stream).connect(analyser)
   const data=new Float32Array(analyser.frequencyBinCount)
   const levels=[-Infinity,-Infinity,-Infinity]
   for(let n=0;n<10;n++){
     await new Promise(done=>setTimeout(done,100))
     analyser.getFloatFrequencyData(data)
     for(const [i,hz] of [440,880,1320].entries()){
       levels[i]=Math.max(levels[i],data[Math.round(hz*analyser.fftSize/context.sampleRate)])
     }
     if(levels.every(db=>db>-32))break
   }
   lease.close()
   await context.close()
   return levels
 })
 assert.ok(peaks.every(db=>db>-38&&db<0),JSON.stringify(peaks))
 console.log('Mix peaks (dB)',peaks)
 await stopped()
 assert.deepEqual(errors,[])
 console.log('Share-only, no audio, two microphones, mixed capture and release passed')
}finally{await browser.close();site.close()}
