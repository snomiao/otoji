import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {chromium} from 'playwright-core'

const source=readFileSync(new URL('../public/personal-samples.js',import.meta.url),'utf8')
const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path=>path&&existsSync(path))

test('personal samples stay in the current browser and selected environment',{skip:!executablePath&&'Set CHROME_PATH'},async t=>{
  const b=await chromium.launch({executablePath,headless:true,args:['--disable-background-networking','--mute-audio']})
  t.after(()=>b.close())
  const ctx=await b.newContext({viewport:{width:375,height:800},serviceWorkers:'block'})
  const unexpected=[],errors=[]
  await ctx.route('**/*',route=>{
    if(route.request().resourceType()!=='document'){
      unexpected.push(route.request().url())
      return route.abort()
    }
    return route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><div id="samples"></div>'})
  })
  async function mount(host='samples.invalid',blocked=false){
    const page=await ctx.newPage()
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(3500)
    await page.goto('https://'+host+'/')
    await page.addScriptTag({content:source})
    await page.evaluate(blocked=>{
      if(blocked)Object.defineProperty(window,'indexedDB',{value:{open(){throw Error('blocked')}}})
      window.changes=0
      window.requests=[]
      window.played=[]
      window.AudioContext=class {
        async resume(){}
        async close(){window.played.push('closed')}
        createBuffer(channels,length,rate){
          return {copyToChannel(samples){window.played.push([channels,length,rate,samples[0]])}}
        }
        createBufferSource(){return {connect(){},start(){}}}
      }
      window.controller=new AbortController()
      window.api=window.otojiPersonalSamples({
        root:document.querySelector('#samples'),signal:controller.signal,
        changed(){window.changes++},
        record(signal,onReady){
          return new Promise(resolve=>{
            const pcm=new Int16Array(window.lengthOverride||16000).fill(-16384)
            const finish=()=>resolve(pcm)
            requests.push({signal,finish,pcm})
            onReady(finish)
          })
        }
      })
    },blocked)
    await idle(page)
    await page.locator('summary').click()
    return page
  }
  const idle=page=>page.waitForFunction(()=>!api.busy())
  const button=(page,name)=>page.getByRole('button',{name,exact:true})
  const clips=page=>page.evaluate(()=>api.clips().map(({id,reference,kind,pcm})=>({id,reference,kind,size:pcm.length,first:pcm[0]})))
  const place=async(page,name)=>{
    const picker=page.getByLabel('当前环境')
    // A listbox keeps real keyboard changes in the page. On headless macOS
    // ArrowDown on a collapsed select opens an inaccessible native menu.
    await picker.evaluate(el=>{el.size=el.options.length})
    await picker.press(name==='家里'?'Home':'ArrowDown')
    await idle(page)
    assert.equal(await picker.inputValue(),name)
  }
  const kind=(page,value)=>page.getByLabel('样音类型').selectOption(value)
  const type=(page,value)=>page.getByLabel('输入准确的原话').fill(value)
  const record=async(page,text)=>{
    await button(page,'录制样音').click()
    await button(page,'结束录制').click()
    await type(page,text)
    await button(page,'保存并启用').click()
    await idle(page)
  }

  const p=await mount()
  assert.match(await p.locator('#samples').innerText(),/开麦.*发送/)
  await p.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='录制样音').click())
  assert.equal(await p.evaluate(()=>requests.length),0)
  await p.evaluate(()=>api.setBusy(true))
  assert.ok(await button(p,'录制样音').isDisabled())
  await p.evaluate(()=>api.setBusy(false))
  await button(p,'录制样音').click()
  assert.equal(await p.evaluate(()=>api.busy()),true)
  await button(p,'结束录制').click()
  await type(p,'。')
  await button(p,'保存并启用').click()
  assert.deepEqual(await clips(p),[])
  await type(p,'窗外正在下雨')
  await button(p,'保存并启用').click()
  await idle(p)
  const [home]=await clips(p)
  assert.equal(home.kind,'speech')
  assert.equal(home.size,16000)
  assert.equal(home.first,-16384)
  assert.match(home.id,/^[a-f0-9-]{36}$/)
  assert.deepEqual(await p.evaluate(()=>api.ids()),[home.id])
  await p.evaluate(()=>api.clips()[0].pcm.fill(0))
  assert.deepEqual(await clips(p),[home])
  assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0)

  await button(p,'校对').click()
  await type(p,'窗外正在下雨。')
  await button(p,'保存校对').click()
  await idle(p)
  const [edited]=await clips(p)
  assert.notEqual(edited.id,home.id)
  assert.equal(edited.reference,'窗外正在下雨。')
  await button(p,'校对').click()
  await kind(p,'wake')
  await button(p,'保存校对').click()
  await idle(p)
  const [wake]=await clips(p)
  assert.equal(wake.kind,'wake')
  assert.notEqual(wake.id,edited.id)
  await p.getByRole('checkbox').uncheck()
  await idle(p)
  assert.deepEqual(await clips(p),[])
  await button(p,'试听').click()
  await p.waitForFunction(()=>played.length===1)
  await button(p,'停止试听').click()
  assert.deepEqual(await p.evaluate(()=>played),[[1,16000,16000,-.5],'closed'])
  await p.getByRole('checkbox').check()
  await idle(p)
  assert.deepEqual(await clips(p),[wake])

  await place(p,'办公室')
  await idle(p)
  assert.deepEqual(await clips(p),[])
  await kind(p,'speech')
  await record(p,'今天开会')
  const [office]=await clips(p)
  assert.equal(office.reference,'今天开会')
  const other=await mount()
  assert.deepEqual(await clips(other),[office])
  const separate=await mount('other.invalid')
  assert.deepEqual(await clips(separate),[])
  await separate.close()
  await button(other,'录制样音').click()
  await button(other,'结束录制').click()
  await type(other,'保留尚未保存的录音')
  p.once('dialog',dialog=>dialog.accept())
  await button(p,'删除').click()
  await idle(p)
  await other.waitForFunction(()=>api.ids().length===0&&!api.busy())
  assert.deepEqual(await clips(other),[])
  assert.equal(await other.getByLabel('输入准确的原话').inputValue(),'保留尚未保存的录音')
  await button(other,'放弃').click()
  await idle(other)
  assert.equal(await other.getByRole('checkbox').count(),0)
  await other.close()

  await button(p,'新环境').click()
  await p.getByLabel('环境名称').fill('电车')
  await button(p,'切换').click()
  await idle(p)
  await kind(p,'wake')
  await record(p,'小音小音')
  assert.equal((await clips(p))[0].kind,'wake')
  await place(p,'家里')
  await idle(p)
  assert.deepEqual(await clips(p),[wake])
  await button(p,'录制样音').click()
  await p.evaluate(()=>{api.stop();requests.at(-1).finish()})
  assert.equal(await p.evaluate(()=>requests.at(-1).signal.aborted),true)
  assert.equal(await p.evaluate(()=>requests.at(-1).pcm[0]),0)
  assert.equal(await button(p,'保存并启用').isVisible(),false)
  await p.evaluate(()=>window.lengthOverride=160001)
  await button(p,'录制样音').click()
  await button(p,'结束录制').click()
  await idle(p)
  assert.equal(await button(p,'保存并启用').isVisible(),false)
  await p.evaluate(()=>controller.abort())
  assert.equal(await p.locator('#samples details').count(),0)
  assert.deepEqual(await clips(p),[])
  const blocked=await mount('blocked.invalid',true)
  assert.match(await blocked.getByRole('status').innerText(),/IndexedDB/)
  assert.ok(await button(blocked,'录制样音').isDisabled())
  assert.deepEqual(errors,[])
  assert.deepEqual(unexpected,[])
})
