import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import {notebook} from '../notes.js'
const words=(...values)=>values.map((text,i)=>({id:'id'+i,text}))
test('manual correction and deletion survive late ASR versions; undo restores only user edits',()=>{
  const n=notebook()
  n.revise(words('Alpha ','Beta'))
  n.change(0,6,'A ')
  n.undo.stopCapturing()
  n.change(2,6,'')
  n.revise(words('Alpha! ','Beta!','Gamma'))
  assert.equal(n.body.toString(),'A Gamma')
  n.undo.undo()
  assert.equal(n.body.toString(),'A BetaGamma')
  n.reset()
  n.undo.undo()
  assert.equal(n.body.length,0)
})
test('late intervals and shrinking results preserve speech order',()=>{
  const n=notebook()
  n.revise([{id:'id1',text:'山'}])
  n.revise(words('青','山','海'))
  assert.equal(n.body.toString(),'青山海')
  n.revise(words('高','山'))
  assert.equal(n.body.toString(),'高山')
})
test('independent CRDT edits merge without replay or a shared server',()=>{
  const a=new Y.Doc(),b=new Y.Doc()
  const left=notebook(a), right=notebook(b)
  left.revise(words('初稿'))
  Y.applyUpdate(b,Y.encodeStateAsUpdate(a))
  left.change(0,1,'手')
  right.change(2,2,'。')
  Y.applyUpdate(a,Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b,Y.encodeStateAsUpdate(a))
  assert.equal(left.body.toString(),'手稿。')
  assert.equal(right.body.toString(),left.body.toString())
})
