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

  await p.setViewportSize({width:375,height:812})
  await p.goto(site.root+'#popup=chain-dialog')
  await p.locator('#chain-dialog[open]').waitFor()
  const text=()=>p.locator('#chain-code').inputValue()
  assert.match(await text(),/import OtojiDictation from "otoji\/dictation"/)
  await p.locator('#chain-embed').check()
  assert.match(await text(),/\.create\(/)
  await p.locator('#chain-part').selectOption('ext')
  assert.match(await text(),/OtojiExtension/)
  assert.match(await text(),/\.attach\(host\)/)
  await p.locator('[data-format=yaml]').click()
  assert.match(await text(),/^schema: otoji.chain.v1/m)
  await p.locator('[data-format=json]').click()
  const cfg=JSON.parse(await text())
  assert.equal(cfg.part,'ext')
  assert.ok(Object.hasOwn(cfg.settings,'auto-input'))
  assert.ok(await p.locator('#chain-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+2))
  const download=p.waitForEvent('download')
  await p.locator('#chain-sdk').click()
  const file=await download
  assert.equal(file.suggestedFilename(),'otoji-browser.tgz')
  if(process.env.SDK_OUT)await file.saveAs(process.env.SDK_OUT)
  await p.goto('about:blank')
  const load=async settings=>{
    await p.goto(site.root+'#chain='+encodeURIComponent(JSON.stringify({...cfg,settings})))
    await p.locator('#chain-dialog[open]').waitFor()
  }
  await load({'auto-input':false})
  assert.ok(await p.locator('#auto-input').isChecked())
  await p.locator('#chain-apply').click()
  assert.ok(!await p.locator('#auto-input').isChecked())
  await p.goto('about:blank')
  await load({'auto-input':true,'unknown':42})
  assert.ok(await p.locator('#chain-confirm').isHidden())
  assert.ok(!await p.locator('#auto-input').isChecked())
  assert.deepEqual(errors,[])
  console.log('Both chain exports, embedded samples, SDK download, import confirmation and rejection passed')
}finally{await b.close();site.close()}
