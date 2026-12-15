import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const code=readFileSync(new URL('../public/browser-polish.js',import.meta.url),'utf8')
function fixture(){
  const calls={probes:[],sessions:[],prompts:[],clones:[],status:'available',
    respond:input=>JSON.stringify({text:input.text+'.'})}
  const api={
    async availability(options){
      calls.probes.push(options)
      return calls.status
    },
    async create(options){
      const root={
        options,destroy(){this.closed=true},
        async clone({signal}){
          assert.ok(!this.closed)
          const clone={
            signal,destroy(){this.closed=true},
            async prompt(raw,params){
              assert.equal(signal,params.signal)
              assert.equal(params.responseConstraint.properties.text.type,'string')
              const input=JSON.parse(raw)
              calls.prompts.push(input)
              return calls.respond(input,params.signal)
            }
          }
          calls.clones.push(clone)
          return clone
        }
      }
      calls.sessions.push(root)
      if(calls.delay)await calls.delay.promise
      return root
    }
  }
  const window={LanguageModel:api}
  runInNewContext(code,{window,AbortController,AbortSignal,TextEncoder})
  return {...window.OtojiBrowserPolish,window,calls}
}

test('probing never creates a session or downloads a missing model',async()=>{
  const h=fixture()
  assert.equal(await h.available(),true)
  assert.equal(h.calls.sessions.length,0)
  await assert.rejects(h.request({text:'Hello'}))
  for(const status of ['downloading','unavailable','downloadable']){
    h.calls.status=status
    assert.equal(await h.available(),false)
    await assert.rejects(h.prepare())
  }
  h.window.LanguageModel.availability=async()=>{throw Error('permissions policy')}
  assert.equal(await h.available(),false)
  delete h.window.LanguageModel
  assert.equal(await h.available(),false)
  assert.equal(h.calls.sessions.length,0)
})

test('only selected text, terms and scoped history reach a fresh clone for each request',async()=>{
  const h=fixture()
  await Promise.all([h.prepare(),h.prepare()])
  assert.equal(h.calls.sessions.length,1)
  const options=h.calls.sessions[0].options
  assert.deepEqual(options.expectedOutputs,h.calls.probes[0].expectedOutputs)
  assert.equal(options.initialPrompts[0].role,'system')
  const body={model:'browser',text:'Hello',includeContext:true,origin:'private.example',page:'id',
    context:['Otoji'],history:[{user:'first',assistant:'First.',privateTag:'hidden'}]}
  const result=await h.request(body)
  assert.deepEqual({...result},{text:'Hello.',model:'Gemini Nano'})
  await h.request({...body,text:'こんにちは',includeContext:false})
  assert.deepEqual(h.calls.prompts,[
    {text:'Hello',spellingHints:['Otoji'],history:[{user:'first',assistant:'First.'}]},
    {text:'こんにちは'}])
  assert.equal(h.calls.clones.length,2)
  assert.ok(h.calls.clones.every(c=>c.closed))
  h.close()
  assert.ok(h.calls.sessions[0].closed)
  await assert.rejects(h.request(body))
})

test('unsupported language and malformed or translated output retain the original',async()=>{
  const h=fixture()
  await h.prepare()
  await assert.rejects(h.request({text:'请帮我保留原句。'}))
  assert.equal(h.calls.prompts.length,0)
  for(const raw of ['hello','null','{"text":"Translation"}','{"text":"ええ","reason":"hidden"}']){
    h.calls.respond=()=>raw
    await assert.rejects(h.request({text:'確認してください'}))
  }
  assert.ok(h.calls.clones.every(c=>c.closed))
  h.close()
})

test('cancel or close drops late output and prevents queued work from running',async()=>{
  for(const stop of [false,true]){
    const h=fixture()
    await h.prepare()
    const answer=Promise.withResolvers()
    h.calls.respond=()=>answer.promise
    const abort=new AbortController()
    const first=h.request({text:'one'},abort.signal)
    const second=h.request({text:'two'},abort.signal)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(h.calls.clones.length,1)
    if(stop)h.close()
    else abort.abort()
    answer.resolve('{"text":"one."}')
    await Promise.all([assert.rejects(first,{name:'AbortError'}),assert.rejects(second,{name:'AbortError'})])
    assert.equal(h.calls.clones.length,1)
    assert.ok(h.calls.clones[0].closed)
    h.close()
  }
})

test('closing during initialization destroys the abandoned session without invalidating the next opt-in',async()=>{
  const h=fixture()
  const wait=h.calls.delay=Promise.withResolvers()
  const late=h.prepare()
  await new Promise(resolve=>setImmediate(resolve))
  h.close()
  h.calls.delay=null
  await h.prepare()
  wait.resolve()
  await assert.rejects(late,{name:'AbortError'})
  assert.ok(h.calls.sessions[0].closed)
  assert.equal((await h.request({text:'Fresh'})).text,'Fresh.')
  h.close()
})
