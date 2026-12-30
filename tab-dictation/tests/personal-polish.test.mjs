import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {setImmediate as flush} from 'node:timers/promises'
import {runInNewContext} from 'node:vm'

const source = readFileSync(new URL('../public/polish.js',import.meta.url),'utf8')
const small = 'qwen3:0.6b', large = 'qwen3:4b'
const plain = value=>JSON.parse(JSON.stringify(value))
const sample = 'a small example'

async function setup(t, {hostname='localhost',choices,request,fetch,browser}={}) {
  const fields = new Map(), calls = [], effects = [], state = {}
  const node = () => ({
    set id(id) { fields.set(id,this) },
    addEventListener(name,fn) { this[name]=()=>fn({isTrusted:true}) },
    appendChild(child) { return child },setAttribute() {},replaceChildren() {},remove() {},
    querySelectorAll() { return [] }
  })
  for (const id of ['polish-enabled','polish-model','polish-range','polish-context']) fields.set(id,node())
  const field = id=>fields.get('polish-'+id)
  const window = {OtojiBrowserPolish:browser}
  const document = {createElement:node,getElementById:id=>fields.get(id),querySelector:node}
  const note = value=>effects.push(value)
  const storage = {getItem(){return null},setItem:note}
  runInNewContext(source,{
    window,document,location:{hostname},crypto,AbortController,TextEncoder,TextDecoder,URL,
    setTimeout,clearTimeout,localStorage:storage,
    fetch(url,options) {
      calls.push({url,options,body:JSON.parse(options.body)})
      if (!fetch) throw Error('Unexpected network request')
      return fetch(url,options)
    }
  })
  const dashboard = window.TabDictationPolish.mount({
    root:node(),state,send:note,onPolish:note,onTranslation:note,onOutput:note,delivery:true,
    allowedModels:choices,
    localModels:async()=>[small,large,'other'].map(name=>({name,size:1000})),
    localRequest(body,signal) {
      calls.push({body:plain(body),signal})
      return request ? request(body,signal) : {text:body.text+'.',model:body.model}
    }
  })
  t.after(()=>dashboard.dispose())
  await flush()
  function choose(name) {
    field('model').value=name
    field('model').change()
  }
  function update(text,key=text) {
    dashboard.update({
      tab:'a'.repeat(16),page:'b'.repeat(32),field:'textarea',target:'c'.repeat(32),
      start:Date.now(),origin:'https://personal.example',reason:'written',done:true,
      text,delivered:text,sentences:[text],context:['Personal'],finalized:1
    },node(),key)
  }
  return {dashboard,state,effects,calls,field,choose,update}
}

test('trials honor the active matrix and never read or add live conversation context',async t=>{
  let checked = [small]
  const {dashboard:p,field,state,calls,effects,update} = await setup(t,{choices:()=>checked})
  assert.equal(p.trialPaths().length,0)
  await assert.rejects(p.trial(small,sample))
  field('offline-toggle').click()
  p.ready()
  assert.deepEqual(plain(p.trialPaths()),[{id:small,label:'localhost · '+small,remote:false}])
  await assert.rejects(p.trial(large,sample))
  await assert.rejects(p.trial(small,'password 123456'))
  assert.equal(calls.length,0)
  update('personal text')
  await flush()
  const count = effects.length
  assert.equal(await p.trial(small,sample),sample+'.')
  assert.deepEqual(calls[1].body,{model:small,text:sample,includeContext:false,context:[],history:[]})
  assert.equal(effects.length,count)
  assert.equal(state.entries.size,1)
  checked = [small,large]
  assert.equal(p.preferTrial(large),true)
  assert.equal(p.activeModel(),large)
  assert.equal(field('model').value,'auto')
  update('next')
  assert.equal(p.preferTrial(small),false)
  await flush()
  assert.equal(calls[2].body.model,large)
  assert.deepEqual(calls[2].body.history,[{user:'personal text',assistant:'personal text.'}])
  checked = [small]
  assert.equal(p.activeModel(),'auto')
  assert.equal(p.preferTrial(large),false)
  assert.equal(p.preferTrial(small),true)
  assert.equal(p.preferTrial(null),true)
  assert.equal(p.activeModel(),'auto')
})

