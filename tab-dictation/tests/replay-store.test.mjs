import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const source = await readFile(new URL('../public/replay-store.js', import.meta.url), 'utf8')
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium']
  .find(path => path && existsSync(path))

test('replay storage in an isolated browser', { skip: !executablePath && 'Set CHROME_PATH' }, async t => {
  const browser = await chromium.launch({ executablePath, headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ timezoneId: 'Asia/Tokyo' })
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Replay</title>' }))
  async function tab() {
    const page = await context.newPage()
    await page.goto('https://replay.invalid/')
    // Use the temporary browser profile's private filesystem, never a real user folder.
    await page.evaluate(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory())
        .getDirectoryHandle('recordings', { create: true })
    })
    await page.addScriptTag({ content: source })
    return page
  }
  const page = await tab()
  const other = await tab()
  const midnight = Date.parse('2026-01-02T00:00:00+09:00')
  const ids = await Promise.all([page, other].map(p => p.evaluate(start =>
    OtojiReplayStore.put({ start, end: start + 200, blob: new Blob(['wave']) }), midnight - 100)))
  assert.notEqual(ids[0], ids[1])
  assert.deepEqual(await page.evaluate(() => OtojiReplayStore.days()), [
    { start: midnight - 86400000, duration: 200, size: 4 },
    { start: midnight, duration: 200, size: 4 },
  ])
  await assert.rejects(page.evaluate(id =>
    OtojiReplayStore.put({ id, start: 1, end: 2, blob: new Blob(['replacement']) }), ids[0]))
  assert.deepEqual(await page.evaluate(to => OtojiReplayStore.list(0, to), midnight - 100), [])
  assert.equal(await page.evaluate(async id => (await OtojiReplayStore.read(id)).text(), ids[0]), 'wave')
  const meta={start:midnight-100,end:midnight+100,model:'qwen',sourceKey:JSON.stringify(ids)}
  await other.evaluate(meta=>OtojiReplayStore.putReview({...meta,text:'Both sessions'}),meta)
  assert.deepEqual(await page.evaluate(()=>OtojiReplayStore.reviewed()),[meta])
  await other.close()

  const failed = await page.evaluate(async () => {
    const real = FileSystemFileHandle.prototype.createWritable
    FileSystemFileHandle.prototype.createWritable = async () => {
      const writer = await real.call(await (await showDirectoryPicker()).getFileHandle('unrelated', { create: true }))
      return writer
    }
    await OtojiReplayStore.bind()
    const status = await OtojiReplayStore.flush()
    FileSystemFileHandle.prototype.createWritable = real
    return status
  })
  assert.equal(failed.pending, 2)
  assert.ok(failed.error)
  const ready = await page.evaluate(async () => {
    await OtojiReplayStore.bind({ resume: true })
    return OtojiReplayStore.flush()
  })
  assert.equal(ready.pending, 0, ready.error)
  assert.equal(ready.folder, 'recordings')
  await page.evaluate(() => OtojiReplayStore.put({ id: '../unrelated', start: 1, end: 10, blob: new Blob(['clip']) }))
  await page.waitForFunction(async () => (await OtojiReplayStore.status()).pending === 0)
  await page.evaluate(() => OtojiReplayStore.unbind())
  assert.equal(await page.evaluate(async id => (await OtojiReplayStore.read(id)).text(), ids[1]), 'wave')
  await page.evaluate(() => OtojiReplayStore.remove('../unrelated'))
  assert.equal(await page.evaluate(async () => (await (await (await showDirectoryPicker())
    .getFileHandle('unrelated')).getFile()).text()), 'wave')
  await page.evaluate(id => OtojiReplayStore.remove(id), ids[0])
  assert.deepEqual(await page.evaluate(()=>OtojiReplayStore.reviewed()),[])
  await assert.rejects(page.evaluate(meta=>OtojiReplayStore.putReview({...meta,text:'Late result'}),meta))
  assert.deepEqual(await page.evaluate(()=>OtojiReplayStore.reviewed()),[])
  await page.evaluate(async () => {
    for await (const file of (await showDirectoryPicker()).values()) {
      if ((await file.getFile()).size !== 4 || file.name === 'unrelated') continue
      const writer = await file.createWritable()
      await writer.write('edit')
      await writer.close()
    }
  })
  await assert.rejects(page.evaluate(id => OtojiReplayStore.remove(id), ids[1]), /已变更/)
  assert.deepEqual(await page.evaluate(() => OtojiReplayStore.list()), [
    { id: ids[1], start: midnight - 100, end: midnight + 100, size: 4, external: true },
  ])
})

