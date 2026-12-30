import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const source = await readFile(new URL('../public/replay-queue.js', import.meta.url), 'utf8')
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium']
  .find(path => path && existsSync(path))

test('pending queue in an isolated browser', { skip: !executablePath && 'Set CHROME_PATH' }, async t => {
  const browser = await chromium.launch({ executablePath, headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Queue</title>' }))
  async function tab() {
    const page = await context.newPage()
    await page.goto('https://queue.invalid/')
    await page.addScriptTag({ content: source })
    await page.evaluate(() => {
      window.errors = []
      window.start = () => {
        window.queue = OtojiReplayQueue.create(() => window.wake?.(), error => errors.push(error.message))
      }
      window.fill = (n, first = 0) => {
        for (let i = first; i < first + n; i++) {
          const frame = new ArrayBuffer(648)
          new DataView(frame).setUint32(0, i)
          queue.push(frame)
        }
      }
      window.value = frame => new DataView(frame).getUint32(0)
      window.rows = async () => {
        const db = await new Promise(resolve => {
          const req = indexedDB.open('otoji-pending-v1')
          req.onsuccess = () => resolve(req.result)
        })
        const req = db.transaction('pending').objectStore('pending').getAll()
        db.close()
        return new Promise(resolve => { req.onsuccess = () => resolve(req.result) })
      }
      start()
      fill(1000)
    })
    return page
  }
  const page = await tab()
  await page.waitForFunction(async () => (await rows()).length === 5)
  assert.ok(await page.evaluate(async () => (await rows()).every(row =>
    row.iv.length === 12 && row.data.byteLength === 64800 + 16 && !('key' in row))))
  const second = await tab()
  await page.waitForFunction(async () => (await rows()).length === 10)
  await second.close()
  await page.evaluate(() => OtojiReplayQueue.create())
  await page.waitForFunction(async () => (await rows()).length === 5)

  assert.deepEqual(await page.evaluate(async () => {
    const snapshot = queue.snapshot()
    const consumed = []
    while (queue.length) {
      const frame = queue.peek()
      if (!frame) {
        await new Promise(resolve => { window.wake = resolve })
        continue
      }
      consumed.push(value(frame))
      queue.shift()
    }
    const frames = await snapshot
    return [consumed.length, consumed.every((v, i) => v === i),
      frames.length, frames.map(value).every((v, i) => v === i), errors]
  }), [1000, true, 1000, true, []])
  await page.waitForFunction(async () => (await rows()).length === 0)

  await page.evaluate(() => fill(15000))
  await page.waitForFunction(async () => (await rows()).length >= 10)
  await page.evaluate(() => fill(500, 15000))
  assert.equal(await page.evaluate(() => queue.length), 15500)
  await assert.rejects(page.evaluate(() => queue.snapshot()), /5 分钟/)
  assert.equal(await page.evaluate(() => {
    queue.peek()
    queue.clear()
    fill(1, 123)
    return value(queue.peek())
  }), 123)
  await page.waitForFunction(async () => (await rows()).length === 0)
  await page.evaluate(() => {
    queue.clear()
    IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError') }
    fill(650)
  })
  await page.waitForFunction(() => errors.length > 0)
  assert.deepEqual(await page.evaluate(async () => {
    fill(16000, 650)
    const frames = await queue.snapshot()
    return [queue.length, frames.length, frames.map(value).every((v, i) => v === i), errors.length]
  }), [15000, 15000, true, 2])
})
