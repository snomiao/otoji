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
  assert.equal(await p.locator('.asr-matrix [data-place=browser] input').count(),2)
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
  assert.equal((await p.evaluate(()=>OtojiReplayStore.list())).length,0)
  assert.equal(await p.locator('#notes').inputValue(),'')
  for(const width of [1280,375]){
    await p.setViewportSize({width,height:800})
    if(process.env.REPLAY_SHOTS)await p.screenshot({path:process.env.REPLAY_SHOTS+'/bench'+width+'.png'})
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await p.keyboard.press('Escape')
  assert.deepEqual(errors,[])
  assert.deepEqual(unexpected,[])
  console.log('ASR matrix, isolated synthetic recording, stubbed scoring, local-only and no archival passed')
}finally{await b.close();site.close()}
