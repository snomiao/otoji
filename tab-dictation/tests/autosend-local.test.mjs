import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const match = source.match(/^([ \t]*)function localPolish\(text\) \{[\s\S]*?^\1\}/m)
assert.ok(match, 'missing localPolish(text)')
const polish = runInNewContext('(' + match[0] + ')')

test('local polishing preserves names, wording, spelling, and explicit punctuation', () => {
  for (const [text, expected] of [
    ['  看看  ', '看看。'],
    ['请看看， 卡卡和凯凯来了', '请看看，卡卡和凯凯来了。'],
    [' 張凌嶸 , 看看 Otoji  ', '張凌嶸，看看 Otoji。'],
    ['你听得见吗', '你听得见吗？'],
    ['真的嗎？', '真的嗎？'],
    ['你好.今天见!', '你好。今天见！'],
    ['  Hi ,Kaka!  Are you there ? ', 'Hi, Kaka! Are you there?'],
    ['Hello\t  Zoë\nand O’Neil', 'Hello Zoë and O’Neil.'],
    ['The value is 3.14', 'The value is 3.14.'],
    ['小明说：“看看。”', '小明说：“看看。”'],
    ['你好。 Next sentence', '你好。 Next sentence.'],
    ['Café Ｋａｋａ 👩‍💻', 'Café Ｋａｋａ 👩‍💻'],
    ['こんにちは世界', 'こんにちは世界。'],
    ['Привет мир', 'Привет мир']
  ]) {
    assert.equal(polish(text), expected)
    assert.equal(polish(expected), expected)
  }
})

test('no autosend for links, domains, addresses or electronic mail', () => {
  for (const text of [
    '打开 https://example.com/join', 'ＨＴＴＰＳ：／／例子．中国', 'www.example.test',
    '联系 example.org', 'example dot com', '去 例子。中國', 'ftp://host', '访问 1.1.1.1',
    'mail@example.org', '小明 ＠ 例子 点 公司', '邮箱是刚才那个', 'my e-mail is on file'
  ]) assert.equal(polish(text), '', text)
})

test('credentials, identity, payments and masked sensitive data require review', () => {
  for (const text of [
    '密码是蓝色', '密 碼 三四', '密钥就在这里', '驗證碼是二三', '我的私鑰', '助记词如下',
    'API key is short', 'sk-test', 'access token foo', 'P I N is one', 'one time code four',
    'ＰＡＳＳＷＯＲＤ no', 'pa\u200dssword', 'bearer test', '不要转账', '付款到此账户',
    '銀行卡', '转 账 十元', '请支付', 'Pay Bob now', 'credit card ending in four', '花费￥五',
    '身份信息', '身分證遮住了', '护照放在家里', 'my SSN', 'national ID', 'my passport',
    '認証コードです', 'パスワード', '비밀번호', '주민등록번호'
  ]) assert.equal(polish(text), '', text)
})

test('long digits, opaque strings, hidden controls and excessive text fail closed', () => {
  for (const text of [
    null, undefined, 12, {}, '', '  \t', '！？', '123456', '一二三四五六', '１ ２ ３-４ ５ ６',
    'one two three four five six', '١٢٣٤٥٦', '電話 03-1234-5678', 'abCd1234eFGh5678',
    'abcdef0123456789', 'x'.repeat(24), 'abc\u202edef', 'abc\u0000def', 'a\u200bb',
    '好'.repeat(241), '𠀀'.repeat(241)
  ]) assert.equal(polish(text), '')
  assert.equal(polish('今年是 2026 年'), '今年是 2026 年。')
  assert.equal(polish('𠀀'.repeat(240)), '𠀀'.repeat(240) + '。')
})

const client = readFileSync(new URL('../client.user.js', import.meta.url), 'utf8')
const delivery = client.slice(client.indexOf('  function unsentOffset('),client.indexOf('  async function refineDraft('))

function composer(text) {
  let time = 10000, timeout
  const sent = [], replies = new Map()
  const el = {value:text,maxLength:-1}
  const lock = {nonce:'n',key:'k',target:'id',index:0,mode:'local',consumed:'',el,until:90000}
  const group = {el,expected:text,lock}
  const info = {version:1,finalLength:text.length,speech:false,refining:false}
  const slice = {text,transcript:text,group,info,version:1,written:1,length:text.length}
  const button = {click() { sent.push(el.value); el.value = '' }}
  const env = {hot:null,active:slice,tabId:'tab',pageId:'page',now:()=>time,sendDelay:1500,
    locked:()=>group.lock === lock, inScope:()=>true, value:()=>el.value,
    sendControl:()=>button, replaceDraft:(_,v)=>{ group.expected = el.value = v },
    displayLock(){}, receipt(){}, stopLock:()=>{ group.lock = null },
    render:()=>{ group.expected = el.value = slice.text.slice(lock.consumed.length).trimStart() },
    setTimeout:(fn,ms)=>{ timeout = {fn,ms} }, clearTimeout:()=>{ timeout = null },
    envelope:(_,index)=>index, GM_getValue:i=>replies.get(i), GM_deleteValue:i=>replies.delete(i),
    keyFor:async()=>1, openBox:async(_,name,p)=>p}
  runInNewContext(delivery,env)
  function add(index,raw) {
    replies.set(index,{index,raw,text:raw+'.',mode:'local',target:'id',tab:'tab',page:'page',at:time})
  }
  async function tick(ms=0,lag=0) {
    time += ms
    slice.confirmedAt = time-lag
    await env.drain(slice)
  }
  return {env,sent,add,tick,info,slice,el,group,timeout:()=>timeout}
}

