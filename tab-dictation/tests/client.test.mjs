// Pure client checks with no browser extension, network requests or audio device.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const load = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8')

test('generated word filter and ICU name recovery', () => {
  const script = load('tab-dictation.user.js')
  assert.ok(!script.includes('__COMMON_WORDS_BLOOM__'))
  const start = script.indexOf('  let known')
  const end = script.indexOf('  const inView', start)
  assert.ok(start > 0 && end > start)
  const {commonWord, candidates} = runInNewContext(
    script.slice(start, end) + '\n;({commonWord,candidates})', {TextEncoder, atob, Intl})
  for (const term of ['Windows', 'hello', 'Ｈｅｌｌｏ', '学院', '输入', '語音', '學院', '測試', '日本']) {
    assert.equal(commonWord(term), true, term)
  }
  for (const term of ['FjordZebra', 'NimbusZebra', '張凌嶸', '小茉藍', '林若曦']) {
    assert.equal(commonWord(term), false, term)
    const sentence = 'Hello ' + term + '。'
    const item = candidates(sentence).find(item => item.segment === term)
    assert.equal(item?.index, 6, term)
    assert.equal(sentence.slice(item.index, item.index + item.segment.length), term)
  }
  assert.ok(!candidates('点击按钮').some(t => t.segment === '点击按钮'))
})

for (const rate of [16000, 44100, 48000, 96000]) {
  test('worklet produces exactly fifty timestamped frames at ' + rate + ' Hz', () => {
    const frames = []
    let Worklet
    const context = {
      AudioWorkletProcessor: class {
        port = {postMessage: frame => frames.push(frame)}
      },
      currentFrame:0, sampleRate:rate,
      registerProcessor:(name, worklet) => { assert.equal(name, 'capture'); Worklet = worklet },
    }
    runInNewContext(load('meter.js'), context)
    const capture = new Worklet()
    for (let offset = 0; offset < rate; offset += 128) {
      context.currentFrame = offset
      const samples = new Float32Array(Math.min(128, rate - offset)).fill(.25)
      assert.equal(capture.process([[samples]]), true)
    }
    assert.equal(frames.length, 50)
    frames.forEach(({start,frame,peak}, i) => {
      assert.ok(Math.abs(start - i * 20) < .001)
      assert.equal(frame.byteLength, 648)
      assert.equal(peak, .25)
      assert.equal(new DataView(frame).getInt16(8, true), 8192)
    })
  })
}

test('a named preview records its own focused caret move instead of cancelling speech', () => {
  const src=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const start=src.indexOf('  const previews=new WeakMap()')
  const end=src.indexOf('\n  panelSession =',start)
  class Textarea {
    get value(){return this.text || ''}
    set value(value){this.text=value;this.selectionStart=this.selectionEnd=value.length}
    dispatchEvent(){return true}
  }
  const el=Object.assign(new Textarea(),{tagName:'TEXTAREA',maxLength:-1,selectionStart:0,selectionEnd:0})
  const group={el,expected:'',points:[0,0]}
  const context={active:{group},HTMLTextAreaElement:Textarea,InputEvent:class{},
    namedEligible:()=>true,routeKey:()=>'key',samePage:()=>true,terminalScreen:()=>false,
    value:el=>el.value,selection:el=>[el.selectionStart,el.selectionEnd],
    slackEditor:()=>false,space:()=>'',rendering:false,pageId:'page'}
  const preview=runInNewContext(src.slice(start,end)+'\npreviewDraft',context)
  assert.equal(preview(el,'token','语音测试',false),true)
  assert.equal(group.expected,'语音测试')
  assert.deepEqual(group.points,[4,4])
})

test('closing the typed surface during disposal leaves route snapshotting to the wake client', () => {
  const src=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const start=src.indexOf('  function closeTyped()')
  const end=src.indexOf('\n  if(local){',start)
  let repairs=0
  const signal={aborted:true}
  const ctx={hot:{signal},clearTimeout(){},typedTimer:0,typedOwner:'',
    syncWake(){repairs++}}
  const close=runInNewContext(src.slice(start,end)+'\ncloseTyped',ctx)
  close()
  assert.equal(repairs,0)
  signal.aborted=false
  close()
  assert.equal(repairs,1)
})

