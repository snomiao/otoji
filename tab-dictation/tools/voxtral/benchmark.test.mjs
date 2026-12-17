import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {cases,report,score} from './benchmark.mjs'

const clip=cases[0]
const entry={id:'00',samples:59904}
const traditional='我覺得這毫無道理，顯然不公平。'
const record=({text=traditional,id=entry.id,samples=entry.samples,
  busy=936000,end=3855500,changed='802000,994000,1200000'}={})=>
  ['clip',id,samples,33000,busy,end,changed,Buffer.from(text).toString('hex')].join('\t')

test('first change, cadence, final delay and compute rate use different clocks',()=>{
  const row=score(record(),clip,entry)
  assert.equal(row.audioMs,3744)
  assert.equal(row.streamSetupMs,33)
  assert.equal(row.firstDraftMs,802)
  assert.equal(row.medianGapMs,199)
  assert.equal(row.finalDelayMs,111.5)
  assert.equal(row.computeRealtimeX,4)
  assert.equal(row.raw,traditional)
  assert.equal(row.normalizedAccuracy,1)
  assert.equal(Math.round(row.rawAccuracy*100),69)
  assert.ok(score(record({text:traditional.replace('道','到')}),clip,entry).normalizedAccuracy<1)
})

test('final-only or silent output cannot count as a partial',()=>{
  const row=score(record({changed:''}),clip,entry)
  assert.equal(row.firstDraftMs,null)
  assert.equal(row.medianGapMs,null)
  assert.equal(row.normalizedAccuracy,1)
  assert.equal(score(record({changed:'',text:''}),clip,entry).normalizedAccuracy,0)
  assert.equal(score(record({changed:'200000'}),clip,entry).medianGapMs,null)
})

test('reject stale identities, reordered drafts, truncated or impossible records',()=>{
  for(const options of [{id:'06'},{samples:59903},{changed:'2,1'},{changed:'9999999'},
    {busy:0},{busy:4000000},{end:3000000},{changed:'NaN'}]){
    assert.throws(()=>score(record(options),clip,entry))
  }
  assert.throws(()=>score(record()+'g',clip,entry))
  assert.throws(()=>score(record({text:''})+'ff',clip,entry))
})

test('all public cases including joins must match captured files and the declared Metal backend',t=>{
  const dir=mkdtempSync(join(tmpdir(),'otoji-voxtral-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const pcm=Buffer.alloc(entry.samples*2)
  const sha256=createHash('sha256').update(pcm).digest('hex')
  const manifest=cases.map(({id})=>{
    writeFileSync(join(dir,id+'.s16le'),pcm)
    return {id,samples:entry.samples,sha256}
  })
  writeFileSync(join(dir,'clips.json'),JSON.stringify({decoder:'fake',manifest}))
  assert.deepEqual(cases.at(-1).parts,[0,1,2,3,4,5,6,7])
  const header='metal\t2345000\t4096'
  const tsv=[header,...cases.map(({id,reference})=>record({id,text:reference}))].join('\n')+'\n'
  const run=report(dir,tsv)
  assert.equal(run.coldLoadMs,2345)
  assert.equal(run.metalWeightCacheBytes,4096)
  assert.ok(run.results.every(row=>row.normalizedAccuracy===1))
  assert.throws(()=>report(dir,tsv.replace('metal','cpu')))
  assert.throws(()=>report(dir,header))
  writeFileSync(join(dir,'10.s16le'),Buffer.alloc(pcm.length,1))
  assert.throws(()=>report(dir,tsv),/Mismatched PCM/)
})
