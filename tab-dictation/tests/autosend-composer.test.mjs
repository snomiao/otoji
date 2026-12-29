// Read-only DOM doubles. No browser, input events, network or real send action.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const client = readFileSync(new URL('../client.user.js', import.meta.url), 'utf8')
const sensitive = client.match(/^[ \t]*const sensitive = .+$/m)?.[0]
const dotPage = client.match(/^([ \t]*)function dotPage\(\) \{[\s\S]*?^\1\}/m)?.[0]
const resolver = client.match(/^([ \t]*)function sendControl\(el,routed = false,inspect = false,namedRoute = false\) \{[\s\S]*?^\1\}/m)?.[0]
assert.ok(sensitive && dotPage && resolver, 'client.user.js must define sensitive and sendControl(el)')

function fixture({form = true, depth = 0, field = 'textarea', button = 'button', attrs = {}, name = 'Send', url = 'https://chat.example.test/room'} = {}) {
  const doc = {hasFocus:() => true, visibilityState:'visible', baseURI:url}
  const env = {document:doc, location:new URL(doc.baseURI), URL, innerWidth:900, innerHeight:600,
    pinned:()=>false, deepFocus:() => doc.focused, eligible:el => el.isConnected && !el.blocked,
    getComputedStyle:node => node.style}
  function node(tag, parent, attrs = {}, text = '') {
    const child = {
      tagName:tag.toUpperCase(), parentElement:parent, attrs, textContent:text, children:[], isConnected:true,
      style:{visibility:'visible', opacity:'1', pointerEvents:'auto'},
      rect:{left:40, right:90, top:50, bottom:80, width:50, height:30},
      get type() { return attrs.type || (tag === 'input' ? 'text' : tag === 'button' ? 'submit' : '') },
      get isContentEditable() { return attrs.contenteditable === 'true' },
      get form() { return ['input','textarea','button'].includes(tag) ? this.closest('form') : undefined },
      get elements() { return this.querySelectorAll('input,textarea,button,select') },
      hasAttribute:key => Object.hasOwn(attrs, key), getAttribute:key => attrs[key] ?? null,
      getRootNode:() => doc, getBoundingClientRect() { return this.rect }, checkVisibility:() => true,
      contains(item) { return !!item && (item === this || this.contains(item.parentElement)) },
      matches(selector) {
        return selector.split(',').some(rule => {
          if (rule === ':disabled') return this.disabled || this.hasAttribute('disabled')
          const m = /^(\w+)?(?:\[([\w-]+)(?:(\*?=)"([^"]*)"( i)?)?\])?$/.exec(rule)
          assert.ok(m, 'unhandled selector ' + rule)
          const [,type,key,op,expected] = m
          if (type && tag !== type) return false
          if (!op) return !key || this.hasAttribute(key)
          return op === '*=' ? attrs[key]?.includes(expected) : attrs[key] === expected
        })
      },
      closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null },
      querySelectorAll(selector) {
        return this.children.flatMap(n => [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)])
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null },
      get value() { throw Error('read a field value') },
      click() { throw Error('clicked') }, dispatchEvent() { throw Error('sent event') }
    }
    parent?.children.push(child)
    return child
  }
  doc.body = node('body')
  const scope = node(form ? 'form' : 'div', doc.body)
  let container = scope
  for (let i = 0; i < depth; ++i) container = node('div', container)
  const input = doc.focused = node(field, container, field === 'div' ? {contenteditable:'true'} : {})
  const send = node(button, scope, attrs, name)
  doc.hit = node('span', send)
  doc.elementFromPoint = () => doc.hit
  doc.getElementById = id => doc.body.querySelectorAll('[id]').find(n => n.attrs.id === id)
  const resolve = runInNewContext(sensitive + '\n' + dotPage + '\n' + resolver + '\nsendControl', env)
  return {node, scope, input, send, doc, env, check:() => resolve(input)}
}

test('recognizes explicit send names, static labels, submit values and chat send markers', () => {
  for (const options of [
    ...['Send', 'Send message', '发送', '发送消息', '傳送', '發送訊息', '送信'].map(name => ({name})),
    {name:'', button:'input', attrs:{type:'submit', value:'Send'}},
    {name:'', button:'div', attrs:{role:'button', 'aria-label':'Send message'}},
    {name:'', field:'div', attrs:{'data-testid':'send-button'}},
    {name:'', field:'input', attrs:{title:'  Send   message  '}}
  ]) {
    const f = fixture(options)
    assert.equal(f.check(), f.send, JSON.stringify(options))
  }
  const f = fixture({name:'', attrs:{'aria-labelledby':'send-label'}})
  f.node('span', f.scope, {id:'send-label'}, '发送')
  f.node('button', f.scope, {type:'button'}, 'Emoji')
  assert.equal(f.check(), f.send)
})

