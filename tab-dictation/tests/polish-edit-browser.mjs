// Isolated editor mechanics. No live page, permissions, or model calls.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {chromium} from 'playwright-core'

const source=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)))
const code=part('  const value = el =>','  function focusControl(')+
  part('  function polishSpan(','  function replaceDraft(')
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try{
  const page=await browser.newPage()
  await page.setContent('<input><textarea></textarea><div contenteditable="true"></div>')
  const run=(target,action='')=>page.evaluate(({code,target,action})=>{
    const el=document.querySelector(target)
    const prefix='Hello ',suffix=' there',before=prefix+'👩‍💻é'+suffix,next=prefix+'👩‍🚀è'+suffix
    const events=[]
    if(el.isContentEditable)el.textContent=before
    else el.value=before
    el.focus()
    const end=before.length-suffix.length
    if(el.isContentEditable)getSelection().collapse(el.firstChild,end)
    else el.setSelectionRange(end,end)
    const group={el,expected:before,prefix,suffix,points:[end,end],owner:el.parentElement,form:el.form,label:null}
    let allowed=true
    const edit=new Function(`let rendering=false,composing=false,hot=null,validUntil=100
      const now=()=>1,samePage=()=>true,inputAllowed=()=>true,eligible=()=>true,deepFocus=()=>document.activeElement
      ${code}
      return editPolish`)()
    const controller=new AbortController()
    for(const name of ['beforeinput','input','keydown','keyup'])el.addEventListener(name,e=>{
      events.push([name,e.inputType,e.data])
      if(name==='beforeinput' && action==='cancel')e.preventDefault()
      if(name==='beforeinput' && action==='reject' && e.inputType==='insertText')e.preventDefault()
      if(name==='beforeinput' && action==='change')el.value='manual'
      if(name==='input' && action==='focus')document.querySelector('input').focus()
      if(name==='input' && action==='stop')allowed=false
    },{signal:controller.signal})
    const ok=edit(group,next,next.length-suffix.length,false,()=>allowed)
    controller.abort()
    const text=el.isContentEditable?el.textContent:el.value
    return {ok,text,events,before,next,undo:document.queryCommandEnabled('undo')}
  },{code,target,action})
  for(const target of ['input','textarea','div']){
    const result=await run(target)
    assert.equal(result.ok,true,target)
    assert.equal(result.text,result.next)
    if(target!=='div')assert.equal(result.undo,true)
    assert.deepEqual(result.events,[
      ['beforeinput','deleteContentBackward',null],['input','deleteContentBackward',null],
      ['beforeinput','insertText','👩‍🚀è'],['input','insertText','👩‍🚀è']
    ])
    const rejected=await run(target,'reject')
    assert.equal(rejected.ok,false)
    assert.equal(rejected.text,rejected.before)
  }
  for(const action of ['cancel','change','focus','stop']){
    const result=await run('textarea',action)
    assert.equal(result.ok,false)
    assert.ok(!result.events.some(event=>event[1]==='insertText'))
    if(action==='cancel')assert.equal(result.text,result.before)
    if(action==='change')assert.equal(result.text,'manual')
  }
  console.log('Polish backspace, insertion, native undo and stale edit checks passed')
}finally{await browser.close()}
