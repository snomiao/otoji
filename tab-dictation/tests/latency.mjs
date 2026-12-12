// Use only an isolated, blank Chromium tab to check CSS integer interpolation.
import {chromium} from 'playwright-core'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const source = readFileSync(new URL('../client.user.js', import.meta.url), 'utf8')
const part = source.slice(source.indexOf('  let latencyProperty'),source.indexOf('  function refreshDebug'))
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || chromium.executablePath(),
  headless:true,args:['--disable-gpu']})
try {
  for (const mode of ['native','fallback','reduced']) {
    const page = await browser.newPage({reducedMotion:mode==='reduced'?'reduce':'no-preference'})
    await page.setContent('<main></main>')
    await page.addScriptTag({content:
      'const now=Date.now, id=()=>"test";\n' + part + '\nwindow.meter = latencyDisplay'})
    const result = await page.evaluate(async mode=>{
      if (mode==='fallback') Object.defineProperty(CSS,'registerProperty',{value:null})
      const root = document.querySelector('main').attachShadow({mode:'closed'})
      const output = root.appendChild(document.createElement('span'))
      output.style.cssText = 'display:inline-block;width:4ch;font-variant-numeric:tabular-nums'
      const update = window.meter(root,output)
      const read = () => output.textContent ? Number(output.textContent) :
        parseInt(getComputedStyle(output).getPropertyValue('--td-ms-test'),10)
      const tick = () => new Promise(resolve=>requestAnimationFrame(resolve))
      const sequence = []
      update(20)
      await tick()
      const start = read()
      const width = output.getBoundingClientRect().width
      update(50)
      const instant = read()
      const until = performance.now()+600
      while(performance.now()<until) {
        await tick()
        sequence.push(read())
      }
      const end = read()
      update(18)
      await new Promise(resolve=>setTimeout(resolve,660))
      return {native:!!output.className,start,instant,sequence,end,last:read(),
        widthChange:output.getBoundingClientRect().width-width}
    },mode)
    console.log(mode,result.native?'CSS':'JS', [...new Set(result.sequence)].join(' '), 'down to',result.last)
    assert.equal(result.native,mode!=='fallback')
    assert.equal(result.start,20)
    assert.equal(result.end,50)
    assert.equal(result.last,18)
    assert.equal(result.widthChange,0)
    if(mode==='reduced') assert.equal(result.instant,50)
    else {
      assert.ok(result.sequence.some(n=>n>20 && n<50))
      assert.ok(result.sequence.every((n,i,a)=>Number.isInteger(n) && n >= (a[i-1] ?? 20)))
    }
    await page.close()
  }
} finally {await browser.close()}