test('manual model choice cannot be overridden and a non-loopback Ollama host is remote',async t=>{
  const {dashboard:p,field,choose} = await setup(t,{hostname:'dictation.example'})
  choose(small)
  field('offline-toggle').click()
  assert.deepEqual(plain(p.trialPaths()),[{id:small,label:'dictation.example · '+small,remote:true}])
  assert.equal(p.preferTrial(large),false)
  assert.equal(p.preferTrial(small),false)
  choose('auto')
  assert.equal(p.preferTrial(large),true)
  field('model').change()
  assert.equal(p.activeModel(),'auto')
  p.stop()
  assert.equal(p.trialPaths().length,0)
})

test('aborts and model changes discard late trial results without a live delivery',async t=>{
  const gate=Promise.withResolvers()
  const {dashboard:p,field,calls,effects} = await setup(t,{request:()=>gate.promise})
  field('offline-toggle').click()
  const controller=new AbortController()
  const first=p.trial(small,sample,controller.signal)
  controller.abort()
  await assert.rejects(first,{name:'AbortError'})
  await assert.rejects(p.trial(small,sample,controller.signal),{name:'AbortError'})
  const next=p.trial(large,sample)
  field('model').change()
  await assert.rejects(next,{name:'AbortError'})
  const last=p.trial(small,sample)
  p.stop()
  await assert.rejects(last,{name:'AbortError'})
  assert.equal(calls.length,3)
  assert.ok(calls.every(c=>c.signal.aborted))
  const before=effects.length
  gate.resolve({text:'late'})
  await flush()
  assert.equal(effects.length,before)
})

test('browser trial requests sentence-only polish and keeps the selected path',async t=>{
  const prompts=[]
  const browser={available:async()=>true,prepare:async()=>{},request:async body=>{
    prompts.push(plain(body))
    return {text:'Example.'}
  }}
  const {dashboard:p,choose,field,calls} = await setup(t,{browser})
  choose('browser')
  field('enabled').checked=true
  await field('enabled').change()
  assert.equal(p.trialPaths()[0].remote,false)
  assert.equal(await p.trial('browser',sample),'Example.')
  assert.deepEqual(prompts,[{text:sample,model:'browser',includeContext:false,context:[],history:[]}])
  assert.equal(calls.length,0)
})

test('private Worker trial uses active consent without affinity, logs or fallback',async t=>{
  const token='a'.repeat(32)
  let reply={text:'Example.'}
  const {dashboard:p,field,choose,calls,effects} = await setup(t,{fetch:()=>Response.json(reply)})
  choose('api')
  field('url').value='https://trial.example.workers.dev/polish'
  field('token').value=token
  assert.equal(p.trialPaths().length,0)
  field('toggle').click()
  assert.equal(p.trialPaths()[0].remote,true)
  assert.equal(p.preferTrial('api'),false)
  const before=effects.length
  assert.equal(await p.trial('api',sample),'Example.')
  assert.deepEqual(calls[0].body,{text:sample,context:[],history:[]})
  assert.equal(calls[0].options.headers['X-Session-Affinity'],undefined)
  assert.equal(calls[0].options.redirect,'error')
  assert.equal(calls[0].options.credentials,'omit')
  for (const text of ['<think>private</think>',token,'x'.repeat(70000)]) {
    reply={text}
    await assert.rejects(p.trial('api',sample),/Polish trial failed/)
  }
  assert.equal(effects.length,before)
  p.stop()
  await assert.rejects(p.trial('api',sample))
  assert.equal(calls.length,4)
})

test('BYOK is unavailable until approved, uses an isolated chat and rejects tool calls',async t=>{
  const message={role:'assistant',content:'Example.'}
  const {dashboard:p,field,choose,calls}=await setup(t,{fetch:()=>Response.json({choices:[{message,finish_reason:'stop'}]})})
  choose('byok')
  field('byok-url').value='https://provider.example/v1/chat/completions'
  field('byok-model').value='test-model'
  field('byok-key').value='example-key'
  field('toggle').click()
  await assert.rejects(p.trial('byok',sample))
  assert.equal(calls.length,0)
  field('byok-consent').checked=true
  field('byok-consent').change()
  field('toggle').click()
  assert.equal(await p.trial('byok',sample),'Example.')
  assert.equal(calls[0].body.messages.length,2)
  assert.deepEqual(calls[0].body.messages[1],{role:'user',content:sample})
  assert.equal(calls[0].body.model,'test-model')
  message.tool_calls=[{}]
  await assert.rejects(p.trial('byok',sample),/Polish trial failed/)
})
