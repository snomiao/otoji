// Run against tests/fixture_server.py on loopback. This test always uses a
// new, temporary Chromium profile, a real script manager and synthetic audio.
import { chromium } from 'playwright-core'
import {serveSite, mockWorker} from './site.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
const manager = resolve(process.env.VM_DIR || '.run/vm')
assert.equal(JSON.parse(readFileSync(resolve(manager, 'manifest.json'))).manifest_version, 3)
const site = process.argv.includes('--site') ? await serveSite() : null
const root = site?.root || 'http://127.0.0.1:17862/'
const dev = !site && !process.argv.includes('--stable')
const screenshot = process.argv.includes('--capture')
const proofread = process.argv.includes('--polish')
const chromiumPath = process.env.CHROME_PATH || chromium.executablePath()
const context = await chromium.launchPersistentContext('', {
  headless: true, executablePath: chromiumPath, viewport:{width:1100,height:780},
  locale: 'en-US', timeout: 35000,
  // Limit background activity in a new extension profile. Synthetic sites
  // and the Worker are intercepted by Playwright before any DNS lookup.
  args:['--headless=new','--disable-gpu','--disable-component-update','--disable-background-networking',
    '--renderer-process-limit=4','--disk-cache-size=8388608',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-extensions-except=' + manager, '--load-extension=' + manager,
    '--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows','--no-first-run']
})
const messages = []
context.on('page', p => {
  p.on('pageerror', e => messages.push(String(e)))
  p.on('console', e => { if (['warning','error'].includes(e.type())) messages.push(e.text().slice(0, 230)) })
})
const shot = async (p, name) => {
  if (!screenshot) return
  mkdirSync('.run', {recursive:true})
  await p.screenshot({path:'.run/' + name + '.png', fullPage:true})
}
async function focus(p, css) {
  await p.bringToFront()
  await p.locator(css).focus()
  await p.waitForFunction(id => document.hasFocus() && !document.hidden && document.activeElement.matches(id), css)
}
const inspectors = new WeakMap()
async function tree(page) {
  // Inspect only the badge. Pulling a thousand-row page repeatedly through
  // CDP would distort timing when testing the viewport observer.
  if (!inspectors.has(page)) inspectors.set(page, await context.newCDPSession(page))
  const session = inspectors.get(page)
  const {root} = await session.send('DOM.getDocument', {depth:2, pierce:true})
  const hosts = root.children.at(-1).children.filter(n=>n.localName === 'div')
  const nodes = await Promise.all(hosts.map(host=>
    session.send('DOM.describeNode', {nodeId:host.nodeId,depth:-1,pierce:true}).catch(()=>null)))
  return JSON.stringify(nodes)
}
async function until(fn, message, timeout=14000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await fn()) return
    await delay(100)
  }
  throw new Error(message)
}
try {
  if (site) await context.route(root+'worker.js', r=>r.fulfill({contentType:'text/javascript', body:mockWorker}))
  // Route every request to the test Worker locally. No Cloudflare account,
  // external service or real credential is used by this test.
  const calls = []
  const token = randomBytes(32).toString('base64url')
  const endpoint = 'https://proofread.test-account.workers.dev/polish'
  await context.route('https://*.workers.dev/**', route => {
    const request = route.request()
    const headers = {
      'Access-Control-Allow-Origin':new URL(root).origin,
      'Access-Control-Allow-Headers':'Authorization, Content-Type, X-Session-Affinity',
      'Access-Control-Allow-Methods':'POST'
    }
    if (request.method() === 'OPTIONS') return route.fulfill({status:204,headers})
    if (request.url() !== endpoint || request.headers().authorization !== 'Bearer ' + token)
      return route.fulfill({status:403,headers})
    const body = request.postDataJSON()
    calls.push(body)
    return route.fulfill({status:200,headers,json:{text:body.text + '!'}})
  })
  const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout:15000})
  const control = context.pages()[0]
  await control.goto('chrome://extensions/?id=' + new URL(sw.url()).host)
  const allow = control.getByRole('button',{name:/Allow User Scripts/i})
  if (!await sw.evaluate(() => !!chrome.userScripts)) {
    if (await allow.getAttribute('aria-pressed') !== 'true') await allow.click()
    await until(() => sw.evaluate(() => !!chrome.userScripts),'test profile did not enable user scripts')
  }
  // Wait for the MV3 service worker to accept calls before opening the
  // confirmation page in this new profile.
  await until(() => sw.evaluate(async () => {
    try { await chrome.userScripts.getScripts(); return true } catch { return false }
  }), 'manager permission not ready')
  const install = await context.newPage()
  if (!control.isClosed()) await control.close()
  await install.goto(root)
  await install.waitForLoadState('networkidle')
  await shot(install,'setup')
  await install.locator(dev ? '#dev' : '#install').click()
  await until(()=>context.pages().some(p => p.url().includes('/confirm/')), 'missing extension confirmation',45000)
  const prompt = context.pages().find(p=>p.url().includes('/confirm/'))
  await prompt.getByRole('button',{name:/^Install\b/}).click({timeout:9000})
  await until(async()=>prompt.isClosed() || !prompt.url().includes('/confirm/') ||
    !await prompt.getByRole('button',{name:/^Install\b/}).isEnabled().catch(()=>false) ||
    await prompt.getByText(/installed successfully|script installed/i).count() > 0, 'script manager did not finish installation', 5000)
    .catch(async()=>{console.log('Manager status', (await prompt.locator('body').ariaSnapshot()).slice(0,780))})
  await delay(650)
  console.log('Installed',site?'browser-only installer':dev?'dev loader':'standalone script')
  async function newPage() {
    const p = await context.newPage()
    const client = await context.newCDPSession(p)
    client.on('Runtime.exceptionThrown', evt=>messages.push((evt.exceptionDetails.exception?.description || evt.exceptionDetails.text).slice(0,320)))
    client.on('Runtime.consoleAPICalled', evt=>{
      if (['warning','error'].includes(evt.type)) messages.push(String(evt.args[0]?.value).slice(0,200))
    })
    await client.send('Runtime.enable')
    await client.send('Emulation.setFocusEmulationEnabled',{enabled:false})
    return p
  }
  const hub = await newPage()
  for (const p of [install, prompt]) if (!p.isClosed()) await p.close().catch(()=>{})
  if (site) hub.on('websocket', socket => site.unexpected.push(socket.url()))
  await hub.addInitScript(() => {
    let generator, ctx
    window.micRequests = 0
    // Don't alter the operator's clipboard during an automated copy test.
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async value=>{ window.copied = value }
    }})
    window.confirmations = []
    document.addEventListener('tab-dictation:request', e=>{
      const {headers, ticket, path} = JSON.parse(e.detail)
      const age = Date.now() - Number(headers['X-TD-At'])
      document.addEventListener('tab-dictation.reply.' + ticket, event=>{
        const response = JSON.parse(event.detail)
        window.confirmations.push([age, path, headers['X-TD-Target']?.slice(0,6), response.status,
          response.body?.version, response.body?.closed, response.body?.done])
        if (window.confirmations.length > 12) window.confirmations.shift()
      },{once:true})
    },true)
    window.frameStats = {sent:0, audible:0, last:0, maxDelay:0}
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function(data) {
      if (data instanceof ArrayBuffer) {
        const view = new DataView(data)
        const stamp = view.getFloat64(0, true)
        window.frameStats.sent++
        if (Math.abs(view.getInt16(8, true)) > 500) window.frameStats.audible++
        window.frameStats.last = Math.round(stamp)
        window.frameStats.maxDelay = Math.max(window.frameStats.maxDelay, Math.round(Date.now() - stamp))
      }
      return send.call(this,data)
    }
    window.synthetic = value => { generator.offset.value = value }
    const permission = window.artificialPermission = new EventTarget()
    permission.state = 'granted'
    const query = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = async opts => opts.name === 'microphone' ? permission : query(opts)
    navigator.mediaDevices.getUserMedia = async options => {
      ++window.micRequests
      window.requestedAudio = options.audio
      ctx = new AudioContext({sampleRate:48000})
      const output = ctx.createMediaStreamDestination()
      generator = ctx.createConstantSource()
      generator.offset.value = 0
      generator.connect(output)
      generator.start()
      await ctx.resume()
      const stream = output.stream
      const track = window.artificialTrack = stream.getAudioTracks()[0]
      let echo = true
      track.getCapabilities = () => ({echoCancellation:[true,'all']})
      track.getSettings = () => ({echoCancellation:echo})
      track.applyConstraints = async c => { echo = c.echoCancellation.exact }
      return stream
    }
  })
  await hub.goto(root)
  // MV3 script registration may complete just after the confirmation UI.
  // Refresh the previously opened page once, as a user would after installing.
  for (let i=0; i<3 && !await hub.locator('#toggle').isEnabled(); i++) {
    await delay(1200 * (i + 1))
    if (!await hub.locator('#toggle').isEnabled()) await hub.reload()
  }
  await until(()=>hub.locator('#toggle').isEnabled(),'installer did not register on microphone page')
  assert.equal(await hub.evaluate(()=>window.micRequests),0)
  await hub.locator('#words-config').click()
  await hub.locator('#words').fill('Otoji, Kaka, otoji')
  assert.equal(await hub.locator('#context').isChecked(),true)
  assert.equal(await hub.locator('#scope').inputValue(),'site')
  assert.equal(await hub.locator('#top').inputValue(),'128')
  assert.equal(await hub.locator('#install').textContent(),'重新安装脚本')
  await hub.locator('#scope').selectOption('viewport')
  await hub.locator('#words-close').click()
  assert.equal(await hub.locator('#polish-toggle').getAttribute('aria-pressed'),'false')
  if (proofread) {
    await hub.locator('.polish-heading').click()
    await hub.locator('#polish-url').fill(endpoint)
    await hub.locator('#polish-token').fill(token)
    await hub.locator('#polish-toggle').click()
    assert.equal(await hub.locator('#polish-toggle').getAttribute('aria-pressed'),'true')
    assert.equal(await hub.locator('#polish-token').inputValue(),'')
  }
  await shot(hub, 'ready')
  await hub.locator('#toggle').click()
  await until(()=>hub.evaluate(()=>document.body.dataset.mode==='waiting'), 'microphone did not start')
  assert.equal(await hub.evaluate(()=>window.requestedAudio.echoCancellation),true)
  assert.match(await hub.locator('#echo').innerText(),/全部输出/)
  console.log('Microphone only on explicit click, all-output echo cancellation checked')
  const journal = hub.locator('#log-list')
  const entries = journal.locator('.log-segment')
  const orphan = entries.filter({hasText:'未投递'})
  const voice = value => hub.evaluate(v=>window.synthetic(v),value)
  await voice(.25)
  await delay(650)
  await voice(0)
  await until(async()=> (await orphan.innerText().catch(()=>'' )).includes('Alpha done'),
    'unassigned speech did not reach the private journal')
  assert.equal(await orphan.locator('.log-destination').innerText(), '无目标')
  await orphan.locator('.log-copy').first().click()
  await until(()=>hub.evaluate(()=>window.copied==='Alpha done'),'copy did not preserve the original sentence')
  assert.equal(calls.length,0)
  console.log('Log-only utterance with no destination, per-sentence clipboard copy')
  await context.route('https://*.invalid/**', r => r.fulfill({
    status:200, contentType:'text/html; charset=utf-8',
    headers: {'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"},
    body:new URL(r.request().url()).pathname === '/other' ?
      '<h1>NimbusRaven NimbusRaven</h1><textarea id="other"></textarea>' :
      '<!doctype html><meta charset=utf-8><h1>FjordZebra</h1><p>Test Hello Windows 学院 输入 語音 學院 測試</p><p hidden>HiddenZebra</p><p>張凌嶸</p>' +
      '<button id=icon aria-label="AstraPeony" aria-description="UlmoDrift">+</button>' +
      '<button aria-labelledby="name-ref">?</button><span style="position:absolute;left:-9000px" id="name-ref">RavenQuill</span>' +
      '<button hidden aria-label="HiddenUnicorn">!</button><input type=password aria-label="SecretZebra">' +
      '<span data-private><span id=private-name>SecretMarble</span><button aria-label="SecretAzure">!</button></span>' +
      '<button aria-labelledby="private-name">?</button><input id=description aria-description="Verification code">' +
      '<textarea id="draft">Before X after</textarea><input id="other"><input id="limited" maxlength="3">' +
      '<input type=password id=pw><input autocomplete="one-time-code" id=otp>' +
      '<input autocomplete="cc-number" id=card><input readonly id=ro>' +
      '<input style="opacity:0" id=ghost><input style="position:fixed;top:2000px" id=offscreen>' +
      '<label id="secret">Payment PIN</label><input id="labelled" aria-labelledby="secret">' +
      '<input style="clip-path:inset(100%)" id="clipped"><div data-no-dictation><input id=excluded></div>' +
      '<div id=rich contenteditable=true><strong>保留</strong>正文</div>' +
      '<button id=under style="position:fixed;bottom:57px;right:16px;width:300px;height:36px">Test</button>'
  }))
  const a = await newPage()
  await a.goto('https://one.invalid/')
  const b = await newPage()
  await b.goto('https://two.invalid/')
  await focus(a,'#draft')
  await a.locator('#draft').evaluate(el=>el.setSelectionRange(7,8))
  if(screenshot) {
    await delay(850)
    await shot(a,'first')
  }
  await until(async()=> (await tree(a)).includes('FjordZebra'), 'no active hotwords or no badge',45000)
  if (dev) {
    // Keep an object reference in the target document. A page navigation
    // would lose the reference, and an in-place no-op would leave it attached.
    await a.evaluate(() => {
      window.previousBadge = document.documentElement.querySelector(':scope > div')
      if (!window.previousBadge) throw new Error('Missing initial badge')
    })
    await hub.evaluate(() => {
      document.dispatchEvent(new CustomEvent('tab-dictation:update', {detail:JSON.stringify({
        revision:String(Date.now()), files:['client.user.js']
      })}))
    })
    await until(async()=>await a.evaluate(()=>!!window.previousBadge && !window.previousBadge.isConnected &&
      document.documentElement.querySelectorAll(':scope > div').length === 1) &&
      (await tree(a)).includes('FjordZebra'), 'new client did not replace the old badge in place')
    assert.deepEqual(await a.locator('#draft').evaluate(el=>
      [el.value,el.selectionStart,el.selectionEnd,el === document.activeElement]),['Before X after',7,8,true])
    assert.equal(await hub.evaluate(()=>window.micRequests),1)
    console.log('Live client replacement retained the document, draft, selection, focus and microphone')
  }
  let view = await tree(a)
  assert.ok(view.includes('Otoji') && view.includes('Kaka') && view.includes('張凌嶸') && !view.includes('HiddenZebra'))
  for (const name of ['AstraPeony','RavenQuill','UlmoDrift']) assert.ok(view.includes(name),'missing ARIA term ' + name)
  for (const hidden of ['SecretZebra','HiddenUnicorn','SecretMarble','SecretAzure']) assert.ok(!view.includes(hidden),'sensitive label ' + hidden)
  for(const common of ['Test','Hello','Windows','学院','输入','語音','學院','測試']) {
    assert.ok(!view.includes('"nodeValue":"' + common + '"'), 'common term should not be included: '+common)
  }
  await a.mouse.click(1050,749)
  assert.equal(await a.evaluate(()=>document.activeElement.id),'draft')
  assert.ok((await tree(a)).includes('aria-expanded","true'))
  await shot(a, 'debug')
  await a.mouse.click(1050,749)
  // A reconnect may group several additions into one toast. Require the
  // exact term in the additions, independent of its position in the list.
  const added = async word => [...(await tree(a)).matchAll(/"nodeValue":"热词\s*＋([^"－]+)(?=－|")/gu)]
    .some(match=>match[1].split(/[、\s]/u).includes(word))
  await a.locator('#icon').evaluate(el=>el.setAttribute('aria-label','ZinniaMoss'))
  await until(()=>added('ZinniaMoss'),'label mutation did not refresh the list')
  await a.locator('h1').evaluate(el=>{el.textContent='NimbusZebra'})
  await until(()=>added('NimbusZebra'), 'missing hotword change toast')
  assert.equal(await a.evaluate(()=>document.elementFromPoint(1030,706).id),'under')
  await shot(a,'toast')
  await a.evaluate(() => {
    const container = document.createElement('section')
    container.style.cssText = 'overflow:auto;height:42px'
    container.innerHTML = '<p>TopNimbus</p>' + '<p>hello</p>'.repeat(1010) + '<p>DeepNimbus</p>'
    container.id = 'scroll-test'
    document.body.appendChild(container)
  })
  await until(async()=> (await tree(a)).includes('TopNimbus'), 'newly visible terms not observed')
  assert.ok(!(await tree(a)).includes('DeepNimbus'))
  await a.locator('#scroll-test').evaluate(el=>{el.scrollTop=el.scrollHeight})
  await until(async()=> (await tree(a)).includes('DeepNimbus'), 'long scroller missed visible term')
  await a.locator('#scroll-test').evaluate(el=>el.remove())
  console.log('CSP site, custom and visible-only terms, live observer, click-through toast, focus-preserving badge')
  const play = value => hub.evaluate(v=>window.synthetic(v),value)
  await play(.25)
  await until(async()=> (await a.locator('#draft').inputValue()).includes('Alpha'),'no first partial')
  await play(0)
  await delay(50)
  await focus(b,'#other')
  await until(async()=>(await tree(b)).includes('Otoji'),'missing second target')
  await play(-.25)
  await until(async()=> (await b.locator('#other').inputValue()).includes('Beta'), 'no second partial')
  await play(0)
  await until(async()=> (await b.locator('#other').inputValue())==='Beta done','second result mismatch')
  assert.ok(!(await a.locator('#draft').inputValue()).includes('Beta'))
  await focus(a,'#draft')
  await until(async()=> (await a.locator('#draft').inputValue())==='Before Alpha done after',
              'late revision did not return to the original selection')
  for (const [site,expected] of [['one.invalid','Alpha done'], ['two.invalid','Beta done']]) {
    const segment = entries.filter({hasText:site}).filter({hasText:expected}).first()
    await until(async()=>await segment.locator('.log-status').textContent({timeout:900}).catch(()=>'') === '已写入',
      'no write acknowledgement for '+site)
    assert.match(await segment.locator('.log-destination').innerText(), /Tab [0-9a-f]{8}/)
  }
  assert.doesNotMatch(await journal.innerText(),/Before X|Before Alpha| after/)
  if (proofread) {
    await until(async()=>await journal.locator('.polish-text').count() === 2,'missing proofreading suggestions')
    assert.deepEqual(calls.map(c=>c.text).sort(),['Alpha done','Beta done'])
    assert.ok(calls.every(c=>!c.history.length))
    assert.ok(calls.some(c=>c.context.includes('NimbusZebra')))
    assert.ok(calls.some(c=>c.context.includes('FjordZebra')))
    for (const item of calls) {
      assert.deepEqual(Object.keys(item).sort(),['context','history','text'])
      assert.doesNotMatch(JSON.stringify(item),/Otoji|Kaka|HiddenZebra|SecretZebra|SecretMarble|SecretAzure|\.invalid|Before X/)
    }
    console.log('Mock Worker received visible terms, isolated turns and verified final text only')
  }
  console.log('Two origins, two waveforms, late correction, selection and suffix preserved')
  await focus(a,'#limited')
  await until(async()=> (await tree(a)).includes('Otoji'),'no connection to short editor')
  await play(.24)
  await until(async()=> (await a.locator('#limited').inputValue()) === 'Alp', 'maxlength was not respected')
  await play(0)
  const short = entries.filter({hasText:'one.invalid'}).filter({hasText:'Alpha done'})
    .locator('.log-delivered').filter({hasText:/^Alp$/})
  await until(async()=> await short.count() === 1, 'journal did not show the accepted prefix')
  assert.equal(calls.length,proofread ? 2 : 0)
  console.log('Journal names both destinations and shows only the accepted ASR substring')
  for(const selector of ['#pw','#otp','#card','#ro','#ghost','#offscreen','#labelled','#description','#clipped','#excluded']) {
    await a.locator(selector).evaluate(el=>el.focus({preventScroll:true}))
    await delay(130)
    assert.ok(!(await tree(a)).includes('听写调试信息'), selector+' must not receive speech')
  }
  await focus(a,'#rich')
  await a.locator('#rich').evaluate(el=>window.getSelection().collapse(el,el.childNodes.length))
  await until(async()=> {
    const badge = await tree(a)
    return badge.includes('富文本') && badge.includes('Otoji')
  }, 'rich editor did not finish connecting')
  await play(.24)
  await until(async()=> (await a.locator('#rich').textContent()).includes('Alpha'), 'missing rich draft')
  await play(0)
  await until(async()=> (await a.locator('#rich').textContent())==='保留正文Alpha done','rich field lost content')
  assert.equal(await a.locator('#rich strong').innerText(),'保留')
  if (proofread) {
    await until(async()=>calls.length === 3, 'third complete sentence was not proofread')
    assert.deepEqual(calls[2].history,[{user:'Alpha done',assistant:'Alpha done!'}])
    console.log('Returning to the first document reuses only its own conversation')
  }
  await focus(a,'#other')
  await until(async()=> (await tree(a)).includes('Otoji'), 'other field was not connected')
  await play(.24)
  await until(async()=> (await a.locator('#other').inputValue()).includes('Alpha'),'no draft for edit')
  await play(0)
  await a.locator('#other').fill('manual edit')
  await delay(700)
  assert.equal(await a.locator('#other').inputValue(),'manual edit')
  console.log('Password, verification, payment, read-only and hidden exclusions, rich markup, manual edits')
  if (proofread) {
    // Explicitly limit the shortcut to our intercept-only, synthetic page.
    assert.equal(a.url(),'https://one.invalid/')
    await a.evaluate(()=>{
      if (location.href !== 'https://one.invalid/') throw Error('Unexpected chat fixture location')
      const form = document.createElement('form')
      form.innerHTML = '<textarea id="composer"></textarea><button type="button">Send</button>'
      const field = form.querySelector('textarea')
      window.testOutbox = []
      form.addEventListener('submit',event=>event.preventDefault())
      form.querySelector('button').addEventListener('click',()=>{
        window.testOutbox.push(field.value)
        field.value = ''
        field.dispatchEvent(new InputEvent('input',{bubbles:true}))
      })
      document.body.appendChild(form)
    })
    await focus(a,'#composer')
    await until(async()=> (await tree(a)).includes('Otoji'), 'test composer did not connect',45000)
    await a.keyboard.press('Control+Shift+Enter')
    await until(async()=> {
      const view = await tree(a)
      return view.includes('已锁定') && view.includes('Otoji')
    },'the test chat did not lock')
    await play(.25)
    await until(async()=> (await a.locator('#composer').inputValue()).includes('Alpha'),'missing locked draft')
    await play(0)
    await until(()=>a.evaluate(()=>window.testOutbox.length>0),'the mock chat did not receive a final suggestion')
    assert.deepEqual(await a.evaluate(()=>window.testOutbox),['Alpha done!'])
    await until(async()=>await hub.locator('.log-dispatch').filter({hasText:'已点击发送'}).count() === 1,
      'missing send receipt in the microphone journal')
    await a.keyboard.press('Escape')
    await until(async()=>!(await tree(a)).includes('已锁定'),'Escape did not release the lock')
    assert.equal(await a.locator('#composer').inputValue(),'')
    console.log('Trusted lock, full ASR receipt, isolated cloud suggestion and exactly one simulated send')
  }
  await hub.bringToFront()
  await hub.locator('#words-config').click()
  await hub.locator('#scope').selectOption('site')
  await hub.locator('#top').fill('1')
  await hub.locator('#top').blur()
  await hub.locator('#words-close').click()
  await a.locator('h1').evaluate(el=>{el.textContent='KestrelNimbus KestrelNimbus KestrelNimbus'})
  await focus(a,'#draft')
  await until(async()=> (await tree(a)).includes('KestrelNimbus ×3'),'term frequency missing')
  await b.goto('https://one.invalid/other')
  await focus(b,'#other')
  await until(async()=> (await tree(b)).includes('NimbusRaven ×2'),'current page did not take priority')
  assert.ok(!(await tree(b)).includes('KestrelNimbus ×3'), 'other page displaced the current term')
  await b.goto('https://two.invalid/other')
  await focus(b,'#other')
  await until(async()=> (await tree(b)).includes('NimbusRaven ×2'),'new origin did not get an independent ranking')
  assert.ok(!(await tree(b)).includes('KestrelNimbus'),'same-origin vocabulary crossed domains')
  console.log('Accessible names, label changes, same-origin frequency ranking and cross-origin isolation')
  await hub.bringToFront()
  await hub.locator('#words-config').click()
  await hub.locator('#scope').selectOption('page')
  await hub.locator('#top').fill('128')
  await hub.locator('#top').blur()
  await hub.locator('#words-close').click()
  await b.locator('h1').evaluate(el=>{
    el.textContent=Array.from({length:190},(_,i)=>
      'Zq'+String.fromCharCode(65+Math.floor(i/26),65+i%26)).join(' ')
  })
  await focus(b,'#other')
  await until(async()=>{
    const view=await tree(b)
    const total=Number(view.match(/已启用热词\s+(\d+)/)?.[1])
    return view.includes('Otoji') && view.includes('Kaka') && (site
      ? total === 128
      : total > 48 && total <= 128 && view.includes(' / 544 tokens'))
  },'expanded vocabulary or native prompt budget missing',30000)
  console.log('Expanded vocabulary and priority of custom words confirmed')
  // Chromium may restore Playwright's focus emulation after a process swap.
  // Finish this case explicitly before asserting a restart with no editor.
  await b.locator('#other').blur()
  await until(async()=>!(await tree(b)).includes('听写调试信息'),'last editor did not release')
  await hub.bringToFront()
  await hub.locator('#toggle').click()
  await until(()=>hub.evaluate(()=>window.artificialTrack.readyState==='ended'),'microphone not released')
  assert.ok(await entries.count() > 1)
  assert.equal(await hub.locator('#polish-toggle').getAttribute('aria-pressed'),'false')
  if (proofread) {
    const copy = entries.filter({hasText:'Beta done!'}).locator('.polish-copy').first()
    await copy.click()
    await until(()=>hub.evaluate(()=>window.copied==='Beta done!'),'polished sentence copy mismatch')
    await shot(hub,'proofread')
  } else assert.equal(calls.length,0)
  await hub.locator('#log-clear').click()
  assert.equal(await entries.count(),0)
  if (!site) await until(async()=> !(await (await fetch(root+'health')).json()).active, 'server retained microphone session')
  await hub.locator('#toggle').click()
  await until(()=>hub.evaluate(()=>document.body.dataset.mode==='waiting'),'restart failed')
  await hub.evaluate(()=>window.artificialTrack.dispatchEvent(new Event('ended')))
  await until(()=>hub.evaluate(()=>window.artificialTrack.readyState==='ended'),'disconnection did not stop mic')
  if (!site) await until(async()=> !(await (await fetch(root+'health')).json()).active, 'server did not release old session')
  await hub.locator('#toggle').click()
  await until(()=>hub.evaluate(()=>document.body.dataset.mode==='waiting'),'second restart failed')
  await hub.evaluate(()=> {
    window.artificialPermission.state = 'denied'
    window.artificialPermission.dispatchEvent(new Event('change'))
  })
  await until(()=>hub.evaluate(()=>window.artificialTrack.readyState==='ended'),'permission change did not stop mic')
  if (site) assert.deepEqual(site.unexpected, [])
  console.log('Mic stop, restart, device disconnection and permission revocation passed')
} catch (error) {
  console.error(messages.slice(-24))
  for(const p of context.pages().filter(p=>/^https?:/.test(p.url()))) {
    if(p.url().includes('.invalid')) console.error('badge text',
      [...(await tree(p)).matchAll(/"nodeValue":"([^"]+)"/g)].map(m=>m[1]).slice(0,16))
    console.error(p.url(),await p.evaluate(()=>[document.hasFocus(),document.hidden,document.activeElement.id,
      document.getElementById('state')?.textContent,document.getElementById('detail')?.textContent,
      document.querySelector('#draft')?.value,document.querySelector('#other')?.value,
      document.querySelector('#rich')?.innerHTML,window.frameStats,Date.now(),window.confirmations]))
  }
  throw error
} finally { site?.close(); await context.close() }
