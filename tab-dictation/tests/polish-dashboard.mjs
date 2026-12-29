// Exercise the actual production UI in one isolated Chromium page. The page
// gets a synthetic input device, fake manager handshake and scripted results.
// All outbound requests are intercepted. No live Worker or microphone is used.
import { chromium } from 'playwright-core'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { serveSite } from './site.mjs'

const site = await serveSite()
const browser = await chromium.launch({headless:true, args:['--disable-gpu'],
  executablePath:process.env.CHROME_PATH || chromium.executablePath()})
try {
  const page = await browser.newPage({serviceWorkers:'block',viewport:{width:1100,height:840}})
  const errors = [], calls = [], routes = []
  let releaseFirst
  const firstReply=new Promise(resolve=>{releaseFirst=resolve})
  const token = randomBytes(32).toString('base64url')
  const endpoint = 'https://proofread.test-account.workers.dev/polish'
  const fake = `
    window.TabDictationBrowser = {
      async modelStatus(){return {qwen:{mb:624,loaded:!window.released,downloaded:true},lite:{mb:228,downloaded:!window.removed,loaded:false}}},
      async deleteModel(id){window.removed=id;return true},
      async prepare() {
        return {
          close() {},
          connect() {
            let connected = true
            const ws = window.fakeSocket = {
              readyState:1, bufferedAmount:0,
              send(data) {
                if (typeof data !== 'string' || data === 'stop') return
                const msg = JSON.parse(data)
                if (msg.type === 'polish') window.online = msg.enabled
              },
              close() { connected = false; this.readyState=3 },
              push(msg) { if (connected) this.onmessage({data:JSON.stringify(msg)}) }
            }
            queueMicrotask(() => ws.push({type:'ready',key:'a'.repeat(48),vocabulary:true}))
            return ws
          }
        }
      }
    }
    document.documentElement.dataset.tabDictation='1'
    document.documentElement.dataset.tabDictationProtocol='2'
    document.documentElement.dataset.tabDictationAuto='1'
    document.documentElement.dataset.tabDictationWords='128'
    window.candidates=[]
    document.addEventListener('tab-dictation:candidate',event=>window.candidates.push(JSON.parse(event.detail)))
    window.online=false
    window.copies=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async v=>window.copies.push(v)}})
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const stream = ctx.createMediaStreamDestination().stream
      window.testTrack = stream.getAudioTracks()[0]
      return stream
    }
    const auth = new EventTarget()
    auth.state = 'granted'
    navigator.permissions.query = async () => auth
  `
  // Fresh profile with no installer. Use the same synthetic microphone,
  // but never publish its session key to a late or incompatible script.
  const standalone = await browser.newPage({serviceWorkers:'block'})
  standalone.setDefaultTimeout(6000)
  standalone.on('pageerror',e=>errors.push(e.message))
  await standalone.route('**/*',route=>{
    const url=route.request().url()
    if(url===site.root+'engine.js')return route.fulfill({contentType:'text/javascript',
      body:fake.replace(/^    document\.documentElement\.dataset\..+$/gm,'')})
    return url.startsWith(site.root)?route.continue():route.abort()
  })
  await standalone.goto(site.root)
  await standalone.evaluate(()=>{
    window.states=0
    document.addEventListener('tab-dictation:state',()=>window.states++)
  })
  await standalone.locator('#connection-status').click()
  await standalone.locator('#connect-popup').waitFor()
  await standalone.waitForFunction(()=>document.querySelector('#typed-status').textContent.includes('安装'))
  assert.ok(await standalone.locator('#typed-command').isDisabled())
  await standalone.keyboard.press('Escape')
  await standalone.setViewportSize({width:320,height:780})
  assert.equal(await standalone.locator('#speaker-path').isVisible(),false)
  assert.equal(await standalone.locator('#speaker-filter').isVisible(),false)
  assert.equal(await standalone.locator('#sleep-step small').first().textContent(),'1a')
  await standalone.locator('#words-config').click()
  await standalone.locator('#words-dialog #speaker-record').click()
  assert.match(await standalone.locator('#speaker-privacy').innerText(),/录音仅在浏览器处理.*关麦即清除声纹/)
  assert.ok(await standalone.locator('#speaker-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.ok(await standalone.locator('#speaker-start').isEnabled())
  assert.equal(await standalone.evaluate(()=>!!window.testTrack),false)
  await standalone.locator('#speaker-cancel').click()
  assert.ok(await standalone.locator('#words-dialog').isVisible())
  assert.equal(await standalone.evaluate(()=>document.activeElement.id),'speaker-record')
  assert.ok(await standalone.locator('#words-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await standalone.locator('#speaker-model-trigger').click()
  await standalone.locator('#speaker-model-menu').waitFor()
  assert.ok(await standalone.locator('#speaker-model-menu').evaluate(el=>el.getBoundingClientRect().right<=innerWidth))
  await standalone.keyboard.press('Escape')
  await standalone.locator('#words-close').click()
  await standalone.setViewportSize({width:1280,height:720})
  await standalone.locator('#sleep-config').click()
  await standalone.locator('#sleep-light').fill('3')
  await standalone.locator('#sleep-close').click()
  await standalone.locator('#toggle').click()
  assert.equal(await standalone.locator('#speaker-dialog').isVisible(),false)
  await standalone.waitForFunction(()=>document.querySelector('#state').textContent==='仅记录')
  assert.ok(await standalone.locator('#auto-input').isEnabled())
  await standalone.waitForFunction(()=>document.querySelector('#sleep-state').textContent.includes('浅眠'),null,{timeout:10000})
  assert.equal(await standalone.evaluate(()=>window.testTrack.readyState),'live')
  assert.equal(await standalone.locator('#sleep-step [role=status]').count(),0)
  assert.equal(await standalone.locator('footer').innerText().then(t=>t.includes('请勿口述')),false)
  await standalone.locator('#sleep-config').click()
  await standalone.locator('#routing-mode').selectOption('exclude')
  assert.match(await standalone.locator('#routing-current').innerText(),/排除其他助手/)
  assert.match(await standalone.locator('#sleep-state').innerText(),/浅眠/)
  await standalone.locator('#routing-mode').selectOption('all')
  await standalone.locator('#sleep-wake').click()
  assert.equal(await standalone.locator('#sleep-state').textContent(),'未休眠')
  await standalone.locator('#sleep-reset').click()
  await standalone.locator('#sleep-close').click()
  await standalone.evaluate(()=>fakeSocket.push({type:'log',target:'no-target-1',start:Date.now(),
    text:'仅本页',sentences:['仅本页'],version:1,finalized:1,reason:'no-target',done:true}))
  assert.match(await standalone.locator('#log-list').innerText(),/仅本页/)
  assert.equal(await standalone.evaluate(()=>window.states),0)
  await standalone.evaluate(()=>{
    window.originalMic=window.testTrack
    Object.assign(document.documentElement.dataset,{tabDictation:'1',tabDictationProtocol:'2',tabDictationAuto:'1'})
    document.dispatchEvent(new Event('tab-dictation:installed'))
  })
  await standalone.waitForFunction(()=>window.states>0)
  assert.equal(await standalone.evaluate(()=>window.testTrack===window.originalMic && window.testTrack.readyState==='live'),true)
  assert.equal(await standalone.locator('#connect-hint').textContent(),'')
  await standalone.locator('#toggle').click()
  assert.equal(await standalone.evaluate(()=>window.testTrack.readyState),'ended')
  await standalone.close()
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async route=>{
    const request = route.request()
    if (request.url() === site.root+'engine.js') return route.fulfill({contentType:'text/javascript',body:fake})
    if (request.url()===site.root+'app.js') {
      const source=await (await route.fetch()).text()
      return route.fulfill({contentType:'text/javascript',body:
        'window.nanoStarts=0; window.OtojiBrowserPolish={available:async()=>true,prepare:async()=>{window.nanoStarts++},close(){},request:async body=>({text:body.text+"!",model:"Gemini Nano"})};\n'+source})
    }
    if (request.url().startsWith(site.root)) return route.continue()
    if (request.url() === new URL('/health',endpoint).href) {
      assert.equal(request.method(),'GET')
      assert.equal(request.headers().authorization,undefined)
      assert.equal(request.headers().referer,undefined)
      return route.fulfill({headers:{'Access-Control-Allow-Origin':new URL(site.root).origin},json:{ok:true}})
    }
    if (request.url() !== endpoint) {
      errors.push('Unexpected request outside test page')
      return route.abort()
    }
    const headers = {'Access-Control-Allow-Origin':new URL(site.root).origin,
      'Access-Control-Allow-Headers':'Content-Type, Authorization, X-Session-Affinity','Access-Control-Allow-Methods':'POST'}
    if (request.method() === 'OPTIONS') return route.fulfill({status:204,headers})
    if (request.headers().authorization !== 'Bearer '+token || request.headers().referer) {
      errors.push('Unexpected credentials or referrer')
      return route.fulfill({status:403,headers})
    }
    const data = request.postDataJSON()
    calls.push(data)
    routes.push(request.headers()['x-session-affinity'])
    if(calls.length===1)await firstReply
    return route.fulfill({status:200, headers, json:{text:data.text.replace('欧头吉','Otoji') + '。',
      usage:{promptTokens:400,cachedTokens:256}}})
  })
  await page.goto(site.root)
  assert.equal(await page.locator('#context').isChecked(),true)
  assert.equal(await page.locator('#scope').inputValue(),'site')
  assert.equal(await page.locator('#top').inputValue(),'128')
  assert.equal(await page.locator('.polish-live').isVisible(),false)
  assert.equal(await page.locator('#local-polish').isChecked(),false)
  assert.equal(await page.locator('#phrase-send').isChecked(),true)
  assert.equal(await page.locator('#lock-level').inputValue(),'1')
  assert.equal(await page.locator('#wake-enabled').isChecked(),true)
  assert.equal(await page.locator('#reading-enabled').isChecked(),true)
  await page.locator('#screen-nav').waitFor()
  await page.locator('#adapter-config').click()
  assert.equal(await page.locator('#command-example').textContent(),'小音小音发送草稿立即执行')
  await page.locator('#command-end').fill('完 毕')
  assert.equal(await page.locator('#command-end').getAttribute('aria-invalid'),'true')
  await page.locator('#command-end').fill('现在执行')
  assert.equal(await page.locator('#command-example').textContent(),'小音小音发送草稿现在执行')
  await page.locator('#command-end').fill('立即执行')
  await page.locator('#adapter-close').click()
  assert.equal(await page.locator('#asr-note').textContent(),'')
  assert.ok(await page.locator('#asr-enabled').isChecked())
  assert.ok(await page.locator('#asr-enabled').isEnabled())
  assert.ok(await page.locator('#asr-model').isEnabled())
  await page.setViewportSize({width:320,height:810})
  await page.evaluate(()=>{
    window.typed=[]
    for(const event of ['typed-session','typed-command']){
      document.addEventListener('tab-dictation:'+event,e=>{
        window.typed.push([event,e.detail])
        if(e.detail==='open')document.querySelector('#typed-targets').textContent='云雀明月'
        if(event==='typed-command')document.dispatchEvent(new CustomEvent('tab-dictation:typed-status',{detail:'模拟指令已处理'}))
      })
    }
  })
  const typed=page.locator('#typed-command')
  assert.equal(await page.locator('#connection-status').textContent(),'配置')
  assert.ok(await page.locator('#capabilities label #installed[data-ready=true]').isVisible())
  await page.locator('#connection-status').click()
  await page.waitForFunction(()=>document.querySelector('#typed-targets').textContent==='云雀明月')
  assert.ok(await page.locator('#connect-popup').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.match(await page.locator('#typed-guide').textContent(),/小音小音.*立即执行/)
  await typed.fill('小音小音帮助立即执行')
  await page.locator('#typed-submit').evaluate(b=>b.click())
  await typed.dispatchEvent('compositionstart')
  await typed.press('Enter')
  await typed.dispatchEvent('compositionend')
  assert.equal(await page.evaluate(()=>window.typed.length),1)
  await typed.press('Enter')
  assert.equal(await page.locator('#typed-status').textContent(),'模拟指令已处理')
  assert.equal(await typed.inputValue(),'')
  await typed.fill('云雀明月 你好 完毕完毕')
  await page.locator('#typed-submit').click()
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>window.typed.at(-1)?.[1]==='close')
  assert.deepEqual(await page.evaluate(()=>window.typed),[
    ['typed-session','open'],['typed-command','小音小音帮助立即执行'],
    ['typed-command','云雀明月 你好 完毕完毕'],['typed-session','close']
  ])
  assert.equal(await page.evaluate(()=>!!window.testTrack),false)
  assert.equal(await page.locator('#typed-targets').textContent(),'')
  for(const id of ['app','script','extension','mcp','webhooks']){
    await page.locator('#capability-trigger').click()
    await page.locator('[data-connect='+id+']').click()
    if(id==='script')await page.locator('#connect-popup').waitFor()
    else await page.locator('[data-guide='+id+']').waitFor()
    await page.keyboard.press('Escape')
  }
  await page.locator('#asr-model-trigger').click()
  const modelMenu=page.locator('#asr-model-menu')
  await modelMenu.getByRole('button',{name:'查看权限 ↗'}).waitFor()
  await modelMenu.getByText('查看预设').click()
  const presets=page.locator('.asr-online')
  assert.equal(await presets.locator('.asr-preset small').count(),8)
  assert.ok(await presets.locator('.asr-preset small').evaluateAll(items=>items.every(el=>
    el.getBoundingClientRect().height<24 && el.scrollWidth<=el.clientWidth+1)))
  await presets.getByText('关闭').click()
  await page.locator('#asr-model-trigger').click()
  assert.deepEqual(await modelMenu.locator('thead th').allTextContents(),['模型','浏览器'])
  await page.evaluate(()=>{
    window.OtojiRadio.peers=()=>[{id:'a',name:'云雀'},{id:'b',name:'小鹿'}]
    document.dispatchEvent(new Event('tab-dictation:radio-peers'))
  })
  assert.equal(await modelMenu.locator('th[data-place=peer]').count(),2)
  assert.equal(await modelMenu.locator('td[data-place=peer] input').count(),0)
  await page.evaluate(()=>{
    window.OtojiRadio.peers=()=>[]
    document.dispatchEvent(new Event('tab-dictation:radio-peers'))
  })
  await modelMenu.locator('[data-destination=app]').click()
  await page.locator('[data-guide=app]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#asr-model-trigger').click()
  const option=page.locator('.model-option:has(input[value="lite"])')
  const state=await option.locator('input').isChecked()
  assert.doesNotMatch(await option.innerText(),/SenseVoice Small/)
  assert.doesNotMatch(await page.locator('.asr-matrix td').allTextContents().then(a=>a.join(' ')),/Qwen3-ASR 0.6B/)
  await option.getByText('228 MB').waitFor()
  await option.getByText('sherpa-onnx · INT8').waitFor()
  assert.match(await option.locator('.model-only').getAttribute('aria-label'),/SenseVoice Small.*sherpa-onnx/)
  await option.locator('.model-icon[title="已下载 · 未加载"][aria-label="已下载 · 未加载"]').waitFor()
  assert.doesNotMatch(await option.innerText(),/已下载|未加载/)
  await page.locator('#asr-model-menu .model-icon[data-state=ready]').waitFor()
  assert.ok(await option.locator('.model-icon[data-state=saved]').isVisible())
  await page.evaluate(()=>window.TabDictationLocations.running=id=>id==='qwen')
  await page.locator('#asr-model-menu .model-icon[data-state=running]').waitFor()
  await page.evaluate(()=>window.TabDictationLocations.running=()=>false)
  assert.ok(await option.evaluate(option=>{
    const name=option.querySelector('.model-name'),size=option.querySelector('.model-size')
    const before=size.getBoundingClientRect()
    name.textContent='Long Model '.repeat(50)
    const after=size.getBoundingClientRect()
    return getComputedStyle(name).textOverflow==='ellipsis' && name.scrollWidth>name.clientWidth &&
      size.scrollWidth<=size.clientWidth && after.right<=innerWidth && before.right===after.right &&
      name.getBoundingClientRect().right<=after.left
  }))
  await page.setViewportSize({width:1100,height:840})
  {
  const qwen=page.locator('.model-option:has(input[value="qwen"])')
  await page.mouse.move(0,0)
  await page.evaluate(()=>{document.activeElement.blur();window.TabDictationLocations.unload=async()=>window.released=true})
  assert.equal(await qwen.locator('.model-action').isVisible(),false)
  await qwen.locator('.model-size').hover()
  await qwen.getByRole('button',{name:'释放'}).click()
  await qwen.getByRole('button',{name:'删除'}).waitFor()
  assert.equal(await qwen.locator('.model-action').count(),1)
  assert.equal(await page.evaluate(()=>!!window.removed),false)
  }
  await option.locator('input').focus()
  const remove=option.getByRole('button',{name:'删除'})
  await remove.hover()
  assert.match(await option.innerText(),/保留勾选.*自动重新下载/)
  page.once('dialog',dialog=>dialog.accept())
  await remove.click()
  await option.locator('.model-icon[aria-label="未下载 · 未加载"]').waitFor()
  assert.doesNotMatch(await option.innerText(),/未下载|未加载/)
  assert.equal(await option.locator('input').isChecked(),state)
  await page.keyboard.press('Escape')
  await page.locator('#capability-trigger').click()
  assert.equal(await page.locator('#capability-list input:disabled').count(),4)
  await page.locator('#capability-script').uncheck()
  assert.match(await page.locator('#capability-trigger').textContent(),/关闭/)
  await page.locator('#connection-status').click()
  await page.waitForFunction(()=>document.querySelector('#typed-status').textContent.includes('勾选'))
  assert.ok(await typed.isDisabled())
  await page.keyboard.press('Escape')
  await page.locator('#capability-trigger').click()
  await page.locator('#capability-script').check()
  await page.locator('#capability-trigger').click()
  for(const id of ['words-rule','sleep-mode','name-style','reply-mode','reply-priority','polish-range']){
    if(id==='words-rule')await page.locator('#words-config').click()
    const trigger=page.locator('#'+id+'-trigger'), menu=page.locator('#'+id+'-menu')
    await trigger.click()
    assert.equal(await menu.locator('input').count(),0)
    await menu.locator('[role=option]').nth(1).click()
    assert.equal(await page.locator('#'+id).evaluate(el=>el.selectedIndex),1)
    await trigger.click()
    await menu.locator('[role=option]').first().click()
    if(id==='words-rule')await page.locator('#words-close').click()
  }
  const asrMenu = page.locator('#asr-model-menu')
  assert.ok(await asrMenu.isHidden())
  await page.locator('#asr-model-trigger').click()

  const large=asrMenu.locator('tr').filter({hasText:'Qwen3-ASR 1.7B'})
  assert.equal(await large.locator('input').count(),0)
  await large.getByRole('button',{name:'配置 Qwen3-ASR 1.7B API'}).click()
  assert.equal(await page.locator('#provider-model').inputValue(),'Qwen/Qwen3-ASR-1.7B')
  assert.equal(await page.locator('#provider-consent').isChecked(),false)
  await page.locator('#provider-cancel').click()
  await page.locator('#asr-model-trigger').click()
  for(const id of ['whisper-large-v3','whisper-large-v3-turbo','gpt-transcribe','whisper-1','Qwen/Qwen3-ASR-0.6B','Qwen/Qwen3-ASR-1.7B','FunAudioLLM/Fun-ASR-Nano-2512']){
    await asrMenu.getByText('查看预设').click()
    assert.ok(await page.getByRole('button',{name:/SenseVoice Large.*暂无公开权重/}).isDisabled())
    await page.locator('button.asr-preset[value="'+id+'"]').click()
    assert.equal(await page.locator('#provider-model').inputValue(),id)
    assert.equal(await page.locator('#provider-url').inputValue(),id.startsWith('whisper-large-')
      ?'https://api.groq.com/openai/v1/audio/transcriptions'
      :['whisper-1','gpt-transcribe'].includes(id)?'https://api.openai.com/v1/audio/transcriptions':'')
    assert.equal(await page.locator('#provider-consent').isChecked(),false)
    assert.equal(await page.locator('#provider-key').inputValue(),'')
    if(id==='whisper-1'){
      assert.match(await page.locator('#provider-warning').innerText(),/2027-02-26/)
      await page.locator('#provider-key').fill('synthetic-only')
      await page.locator('#provider-consent').check()
      await page.locator('#provider-url').fill('https://transcription.example.org/audio/transcriptions')
      assert.equal(await page.locator('#provider-key').inputValue(),'')
      assert.equal(await page.locator('#provider-consent').isChecked(),false)
    }
    await page.locator('#provider-cancel').click()
    assert.equal(await page.locator('#asr-model').inputValue(),'auto')
    await page.locator('#asr-model-trigger').click()
  }
  const qwen = asrMenu.locator('input[value="qwen"]')
  const lite = asrMenu.locator('input[value="lite"]')
  assert.ok(await qwen.isChecked() && await lite.isChecked())
  const onlyLite = asrMenu.locator('button[value="lite"]')
  await onlyLite.click()
  assert.ok(await asrMenu.isHidden())
  assert.equal(await page.locator('#asr-model').inputValue(),'lite')
  await page.locator('#asr-model-trigger').click()
  assert.ok(!await qwen.isChecked() && await lite.isChecked())
  await qwen.check()
  assert.ok(await asrMenu.isVisible())
  await qwen.uncheck()
  assert.equal(await page.locator('#asr-model').inputValue(),'lite')
  assert.ok(await lite.isEnabled())
  await lite.uncheck()
  assert.ok(!await page.locator('#asr-enabled').isChecked())
  await lite.check()
  assert.ok(await page.locator('#asr-enabled').isChecked())
  await qwen.check()
  assert.equal(await page.locator('#asr-model').inputValue(),'auto')
  assert.equal(await asrMenu.locator('th[data-place=api]').count(),0)
  await asrMenu.locator('[data-destination=byok]').click()
  await page.locator('#provider-cancel').click()
  assert.equal(await page.locator('#asr-model').inputValue(),'auto')
  await page.locator('#asr-model-trigger').click()
  for(const [model,label] of [['SyntheticASR','SyntheticASR'],['Qwen/Qwen3-ASR-0.6B','Qwen3-ASR 0.6B'],['Qwen/Qwen3-ASR-1.7B','Qwen3-ASR 1.7B']]){
    await asrMenu.locator('[data-destination=byok]').click()
    await page.locator('#provider-url').fill('https://transcription.example.org/audio/transcriptions')
    await page.locator('#provider-model').fill(model)
    await page.locator('#provider-key').fill('single-session-token')
    await page.locator('#provider-consent').check()
    await page.locator('#provider-apply').click()
    await page.locator('#asr-model-trigger').click()
    await asrMenu.locator('td[data-place=api] input').waitFor({timeout:3500})
    assert.equal(await asrMenu.locator('th[data-place=api]').count(),1)
    assert.equal(await asrMenu.locator('tr:has(td[data-place=api] input) th').innerText(),label)
    await qwen.check()
    await lite.check()
    await asrMenu.locator('td[data-place=api] input').click()
    assert.equal(await page.locator('#asr-model').inputValue(),'auto')
    assert.equal(await asrMenu.locator('th[data-place=api]').count(),0)
  }
  await page.keyboard.press('Escape')
  await page.locator('#words-config').click()
  await page.locator('#speaker-model-trigger').click()
  const cam = page.locator('#speaker-model-menu input[value="campp"]')
  await cam.check()
  assert.ok(await page.locator('#speaker-filter').isChecked())
  assert.ok(await page.locator('#speaker-path').isVisible())
  await cam.uncheck()
  assert.ok(!await page.locator('#speaker-filter').isChecked())
  assert.ok(!await page.locator('#speaker-path').isVisible())
  await page.keyboard.press('Escape')
  await page.locator('#words-close').click()
  await page.locator('#sleep-config').click()
  await page.locator('#wake-filter').check()
  await page.locator('#sleep-close').click()
  assert.ok(await page.locator('#wake-enabled').isChecked())
  await page.locator('#wake-enabled').uncheck()
  assert.equal(await page.locator('#wake-filter').isChecked(),false)
  assert.equal(await page.locator('#auto-input').isChecked(),true)
  assert.equal(await page.locator('#send-delay').inputValue(),'1500')
  await page.locator('#auto-input').uncheck()
  assert.ok(await page.locator('#local-polish').isDisabled())
  await page.locator('#auto-input').check()
  await page.locator('#polish-model-trigger').click()
  const apiRow=page.locator('#polish-model-menu .model-option:has(input[value=api])')
  const polishMenu=page.locator('#polish-model-menu')
  await polishMenu.locator('thead th').first().waitFor({timeout:3500})
  assert.deepEqual(await polishMenu.locator('thead th').allTextContents(),['模型','浏览器'])
  assert.equal(await polishMenu.locator('tbody th').textContent(),'Gemini Nano')
  assert.doesNotMatch(await polishMenu.locator('tbody td').innerText(),/Gemini Nano/)
  assert.equal(await page.evaluate(()=>window.nanoStarts),0)
  await polishMenu.locator('.model-only[value=browser]').click()
  assert.equal(await page.evaluate(()=>window.nanoStarts),1)
  assert.ok(await page.locator('#polish-enabled').isChecked())
  assert.equal(await page.locator('#polish-model').inputValue(),'browser')
  assert.equal(calls.length,0)
  await page.locator('#polish-enabled').uncheck()
  await page.locator('#polish-model-trigger').click()
  await polishMenu.locator('[data-destination=api]').click()
  assert.ok(await page.locator('#polish-config').isVisible())
  assert.equal(await page.locator('#polish-enabled').isChecked(),false)
  assert.ok(await page.locator('#polish-url').isVisible())
  assert.equal(calls.length,0)
  await page.locator('#polish-config > button').click()
  await page.locator('#toggle').click()
  await page.waitForFunction(()=>document.body.dataset.mode==='waiting')
  const log = async (text,id,overrides={}) => page.evaluate(({text,id,overrides})=>{
    window.fakeSocket.push({type:'log',target:id,start:Date.now(),version:1,sentences:[text],
      delivered:text,reason:'written',text,field:'textarea',site:'example.test',origin:'https://example.test',tab:'a'.repeat(16),
      page:'b'.repeat(32),finalized:1,done:true,context:['Otoji','person@example.test'],...overrides})
  },{text,id,overrides})
  await log('开始听写','off')
  assert.equal(calls.length,0)
  await page.locator('.polish-heading').click()
  await page.locator('#polish-url').fill('https://other.invalid/polish')
  await page.locator('#polish-token').fill(token)
  await page.locator('#polish-toggle').click()
  assert.equal(await page.evaluate(()=>window.online),false)
  await page.locator('#polish-url').fill(endpoint)
  await page.locator('#polish-toggle').click()
  assert.equal(await page.evaluate(()=>window.online),true)
  assert.ok(await page.locator('#polish-enabled').isChecked())
  assert.equal(await page.locator('#polish-token').inputValue(),'')
  assert.equal(await page.locator('.polish-live').isVisible(),true)
  await page.locator('#polish-model-trigger').click()
  await apiRow.waitFor({timeout:3500})
  assert.equal(await polishMenu.locator('th[data-place=api]').count(),1)
  assert.doesNotMatch(await apiRow.innerText(),/DeepSeek/)
  await apiRow.getByRole('button',{name:'测试'}).click()
  await apiRow.locator('.model-icon[data-state=cloud]').waitFor()
  assert.equal(calls.length,0)
  await page.keyboard.press('Escape')
  await log('这句话没有目标','orphan',{reason:'no-target',delivered:'',site:'',tab:'',field:'',page:''})
  await log('打开欧头吉','1'.repeat(32))
  const polishTrigger=page.locator('#polish-model-trigger')
  try {
    await polishTrigger.locator('.model-icon[data-state=running]').waitFor({timeout:3500})
    assert.match(await polishTrigger.innerText(),/DeepSeek V4.1 Flash/)
    await polishTrigger.click()
    await apiRow.locator('.model-icon[data-state=running]').waitFor({timeout:3500})
    assert.match(await apiRow.locator('.model-icon').getAttribute('aria-label'),/DeepSeek V4.1 Flash.*运行中/)
    assert.equal(await polishMenu.locator('.model-icon[data-state=running]').count(),1)
  } finally {releaseFirst()}
  await apiRow.locator('.model-icon[data-state=cloud]').waitFor({timeout:3500})
  await polishTrigger.locator('.model-icon[data-state=running]').waitFor({state:'detached'})
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>document.querySelector('#notes').value.includes('打开欧头吉'))
  const notes=page.locator('#notes')
  assert.ok(!(await notes.inputValue()).includes('\n'))
  await notes.fill('手动笔记。')
  await page.locator('#notes-originals').click()
  const journal=page.locator('#notes-journal textarea')
  assert.equal(await journal.evaluate(el=>el.readOnly),true)
  assert.match(await journal.inputValue(),/打开欧头吉/)
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>localStorage.getItem('otoji.notes.v1')),'手动笔记。')
  await page.locator('#notes-mode').click()
  await page.locator('.polish-text').first().waitFor()
  await log('查看词表','two',{tab:'e'.repeat(16),page:'f'.repeat(32)})
  await log('切到另一页','three',{tab:'c'.repeat(16),page:'d'.repeat(32),site:'other.example',origin:'https://other.example'})
  await log('编辑器限制了字数','short',{delivered:'编辑器'})
  await page.waitForFunction(()=>document.querySelectorAll('.polish-text').length===3)
  assert.ok((await notes.inputValue()).startsWith('手动笔记。查看词表'))
  assert.equal(calls.length,3)
  assert.match(routes[0],/^[a-f0-9]{32}$/)
  assert.equal(routes[0],routes[calls.findIndex(c=>c.text==='查看词表')])
  assert.notEqual(routes[0],routes[calls.findIndex(c=>c.text==='切到另一页')])
  assert.match(await page.locator('.polish-cache').first().innerText(),/缓存 256\/400 tokens/)
  const candidates=await page.evaluate(()=>window.candidates)
  assert.equal(candidates.length,1)
  assert.equal(candidates[0].mode,'cloud')
  assert.equal(candidates[0].text,'打开Otoji。')
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent('tab-dictation:receipt',
    {detail:JSON.stringify({target:'1'.repeat(32),index:0,result:'clicked',mode:'cloud'})})))
  assert.match(await page.locator('.log-dispatch').innerText(),/已点击发送/)
  await page.evaluate(()=>document.dispatchEvent(new CustomEvent('tab-dictation:receipt',
    {detail:JSON.stringify({target:'two',index:0,result:'interrupted',mode:'cloud'})})))
  assert.match(await page.locator('.log-segment').filter({hasText:'查看词表'}).locator('.log-dispatch').innerText(),
    /焦点确认中断，已取消自动发送/)
  assert.equal(await page.locator('.log-dispatch').filter({hasText:'已点击发送'}).count(),1)
  assert.deepEqual(calls.find(c=>c.text==='查看词表').history,[{user:'打开欧头吉',assistant:'打开Otoji。'}])
  assert.deepEqual(calls.find(c=>c.text==='切到另一页').history,[])
  assert.deepEqual(calls[0].context,['Otoji'])
  assert.doesNotMatch(JSON.stringify(calls),/example|编辑器|这句话|开始听写/)
  await page.locator('.polish-copy').first().click()
  await page.locator('.log-copy').nth(2).click()
  assert.deepEqual(await page.evaluate(()=>window.copies),['打开Otoji。','打开欧头吉'])
  assert.equal(await page.locator('#test').inputValue(),'')
  assert.equal(await page.locator('#log-count').innerText(),'6 句')
  for (const width of [1100,375]) {
    await page.setViewportSize({width,height:840})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth &&
      document.body.scrollHeight <= innerHeight && document.querySelector('#toggle').getBoundingClientRect().bottom <= innerHeight))
    if (process.argv.includes('--capture')) {
      mkdirSync('.run',{recursive:true})
      await page.screenshot({path:'.run/journal-'+width+'.png',fullPage:true})
    }
  }
  await page.locator('#log-clear').click()
  assert.equal(await page.evaluate(()=>localStorage.getItem('otoji.notes.v1')),null)
  assert.equal(await page.evaluate(()=>localStorage.getItem('otoji.notes.originals.v1')),null)
  assert.equal(await page.locator('.log-segment').count(),0)
  await log('清空后重新开始','again')
  await page.locator('.polish-text').first().waitFor()
  assert.deepEqual(calls.at(-1).history,[])
  assert.notEqual(routes.at(-1),routes[0])
  page.setDefaultTimeout(6500)
  await log('Yeah. The. Yeah. 嗯。Yeah. Keep this sentence.','noise',{reason:'no-target',delivered:''})
  await page.waitForFunction(()=>document.querySelector('#notes').value.includes('Keep this sentence.'))
  assert.doesNotMatch(await notes.inputValue(),/Yeah/)
  assert.match(await page.locator('#log-list').textContent(),/Yeah/)
  await page.locator('#notes-auto').uncheck()
  assert.match(await notes.inputValue(),/Yeah/)
  await page.locator('#notes-auto').check()
  assert.doesNotMatch(await notes.inputValue(),/Yeah/)
  await page.keyboard.press('Escape')
  if(!await notes.isVisible())await page.locator('#notes-mode').click()
  await notes.fill('手写笔记。')
  await notes.evaluate(el=>el.setSelectionRange(1,3))
  const incoming=(text,version)=>log(text,'late-revision',{version,start:1,delivered:'',reason:'no-target'})
  await incoming('原句。',1)
  assert.equal(await notes.inputValue(),'手写笔记。原句。')
  assert.deepEqual(await notes.evaluate(el=>[el.selectionStart,el.selectionEnd]),[1,3])
  await notes.evaluate(el=>el.setSelectionRange(5,6))
  await page.keyboard.insertText('改')
  await incoming('完整修订。',2)
  await incoming('完整修订。',3)
  assert.equal(await notes.inputValue(),'手写笔记。改句。完整修订。')
  await incoming('最终版本。',4)
  assert.equal(await notes.inputValue(),'手写笔记。改句。最终版本。')
  await page.locator('#toggle').click()
  assert.equal(await page.evaluate(()=>window.testTrack.readyState),'ended')
  assert.equal(await page.locator('.polish-live').isVisible(),false)
  assert.equal(await page.locator('#polish-token').inputValue(),'')
  assert.equal(await page.locator('#polish-toggle').getAttribute('aria-pressed'),'false')
  await notes.fill('Yeah. The. Yeah. 嗯。Yeah. Keep this sentence.')
  const stored=await notes.inputValue()
  await page.reload()
  await page.waitForFunction(value=>document.getElementById('notes')?.value===value,stored)
  await page.locator('#notes-filter').click()
  await page.locator('#notes-clean').click()
  assert.equal(await notes.inputValue(),'Keep this sentence.')
  await notes.press('Control+z')
  assert.equal(await notes.inputValue(),stored)
  assert.deepEqual(errors,[])
  assert.deepEqual(site.unexpected,[])
  console.log('Dashboard, mobile layout, explicit consent, cross-tab same-origin history, both copy controls, clear and stop passed')
} finally {
  site.close()
  await browser.close()
}
