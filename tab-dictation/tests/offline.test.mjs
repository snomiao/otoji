import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../public/dictation-sw.js',import.meta.url),'utf8')
const origin='https://offline.example'
function fixture(scope='/'){
  const storage=new Map(), calls=[]
  const env={status:200, failPath:''}
  const caches={
    has:name=>storage.has(name),
    keys:()=>[...storage.keys()],
    delete:name=>storage.delete(name),
    match:(url,{cacheName})=>storage.get(cacheName)?.get(url)?.clone(),
    open(name){
      if(!storage.has(name))storage.set(name,new Map())
      const bucket=storage.get(name)
      return {
        keys:()=>[...bucket.keys()].map(url=>({url})),
        match:url=>bucket.get(url)?.clone(),
        async addAll(requests){
          const rows=requests.map(r=>{
            assert.equal(r.credentials,'omit')
            assert.equal(r.cache,'no-store')
            assert.equal(r.redirect,'error')
            const path=new URL(r.url).pathname
            calls.push(path)
            if(path===env.failPath)throw Error('missing')
            const html=path.endsWith('/')||path.endsWith('.html')
            return [r.url,new Response('offline '+path,{headers:{'Content-Type':html?'text/html':'application/octet-stream'}})]
          })
          for(const [url,response] of rows)bucket.set(url,response)
        }
      }
    }
  }
  function worker(version,digest='a'){
    const events={}
    const self={registration:{scope:origin+scope},skipWaiting(){},clients:{claim(){env.claimed=true}},addEventListener(k,fn){events[k]=fn}}
    const fetch=async req=>{
      calls.push(req.url)
      if(!env.status)throw Error('offline')
      return new Response('online',{status:env.status})
    }
    runInNewContext(source.replace('__OTOJI_REVISION__',version).replace('__OTOJI_RUNTIME_REVISION__',digest),
      {self,caches,URL,Request,Response,fetch,ArrayBuffer,setTimeout,clearTimeout})
    function run(event,details={}){
      let result
      const accept=p=>{result=p}
      events[event]({...details,waitUntil:accept,respondWith:accept})
      return result
    }
    function get(path,mode='navigate',headers={},method='GET'){
      return run('fetch',{request:{url:new URL(path,origin).href,mode,headers:new Headers(headers),method}})
    }
    const install=async()=>{await run('install');await run('activate')}
    return {run,get,install}
  }
  return {env,calls,worker,storage}
}

test('offline VAD reuses the verified worker only for the dedicated modes',async()=>{
  for (const [scope,base] of [['/','/dictation/'],['/otoji/','/otoji/']]){
    const {env,worker}=fixture(scope)
    const {get,install}=worker('1')
    await install()
    env.status=0
    for(const mode of ['vad','vad-webrtc','smart-turn','private']){
      const path=base+'worker.js?mode='+mode
      assert.equal(await (await get(path,'same-origin')).text(),'offline '+base+'worker.js')
      assert.equal(get(path+'&x=1','same-origin'),undefined)
      assert.equal(get(path,'same-origin',{Authorization:'sensitive'}),undefined)
      assert.equal(get(base+'app.js?mode='+mode,'cors'),undefined)
    }
  }
})

test('online HTML and scripts win, offline homepage and alias share a complete shell',async()=>{
  const {env,calls,worker}=fixture()
  const {install,get,run}=worker('1')
  await install()
  let ready=false
  await run('message',{data:'otoji:offline-ready',ports:[{postMessage:v=>{ready=v}}]})
  assert.equal(ready,true)
  assert.ok(env.claimed)
  assert.ok(calls.includes('/dictation/worker.js'))
  assert.ok(calls.includes('/dictation/offline-model.js'))
  assert.equal(await (await get('/')).text(),'online')
  assert.equal(await (await get('/dictation/app.js','cors')).text(),'online')
  const count=calls.length
  assert.match(await (await get('/dictation/qwen-runtime.bin','cors')).text(),/^offline /)
  assert.equal(calls.length,count)
  env.status=0
  for(const path of ['/','/dictation/']) {
    assert.equal(await (await get(path)).text(),'offline '+path)
    assert.equal(await (await get(path+'index.html')).text(),'offline '+path)
  }
  assert.match(await (await get('/dictation/app.js','cors')).text(),/^offline /)
  env.status=403
  assert.equal((await get('/')).status,403)
})

test('private gateway fallback never snapshots the native mic page or intercepts session data',async()=>{
  const {env,calls,worker}=fixture('/otoji/')
  const {install,get}=worker('1')
  await install()
  assert.ok(!calls.includes('/otoji/'))
  assert.ok(calls.every(path=>path.startsWith('/otoji/')&&!path.includes('user.js')))
  env.status=502
  assert.equal(await (await get('/otoji/')).text(),'offline /otoji/offline.html')
  for(const name of ['live','tick','release','health','stop','__hot','tab-dictation.user.js','app.js?v=123','other.js']){
    assert.equal(get('/otoji/'+name,'cors'),undefined)
  }
  for(const key of ['authorization','X-TD-Session','X-TD-Words','Range']){
    assert.equal(get('/otoji/app.js','cors',{[key]:'sensitive'}),undefined)
  }
  assert.equal(get('/otoji/app.js','cors',{},'POST'),undefined)
  assert.equal(get('https://other.example/otoji/app.js','cors'),undefined)
  assert.equal(get('/otoji/','cors'),undefined)
  assert.equal(get('/graph/'),undefined)
})

test('failed release retains the working snapshot and UI-only updates reuse runtime files',async()=>{
  const {env,calls,worker,storage}=fixture()
  storage.set('otoji-models-v1',new Map())
  await worker('1').install()
  env.failPath='/dictation/app.js'
  await assert.rejects(worker('2').install(),/missing/)
  assert.ok([...storage.keys()].some(k=>k.endsWith('page:1')))
  env.failPath=''
  await worker('3').install()
  assert.equal(calls.filter(path=>path.endsWith('.wasm')).length,1)
  await worker('4','b').install()
  assert.equal(calls.filter(path=>path.endsWith('.wasm')).length,2)
  assert.equal(storage.size,3)
  assert.ok(storage.has('otoji-models-v1'))
})

test('update audio stays in memory for one same-path read and never reaches cache',async()=>{
  const {worker,storage,calls}=fixture()
  const {run}=worker('test')
  let result
  const handoff=(path,frames)=>run('message',{source:{url:origin+path},
    data:{type:'otoji:mic-handoff',token:'a'.repeat(36),frames},
    ports:[{postMessage:v=>{result=v}}]})
  const frames=[new ArrayBuffer(648)]
  const pending=handoff('/',frames)
  assert.equal(result,true)
  handoff('/dictation/')
  assert.equal(result,null)
  handoff('/')
  assert.equal(result,frames)
  await pending
  handoff('/')
  assert.equal(result,null)
  assert.equal(storage.size,0)
  assert.deepEqual(calls,[])
})
