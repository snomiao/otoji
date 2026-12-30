// Test the built browser worker against local model and runtime files. No
// microphone, userscript, external service or network download is used.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createReadStream, readFileSync, statSync} from 'node:fs'
import {resolve, basename} from 'node:path'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'

function samples(name) {
  const file = readFileSync(name)
  assert.equal(file.toString('ascii',0,4),'RIFF')
  assert.equal(file.toString('ascii',8,12),'WAVE')
  let checked = false
  for (let off=12; off+8<=file.length;) {
    const size = file.readUInt32LE(off+4)
    const type = file.toString('ascii',off,off+4)
    off += 8
    if (type==='fmt ') {
      assert.equal(file.readUInt16LE(off),1)
      assert.equal(file.readUInt16LE(off+2),1)
      assert.equal(file.readUInt32LE(off+4),16000)
      assert.equal(file.readUInt16LE(off+14),16)
      checked = true
    } else if (type==='data' && checked) {
      assert.ok(size <= 15 * 32000 && off+size <= file.length)
      return file.subarray(off,off+size).toString('base64')
    }
    off += size + size%2
  }
  throw new Error('Expected a short 16 kHz mono PCM16 WAV')
}

const clips = process.argv.slice(2).map(samples)
assert.equal(clips.length,2,'Pass two distinct 16 kHz mono PCM16 WAV files')
const qwen = !!process.env.QWEN_DIR
const ort = resolve(process.env.ORT_DIR || (qwen ? '../web/node_modules/ort-qwen/dist' : '../web/node_modules/onnxruntime-web/dist'))
const model = resolve(process.env.QWEN_DIR || process.env.SENSEVOICE_DIR || 'models/sense-voice')
const site = await serveSite()
const fixtures = createServer((req,res)=>{
  const name = basename(req.url)
  const runtime = /^ort-wasm-simd-threaded(?:\.\w+)?\.(mjs|wasm)$/.test(name)
  if (!runtime && !(qwen ? ['encoder.int4f16.onnx', 'decoder.gqa-q4f16.onnx', 'decoder_weights.q4f16.data',
    'embed_tokens.int8.bin', 'embed_scales.f32.bin', 'tokenizer.json', 'prompt_config.json', 'mel_filters.json']
    : ['tokens.txt','model.int8.onnx']).includes(name)) return res.writeHead(404).end()
  const file = resolve(runtime ? ort : model, name)
  const mime = name.endsWith('.mjs') ? 'text/javascript' :
    name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream'
  try {
    res.writeHead(200,{'Content-Type':mime,'Content-Length':statSync(file).size,'Access-Control-Allow-Origin':'*'})
    createReadStream(file).pipe(res)
  } catch { res.writeHead(404).end() }
})
await new Promise((ready,reject)=>fixtures.once('error',reject).listen(0,'127.0.0.1',ready))
fixtures.unref()
const local = 'http://127.0.0.1:' + fixtures.address().port + '/'
const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH || chromium.executablePath(),
  args:[qwen ? '--enable-gpu' : '--disable-gpu','--disable-background-networking']})
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('console', message=>{ if (['warning','error'].includes(message.type())) console.error(message.text().slice(0,300)) })
  page.on('pageerror', e=>console.error(String(e).slice(0,250)))
  const blocked = []
  await context.route('**/*', async route=>{
    const url = new URL(route.request().url())
    if (url.href.startsWith(site.root) || url.href.startsWith(local)) return route.continue()
    if (url.hostname === 'huggingface.co' || url.hostname === 'cdn.jsdelivr.net') {
      const filename = basename(url.pathname)
      console.log('Using local fixture',filename)
      return route.fulfill({status:302,headers:{'Access-Control-Allow-Origin':'*',location:local+filename}})
    }
    blocked.push(url.origin)
    return route.abort()
  })
  await page.goto(site.root)
  const texts = await page.evaluate(async ({waves,qwen})=>{
    const worker = new Worker('./worker.js', {type:'module'})
    const request = payload => new Promise((resolve, reject)=>{
      const timeout = setTimeout(()=>reject(new Error('Worker timed out')),120000)
      worker.onerror = error => reject(new Error(error.message))
      worker.onmessage = ({data}) => {
        if (data.type === 'progress') return
        clearTimeout(timeout)
        if (data.type === 'error') reject(new Error(data.message))
        else resolve(data)
      }
      worker.postMessage(payload)
    })
    try {
      await request({type:'prepare',mode:qwen ? 'qwen' : 'lite'})
      const result = []
      for (const wave of waves) {
        const pcm = Uint8Array.from(atob(wave),c=>c.charCodeAt(0))
        const samples = Float32Array.from(new Int16Array(pcm.buffer),x=>x/32768)
        const response = await request({type:'decode',id:result.length + 1,samples,final:true})
        result.push(response.text)
      }
      return result
    } finally {worker.terminate()}
  }, {waves:clips,qwen})
  assert.deepEqual(blocked,[])
  assert.ok(texts.every(Boolean))
  assert.notEqual(texts[0],texts[1])
  console.log(qwen ? 'Browser Qwen3-ASR' : 'Browser SenseVoice',texts)
} finally {
  await browser.close()
  fixtures.close()
  fixtures.closeAllConnections()
  site.close()
}
