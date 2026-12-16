import test from 'node:test'
import assert from 'node:assert/strict'
import {applyChain,captureChain,validateChain,yamlChain} from '../public/chain-config.js'

function fixture(browser=false){
  const changes=[]
  const form={
    'asr-model':browser?'lite':'qwen','sleep-mode':'auto','sleep-light':'15',
    'sleep-threshold':'0.5','sleep-enabled':true,'command-input':true,
    'reply-priority':'queue','translate-from':'ja','translate-to':'zh',
    'provider-key':'secret','wake-name':'secret','command-prefix':'secret',
    'send-phrase':'secret','sleep-words':'secret','polish-model':'api',
    'toggle':false,'provider-consent':true,'replay-save':true
  }
  const options=['qwen','lite','browser-lite','browser-qwen','eco','auto','queue','ja','zh']
  const nodes={}
  for(const [id,val] of Object.entries(form)){
    nodes[id]={options:options.map(value=>({value})),
      [typeof val==='boolean'?'checked':'value']:val,
      dispatchEvent(e){
        assert.equal(e.type,'change')
        assert.equal(e.bubbles,true)
        changes.push(id)
        if(id==='sleep-mode')nodes['sleep-light'].value='5'
      }}
  }
  return {document:{documentElement:{dataset:{browser:String(browser)}},getElementById:id=>nodes[id]},changes,nodes}
}
const config=(settings,part='dictation')=>({schema:'otoji.chain.v1',part,settings})
test('portable model IDs always select the browser on JR and the static site',()=>{
  const site=fixture(true),jr=fixture()
  const exported=captureChain(site.document)
  assert.equal(exported.settings['asr-model'],'browser-lite')
  assert.equal(captureChain(jr.document).settings['asr-model'],undefined)
  applyChain(jr.document,exported)
  assert.equal(jr.nodes['asr-model'].value,'browser-lite')
  assert.deepEqual(jr.changes,['asr-model'])
  jr.nodes['asr-model'].value='browser-qwen'
  applyChain(site.document,captureChain(jr.document))
  assert.equal(site.nodes['asr-model'].value,'qwen')
  assert.deepEqual(site.changes,['asr-model'])
})
test('parts separate delivery settings and omit private data and unsupported controls',()=>{
  const {document}=fixture()
  assert.deepEqual(captureChain(document,'ext'),config({'command-input':true,'reply-priority':'queue'},'ext'))
  assert.deepEqual(captureChain(document),config({'sleep-enabled':true,'sleep-mode':'auto',
    'sleep-light':15,'sleep-threshold':.5,'translate-from':'ja','translate-to':'zh'}))
  assert.equal(yamlChain(config({'sleep-light':8,'sleep-mode':'eco','sleep-enabled':false})),
    'schema: otoji.chain.v1\npart: dictation\nsettings:\n  sleep-enabled: false\n  sleep-mode: "eco"\n  sleep-light: 8\n')
  assert.match(yamlChain(config({},'ext')),/settings: \{\}/)
})
test('invalid fields, unsafe paths and cross-part values fail before any change',()=>{
  const {document,changes}=fixture()
  for(const value of [null,[],{},config({},'other'),{...config({}),secret:true},
    config({'sleep-light':9,'sleep-pre':21}),config({'sleep-threshold':Infinity}),
    config({'sleep-enabled':1}),config({'sleep-light':'42'}),config({'command-input':true}),
    config({'asr-model':'lite'}),config({'asr-model':'byok'}),config({'asr-model':'auto'}),
    config({'polish-model':'api'}),config({'toggle':true}),config({'provider-consent':true}),
    config(JSON.parse('{"__proto__":true}')),config({'constructor':1})]){
    assert.throws(()=>validateChain(value))
    assert.throws(()=>applyChain(document,value))
    assert.throws(()=>yamlChain(value))
  }
  assert.deepEqual(changes,[])
})
test('mode resets precede timers and unavailable controls are skipped without fallback',()=>{
  const {nodes,document,changes}=fixture()
  nodes['sleep-enabled'].disabled=true
  const result=applyChain(document,config({'sleep-light':12,'sleep-mode':'eco','sleep-enabled':false,
    'asr-model':'browser-whisper-base','wake-filter':true}))
  assert.deepEqual(result.applied,['sleep-mode','sleep-light'])
  assert.deepEqual(result.skipped,['asr-model','sleep-enabled','wake-filter'])
  assert.deepEqual(changes,result.applied)
  assert.equal(nodes['sleep-light'].value,'12')
  assert.equal(nodes['sleep-enabled'].checked,true)
})

test('a missing local second pass never broadens an existing paid path',()=>{
  const {document,nodes,changes}=fixture()
  nodes['second-model']={value:'byok',options:[{value:'byok'}]}
  nodes['second-rule']={value:'auto',options:[{value:'always'}]}
  const {skipped}=applyChain(document,config({'second-model':'browser-qwen','second-rule':'always'}))
  assert.deepEqual(skipped,['second-model','second-rule'])
  assert.deepEqual(changes,[])
})

test('portable model selections preserve browser subsets without migrating remote paths',()=>{
  const {document}=fixture(true)
  document.getElementById('asr-model').value='auto'
  const matrix={portable:()=>['lite','browser-whisper-base','byok']}
  const cfg=captureChain(document,'dictation',matrix)
  assert.deepEqual(cfg.settings['asr-model'],['browser-lite','browser-whisper-base'])
  let imported
  applyChain(document,cfg,{importModels:v=>{imported=v;return true}})
  assert.deepEqual(imported,['lite','browser-whisper-base'])
  assert.throws(()=>validateChain(config({'asr-model':['browser-lite','byok']})))
})
