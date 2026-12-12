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
