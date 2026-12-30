import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../public/translation.js',import.meta.url),'utf8')
const flush=()=>new Promise(resolve=>setImmediate(resolve))
function deferred(){
  let resolve
  const promise=new Promise(done=>{resolve=done})
  return {promise,resolve}
}
function fixture(t,{supported=true,saved,state='available',translate=text=>'translated '+text,ready,statusIcon}={}){
  const elements=new Map()
  const $=id=>{
    if(!elements.has(id))elements.set(id,Object.assign(new EventTarget(),{
      textContent:'',add(){},replaceChildren(){},hidden:false
    }))
    return elements.get(id)
  }
  const spinners=[$('popup-spinner'),$('trigger-spinner')]
  const host=new AbortController()
  const calls=[],models=[],pairs=[],network=[],copies=[]
  const Translator={
    async availability(options){pairs.push({...options});return state},
    async create(options){
      const model={
        destroyed:false,signal:options.signal,
        async translate(text,{signal}){
          calls.push(text)
          assert.equal(signal.aborted,false)
          return translate(text)
        },
        destroy(){this.destroyed=true}
      }
      options.monitor({addEventListener(type,report){model.report=report}})
      models.push(model)
      if(ready)await ready
      return model
    }
  }
  const window=supported?{Translator}:{}
  window.TabDictationLocations={statusIcon}
  const storage=new Map(saved?[['otoji.translation.v1',JSON.stringify(saved)]]:[])
  const localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}
  const fetch=(...args)=>{network.push(args);throw Error('network denied')}
  const navigator={clipboard:{writeText:value=>copies.push(value)}}
  runInNewContext(source,{window,document:{getElementById:$,querySelectorAll:()=>spinners},
    navigator,localStorage,fetch,Option:class {},AbortController,queueMicrotask})
  const stage=window.OtojiTranslation.mount(host.signal,{})
  t.after(()=>{host.abort();assert.deepEqual(network,[])})
  const click=id=>$(id).dispatchEvent(new Event('click'))
  return {stage,$,spinners,models,calls,pairs,copies,host,storage,click,
    async toggle(){click('translate-apply');await flush()},
    output:()=>$('translation-output').textContent,
    record:(key,text,extra={})=>stage.record(key,{sentences:[text],finalized:1,...extra})}
}
test('Chrome status distinguishes language pack download, preparation and active translation',async t=>{
  const ready=deferred(),result=deferred()
  const h=fixture(t,{ready:ready.promise,translate:()=>result.promise,
    statusIcon:(node,state)=>{node.state=state}})
  const expect=state=>assert.deepEqual(h.spinners.map(icon=>icon.state),[state,state])
  expect('disabled')
  await h.toggle()
  expect('loading')
  h.models[0].report({loaded:.5})
  expect('downloading')
  h.models[0].report({loaded:1})
  expect('loading')
  ready.resolve()
  await flush()
  expect('ready')
  const job=h.stage.translate('hello')
  expect('running')
  result.resolve('你好')
  await job
  expect('ready')
  await h.toggle()
  expect('disabled')
})

test('translation is opt-in, and unavailable Chrome APIs disable both controls',async t=>{
  const absent=fixture(t,{supported:false})
  assert.ok(absent.$('translate-enable').disabled)
  assert.ok(absent.$('translate-apply').disabled)
  const h=fixture(t)
  h.record('s','private')
  await flush()
  assert.deepEqual(h.pairs,[])
  await h.toggle()
  assert.deepEqual(h.calls,[])
  h.record('s','draft',{finalized:0})
  for(const reason of ['sensitive','paused','edited','cancelled'])h.record('s','private',{reason})
  h.stage.filter([{id:'x/0',text:''}])
  h.record('x','ignored')
  await flush()
  assert.deepEqual(h.calls,[])
  assert.ok(h.$('translation-pane').hidden)
})

test('waits for polish and translates only the final revision, without storing content',async t=>{
  const h=fixture(t)
  await h.toggle()
  h.record('s','recognition')
  h.stage.polished('s',0,{pending:true})
  await flush()
  assert.deepEqual(h.calls,[])
  h.stage.polished('s',0,{text:'edited'})
  await flush()
  h.record('s','recognition')
  await flush()
  assert.deepEqual(h.calls,['edited'])
  assert.equal(h.output(),'translated edited')
  assert.deepEqual(h.copies,[])
  h.click('translation-copy')
  await flush()
  assert.deepEqual(h.copies,['translated edited'])
  assert.doesNotMatch(JSON.stringify([...h.storage]),/recognition|edited/)
  h.stage.clear()
  assert.equal(h.output(),'')
})

test('switching language cancels inference, destroys the old model and ignores late completion',async t=>{
  const late=deferred()
  const h=fixture(t,{translate:text=>text==='old'?late.promise:'new translation'})
  await h.toggle()
  h.record('a','old')
  await flush()
  assert.ok(h.spinners.every(icon=>!icon.hidden))
  h.click('translate-swap')
  assert.ok(h.models[0].signal.aborted && h.models[0].destroyed)
  assert.ok(h.spinners.every(icon=>icon.hidden))
  await h.toggle()
  assert.deepEqual(h.pairs.at(-1),{sourceLanguage:'en',targetLanguage:'zh'})
  h.record('b','new')
  await flush()
  late.resolve('stale')
  await flush()
  assert.equal(h.output(),'new translation')
})

test('restoring a language pair never silently downloads; unmount destroys a late model',async t=>{
  const ready=deferred()
  const h=fixture(t,{state:'downloadable',saved:{from:'ja',to:'en',on:true},ready:ready.promise})
  await flush()
  assert.equal(h.models.length,0)
  assert.equal(h.$('translate-enable').checked,false)
  await h.toggle()
  assert.ok(h.spinners.every(icon=>!icon.hidden))
  h.host.abort()
  ready.resolve()
  await flush()
  assert.ok(h.models[0].destroyed && h.models[0].signal.aborted)
  assert.equal(h.output(),'')
})

test('language or sentence failures leave original data alone and do not block later translations',async t=>{
  const unsupported=fixture(t,{state:'unavailable'})
  await unsupported.toggle()
  assert.equal(unsupported.models.length,0)
  assert.equal(unsupported.$('translate-enable').checked,false)
  const h=fixture(t,{translate:text=>{if(text==='bad')throw Error('failed');return 'ok'}})
  await h.toggle()
  const sentence={sentences:['bad'],finalized:1}
  h.stage.record('a',sentence)
  await flush()
  assert.deepEqual(sentence,{sentences:['bad'],finalized:1})
  assert.equal(h.output(),'')
  assert.ok(h.$('translate-status').textContent)
  h.record('b','good')
  await flush()
  assert.equal(h.output(),'ok')
})

test('clearing notes while translating prevents stale results from reappearing',async t=>{
  const delayed=deferred()
  const h=fixture(t,{translate:()=>delayed.promise})
  await h.toggle()
  h.record('a','old')
  await flush()
  h.stage.clear()
  delayed.resolve('late')
  await flush()
  assert.equal(h.output(),'')
  assert.ok(h.$('translation-pane').hidden)
})
