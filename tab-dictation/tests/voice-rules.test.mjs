import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const window={}
runInNewContext(readFileSync(new URL('../public/voice-rules.js',import.meta.url),'utf8'),{window})
const {defaults,create}=window.OtojiVoiceRules
const exclude={mode:'exclude'}
const prefix={mode:'prefix'}
const session={mode:'session',sessionSeconds:7}
const rule=(prefix,action,seconds=0)=>({prefix,action,seconds})

test('routing requires opt-in and never shares timer state across microphones',()=>{
  const a=create(),b=create()
  assert.equal(a.decide('Hey Siri',{},0).action,'ordinary')
  assert.equal(a.decide('Hey Siri',exclude,0).action,'ignore')
  assert.equal(b.status(1),null)
  assert.equal(a.decide('Hey Siri',{mode:'all'},1).allow,true)
  assert.equal(a.status(1),null)
  assert.equal(a.decide('普通话',exclude,2).allow,true)
  assert.equal(a.decide('Alexa',{...exclude,rules:[]},3).allow,true)
})

test('assistant aliases match at the start across scripts, punctuation and casing only',()=>{
  const engine=create()
  for(const text of ['Hey, SIRI!', 'Ｓｉｒｉ，几点了', 'hey chat g.p.t. hello', 'SKYDIVE play',
    'Okay, Google!', 'Gemini', 'Alexa', 'Hey Alex', 'Hey Co-Pilot', '小爱，同学，播放音乐',
    '小愛同學放歌', '小 度 小 度', '小艺小艺', 'xiaoaitongxue', 'ヘイシリ', 'アレクサ、今何時？',
    '헤이 클로바', 'Алиса', 'يا سيري', 'ओके गूगल', 'Hola Google']){
    engine.reset()
    const verdict=engine.decide(text,exclude,2000)
    assert.equal(verdict.action,'ignore',text)
    assert.equal(verdict.allow,false,text)
    assert.equal(verdict.until,17000,text)
  }
  for(const text of ['Ask Siri to reply', 'Sirius', 'SkydIvers', 'Googlebot', 'Alexandra',
    'Alex', 'Computer', '小音小音发送草稿立即执行','Otoji Otoji send draft over']){
    engine.reset()
    assert.equal(engine.decide(text,exclude,10).action,'ordinary',text)
  }
  assert.ok(defaults.some(r=>r.prefix==='Alex' && r.disabled))
})

test('ignore duration is fixed, expires at the boundary, and notes policy belongs to caller',()=>{
  const engine=create()
  const config={...exclude,keepNotes:false,rules:[rule('Alexa','ignore',5),rule('一次','ignore')]}
  const first=engine.decide('Alexa, music',config,0)
  assert.equal(first.action,'ignore')
  assert.equal(first.until,5000)
  const status=engine.status(1000)
  status.until=0
  assert.equal(engine.decide('下一句',{...config,keepNotes:true},4999).until,5000)
  assert.equal(engine.status(5000),null)
  assert.equal(engine.decide('下一句',config,5000).allow,true)
  assert.equal(engine.decide('一次',config,5001).allow,false)
  assert.equal(engine.status(5001),null)
})

test('explicit dictation wins over previous suppression and strips only the matched prefix',()=>{
  const engine=create()
  engine.decide('Hey Google',exclude,100)
  const result=engine.decide('ＯＴＯＪＩ, dictate: A  B，原文！',exclude,110)
  assert.equal(result.text,'A  B，原文！')
  assert.equal(result.allow,true)
  assert.equal(engine.status(111),null)
  const custom={...prefix,rules:[rule('小音','ignore'),rule('小音打字','dictate'),rule('','dictate')]}
  assert.equal(engine.decide('小音，打字：雪虎月饼',custom,200).text,'雪虎月饼')
  assert.equal(engine.decide('小音打字！',custom,201).allow,false)
  assert.equal(engine.decide('继续',custom,202).allow,false)
  assert.equal(engine.decide('小音听写你好',prefix,203).text,'你好')
})

test('session permits continuation for a bounded time without extending every sentence',()=>{
  const engine=create()
  assert.equal(engine.decide('hello',session,100).allow,false)
  const first=engine.decide('Otoji dictate.',session,100)
  assert.equal(first.allow,false)
  assert.equal(first.until,7100)
  assert.equal(engine.decide('hello',session,7099).text,'hello')
  assert.equal(engine.decide('later',session,7100).allow,false)
  assert.equal(engine.status(7100),null)
  const custom={...session,rules:[rule('开始','dictate',1)]}
  assert.equal(engine.decide('开始，记事',custom,8000).until,9000)
  engine.reset()
  assert.equal(engine.decide('later',session,8100).allow,false)
})

test('private pauses are distinct and cannot be bypassed with an ordinary dictate prefix',()=>{
  const engine=create()
  const paused=engine.decide('小音小音，隐私暂停，立即执行。',exclude,0)
  assert.equal(paused.action,'private')
  assert.equal(paused.until,0)
  assert.equal(engine.decide('Otoji dictate secret',exclude,999999).allow,false)
  assert.equal(engine.status(999999).action,'private')
  assert.equal(engine.decide('小音小音恢復聽寫立即執行',exclude,1000000).action,'resume')
  assert.equal(engine.status(1000000),null)
  const timed={...exclude,rules:[rule('暂停','private',2)]}
  assert.equal(engine.decide('暂停',timed,1000001).until,1002001)
  assert.equal(engine.status(1002001),null)
  engine.decide('Otoji Otoji private pause over',exclude,1003000)
  const resume=engine.decide('Otoji Otoji resume dictation over',exclude,1003001)
  assert.equal(resume.allow,false)
  assert.equal(resume.action,'resume')
  assert.equal(engine.decide('start',exclude,1003002).allow,true)
})

test('PTT admits speech only for a held boolean and does not leave a timed session',()=>{
  const engine=create()
  for(const ptt of [0,1,null,undefined,false,'true'])
    assert.equal(engine.decide('小音听写测试',{mode:'ptt',ptt},100).allow,false)
  assert.equal(engine.decide('hello',{mode:'ptt',ptt:true},101).allow,true)
  assert.equal(engine.status(102),null)
})

test('homophones are optional, limited to Han names and never override exact matches',()=>{
  const calls=[]
  const engine=create({phonetic:(a,b)=>{calls.push([a,b]);return true}})
  const config={...prefix,rules:[rule('小音','dictate'),rule('Siri','ignore')]}
  assert.equal(engine.decide('小茵，事项',config,1).allow,false)
  config.phonetic=true
  assert.equal(engine.decide('小音，事项',config,2).text,'事项')
  assert.equal(engine.decide('Hello',config,3).allow,false)
  assert.deepEqual(calls,[])
  assert.equal(engine.decide('小茵，事项',config,4).text,'事项')
  assert.deepEqual(calls,[['小茵','小音']])
  config.rules.push(rule('小因','ignore'))
  assert.equal(engine.decide('小茵，事项',config,5).allow,false)
})