test('review on a local archive, with read-only history and overlapping deletion', {skip:!executablePath},async t=>{
  const browser=await chromium.launch({executablePath,headless:true})
  t.after(()=>browser.close())
  const context=await browser.newContext({timezoneId:'Asia/Tokyo',viewport:{width:320,height:730}})
  const html='<meta charset=utf-8><button id="open">Open</button>'
  await context.route('**/*',r=>r.fulfill({contentType:'text/html',body:html}))
  const page=await context.newPage()
  page.setDefaultTimeout(3500)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const setup=async()=>{
    await page.goto('https://replay.invalid/')
    await page.addStyleTag({content:await readFile(new URL('../public/replay.css',import.meta.url),'utf8')})
    await page.addScriptTag({content:source})
    for(const name of ['replay-codec','replay','replay-ui']){
      await page.addScriptTag({content:await readFile(new URL('../public/'+name+'.js',import.meta.url),'utf8')})
    }
    await page.evaluate(()=>{
      window.at=+new Date(new Date().setHours(10,0,2,0))
      window.archive=OtojiReplay.create(OtojiReplayStore,OtojiReplayCodec,()=>{})
      window.OtojiReview={models:()=>[{id:'local',label:'Local',remote:false}],run:async options=>{
        window.calls=(window.calls||0)+1
        const frames=[]
        for await(const pcm of options.chunks)frames.push(pcm.length)
        return {text:'Manual '+frames.join(','),summary:'Test',method:'local'}
      }}
      OtojiReplayUI.mount(document.querySelector('#open'),archive,new AbortController().signal)
    })
  }
  await setup()
  const result=await page.evaluate(async()=>{
    const pcm=new Int16Array(32000).fill(1700)
    for(const [offset,model] of [[0,'lite'],[3600000,'qwen']]){
      const start=at+offset,end=start+2000
      const id=await OtojiReplayStore.put({start,end,blob:OtojiReplayCodec.encode(pcm)})
      const metadata={start,end,model,sourceKey:JSON.stringify([id])}
      await archive.review({...metadata,complete:true,text:'Long '+model,summary:'Short '+model,status:'Kept original notes'})
    }
    return archive.reviewed()
  })
  assert.equal(result.length,2)
  assert.deepEqual(Object.keys(result[0]).sort(),['end','model','sourceKey','start'])
  await setup()
  const click=id=>page.locator('#'+id).click()
  await click('open')
  await page.locator('#rp-review').waitFor()
  await page.locator('#rp-history summary').click()
  await page.waitForFunction(()=>document.querySelector('#rp-history-text').textContent==='Long qwen')
  assert.equal(await page.locator('#rp-entry-status').textContent(),'Kept original notes')
  assert.equal(await page.locator('#rp-entries option').count(),2)
  await click('rp-older')
  await page.waitForFunction(()=>document.querySelector('#rp-history-text').textContent==='Long lite')
  assert.equal(await page.evaluate(()=>window.calls||0),0)
  await click('rp-run')
  await page.waitForFunction(()=>document.querySelector('#rp-text').textContent==='Manual 32000')
  assert.equal(await page.evaluate(()=>window.calls),1)
  assert.ok(await page.locator('#replay-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.evaluate(()=>archive.remove(at,at+2000))
  assert.deepEqual(await page.evaluate(()=>archive.reviewed()),result.slice(1))
  assert.equal(await page.locator('#rp-history-text').textContent(),'')
  assert.equal(await page.locator('#rp-text').textContent(),'')
  assert.deepEqual(errors,[])
})
