import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
const site=await serveSite()
const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||chromium.executablePath(),
 args:['--disable-gpu','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--mute-audio']})
try {
  const p=await b.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(5000)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',route=>route.request().url().startsWith(site.root)?route.continue():route.abort())
  await p.goto(site.root)
  await p.waitForFunction(()=>document.querySelector('#terms-4a1')?.dataset.empty==='false')
  for(const width of [375,1280]){
    await p.setViewportSize({width,height:812})
    for(const key of ['4a1','4a2','4b1','4b2','4c1','4c2','4c3']){
      const button=p.locator('#terms-'+key)
      await button.click()
      await p.locator('#route-word-panel:popover-open').waitFor()
      assert.ok((await p.locator('#route-word-title').innerText()).startsWith(key))
      if(key==='4a1')assert.match(await p.locator('#route-word-list').innerText(),/发送反馈/)
      if(key==='4c2')assert.match(await p.locator('#route-word-list').innerText(),/立即发送/)
      await p.keyboard.press('Escape')
    }
    const overflow=await p.evaluate(()=>[...document.querySelectorAll('#named-settings,#delivery-settings,#command-settings')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.id,e.clientWidth,e.scrollWidth]))
    assert.deepEqual(overflow,[])
  }
  await p.locator('#named-input').uncheck()
  assert.equal(await p.locator('#terms-4b2').textContent(),'词 0')
  assert.deepEqual(errors,[])
  console.log('Seven per-row hotword badges, popovers and desktop/mobile layout passed')
}finally{await b.close();site.close()}
