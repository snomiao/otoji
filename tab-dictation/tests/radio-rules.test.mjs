import {test} from 'node:test'
import assert from 'node:assert/strict'
import {strong,roomCode,peerName,matchPeer,validName} from '../radio-rules.js'
test('radio rolls high complexity room codes and speakable prefixes',()=>{
  const set=new Set()
  for(let i=0;i<500;i++){
    const code=roomCode()
    assert.equal(code.length,32)
    assert.ok(strong(code))
    set.add(code)
    assert.ok(validName(peerName()))
  }
  assert.equal(set.size,500)
  for(const code of ['RoomCode','123456789012345678901234567890','wordWord$43'.repeat(5),'ABCDEFGHIJKLMNOPQRSTUVWXYZ12345!','abcDEFGHIJK1234567890@#_$',' '.repeat(32)]) assert.ok(!strong(code))
  for(const name of ['a','<img>','ab\u202e','foo bar','xy'.repeat(11)])assert.ok(!validName(name))
})
test('radio routes by unique initial name, never by words inside a sentence',()=>{
  const peers=[{name:'青山白云'},{name:'Fox7'}]
  assert.equal(matchPeer('请联系青山白云。',peers,true),null)
  assert.equal(matchPeer('青山',peers,false).pending,true)
  assert.equal(matchPeer('青山',peers,true),null)
  assert.equal(matchPeer('青山，白云，明天见，立即发送！',peers,true).body,'明天见')
  assert.equal(matchPeer('ＦＯＸ 7, Hi there! Over over.',peers,true).body,'Hi there!')
  assert.equal(matchPeer('青山白云你好',peers.concat({name:'青山'}),true).ambiguous,true)
})
