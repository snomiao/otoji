import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const app = readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
const source = app.slice(app.indexOf('    function mountAdapters()'), app.indexOf('    mountAdapters()')) + '\nmountAdapters()'
const site = 'https://news.example:8443'
function editor(store = new Map()) {
  const fields = new Map()
  function element(tag) {
    return {tagName:tag.toUpperCase(),value:'',dataset:{},children:[],setAttribute() {},focus() {},
      appendChild(child) { this.children.push(child) }, replaceChildren() { this.children=[] },
      dispatchEvent(event) { this[event.type]?.(event) }}
  }
  function $(name) {
    if (!fields.has(name)) fields.set(name,element('input'))
    return fields.get(name)
  }
  runInNewContext(source, {inBrowser:false,document:{createElement:element},location:{pathname:'/dictation/'},
    localStorage:{getItem:key=>store.get(key),setItem:(key,val)=>store.set(key,val)},
    $,listen:(el,name,fn)=>{el[name]=fn},URL,TextEncoder,Event})
  const field = id => $('adapter-'+id)
  return {field,store,
    choose(origin,alias,action) {
      field('origin').value=origin
      field('alias').value=alias
      field('action').value=action
      field('action').change()
    },
    save(trusted=true) { field('form').submit({isTrusted:trusted,preventDefault(){}}) },
    click(row,column) { field('list').click({isTrusted:true,target:field('list').children[row].children[column]}) },
    data() {return JSON.parse($('wake-adapters').value)}
  }
}

test('exact sites retain separate commands and aliases are editable and deletable',()=>{
  const h=editor()
  for(const origin of [site+'/path',site+'?id=1',site+'#hash','file:///a','https://name@news.example']) {
    h.choose(origin,'查一下','list')
    h.save()
    assert.deepEqual(h.data(),{})
  }
  h.choose(site,'Show   List','list')
  h.save(false)
  assert.deepEqual(h.data(),{})
  h.save()
  h.choose('https://news.example','show list','help')
  h.save()
  assert.equal(h.data()[site]['show list'],'list')
  h.click(0,1)
  h.field('alias').value='查一下'
  h.save()
  assert.deepEqual(h.data()[site],{'查一下':'list'})
  h.click(1,2)
  assert.deepEqual(editor(h.store).data(),{[site]:{'查一下':'list'}})
})

test('script approval defaults off, survives reload and resets after editing',()=>{
  const h=editor()
  const code='document.title = args'
  h.choose(site,'设置标题','script')
  h.field('code').value=code
  h.save()
  assert.deepEqual(h.data()[site]['设置标题'],{code,enabled:false})
  h.click(0,1)
  h.field('enabled').checked=true
  h.save()
  const second=editor(h.store)
  second.click(0,1)
  assert.equal(second.field('enabled').checked,true)
  for (const id of ['origin','alias','code']) {
    second.field('enabled').checked=true
    second.field(id).input()
    assert.equal(second.field('enabled').checked,false)
  }
  second.field('code').value='x'.repeat(4097)
  second.save()
  assert.deepEqual(second.data()[site]['设置标题'],{code,enabled:true})
})

test('the editor rejects unknown actions and oversize UTF-8 maps',()=>{
  const h=editor()
  h.choose(site,'do it','not-an-action')
  h.save()
  assert.deepEqual(h.data(),{})
  for(let i=0;i<6;i++) {
    h.choose(site,'命令'+i,'script')
    h.field('code').value='字'.repeat(4096)
    h.save()
  }
  assert.equal(Object.keys(h.data()[site]).length,5)
  assert.match(h.field('status').textContent,/64 KiB/)
})
