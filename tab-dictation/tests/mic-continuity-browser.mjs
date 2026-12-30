import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'

const site=await serveSite()
const browser=await chromium.launch({
  headless:true,executablePath:process.env.CHROME_PATH||chromium.executablePath(),
  args:['--disable-gpu','--mute-audio','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']
})
try{
  const page=await browser.newPage({serviceWorkers:'block'})
  const errors=[],unexpected=[]
  page.setDefaultTimeout(9000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=route.request().url().split('?')[0]
    if(!url.startsWith(site.root)){unexpected.push(url);return route.abort()}
    // The Chrome stream remains a real MediaStreamTrack. Supply deterministic
    // frames below instead of passing the fake device's periodic test tone.
    if(url.endsWith('/meter.js'))return route.fulfill({contentType:'text/javascript',
      body:"registerProcessor('capture',class extends AudioWorkletProcessor{process(){return true}})"})
    if(url.endsWith('/offline-model.js'))return route.fulfill({contentType:'text/javascript',body:'postMessage({done:true})'})
    return route.continue()
  })
  await page.addInitScript(()=>{
    localStorage.setItem('otoji.speaker.v1','off')
    const tracks=window.tracks=[],workers=window.decoders=[],captures=window.captures=[]
    const capture=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia=async options=>{
      const stream=await capture(options)
      tracks.push(stream.getAudioTracks()[0])
      return stream
    }
    MediaStreamAudioSourceNode.prototype.connect=function(node){return node}
    window.AudioWorkletNode=class extends AudioWorkletNode{
      constructor(...args){
        super(...args)
        if(args[1]==='capture')captures.push(this)
      }
    }
    const WorkerClass=window.Worker
    window.Worker=class{
      constructor(url,options){
        if(!String(url).endsWith('/worker.js'))return new WorkerClass(url,options)
        this.calls=[]
        workers.push(this)
      }
      terminate(){this.stopped=true}
      ready(){
        if(this.stopped || this.loaded)return
        this.loaded=true
        this.onmessage({data:{type:'ready'}})
      }
      postMessage(data){
        if(data.type==='prepare'){this.mode=data.mode;return}
        if(data.type!=='decode')throw Error('Unexpected decoder packet')
        if(!this.loaded||this.stopped)throw Error('Decode outside model lifetime')
        const peak=data.samples.reduce((n,x)=>Math.max(n,Math.abs(x)),0)
        const text=['','First capture.','Before reopening.','During warmup.','After handover.'][Math.round(peak*8)]
        if(!text)throw Error('Unexpected audio payload')
        this.calls.push({text,final:data.final})
        queueMicrotask(()=>this.onmessage?.({data:{type:'result',id:data.id,text}}))
      }
    }
    window.speak=async(marker,silence=0)=>{
      const node=captures.at(-1)
      const start=node.context.currentTime*1000
      for(let i=0;i<20+silence;i++){
        const frame=new ArrayBuffer(648)
        if(i<20)new Int16Array(frame,8).fill(marker*4096)
        node.port.onmessage({data:{frame,start:start+i*20,peak:i<20?marker/8:0}})
        await new Promise(done=>setTimeout(done,20))
      }
    }
  })
  const mic=page.locator('#toggle')
  const choose=async mode=>{
    await page.locator('#asr-model-trigger').click()
    await page.locator('#asr-model-menu button[value="'+mode+'"]').click()
  }
  const open=async number=>{
    await mic.click()
    await page.waitForFunction(n=>tracks.length===n && captures.at(-1)?.port.onmessage &&
      decoders.some(d=>d.mode==='lite'&&!d.stopped),number)
    assert.equal(await mic.getAttribute('aria-pressed'),'true')
  }
  const close=async()=>{
    await mic.click()
    assert.equal(await mic.getAttribute('aria-pressed'),'false')
    assert.equal(await page.locator('#action').innerText(),'开启麦克风')
    assert.equal(await page.evaluate(()=>tracks.at(-1).readyState),'ended')
  }
  const release=mode=>page.evaluate(mode=>{
    for(const w of decoders)if(w.mode===mode)w.ready()
  },mode)
  const note=text=>page.waitForFunction(text=>document.getElementById('notes').value.includes(text),text)
  const names=()=>page.evaluate(()=>decoders.flatMap(d=>d.calls.filter(x=>x.final).map(x=>[d.mode,x.text])))
  await page.goto(site.root)
  await page.locator('#sleep-enabled').uncheck()
  await page.locator('#replay-save').uncheck()
  await choose('lite')

  // Even without subsequent mic frames, an unfinished model should receive
  // the final piece of audio and append exactly one note after shutdown.
  await open(1)
  await page.evaluate(()=>speak(1))
  await close()
  assert.equal(await page.locator('#notes').inputValue(),'')
  await release('lite')
  await note('First capture.')
  assert.equal(await mic.getAttribute('aria-pressed'),'false')

  // A delayed completion belongs to the old capture and cannot close or
  // redirect a new mic. Its note must survive a new session's start.
  await open(2)
  await page.evaluate(()=>speak(2))
  await close()
  await open(3)
  await release('lite')
  // Keep the reopened mic silent while advancing the focus recovery window.
  await page.evaluate(()=>speak(0,70))
  await note('Before reopening.')
  await page.waitForFunction(()=>document.getElementById('state').textContent==='仅记录')
  assert.equal(await mic.getAttribute('aria-pressed'),'true')

  await choose('browser-whisper-tiny')
  await page.waitForFunction(()=>decoders.some(d=>d.mode==='whisper-tiny'&&!d.loaded))
  assert.equal(await page.evaluate(()=>decoders.some(d=>d.mode==='lite'&&!d.stopped)),true)
  // No provider requests. Verify actual panel wiring with the unassigned
  // foreground notebook path and an opt-in, in-memory mock.
  await page.evaluate(()=>{
    window.forwarded=[]
    window.OtojiQwenLive={open:async()=>({
      push(frame){forwarded.push(frame[0]);return true},cancel(){window.cancelled=true}
    })}
  })
  await page.locator('#live-open').click()
  await page.locator('#live-workspace').fill('test')
  await page.locator('#live-token').fill('mock')
  await page.locator('#live-consent').check()
  await page.locator('#live-start').click()
  await page.waitForTimeout(120)
  await page.evaluate(()=>speak(3,95))
  assert.ok(await page.evaluate(()=>forwarded.includes(12288) && !forwarded.includes(8192)))
  await page.locator('#live-close').click()
  assert.ok(await page.evaluate(()=>window.cancelled && !document.querySelector('#live-token').value))
  await note('During warmup.')
  assert.deepEqual((await names()).at(-1),['lite','During warmup.'])
  await release('whisper-tiny')
  await page.waitForFunction(()=>decoders.filter(d=>d.mode==='lite').every(d=>d.stopped))
  assert.deepEqual(await page.evaluate(()=>tracks.map(t=>t.readyState)),['ended','ended','live'])
  await page.evaluate(()=>speak(4))
  await close()
  await note('After handover.')
  assert.deepEqual(await names(),[
    ['lite','First capture.'],['lite','Before reopening.'],
    ['lite','During warmup.'],['whisper-tiny','After handover.']
  ])
  const text=await page.locator('#notes').inputValue()
  for(const [,phrase] of await names())assert.equal(text.split(phrase).length,2)
  // Keep the decoder warming while real gate logic sees a steady fan.
  await page.reload()
  await page.locator('#sleep-enabled').check()
  await page.evaluate(()=>{
    for(const [id,v] of [['vad','adaptive'],['light','3']]){
      const el=document.getElementById('sleep-'+id)
      el.value=v
      el.dispatchEvent(new Event('change',{bubbles:true}))
    }
  })
  await choose('lite')
  await open(1)
  const phase=()=>page.locator('#sleep-mode-trigger .model-icon').getAttribute('data-state')
  await page.evaluate(()=>{
    const node=captures.at(-1)
    const start=node.context.currentTime*1000
    let i=0
    window.pulse=amp=>{
      const frame=new ArrayBuffer(648)
      const pcm=new Int16Array(frame,8)
      for(let j=0;j<pcm.length;j++)pcm[j]=j%2?amp:-amp
      node.port.onmessage({data:{frame,start:start+i++*20,peak:amp/32768}})
    }
    for(let n=0;n<350;n++)pulse(490)
  })
  assert.equal(await phase(),'light')
  await page.evaluate(()=>{pulse(2500);pulse(2000)})
  assert.equal(await phase(),'awake')
  await close()
  assert.deepEqual(errors,[])
  assert.deepEqual(unexpected,[])
  console.log('Delayed mic drain, rapid reopen, old model during warmup and continuous capture passed')
}finally{
  await browser.close()
  site.close()
}
