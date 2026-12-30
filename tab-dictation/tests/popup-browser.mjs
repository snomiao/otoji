import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'

const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath(),args:['--disable-gpu']})
try{
  const p=await browser.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(4000)
  const errors=[]
  p.on('pageerror',error=>errors.push(error.message))
  await p.addInitScript(()=>{
    window.requests=0
    navigator.mediaDevices.getUserMedia=async()=>{window.requests++;throw Error('unexpected capture')}
  })
  await p.route('**/*',r=>r.request().url().startsWith(site.root)?r.continue():r.abort())
  const hash=async value=>p.waitForFunction(expected=>location.hash===expected,value)
  const navigate=async value=>p.evaluate(v=>{location.hash=v},value)
  await p.goto(site.root)
  await p.evaluate(()=>history.replaceState({keep:1},'','?lang=ja'))
  await p.locator('#asr-model-trigger').click()
  await p.locator('#asr-test').click()
  await hash('#popup=asr-benchmark')
  assert.deepEqual(await p.evaluate(()=>[location.search,history.state]),['?lang=ja',{keep:1}])
  await p.evaluate(()=>history.replaceState(history.state,'',location.pathname+location.hash))
  await p.reload()
  await p.locator('#asr-benchmark[open]').waitFor()
  assert.equal(await p.locator('#asr-benchmark input:checked').count(),0)
  await p.keyboard.press('Escape')
  await hash('')
  await p.locator('#asr-model-trigger').click()
  await p.locator('#asr-model-menu').getByText('查看预设').click()
  await hash('#popup=asr-online')
  await p.reload()
  await p.locator('dialog.asr-online[open]').waitFor()
  await p.locator('dialog.asr-online button.asr-preset').first().click()
  await p.locator('#provider-dialog[open]').waitFor()
  await hash('')
  assert.equal(await p.locator('#provider-consent').isChecked(),false)
  await p.locator('#provider-cancel').click()
  for(const id of ['words-dialog','reply-dialog','adapter-dialog','sleep-dialog','wake-dialog','telegram-guide','radio-dialog','replay-dialog','install-help']){
    await navigate('popup='+id)
    await p.locator('#'+id+'[open]').waitFor()
    await p.keyboard.press('Escape')
    await hash('')
  }
  await p.locator('#about-button').click()
  await hash('#popup=about')
  await navigate('popup=asr-benchmark')
  await p.locator('#asr-benchmark[open]').waitFor()
  await navigate('popup=speaker-dialog')
  await p.locator('#asr-benchmark').waitFor({state:'hidden'})
  assert.equal(await p.locator('dialog[open]').count(),0)
  const ticket='#otoji-mic-'+'b'.repeat(32)
  await navigate(ticket)
  await p.locator('#sleep-config').click()
  await p.locator('#sleep-dialog[open]').waitFor()
  assert.equal(await p.evaluate(()=>location.hash),ticket)
  assert.equal(await p.evaluate(()=>window.requests),0)
  assert.deepEqual(errors,[])
  console.log('Popup reload, hash navigation, query preservation and microphone ticket isolation passed')
}finally{await browser.close();site.close()}