test('Dot writes one owned final paragraph and refuses a changed draft or editor',()=>{
  const src=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const paragraph=src.slice(src.indexOf('  function slackInsert('),src.indexOf('  function pinned('))
  const previews=src.slice(src.indexOf('  const previews=new WeakMap()'),src.indexOf('\n  panelSession ='))
  function fixture(){
    let writes=0
    const line={tagName:'P',firstChild:{nodeName:'BR'},childNodes:[{}],querySelector:()=>null,
      replaceChildren(node){this.firstChild=node;this.childNodes=[node];writes++}}
    const el={tagName:'DIV',isContentEditable:true,matches:()=>true,childNodes:[line],firstElementChild:line,
      querySelector:()=>null,dispatchEvent:()=>true,
      appendChild(){throw Error('must not append outside the existing paragraph')}}
    const ctx={dotPage:()=>true,active:null,deepFocus:()=>null,
      document:{createTextNode:data=>({data,nodeType:3})},InputEvent:class{},
      namedEligible:()=>true,routeKey:()=>'key',samePage:()=>true,terminalScreen:()=>false,
      value:el=>el.firstElementChild.firstChild.data||'',slackEditor:()=>false,space:()=>'',
      rendering:false,pageId:'page',recordDelivery(){},id:()=>'test'}
    const route=runInNewContext(paragraph+previews+'\nrouteDraft',ctx)
    return {el,line,write:()=>route(el,'test',true),writes:()=>writes}
  }
  const a=fixture()
  assert.equal(a.write(),true)
  assert.equal(a.writes(),1)
  assert.equal(a.line.firstChild.data,'test')
  for(const change of [
    ({line})=>{line.firstChild={data:'manual',nodeType:3}},
    ({line})=>{line.firstChild={nodeName:'IMG'}},
    ({el})=>{el.childNodes.push({})},
    ({el})=>{el.querySelector=()=>({})},
    ({el,line})=>{el.dispatchEvent=()=>{el.firstElementChild={...line};return true}},
    ({el,line})=>{el.dispatchEvent=()=>{line.firstChild={data:'edited',nodeType:3};return true}}
  ]){
    const f=fixture()
    change(f)
    assert.equal(f.write(),false,String(change))
    assert.equal(f.writes(),0)
  }
})

test('the default pill clears the Dot composer without moving above the viewport',()=>{
  const src=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const position=runInNewContext(src.slice(src.indexOf('  function aboveComposer('),
    src.indexOf('  function installBadgePosition('))+'\naboveComposer')
  assert.equal(position(942,32,0,{top:936,bottom:966}),888)
  assert.equal(position(942,32,20,{top:956,bottom:986}),888)
  assert.equal(position(942,32,0,{top:200,bottom:230}),942)
  assert.equal(position(10,32,0,{top:15,bottom:35}),10)
})

test('xterm transient helper input keeps only the visual badge through the typing guard',()=>{
  const src=readFileSync(new URL('../client.user.js',import.meta.url),'utf8')
  const part=(start,end)=>src.slice(src.indexOf('  function '+start+'('),src.indexOf('  function '+end+'('))
  const proxy={isConnected:true,tagName:'TEXTAREA',value:'x',matches:()=>false,classList:{contains:()=>true}}
  const terminal={closest:()=>true,getBoundingClientRect:()=>({left:0,top:0,right:500,bottom:200,width:500,height:200}),
    getRootNode:()=>({elementFromPoint:()=>terminal}),contains:node=>node===terminal}
  const group={el:proxy}
  let guard,retained=false,expired=false
  const env={
    rendering:false,session:'test',ownedDrafts:new Map(),fields:new Map([[proxy,group]]),
    active:{group},debug:{},editing:null,resumeAt:0,editTimer:null,composing:false,
    clearTimeout(){},setTimeout(fn){guard=fn},reconcile(){},selectionBadge(){expired=!env.keepEditingBadge()},
    invalidate(){retained=env.keepEditingBadge()},deepFocus:()=>proxy,samePage:()=>true,
    inputAllowed:()=>true,currentLock:()=>null,relay:false,pinned:()=>false,blocked:false,suspended:false,
    document:{hasFocus:()=>true,visibilityState:'visible'},now:()=>1,validUntil:1000,
    terminalScreen:()=>terminal,privateEditor:()=>false,frameVisible:()=>true,inView:()=>true,
    getComputedStyle:()=>({visibility:'visible'}),innerWidth:800,innerHeight:600
  }
  runInNewContext([part('eligible','dotPage'),part('keepEditingBadge','selectionBadge'),
    part('manual','caretMoved')].join('\n'),env)
  env.manual({composedPath:()=>[proxy]})
  assert.equal(retained,true)
  assert.equal(env.eligible(proxy),false)
  assert.equal(env.eligible(proxy,true,true),false)
  assert.equal(env.eligible(proxy,true,true,true,'idle'),false)
  env.privateEditor=()=>true
  assert.equal(env.keepEditingBadge(),false)
  env.privateEditor=()=>false
  guard()
  assert.equal(expired,true)
  assert.equal(env.eligible(proxy),false)
  proxy.value=''
  assert.equal(env.eligible(proxy),true)
})
