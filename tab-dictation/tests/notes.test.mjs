import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import {notebook,quietNotes} from '../notes.js'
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

test('humming alone is omitted while answers and actual speech survive',()=>{
  for(const hum of ['嗯嗯嗯嗯。','嗯，嗯 嗯～','唔嗯唔…']){
    assert.deepEqual(quietNotes(words(hum+'继续工作。')).texts,['继续工作。'])
  }
  for(const text of ['嗯','嗯嗯。','嗯，我同意。','他说嗯嗯嗯嗯。'])
    assert.deepEqual(quietNotes(words(text)).texts,[text])
})
test('mixed short ASR loops drop across snapshots and within a single sentence',()=>{
  const {texts,count}=quietNotes(words('Yeah.','The.','Yeah.','嗯。','Yeah.','天气点样。','Yeah. Yeah. Okay. Yeah. 柳兔灯笼。','立即发送'))
  assert.equal(texts.join(''),'天气点样。柳兔灯笼。立即发送')
  assert.equal(count,9)
  assert.deepEqual(quietNotes(words('Buzz.','Buzz.','Buzz.','Buzz.')).texts,['Buzz.','','',''])
  assert.equal(quietNotes(words('Yeah yeah yeah yeah')).count,1)
})
test('short answers, numbers, commands, names, pauses and distinct sessions stay intact',()=>{
  const items=words('Yeah.','Okay.','No.','No.','No.','No.','完毕','完毕','over','over','柳兔灯笼。','123.','嗯。')
  assert.deepEqual(quietNotes(items).texts,items.map(x=>x.text))
  assert.equal(quietNotes([0,1,2,3].map(i=>({text:'Yeah.',start:i*20000}))).count,0)
  assert.equal(quietNotes([1,1,2,2].map(session=>({text:'Yeah.',session}))).count,0)
})
test('affirmative loops and their short tail stop at real speech',()=>{
  const sample='Yes. Yes. Okay. Yes. Yes. Yes. Maybe.我。H. M. No. Mh.'
  assert.equal(quietNotes(words(sample)).texts.join(''),'')
  assert.equal(quietNotes(words(...sample.split(/(?<=[.。])/),'今天开会。','Yes.')).texts.join(''),'今天开会。Yes.')
  assert.equal(quietNotes(words('Yes. Yes. Okay. No.')).count,0)
})
test('a hidden ASR revision can become speech and manual edits survive filtering',()=>{
  const n=notebook()
  n.revise(words('Yeah.','Yeah.'))
  n.change(0,5,'Keep.')
  n.revise(words(...quietNotes(words('Yeah.','Yeah.','Yeah.')).texts))
  assert.equal(n.body.toString(),'Keep.')
  n.revise(words('Yeah.','New.','Yeah.'))
  assert.equal(n.body.toString(),'Keep.New.Yeah.')
})
