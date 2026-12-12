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
