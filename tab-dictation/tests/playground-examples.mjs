// Disposable browser page. No microphone, speech synthesis or network access.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {examples} from '../public/playground-examples.js'

assert.deepEqual(examples.map(e=>e.part),['dictation','ext','ext','ext','dictation'])
assert.equal(new Set(examples.map(e=>e.id)).size,5)
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath()})
try {
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>{errors.push('unexpected network');return r.abort()})
  async function show(id){
    const {code,part}=examples.find(e=>e.id===id)
    await page.setContent('<main id="app"></main>')
    await page.evaluate(part=>{
      window.calls=[]
      window.emit=null
      window.otoji={
        config:{part,settings:{}},
        onText(handler){window.emit=handler},
        speak(text){calls.push(text)},
        open(){calls.push('open')}
      }
    },part)
    await page.addScriptTag({content:code})
    assert.deepEqual(errors,[])
    assert.deepEqual(await calls(),[])
  }
  const calls=()=>page.evaluate(()=>window.calls)
  const say=(text,final=true,target='first')=>page.evaluate(
    args=>window.emit(...args),[text,{final,target}])
  const box=page.locator('#app textarea')
  const button=page.locator('#app button').first()
  await show('dictation')
  await say('今',false)
  await say('今天')
  await say('明天',true,'next')
  assert.equal(await box.inputValue(),'今天\n明天')
  await button.click()
  assert.deepEqual(await calls(),['open'])

  await show('chat')
  await box.fill('手动')
  await say('初稿',false)
  assert.equal(await box.inputValue(),'手动 初稿')
  assert.ok(await button.isDisabled())
  await say('定稿')
  await say('定稿')
  await button.click()
  await say('定稿 <img src=x>')
  assert.equal(await box.inputValue(),'<img src=x>')
  await button.click()
  assert.deepEqual(await page.locator('li').allTextContents(),['手动 定稿','<img src=x>'])
  assert.equal(await page.locator('img').count(),0)

  await show('commands')
  const cmd='小音小音，完成第一项，立即执行。'
  await say(cmd,false)
  assert.ok(!await page.isChecked('#one'))
  await say(cmd)
  assert.ok(await page.isChecked('#one'))
  await say(cmd+'重置清单')
  assert.ok(await page.isChecked('#one'))
  await say(cmd+'重置清单 小音小音重置清单立即执行')
  assert.ok(!await page.isChecked('#one'))

  await show('reading')
  await say('历史。')
  await page.check('#app input')
  await say('历史。新增',false)
  assert.deepEqual(await calls(),[])
  await say('历史。新增。')
  await say('历史。新增。')
  await say('修订历史。新增。')
  assert.deepEqual(await calls(),['新增。'])
  await button.click()
  assert.equal((await calls()).length,2)

  await show('meeting')
  await say('设计稿',false)
  await page.locator('li button').click()
  await say('设计稿 ready 了，明日レビューします。')
  await say('第二条',true,'other')
  await button.click()
  assert.equal(await page.locator('li:visible').count(),1)
  assert.match(await page.locator('li:visible').innerText(),/设计稿 ready 了，明日レビューします。/)
  await button.click()
  assert.equal(await page.locator('li:visible').count(),2)
  assert.deepEqual(errors,[])
  console.log('Five standalone playground examples passed')
} finally {
  await browser.close()
}
