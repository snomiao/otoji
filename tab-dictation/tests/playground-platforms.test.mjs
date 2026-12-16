import {test} from 'node:test'
import assert from 'node:assert/strict'
import LZString from 'lz-string'
import {launchEditor} from '../public/playground-platforms.js'

const code = 'const text = "日本語🎹 & </script></input>"\napp.textContent = text'
const html = '<div id="app"></div>'

function harness(t) {
  const forms = []
  const activation = {isActive:true}
  const document = {
    body: {append(form) {forms.push(form)}},
    createElement(tag) {
      if (tag === 'input') return {}
      assert.equal(tag, 'form')
      return {
        fields:{},
        append(input) {
          assert.equal(input.type, 'hidden')
          this.fields[input.name] = input.value
        },
        submit() { this.submitted = true },
        remove() { this.removed = true }
      }
    }
  }
  for (const [key,value] of Object.entries({navigator:{userActivation:activation},document,fetch:()=>assert.fail('unexpected network call')})) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key])
  }
  return {forms,activation,document}
}

test('no submission without a user gesture, known platform and nonempty code', t=>{
  const {forms,activation} = harness(t)
  activation.isActive = false
  assert.throws(()=>launchEditor('codepen',code),/点击/)
  activation.isActive = true
  for (const target of ['constructor','javascript:alert(1)','https://example.org/']) {
    assert.throws(()=>launchEditor(target,code),/不支持/)
  }
  assert.throws(()=>launchEditor('codepen','  '),/JavaScript/)
  assert.equal(forms.length,0)
})

test('four isolated form payloads preserve Unicode, script delimiters and the app root', t=>{
  const {forms} = harness(t)
  for (const platform of ['stackblitz','codesandbox','codepen','jsfiddle']) launchEditor(platform,code)
  assert.deepEqual(forms.map(form=>form.action),[
    'https://stackblitz.com/run','https://codesandbox.io/api/v1/sandboxes/define',
    'https://codepen.io/pen/define/','https://jsfiddle.net/api/post/library/pure/'
  ])
  for (const form of forms) {
    assert.equal(form.method,'post')
    assert.equal(form.target,'_blank')
    assert.equal(form.rel,'noopener noreferrer')
    assert.ok(form.submitted && form.removed)
  }
  const [stack,csb,pen,fiddle] = forms.map(form=>form.fields)
  assert.equal(stack['project[files][index.js]'],code)
  assert.equal(stack['project[files][index.html]'],html)
  assert.match(csb.parameters,/^[\w-]+$/)
  const b64 = csb.parameters.replaceAll('-','+').replaceAll('_','/')
  const {files} = JSON.parse(LZString.decompressFromBase64(b64))
  assert.equal(files['index.js'].content,code)
  assert.ok(files['index.html'].content.includes(html+'<script src="./index.js">'))
  for (const payload of [JSON.parse(pen.data),fiddle]) {
    assert.equal(payload.html,html)
    assert.equal(payload.js,code)
  }
})

test('failed submission removes the form and reports a useful error', t=>{
  const {forms,document} = harness(t)
  document.body.append = form=>{
    forms.push(form)
    form.submit = ()=>{throw new Error('blocked')}
  }
  assert.throws(()=>launchEditor('codepen',code),/弹出窗口/)
  assert.equal(forms[0].removed,true)
})
