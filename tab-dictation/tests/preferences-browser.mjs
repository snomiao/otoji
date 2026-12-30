import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'

const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--disable-gpu']})
try{
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.route('**/*',r=>r.request().url().startsWith(site.root)?r.continue():r.abort())
  const page=await context.newPage()
  page.setDefaultTimeout(4500)
  await page.goto(site.root)
  await page.locator('#asr-model-trigger').click()
  const menu=page.locator('#asr-model-menu')
  const tiny='browser-whisper-tiny'
  await menu.locator('input[value="'+tiny+'"]').check()
  await menu.locator('input[value=qwen]').uncheck()
  await page.locator('#asr-test').click()
  await page.locator('#asr-benchmark select').selectOption('4')
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{
    for(const [id,value] of Object.entries({'sleep-words':'test words',words:'test manual',top:'64','lock-level':'3','wake-end':'说好了'})){
      const field=document.getElementById(id)
      field.value=value
      for(const type of ['input','change'])field.dispatchEvent(new Event(type,{bubbles:true}))
    }
    document.getElementById('word-weight-1').click()
  })
  await page.close()
  const again=await context.newPage()
  again.setDefaultTimeout(4500)
  await again.goto(site.root)
  await again.locator('#asr-model-trigger').click()
  const picks=again.locator('#asr-model-menu input:checked')
  await picks.first().waitFor()
  assert.deepEqual((await picks.evaluateAll(fields=>fields.map(f=>f.value))).sort(),[tiny,'lite'])
  await again.locator('#asr-test').click()
  assert.equal(await again.locator('#asr-benchmark select').inputValue(),'4')
  assert.equal(await again.locator('#asr-benchmark input:checked').count(),0)
  for(const [id,value] of Object.entries({'sleep-words':'test words',words:'test manual',top:'64','lock-level':'3','wake-end':'说好了'}))
    assert.equal(await again.locator('#'+id).inputValue(),value,id)
  assert.equal(await again.locator('#word-weight-1').getAttribute('data-strength'),'3')
  console.log('Model subset, sample, vocabulary, wake phrase and route restored in a new tab')
}finally{await browser.close();site.close()}
