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
  const models=new Map([['17869','Qwen3-ASR 0.6B'],['17870','Qwen3-ASR 0.6B Q4'],['17871','Qwen3-ASR 1.7B Q4']])
  await p.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.href.startsWith(site.root))return route.continue()
    if(url.hostname==='127.0.0.1' && url.pathname==='/health' && models.has(url.port)){
      return route.fulfill({json:{ok:true,model:models.get(url.port),gpu:'Metal',service:'otoji-native'},
        headers:{'access-control-allow-origin':'*'}})
    }
    return route.abort()
  })
  await p.goto(site.root)
  const menu=p.locator('#asr-model-menu')
  const open=async()=>{await p.locator('#asr-model-trigger').click();await menu.locator('table').waitFor()}
  const connect=async()=>{
    await menu.locator('[data-destination="app"]').click()
    await p.locator('#native-connect').click()
    await p.locator('#native-connect:enabled').waitFor()
    await p.keyboard.press('Escape')
    await open()
    await p.waitForFunction(n=>document.querySelectorAll('#asr-model-menu td[data-place=native] input').length===n,models.size)
  }
  const inputs=menu.locator('td[data-place=native] input')
  const manual=async count=>{
    await menu.locator('[popovertarget=second-options]').click()
    await p.locator('#second-model-trigger').click()
    await p.locator('#second-model-menu:popover-open').waitFor()
    assert.equal(await p.locator('#second-model-menu button:visible').filter({hasText:'本机 App'}).count(),count)
    await p.keyboard.press('Escape')
    await p.keyboard.press('Escape')
  }
  await open()
  assert.equal(await inputs.count(),0)
  await manual(0)
  await connect()
  assert.equal(await inputs.count(),3)
  assert.deepEqual(await menu.locator('td[data-place=native]').first().locator('.model-name').allTextContents(),['Metal · BF16','Metal · Q4'])
  assert.equal(await menu.locator('td[data-place=native] input:checked').count(),3)
  await inputs.nth(0).uncheck()
  await inputs.nth(1).check()
  await inputs.nth(2).check()
  assert.ok(!await inputs.nth(0).isChecked())
  assert.ok(await inputs.nth(1).isChecked())
  assert.ok(await inputs.nth(2).isChecked())
  await manual(3)
  models.delete('17870')
  await connect()
  assert.equal(await inputs.count(),2)
  await manual(2)
  assert.deepEqual(errors,[])
  console.log('Metal matrix, exact local discovery, independent precision picks and manual review passed')
}finally{await b.close();site.close()}
