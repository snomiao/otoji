import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
const site=await serveSite()
const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--disable-gpu','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--mute-audio']})
try{
  const p=await b.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(8000)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',r=>r.request().url().startsWith(site.root)?r.continue():r.abort())
  await p.goto(site.root)
  await p.locator('#sleep-enabled').check()
  await p.locator('#asr-model-trigger').click()
  await p.locator('.asr-matrix button[value="lite"]').click()
  await p.locator('#asr-model-trigger').click()
  await p.locator('#asr-test').click()
  const box=p.locator('#asr-benchmark .smart-routing')
  await box.locator('#smart-asr').check()
  // Exercise real browser VAD on the bundled Chinese FLEURS recording.
  await p.evaluate(async()=>{
    const [clip]=await window.otojiDemoAudio('0')
    window.sizes=[]
    window.OtojiBenchmark.run=async(_,pcm)=>{
      sizes.push(pcm.length)
      return {text:clip.reference,elapsedMs:240}
    }
  })
  await box.locator('#smart-optimize').click()
  await box.getByText(/本次优选/).waitFor({timeout:20000}).catch(async e=>{console.log(errors,await box.innerText());throw e})
  const vad=await box.innerText()
  assert.match(vad,/Silero/)
  assert.match(vad,/WebRTC/)
  assert.match(vad,/自适应音量/)
  console.log('VAD retained samples',await p.evaluate(()=>sizes))
  assert.equal(await p.evaluate(()=>sizes.length),3)
  await p.keyboard.press('Escape')
  await p.locator('#sleep-enabled').uncheck()
  await p.locator('#asr-model-trigger').click()
  await p.locator('#asr-test').click()
  await box.locator('#personal-samples summary').click()
  await box.getByText('录制样音',{exact:true}).click()
  await box.getByText('结束录制',{exact:true}).waitFor()
  await p.waitForTimeout(1700)
  await box.getByText('结束录制',{exact:true}).click()
  await box.getByPlaceholder('输入准确的原话').fill('个人测试样音')
  await box.getByText('保存并启用',{exact:true}).click()
  await box.locator('summary').filter({hasText:'1/1'}).waitFor()
  await p.evaluate(()=>{
    window.runs=[]
    window.OtojiBenchmark.run=async(item,pcm)=>{
      runs.push([item.mode,pcm.length])
      return {text:'个人测试样音',elapsedMs:320}
    }
  })
  await box.locator('#smart-optimize').click()
  await box.getByText(/本次优选/).waitFor().catch(async e=>{console.log(errors,await box.innerText());throw e})
  assert.match(await box.innerText(),/正文 100%/)
  assert.equal(await p.evaluate(()=>runs.length),1)
  assert.equal(await p.evaluate(()=>JSON.stringify(localStorage).includes('个人测试样音')),false)
  await box.locator('select[aria-label="当前环境"]').press('ArrowDown')
  await box.locator('summary').filter({hasText:'0/0'}).waitFor()
  assert.doesNotMatch(await box.innerText(),/本次优选/)
  await box.locator('select[aria-label="当前环境"]').press('ArrowUp')
  await box.getByText(/沿用本机/).waitFor()
  await p.keyboard.press('Escape')
  await p.evaluate(()=>{
    const root=document.createElement('section')
    document.body.append(root)
    const paths=['lite','browser-lite','byok'].map((mode,i)=>({mode,id:mode,label:mode,enabled:true,browser:i!==2,remote:i===2}))
    window.called=[]
    window.change=[]
    const controller=new AbortController()
    const router=window.testRouter=TabDictationLatency.mount({
      root,signal:controller.signal,paths:()=>paths,current:()=>paths[0],idle:()=>true,
      chainContext:()=>({settings:{enabled:false},pipeline:{replay:async pcm=>({pcm:pcm.slice(),elapsedMs:15}),route:t=>t}}),
      applyChain:(r,live)=>{if(live)change.push(r.mode)},
      benchmark:async path=>{
        called.push(path.mode)
        return {text:'个人测试样音',elapsedMs:path.mode==='lite'?2000:100}
      }
    })
    window.observe=value=>router.log({target:'a',start:++window.index,segments:[{confidence:value}],sentences:['a'],finalized:1})
    window.index=0
  })
  await p.waitForFunction(()=>document.querySelectorAll('#personal-samples summary')[1].textContent.includes('1/1'))
  await p.evaluate(()=>{for(let i=0;i<9;i++)observe(.99);observe(.3);observe(.3)})
  assert.deepEqual(await p.evaluate(()=>called),[])
  await p.evaluate(()=>observe(.3))
  await p.waitForFunction(()=>change.length>0)
  assert.deepEqual(await p.evaluate(()=>[called,change]),[['lite','browser-lite'],['browser-lite']])
  // A new manual run starts without remote permission. Consent covers one run only.
  const extra=p.locator('body > section').filter({has:p.locator('#smart-asr')}).last()
  await extra.locator(':scope > button').click()
  const cloud=extra.locator('.smart-routing > label').filter({hasText:'本次允许'}).locator('input')
  assert.equal(await cloud.isChecked(),false)
  await cloud.check()
  await extra.locator('#smart-optimize').click()
  await extra.getByText(/本次优选/).waitFor()
  assert.equal(await cloud.isChecked(),false)
  assert.equal(await p.evaluate(()=>called.filter(id=>id==='byok').length),1)
  await extra.locator('#smart-optimize').click()
  await p.waitForFunction(()=>called.length===7)
  assert.equal(await p.evaluate(()=>called.filter(id=>id==='byok').length),1)
  assert.deepEqual(errors,[])
  console.log('Personal recording, isolated environment cache, stable healthy route and local-only degraded recovery passed')
}finally{await b.close();site.close()}
