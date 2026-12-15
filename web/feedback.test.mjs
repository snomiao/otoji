import {test} from 'node:test'
import assert from 'node:assert/strict'
import {onRequest} from './functions/feedback.js'

test('feedback only delivers explicit plain text to one configured private webhook',async t=>{
  const base='https://otoji.org'
  const env={OTOJI_FEEDBACK_WEBHOOK:'https://hooks.slack.com/services/TTEST/BTEST/dummy'}
  const send=(body,opts={})=>onRequest({env,request:new Request(base+'/feedback',{
    method:'POST',headers:{'Content-Type':'application/json',origin:base},body:JSON.stringify(body),...opts})})
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push([url,JSON.parse(init.body)])
    assert.equal(init.redirect,'manual')
    return new Response(calls.length===1?'ok':'error')
  })
  const page=await onRequest({env,request:new Request(base+'/feedback')})
  assert.equal(page.status,200)
  assert.ok(!(await page.text()).includes('hooks.slack.com'))
  assert.equal((await send({text:'   '})).status,400)
  assert.equal((await send({text:'test',host:'private'})).status,400)
  assert.equal((await send({text:'a'.repeat(1001)})).status,400)
  assert.equal((await send({text:'test'},{headers:{origin:'https://example.org'}})).status,403)
  assert.equal((await send({text:'test'},{method:'OPTIONS',body:undefined})).status,405)
  assert.equal(calls.length,0)
  const text='<!channel> <script> 发送草稿'
  const r=await send({text})
  assert.deepEqual(await r.json(),{ok:true})
  assert.equal(calls[0][0],env.OTOJI_FEEDBACK_WEBHOOK)
  assert.deepEqual(calls[0][1].blocks[0].text,{type:'plain_text',emoji:false,text})
  const rejected=await send({text})
  assert.equal(rejected.status,424)
  assert.deepEqual(await rejected.json(),{ok:false,code:'upstream-200'})
  assert.equal(calls.length,2)
  for(let i=0;i<3;i++)await send({text})
  assert.equal((await send({text})).status,429)
  assert.equal(calls.length,5)
})