test('send delay is bounded and requires fresh confirmation after the entire interval',async()=>{
  const {env,sent,add,tick} = composer('Test')
  for (const invalid of [undefined,null,'500',0,499,500.5,5001]) assert.equal(env.delayMs(invalid),1500)
  for (const valid of [500,1500,5000]) assert.equal(env.delayMs(valid),valid)
  add(0,'Test')
  await tick()
  await tick()
  await tick(1500,1)
  assert.deepEqual(sent,[])
  await tick(1)
  assert.deepEqual(sent,['Test.'])
})

test('speech, pending refinement, a partial suffix or delay changes restart the wait', async()=>{
  for (const flag of ['speech','refining','partial','delay']) {
    const {env,sent,add,tick,info,slice} = composer('Test')
    add(0,'Test')
    await tick()
    await tick()
    if (flag === 'partial') slice.transcript += ' new'
    else if (flag === 'delay') env.sendDelay = 500
    else info[flag] = true
    await tick(1500)
    slice.transcript = slice.text
    info.speech = info.refining = false
    await tick(100)
    await tick(env.sendDelay-1)
    assert.deepEqual(sent,[],flag)
    await tick(1)
    assert.deepEqual(sent,['Test.'],flag)
  }
})

test('a new sentence during preview holds all sends until its result arrives, then drains in order', async()=>{
  const {sent,add,tick,info,slice,el} = composer('Alpha')
  add(0,'Alpha')
  await tick()
  await tick()
  assert.equal(el.value,'Alpha.')
  slice.text = slice.transcript = 'Alpha Beta'
  slice.written = info.version = slice.version = 2
  info.finalLength = slice.length = slice.text.length
  await tick(1500)
  await tick(2000)
  assert.deepEqual(sent,[])
  add(1,'Beta')
  await tick()
  await tick()
  await tick(1500)
  assert.deepEqual(sent,['Alpha.'])
  await tick()
  await tick(1500)
  assert.deepEqual(sent,['Alpha.','Beta.'])
})

test('a watchdog timeout, user edit or lost lock prevents an automatic click', async()=>{
  for (const fault of ['watchdog','edit','unlock']) {
    const {timeout,el,group,sent,add,tick} = composer('Test')
    add(0,'Test')
    await tick()
    await tick()
    if (fault === 'watchdog') {
      assert.equal(timeout().ms,2700)
      timeout().fn()
    } else if (fault === 'edit') el.value = 'Keep me'
    else group.lock = null
    await tick(1500)
    assert.deepEqual(sent,[],fault)
    if (fault === 'edit') assert.equal(el.value,'Keep me')
    assert.equal(group.lock,null)
  }
})

test('a configured terminal send phrase is stripped and requires a fresh quiet confirmation',async()=>{
  const {group,add,tick,sent}=composer('Hello 现在送出')
  group.lock.phrase='现在送出'
  add(0,'Hello 现在送出')
  await tick()
  await tick()
  assert.deepEqual(sent,[])
  await tick(20)
  assert.deepEqual(sent,['Hello'])
})
test('a separate spoken send marker accelerates the previous draft and is never sent itself',async()=>{
  const {group,add,tick,sent}=composer('Hello 立即发送')
  group.lock.phrase='立即发送'
  add(0,'Hello')
  add(1,'立即发送')
  for(let i=0;i<6;i++)await tick(20)
  assert.deepEqual(sent,['Hello.'])
  assert.equal(group.lock.consumed,'Hello 立即发送')
})

test('phrase only keeps a quiet draft and sends the entire confirmed batch once',async()=>{
  for(const confirm of [false,true]){
    const raw=confirm?'Hello World 立即发送':'Hello World'
    const {group,add,tick,sent}=composer(raw)
    Object.assign(group.lock,{phraseOnly:true,phrase:'立即发送'})
    add(0,'Hello')
    add(1,'World')
    if(confirm)add(2,'立即发送')
    for(let i=0;i<8;i++)await tick(20)
    await tick(1800)
    assert.deepEqual(sent,confirm?['Hello. World.']:[])
  }
})
