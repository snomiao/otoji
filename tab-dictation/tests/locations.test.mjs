import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=readFileSync(new URL('../public/locations.js',import.meta.url),'utf8')
function fixture(url,browser=false) {
  const ids=new Map(),rows=[],opened=[],confirmed=[]
  let choice='',allow=false
  class Element {
    constructor(){this.listeners={};this.dataset={};this.value='';this.children=[]}
    setAttribute(name,value){this[name]=value}
    append(...items){this.children.push(...items)}
    after(...items){rows.push(...items)}
    remove(){
      const list=this.parent?.options || rows
      if(list.includes(this))list.splice(list.indexOf(this),1)
    }
    add(item){item.parent=this;this.options.push(item)}
    addEventListener(name,fn,{signal}){
      const group=this.listeners[name]??=new Set()
      group.add(fn)
      signal.addEventListener('abort',()=>group.delete(fn),{once:true})
    }
    pick(value,trusted=true) {
      this.value=value
      for(const fn of this.listeners.change)fn({isTrusted:trusted,stopImmediatePropagation(){}})
    }
  }
  class Option extends Element {
    constructor(text,value){super();this.textContent=text;this.value=value}
  }
  for(const field of ['dialog','url','model','consent','key','error','cancel','apply'])
    ids.set('provider-'+field,new Element())
  const select=new Element()
  select.options=[]
  select.add(new Option('自动','auto'))
  select.add(new Option('CAM++ · 中英','campp'))
  select.value='auto'
  ids.set('speaker-model',select)
  ids.set('speaker-record',new Element())
  const document={documentElement:{dataset:{browser:String(browser)}},
    getElementById:id=>ids.get(id),createElement:()=>new Element()}
  const window={prompt:()=>choice,confirm:text=>{confirmed.push(text);return allow},
    alert(){},open:(...args)=>opened.push(args)}
  runInNewContext(source,{document,location:new URL(url),window,Option,URL})
  function mount(){
    const ctrl=new AbortController()
    window.TabDictationLocations.mount(ctrl.signal,()=>{})
    return ctrl
  }
  const signal=mount()
  return {select,rows,opened,confirmed,mount,signal,option:k=>select.options.find(o=>o.value===k),
    setURL:v=>choice=v,approve:()=>allow=true}
}

test('CAM++ uses the actual execution location and never opens a URL on mount',()=>{
  for(const [url,browser,label,here] of [
    ['https://otoji.org/dictation/',true,'浏览器','browser'],
    ['http://127.0.0.1:17860/',false,'本机 Otoji App','app'],
    ['http://[::1]:17860/',false,'本机 Otoji App','app'],
    ['https://jr.example.org/dictation/',false,'远端 JR','remote']
  ]){
    const h=fixture(url,browser)
    assert.ok(h.option('campp').textContent.includes(label))
    assert.ok(h.option('campp').textContent.includes('CAM++'))
    assert.equal(h.option(here),undefined)
    assert.equal(h.option('byok').disabled,!browser)
    h.select.pick('campp')
    assert.equal(h.select.value,'campp')
    assert.deepEqual(h.opened,[])
  }
})

test('cross-location selection requires a trusted action, compatible URL and separate confirmation',()=>{
  const h=fixture('https://otoji.org/dictation/',true)
  h.select.pick('campp')
  for(const bad of ['http://host.test/', 'javascript:alert(1)', 'https://x:y@host.test/', 'https://host.test/?key=x','https://host.test/#x','https://localhost/']){
    h.setURL(bad)
    h.select.pick('remote')
  }
  h.setURL('https://host.test/dictation/')
  h.select.pick('remote',false)
  h.select.pick('app')
  assert.equal(h.confirmed.length,0)
  h.select.pick('remote')
  assert.equal(h.confirmed.length,1)
  assert.equal(h.opened.length,0)
  h.approve()
  h.select.pick('remote')
  assert.deepEqual(h.opened,[['https://host.test/dictation/','_blank','noopener,noreferrer']])
  assert.equal(h.select.value,'campp')
  h.setURL('http://127.0.0.1:17860/')
  h.select.pick('app')
  assert.equal(h.opened.at(-1)[0],'http://127.0.0.1:17860/')
})

test('remount cleans the old location controls and keeps a single navigation listener',()=>{
  const h=fixture('https://host.test/dictation/')
  assert.equal(h.rows.length,2)
  h.signal.abort()
  assert.equal(h.rows.length,0)
  h.mount()
  assert.equal(h.rows.length,2)
  h.approve()
  h.select.pick('browser')
  assert.deepEqual(h.opened,[['https://otoji.org/dictation/','_blank','noopener,noreferrer']])
  assert.equal(h.select.value,'auto')
})
