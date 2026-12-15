// Chromium's synthetic capture device, isolated origin, blocked outbound requests.
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {serveSite} from './site.mjs'
const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath(),
  headless:true,args:['--disable-gpu','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio']})
try{
  const p=await browser.newPage({serviceWorkers:'block',viewport:{width:1280,height:850}})
  const errors=[], out=[]
  p.setDefaultTimeout(5500)
  p.on('pageerror',err=>errors.push(err.message))
  p.on('dialog',d=>d.accept())
  await p.addInitScript(()=>{window.showSaveFilePicker=undefined})
  await p.route('**/*',r=>{
    if(!r.request().url().startsWith(site.root)){out.push(r.request().url());return r.abort()}
    return r.continue()
  })
  await p.goto(site.root)
  const q=id=>p.locator('#'+id)
  await q('screen-nav').waitFor()
  await q('asr-enabled').uncheck()
  const start=async()=>{
    await q('toggle').click()
    if(await q('speaker-skip').isVisible())await q('speaker-skip').click()
    await p.waitForFunction(()=>document.querySelector('#replay-open').dataset.recording==='true').catch(async err=>{
      console.log(errors,await p.locator('#state,#action,#detail,dialog[open] h2').allTextContents())
      throw err
    })
    await p.waitForTimeout(650)
    await q('toggle').click()
    await p.waitForFunction(()=>document.querySelector('#replay-open').dataset.recording==='false')
  }
  await start()
  await p.waitForTimeout(450)
  await start()
  await q('replay-open').click()
  await p.waitForFunction(()=>!document.querySelector('#rp-play').disabled)
  const clips=await p.evaluate(()=>OtojiReplayStore.list())
  assert.ok(clips.length>=2)
  assert.ok(clips.some((row,i)=>i && row.start-clips[i-1].end>250))
  assert.ok(clips.every(row=>row.size<20000))
  console.log('Sparse capture',clips.map(r=>[r.end-r.start,r.size]))
  for(const width of [1280,375,320]){
    await p.setViewportSize({width,height:width===320?640:850})
    await p.waitForTimeout(90)
    if(process.env.REPLAY_SHOTS)await p.screenshot({path:process.env.REPLAY_SHOTS+'/rp'+width+'.png'})
    assert.ok(await q('replay-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await q('rp-play').click()
  await p.waitForFunction(()=>document.querySelector('#rp-message').textContent.includes('播放完毕'))
  const download=p.waitForEvent('download')
  await q('rp-download').click()
  const file=await download
  assert.ok(file.suggestedFilename().endsWith('.zip'))
  assert.equal(await file.failure(),null)
  await q('rp-close').click()
  await p.reload()
  await q('replay-open').click()
  await p.waitForFunction(()=>!document.querySelector('#rp-delete').disabled)
  await q('rp-delete').click()
  await p.waitForFunction(async()=>!(await OtojiReplayStore.list()).length)
  assert.deepEqual(errors,[])
  assert.deepEqual(out,[])
  console.log('Playback, ZIP, reload persistence, delete, local-only passed')
}finally{await browser.close();site.close()}
