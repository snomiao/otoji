import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import * as Y from 'yjs'
import {notebook,quietNotes,mount} from '../notes.js'
const words=(...values)=>values.map((text,i)=>({id:'id'+i,text}))
test('manual correction and deletion survive late ASR versions; undo restores only user edits',()=>{
  const n=notebook()
  n.revise(words('Alpha ','Beta'))
  n.change(0,6,'A ')
  n.undo.stopCapturing()
  n.change(2,6,'')
  n.revise(words('Alpha ','Beta','Gamma'))
  assert.equal(n.body.toString(),'A Gamma')
  n.undo.undo()
  assert.equal(n.body.toString(),'A BetaGamma')
  n.reset()
  n.undo.undo()
  assert.equal(n.body.length,0)
})
test('late intervals append and revised runs keep their original positions',()=>{
  const n=notebook()
  n.revise([{id:'id1',text:'山'}])
  n.revise(words('青','山','海'))
  assert.equal(n.body.toString(),'山青海')
  n.revise(words('高','山'))
  assert.equal(n.body.toString(),'山高')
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
test('piano hallucinations disappear on the first punctuated article in notes and input',()=>{
  const source=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const env={filterVoice:true}
  const input=runInNewContext(source.slice(source.indexOf('  function quietVoice('),
    source.indexOf('  function rememberOwned('))+'\nquietVoice',env)
  for(const [raw,expected] of [
    ['The.',''],[' THE。',''],['the?!',''],['The. The. The.',''],
    ['The. The piano is playing. The.','The piano is playing.'],
    ['the','the'],['The piano.','The piano.'],['Say the.','Say the.'],['“The.”','“The.”']
  ]){
    assert.equal(quietNotes(words(raw)).texts[0],expected)
    assert.equal(input(raw),expected)
  }
  assert.deepEqual(quietNotes(words('The.','The.','The.')),{count:3,texts:['','','']})
  env.filterVoice=false
  assert.equal(input('The.'),'The.')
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

test('new speech follows manual text even when an earlier interval grows',()=>{
  const n=notebook()
  const line=(id,text)=>({id,text})
  n.revise([line('a','One'),line('b','Two')],true)
  n.change(n.body.length,n.body.length,'\nManual')
  n.revise([line('a','First'),line('late','Three'),line('b','Second')],true)
  assert.equal(n.body.toString(),'First Second\nManual Three')
  n.revise([line('a','A'),line('late','Third'),line('b','Longer second')],true)
  assert.equal(n.body.toString(),'A Longer second\nManual Third')
  n.change(n.body.length,n.body.length,'\n')
  n.revise([line('a','A'),line('late','Third'),line('b','Longer second'),line('c','Four')],true)
  assert.equal(n.body.toString(),'A Longer second\nManual Third\nFour')
})

test('a revised manual sentence forks once at the tail and later versions repair that copy',()=>{
  const n=notebook()
  n.revise(words('今天下雨。','带伞。'))
  n.change(2,4,'晴天')
  n.revise(words('今天下雨。','带伞。'))
  assert.equal(n.body.toString(),'今天晴天。带伞。')
  for(let i=0;i<2;i++)n.revise(words('今天下雪。','带伞。'))
  assert.equal(n.body.toString(),'今天晴天。带伞。今天下雪。')
  n.revise(words('今天下大雪。','记得带伞。'))
  assert.equal(n.body.toString(),'今天晴天。记得带伞。今天下大雪。')
  n.undo.undo()
  n.revise(words('今天有雾。','记得带伞。'))
  assert.equal(n.body.toString(),'今天下雨。记得带伞。今天有雾。')
})
test('a filter toggle alone does not create a new copy after manual changes',()=>{
  const n=notebook()
  const update=text=>n.revise([{id:'a',raw:'嗯嗯嗯。',text}])
  update('嗯嗯嗯。')
  n.change(0,4,'确认。')
  update('')
  update('嗯嗯嗯。')
  assert.equal(n.body.toString(),'确认。')
})

const spoken=(key,start,...sentences)=>({key,start,speechStart:start,speechEnd:start+1000,done:true,sentences})
function renderOriginals(book,entries){
  book.revise(entries.flatMap(entry=>entry.sentences.map((text,i)=>({id:entry.key+'/'+i,text}))),true)
  book.record(entries)
}

test('second pass matches exact times, not repeated text, and keeps immutable originals',()=>{
  const n=notebook()
  const entries=[spoken('a',100,'Hello.'),spoken('b',1200,'Hello.'),spoken('c',2500,'More.')]
  renderOriginals(n,entries)
  assert.equal(n.patch(1300,2200,'Changed.'),false)
  assert.equal(n.patch(1200,2100,'Changed.'),false)
  assert.equal(n.patch(1200,2200,'Changed.'),true)
  assert.equal(n.body.toString(),'Hello. Changed. More.')
  assert.deepEqual(n.originals().map(r=>r.text),['Hello.','Hello.','More.'])
  assert.throws(()=>{n.originals()[1].text='edited'})
  assert.throws(()=>n.originals().pop())
  renderOriginals(n,entries)
  assert.equal(n.patch(1200,2200,'Again.'),false)
  assert.equal(n.body.toString(),'Hello. Changed. More.')
  n.undo.undo()
  assert.equal(n.body.toString(),'Hello. Hello. More.')
  n.reset()
  assert.equal(n.originals().length,0)
  assert.equal(n.patch(1200,2200,'Never restore'),false)
})

test('one contiguous interval may contain multiple original sentences and segments',()=>{
  const n=notebook()
  renderOriginals(n,[spoken('a',10,'One.','Two.'),spoken('b',1200,'Three.')])
  assert.equal(n.patch(10,2200,'Revised.'),true)
  assert.equal(n.body.toString(),'Revised.')
  assert.equal(n.originals()[0].text,'One. Two.')
  n.undo.undo()
  assert.equal(n.body.toString(),'One. Two. Three.')
})

test('manual insertions, deletions, ambiguous ranges and unfinished entries abort the whole patch',()=>{
  const rows=[spoken('a',10,'你好。'),spoken('b',1200,'晚上好。')]
  for(const edit of [[1,2,'好'],[3,3,' '],[3,4,''],[5,5,'A']]){
    const n=notebook()
    renderOriginals(n,rows)
    n.change(...edit)
    const before=n.body.toString()
    assert.equal(n.patch(0,2400,'换掉'),false)
    assert.equal(n.body.toString(),before)
  }
  for(const invalid of [{done:false},{skipped:true},{speechEnd:undefined},{speechStart:500}]){
    const n=notebook()
    renderOriginals(n,[rows[0],{...rows[1],...invalid}])
    assert.equal(n.patch(0,2400,'换掉'),false)
    assert.equal(n.body.toString(),'你好。晚上好。')
  }
})

test('rehydration retains unchanged anchors only and never records manual text or origin',()=>{
  const n=notebook()
  renderOriginals(n,[spoken('site-A',10,'Alpha.'),spoken('site-B',1200,'Beta.')])
  n.change(0,5,'manual')
  const snapshot=JSON.stringify(n.anchors())
  assert.doesNotMatch(snapshot,/site-|manual/)
  const next=notebook()
  next.restore(n.body.toString(),JSON.parse(snapshot))
  assert.equal(next.patch(10,1010,'No.'),false)
  assert.equal(next.patch(1200,2200,'Bravo.'),true)
  assert.equal(next.body.toString(),'manual. Bravo.')
  assert.equal(next.originals()[0].text,'Alpha.')
  const stale=notebook()
  stale.restore('manual. Other.',JSON.parse(snapshot))
  assert.equal(stale.patch(1200,2200,'No.'),false)
})

test('another tab editing the snapshot vetoes a late review, even after hot remount',t=>{
  const data=new Map()
  const stored=Object.getOwnPropertyDescriptor(globalThis,'localStorage'), document=globalThis.document
  t.after(()=>{
    if(stored===undefined)delete globalThis.localStorage
    else Object.defineProperty(globalThis,'localStorage',stored)
    if(document===undefined)delete globalThis.document
    else globalThis.document=document
  })
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,v),
    removeItem:k=>data.delete(k)
  }})
  const create=()=>({
    value:'',selectionStart:0,selectionEnd:0,
    closest(){return this},classList:{toggle(){}},setAttribute(){},before(){},remove(){},replaceChildren(){},
    setRangeText(text,from,to){this.value=this.value.slice(0,from)+text+this.value.slice(to)}
  })
  const history={}
  const init=()=>{
    const elements=new Map()
    globalThis.document={createElement:create,getElementById(id){
      if(!elements.has(id))elements.set(id,create())
      return elements.get(id)
    }}
    return mount(history,()=>{},new AbortController().signal)
  }
  const first=init()
  first.sync([spoken('a',100,'Original.')])
  assert.equal(data.get('otoji.notes.v1'),'Original.')
  assert.equal(JSON.parse(data.get('otoji.notes.originals.v1'))[0].text,'Original.')
  assert.equal(first.patch(100,1100,'The. The. The.'),false)
  assert.equal(data.get('otoji.notes.v1'),'Original.')
  data.set('otoji.notes.v1','New text in another tab.')
  assert.equal(first.patch(100,1100,'Revised.'),false)
  assert.equal(init().patch(100,1100,'Revised.'),false)
  assert.equal(data.get('otoji.notes.v1'),'New text in another tab.')
  assert.equal(history.notebook.body.toString(),'Original.')
})
