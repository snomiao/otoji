import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
const site=await serveSite()
const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||chromium.executablePath(),
 args:['--disable-gpu','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--mute-audio']})
try {
  const p=await b.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(5000)
  const errors=[],unexpected=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>{
    const url=route.request().url()
    if(!url.startsWith(site.root)){unexpected.push(url);return route.abort()}
    if(url.endsWith('/worker.js'))return route.fulfill({contentType:'text/javascript',body:
      "onmessage=({data})=>postMessage(data.type==='prepare'?{type:'ready'}:{type:'result',id:data.id,text:'明天上午九点，林小雨在上海测试 Otoji 语音识别。'})"})
    if(url.endsWith('/offline-model.js'))return route.fulfill({contentType:'text/javascript',body:"postMessage({done:true})"})
    return route.continue()
  })
  await p.goto(site.root)
  await p.evaluate(()=>{TabDictationLocations.liveStage=stage=>stage==='asr'?{id:'lite',state:'running'}:null})
  await p.locator('#asr-model-trigger [data-state=running]').waitFor()
  assert.match(await p.locator('#asr-model-trigger').innerText(),/SenseVoice/)
  await p.evaluate(()=>{TabDictationLocations.liveStage=()=>null})
  await p.locator('#asr-model-trigger').click()
  await p.locator('.asr-matrix input[value=browser-whisper-base]').waitFor({state:'attached'})
  assert.equal(await p.locator('.asr-matrix [data-place=browser] input').count(),5)
  assert.equal(await p.locator('.asr-matrix [data-place=browser] input:checked').count(),5)
  for(const id of ['tiny','base','tiny-gpu']){
    const mode='browser-whisper-'+id
    assert.equal(await p.locator('.asr-matrix input[value="'+mode+'"]').isChecked(),id==='tiny')
    await p.locator('.asr-matrix button[value="'+mode+'"]').click()
    assert.equal(await p.locator('#asr-model').inputValue(),mode)
    await p.locator('#asr-model-trigger').click()
  }
  await p.locator('.asr-matrix button[value="lite"]').click()
  await p.locator('#asr-model-trigger').click()
  await p.locator('#asr-test').click()
  const dialog=p.locator('#asr-benchmark')
  await dialog.waitFor()
  await dialog.getByText('录音并测试',{exact:true}).click()
  await dialog.getByText('结束录音',{exact:true}).waitFor()
  await p.waitForTimeout(1850)
  await dialog.getByText('结束录音',{exact:true}).click()
  await p.waitForFunction(()=>document.querySelector('#asr-benchmark [role=status]').textContent.includes('已完成'))
    .catch(async e=>{console.log(errors,await dialog.innerText());throw e})
  assert.match(await dialog.innerText(),/100%/)
  const cached=await p.evaluate(()=>localStorage.getItem('otoji.asrResults.v1'))
  assert.ok(JSON.parse(cached)[0].tests.length)
  const measured=JSON.parse(cached)[0].rates.at(-1)
  assert.equal(measured.source,'test')
  assert.ok(measured.rate>0)
  const trial=JSON.parse(cached)[0].tests.at(-1)
  assert.equal(measured.rate,trial.audioMs/trial.elapsedMs)
  assert.ok(trial.latencyMs>=0 && trial.latencyMs<=trial.elapsedMs)
  assert.match(await dialog.locator('tbody').innerText(),/× · 延迟/)
  assert.doesNotMatch(await dialog.locator('tbody').innerText(),/推荐/)
  assert.doesNotMatch(cached,/林小雨|https?:|deviceId/)
  await p.reload()
  await dialog.waitFor()
  await dialog.locator('tbody').getByText('100%',{exact:true}).first().waitFor()
  await p.waitForFunction(()=>window.TabDictationLocations.speed?.('lite')?.rate>0)
  assert.equal(await p.evaluate(()=>window.TabDictationLocations.speed('lite').rate),measured.rate)
  await p.evaluate(()=>{
    const key='otoji.asrResults.v1',rows=JSON.parse(localStorage.getItem(key))
    for(const row of rows)for(const score of row.tests||[])score.at-=7200000
    localStorage.setItem(key,JSON.stringify(rows))
  })
  await p.reload()
  await dialog.getByText('历史 · 需重测',{exact:false}).first().waitFor()
  assert.match(await dialog.innerText(),/100%/)
  assert.equal((await p.evaluate(()=>OtojiReplayStore.list())).length,0)
  assert.equal(await p.locator('#notes').inputValue(),'')
  for(const width of [1280,375]){
    await p.setViewportSize({width,height:800})
    if(process.env.REPLAY_SHOTS)await p.screenshot({path:process.env.REPLAY_SHOTS+'/bench'+width+'.png'})
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await p.keyboard.press('Escape')
  // Keep a real (synthetic Chrome) capture track alive across cancel and test.
  await p.evaluate(async()=>{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true})
    window.original=stream.getAudioTracks()[0]
    navigator.mediaDevices.getUserMedia=async()=>{throw Error('unexpected second capture')}
    const root=document.createElement('section')
    root.id='fork'
    document.body.append(root)
    const paths=['browser','native','peer'].map((device,i)=>({device,id:String(i),browser:true,label:'model '+i}))
    const busy=new Set()
    window.stats={peak:0,count:0,collision:false}
    TabDictationLatency.mount({root,current:()=>paths[0],paths:()=>paths,liveTrack:()=>original,
      benchmark:async(path,pcm)=>{
        const machine=path.device==='native'?'browser':path.device
        if(busy.has(machine)) stats.collision=true
        busy.add(machine)
        stats.peak=Math.max(stats.peak,busy.size)
        if(pcm.some(x=>x))stats.count++
        await new Promise(resolve=>setTimeout(resolve,25))
        busy.delete(machine)
        return {text:'sample'}
      }})
  })
  await p.locator('#fork > button').click()
  const fork=p.locator('#fork dialog')
  await fork.getByText('录音并测试',{exact:true}).click()
  await fork.getByText('结束录音',{exact:true}).waitFor()
  await fork.getByText('取消',{exact:true}).click()
  await fork.getByText('已取消测试。').waitFor()
  assert.equal(await p.evaluate(()=>original.readyState),'live')
  assert.equal(await fork.locator('#demo-audio-choice').inputValue(),'common')
  assert.deepEqual(await p.evaluate(async()=> (await otojiDemoAudio('common')).map(c=>c.label)),
    ["真人 · 普通话 · 观点", "真人 · 英语 · 村庄", "真人 · 普通话 · WiFi", "真人 · 英语 · 木材"])
  await fork.locator('#demo-audio-choice').selectOption('4')
  await fork.getByText('▶ 试听').click()
  await fork.getByText('■ 停止').click()
  assert.equal(await p.evaluate(()=>stats.count),0)
  await fork.locator('#demo-audio-choice').selectOption('all')
  await fork.getByText('测试样音').click()
  await fork.getByText('已完成 3 / 3 条路径。').waitFor()
  assert.deepEqual(await p.evaluate(()=>stats),{peak:2,count:54,collision:false})
  assert.equal(await fork.locator('details p').count(),54)
  assert.equal(await p.evaluate(()=>original.readyState),'live')
  await p.evaluate(()=>original.stop())
  assert.deepEqual(errors,[])
  assert.deepEqual(unexpected,[])
  console.log('ASR matrix, isolated synthetic recording, stubbed scoring, local-only and no archival passed')
}finally{await b.close();site.close()}
