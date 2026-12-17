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

  await p.goto(site.root+'#popup=sleep-dialog')
  await p.locator('#routing-mode').selectOption('exclude')
  await p.locator('#sleep-close').click()
  assert.equal(await p.locator('#routing-current').isVisible(),false)
  assert.equal(await p.locator('footer').innerText().then(s=>s.includes('请勿口述')),false)
  await p.locator('#about-button').click()
  assert.match(await p.locator('#about').innerText(),/请勿口述/)
  await p.keyboard.press('Escape')
  for(const width of [375,1200]){
    await p.setViewportSize({width,height:820})
    const rect=await p.locator('#sleep-step').evaluate(el=>[...el.children].filter(e=>e.offsetWidth).map(e=>e.getBoundingClientRect()).map(r=>Math.round(r.y+r.height/2)))
    assert.ok(Math.max(...rect)-Math.min(...rect)<10,JSON.stringify(rect))
    await p.locator('#asr-model-trigger').click()
    const menu=p.locator('#asr-model-menu')
    await menu.locator('#second-enable').waitFor()
    const before=await p.locator('#asr-model').inputValue()
    const box=menu.locator('#second-enable')
    await box.check()
    assert.equal(await p.locator('#second-model').inputValue(),'auto')
    assert.ok(await p.locator('#second-enable').isChecked())
    assert.equal(await p.locator('#asr-model').inputValue(),before)
    if(process.env.SHOTS)await p.screenshot({path:process.env.SHOTS+'/compact'+width+'.jpg'})
    assert.ok(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await box.uncheck()
    assert.ok(!await p.locator('#second-enable').isChecked())
    await menu.locator('[popovertarget=second-options]').click()
    await p.locator('#second-options:popover-open').waitFor()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
  }
  const icon=p.locator('#sleep-mode-trigger .model-icon')
  await p.locator('#sleep-enabled').check()
  for(const [phase,state,label] of [['idle','idle','未开麦'],['on','awake','清醒'],['light','light','浅眠'],['deep','deep','深眠'],['loading','running','正在唤醒'],['word','word','等待唤醒口令']]){
    await p.locator('#sleep-mode').evaluate((el,v)=>el.dataset.phase=v,phase)
    assert.equal(await icon.getAttribute('data-state'),state)
    assert.ok((await icon.getAttribute('title')).includes(label))
    assert.ok((await p.locator('#sleep-mode-trigger').getAttribute('aria-label')).includes(label))
  }
  await p.locator('#sleep-enabled').uncheck()
  assert.equal(await icon.getAttribute('data-state'),'disabled')
  assert.deepEqual(errors,[])
  console.log('Wake row, about, shared matrix and independent second pass passed')
}finally{await b.close();site.close()}
