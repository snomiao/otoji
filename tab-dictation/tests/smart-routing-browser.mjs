import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {serveSite} from './site.mjs'
const site=await serveSite()
const b=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--disable-gpu']})
try{
  const p=await b.newPage({serviceWorkers:'block'})
  p.setDefaultTimeout(6000)
  await p.route('**/*',r=>r.request().url().startsWith(site.root)?r.continue():r.abort())
  await p.goto(site.root)
  await p.evaluate(()=>{
    const real=setTimeout
    const timers=window.timers=[]
    window.setTimeout=(fn,ms,...args)=>{
      if(fn.name==='tick'){
        timers.push({fn,ms})
        return 900000+timers.length
      }
      return real(fn,ms,...args)
    }
    const root=document.createElement('section')
    root.id='smart-test'
    document.body.append(root)
    const paths=[
      ['qwen','jr',1800],['lite','jr',1100],['browser-lite','browser',800],
      ['byok','api',100],['off','disabled',10],['unsafe','blocked',10]
    ].map(([mode,device,speed])=>({mode,id:mode,label:mode,device,speed,browser:device==='browser',
      remote:device!=='browser',safe:mode!=='unsafe',enabled:mode!=='off'}))
    const tests=window.tests={paths,busy:false,delayed:false,count:0,peak:0,calls:[],overlap:false}
    const active=new Set()
    const abort=new AbortController()
    tests.cancel=()=>abort.abort()
    tests.router=TabDictationLatency.mount({root,signal:abort.signal,paths:()=>paths,current:()=>null,
      idle:()=>!tests.busy,
      benchmark:async(path,pcm,signal)=>{
        if(active.has(path.device))tests.overlap=true
        active.add(path.device)
        tests.peak=Math.max(tests.peak,active.size)
        tests.calls.push(path.mode)
        tests.count++
        try{
          if(tests.delayed)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
          else await new Promise(resolve=>real(resolve,10))
          signal.throwIfAborted()
          // Simulate a fixed throughput across randomly sampled clip lengths.
          return {text:path.mode==='byok'?'':tests.reference,elapsedMs:path.speed*pcm.length/64000}
        }finally{active.delete(path.device)}
      }})
    tests.ids=paths.map(p=>p.id)
    const audio=window.otojiDemoAudio
    window.otojiDemoAudio=async index=>{
      const clips=await audio(index)
      tests.reference=clips[0].reference
      return clips
    }
  })
  const root=p.locator('#smart-test')
  await root.locator(':scope > button').click()
  assert.equal(await p.evaluate(()=>timers.length),0)
  await root.locator('#smart-asr').check()
  await p.keyboard.press('Escape')
  await p.evaluate(async()=>{
    tests.busy=true
    await timers.shift().fn()
    tests.busy=false
  })
  assert.equal(await p.evaluate(()=>tests.count),0)
  for(let i=0;i<2;i++)await p.evaluate(()=>timers.shift().fn())
  const state=await p.evaluate(()=>({peak:tests.peak,calls:tests.calls,overlap:tests.overlap,
    best:tests.router.recommend(tests.ids),next:timers[0].ms,
    saved:Object.keys(localStorage).filter(k=>k.startsWith('otoji.smartASR')).map(k=>[k,localStorage[k]])}))
  assert.equal(state.peak,3)
  assert.equal(state.overlap,false)
  assert.deepEqual(state.calls.sort(),['browser-lite','browser-lite','byok','byok','lite','qwen'])
  assert.equal(state.best,'browser-lite')
  assert.ok(state.next>=180000 && state.next<=360000)
  assert.doesNotMatch(JSON.stringify(state.saved),/byok|reference|transcript|token/)
  await p.evaluate(()=>{tests.delayed=true;tests.task=timers.shift().fn()})
  await p.waitForFunction(()=>tests.count===9)
  await p.evaluate(async()=>{tests.router.interrupt();await tests.task})
  assert.equal(await p.evaluate(()=>{tests.paths[2].enabled=false;return tests.router.recommend(tests.ids)}),'lite')
  await root.locator(':scope > button').click()
  await root.locator('#smart-asr').uncheck()
  assert.equal(await p.evaluate(()=>tests.router.recommend(tests.ids)),undefined)
  await p.evaluate(()=>tests.cancel())
  console.log('Idle probes, host isolation, API simulation, cancellation, opt-out and quality guard passed')
}finally{await b.close();site.close()}