test('matches just one nearby composer and never falls through to another form', () => {
  for (const depth of [0, 1, 2]) {
    const f = fixture({form:false, depth})
    assert.equal(f.check(), depth < 2 ? f.send : null)
    f.node('button', f.scope, {type:'button'}, 'Emoji')
    assert.equal(f.check(), null)
  }
  for (const add of [
    f => f.node('button', f.scope, {}, 'Send'),
    f => f.node('button', f.scope, {}, 'Submit'),
    f => f.node('form', f.scope),
    f => Object.defineProperty(f.send, 'form', {value:null}),
    f => Object.defineProperty(f.scope, 'elements', {value:[f.node('input', f.doc.body)]})
  ]) {
    const f = fixture()
    add(f)
    assert.equal(f.check(), null)
  }
})

test('rejects ambiguous, generic, dangerous or contradictory actions', () => {
  for (const options of [
    ...['', 'Submit', '提交', 'Send money', 'Send email', 'Resend', 'Send invitation'].map(name => ({name})),
    {button:'span'}, {button:'input', attrs:{type:'button', role:'button', value:'Send'}},
    {button:'a', attrs:{href:'/delete', role:'button'}},
    {name:'Delete', attrs:{'data-testid':'send-button'}},
    {attrs:{'aria-label':'Send payment'}}, {attrs:{title:'Send email'}},
    {attrs:{'aria-labelledby':'missing'}}, {attrs:{formaction:'/send'}}, {attrs:{'aria-haspopup':'menu'}}
  ]) assert.equal(fixture(options).check(), null, JSON.stringify(options))
})

test('excludes extra fields, files, mail, payment and password contexts', () => {
  for (const change of [
    ...['password','file','email','text','hidden'].map(type => f => f.node('input', f.scope, {type})),
    f => f.node('textarea', f.scope), f => f.node('select', f.scope),
    f => f.node('div', f.scope, {role:'textbox'}), f => f.node('div', f.scope, {'data-attachment':'1'}),
    f => f.node('img', f.input), f => { f.input.attrs.placeholder = '密码' },
    f => { f.scope.attrs['aria-label'] = '转账' }, f => { f.scope.attrs.action = '/checkout' },
    f => { f.scope.attrs.action = 'https://other.example.test/send' },
    f => { f.env.location = new URL('https://mail.example.test/compose') }
  ]) {
    const f = fixture()
    change(f)
    assert.equal(f.check(), null, String(change))
  }
})

const dotURL='https://chatgpt.com/dots/01234567-89ab-cdef-1234-56789abcdef0~0123456789abcdef0123456789abcdef'
function dotComposer(depth=4) {
  const f=fixture({url:dotURL,form:false,depth,field:'div',name:'',attrs:{type:'button','aria-label':'发送'}})
  Object.assign(f.input.attrs,{role:'textbox','aria-label':'消息'})
  const add=f.node('button',f.scope,{type:'button','aria-label':'添加文件等内容'})
  const dictate=f.node('button',f.scope,{type:'button','aria-label':'听写'})
  return {...f,add,dictate}
}

test('recognizes only the explicit Send action inside Dot’s formless message composer',()=>{
  const f=dotComposer()
  assert.equal(f.check(),f.send)
  Object.assign(f.input.attrs,{'aria-label':'Message'})
  f.add.attrs['aria-label']='Add files and more'
  f.dictate.attrs['aria-label']='Dictate'
  f.send.attrs['aria-label']='Send message'
  assert.equal(f.check(),f.send)
  assert.equal(dotComposer(5).check(),null)
})

test('Dot rejects ambiguous, changed, obscured or nonempty attachment contexts',()=>{
  for(const change of [
    ...['https://chatgpt.com/','https://chatgpt.com/dots/new',dotURL+'/other',
        dotURL.replace('chatgpt.com','chatgpt.com.example.test')].map(url=>f=>{f.env.location=new URL(url)}),
    f=>{f.input.attrs.role='searchbox'}, f=>{f.input.attrs['aria-label']='Note'},
    f=>{f.add.attrs['aria-expanded']='true'}, f=>{f.add.attrs['aria-label']='删除附件'},
    f=>{f.dictate.attrs['aria-label']='发送'}, f=>{f.dictate.attrs['aria-label']='Submit'},
    f=>{f.send.attrs.type='submit'}, f=>{f.send.attrs.title='Delete'},
    f=>{f.send.disabled=true}, f=>{f.send.attrs.form='elsewhere'}, f=>{f.doc.hit=f.add},
    f=>{delete f.send.attrs['aria-label']; f.send.attrs['data-testid']='send-button'},
    f=>f.node('button',f.scope,{type:'button','aria-label':'Send'}),
    f=>f.node('input',f.scope,{type:'file'}), f=>f.node('div',f.scope,{'data-attachment':'1'}),
    f=>f.node('img',f.input), f=>f.node('div',f.scope,{role:'textbox'})
  ]){
    const f=dotComposer()
    change(f)
    assert.equal(f.check(),null,String(change))
  }
})

