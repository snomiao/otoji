import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
import assert from 'node:assert/strict'
// Optional real CPU test. WHISPER_GPU=1 instead runs the FP16 tiny/ fixtures. Point WHISPER_FIXTURES at a local directory with
// tiny/ and base/ containing the pinned encoder, decoder and tokenizer.
import {join} from 'node:path'
const fixtures=process.env.WHISPER_FIXTURES
assert.ok(fixtures,'Set WHISPER_FIXTURES to local model fixtures')
const gpu=process.env.WHISPER_GPU==='1'
const args=gpu?['--enable-gpu',...(process.platform==='win32'?['--use-angle=d3d11']:[])]:['--disable-gpu']
const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath(),headless:true,args:[...args,'--disable-background-networking']})
try{
const p=await browser.newPage({serviceWorkers:'block'})
p.setDefaultTimeout(30000)
p.on('pageerror',console.log)
const counts={tiny:0,base:0}
await p.route('**/*',async r=>{
const url=new URL(r.request().url())
if(url.href.startsWith(site.root)){
 if(gpu && /\/(qwen-runtime\.bin|ort-wasm-simd-threaded\.asyncify\.mjs)$/.test(url.pathname)){
   return r.fulfill({path:join(process.env.SITE_DIST||'../web/dist/dictation',url.pathname.split('/').at(-1)),
     contentType:url.pathname.endsWith('.bin')?'application/octet-stream':'text/javascript'})
 }
 if(url.pathname.endsWith('offline-model.js'))return r.fulfill({path:join(process.env.SITE_DIST||'../web/dist/dictation','offline-model.js'),contentType:'text/javascript'})
 return r.continue()
}
if(url.hostname==='huggingface.co'){
const m=url.pathname.includes('tiny')?'tiny':'base'
counts[m]++
return r.fulfill({path:join(fixtures,m,url.pathname.split('/').at(-1)),headers:{'access-control-allow-origin':'*'}})
}
return r.abort()
})
await p.goto(site.root)
if(gpu)await p.waitForFunction(async()=>{
  const adapter=await navigator.gpu?.requestAdapter()
  return adapter && !adapter.info.isFallbackAdapter && adapter.features.has('shader-f16')
},undefined,{timeout:7000,polling:500})
for(const id of gpu?['tiny-gpu']:['tiny','base']){
const mode='browser-whisper-'+id
await p.locator('#asr-model-trigger').click()
await p.locator('.asr-matrix button[value="'+mode+'"]').click()
await p.locator('#asr-model-trigger').click()
await p.locator('#asr-test').click()
const d=p.locator('#asr-benchmark')
await d.locator('select').selectOption('1')
await d.getByText('测试样音').click()
await d.getByText('已完成 1 / 1 条路径。').waitFor().catch(async e=>{console.log(await d.innerText());throw e})
const result=await d.locator('details p').textContent()
assert.match(result,/→ .+/)
console.log(result,counts)
assert.equal(counts[gpu?'tiny':id],3)
assert.ok(await p.evaluate(async mode=>(await TabDictationBrowser.modelStatus())[mode].downloaded,mode.slice(8)))
await p.keyboard.press('Escape')
}
}finally{await browser.close();site.close()}