function chatgptComposer(url='https://chatgpt.com/') {
  const f=fixture({url,field:'div',name:'',attrs:{type:'submit','aria-label':'发送'}})
  f.scope.attrs['data-chatgpt-composer']=''
  f.input.attrs['data-composer-markdown']=''
  f.input.attrs.role='textbox'
  const file=f.node('input',f.scope,{type:'file'})
  file.style.display='none'
  file.files=[]
  const add=f.node('button',f.scope,{type:'button','aria-label':'添加文件等内容',
    'aria-expanded':'false','data-composer-navigation-target':''})
  f.node('button',f.scope,{type:'button','aria-label':'听写'})
  return {f,file,add}
}

test('recognizes the live ChatGPT composer with an empty dormant picker and a closed attachment menu',()=>{
  const {f}=chatgptComposer()
  assert.equal(f.check(),f.send)
})

test('the ChatGPT exception never applies to uploads, an open menu, another origin or another editor',()=>{
  for(const mutate of [
    ({f})=>{f.env.location=new URL('https://chatgpt.com.example.test/')},
    ({f})=>{delete f.scope.attrs['data-chatgpt-composer']},
    ({f})=>{delete f.input.attrs['data-composer-markdown']},
    ({file})=>{file.files=[{}]},
    ({file})=>{file.style.display='block'},
    ({add})=>{add.attrs['aria-expanded']='true'},
    ({add})=>{add.attrs.formaction='/upload'},
    ({f})=>f.node('div',f.scope,{'data-file-id':'test-file'}),
    ({f})=>f.node('button',f.scope,{type:'button','aria-label':'移除文件'}),
    ({f})=>f.node('button',f.scope,{type:'submit','aria-label':'发送'}),
    ({f})=>f.node('div',f.scope,{role:'textbox'})
  ]){
    const x=chatgptComposer()
    mutate(x)
    assert.equal(x.f.check(),null,String(mutate))
  }
})

test('requires active focus, visibility, enabled state and an unobstructed hit', () => {
  for (const change of [
    f => { f.input.blocked = true }, f => { f.doc.focused = null },
    f => { f.doc.hasFocus = () => false }, f => { f.doc.visibilityState = 'hidden' },
    f => { f.send.disabled = true }, f => { f.scope.attrs.inert = '' },
    f => { f.send.attrs['aria-disabled'] = 'true' }, f => { f.send.attrs['aria-hidden'] = 'true' },
    f => { f.send.checkVisibility = () => false }, f => { f.send.isConnected = false },
    f => { f.send.style.opacity = '0' }, f => { f.send.style.pointerEvents = 'none' },
    f => { f.send.rect.right = 1000 }, f => { f.doc.hit = f.node('div', f.doc.body) },
    f => { f.doc.elementFromPoint = () => { f.doc.focused = null; return f.send } }
  ]) {
    const f = fixture()
    change(f)
    assert.equal(f.check(), null, String(change))
  }
})

test('Slack resolves the immediate send action only in a single unambiguous channel editor', () => {
  const src = client.slice(client.indexOf('  function slackEditor('),client.indexOf('  function slackInsert('))
  let attachment = false, editors = 1
  const button = {
    classList:{contains:s=>s.endsWith('__button--send')}, closest:()=>null,
    getBoundingClientRect:()=>({width:28,height:28,x:25,y:25}),contains:q=>q===button,
  }
  const scope = {
    parentElement:{querySelector:()=>attachment},
    querySelectorAll:selector=>selector==='.ql-editor' ? Array(editors) :
      selector==='button[data-qa="texty_send_button"]' ? [button] : [],
  }
  const el = {matches:()=>true,closest:()=>scope,querySelector:()=>null}
  const location = new URL('https://app.slack.com/client/T123/C456')
  const resolve = runInNewContext(src+';slackButton',{location,document:{elementFromPoint:()=>button},
    inView:()=>true,getComputedStyle:()=>({pointerEvents:'auto'})})
  assert.equal(resolve(el),button)
  button.disabled=true
  assert.equal(resolve(el),null)
  button.disabled=false
  attachment=true
  assert.equal(resolve(el),null)
  attachment=false
  editors=2
  assert.equal(resolve(el),null)
  editors=1
  location.hostname='example.org'
  assert.equal(resolve(el),null)
})
