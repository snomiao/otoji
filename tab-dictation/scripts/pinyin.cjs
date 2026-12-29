// Run from tab-dictation after installing pinyin-pro@3.29.5 under .run/bench.
const fs = require('node:fs')
const dir = '../.run/bench/node_modules/pinyin-pro'
const {pinyin} = require(dir)
if (require(dir + '/package.json').version !== '3.29.5') throw Error('Unexpected dictionary version')
const groups = new Map(), sounds = new Map()
for (let code = 0x3400; code <= 0x9fff; code++) {
  const c = String.fromCharCode(code)
  const sound = pinyin(c,{toneType:'none'})
  for(const reading of pinyin(c,{multiple:true,type:'array',toneType:'none'})){
    if (/^[a-zü]+$/.test(reading)) sounds.set(reading,(sounds.get(reading)||'')+c)
  }
  if (/^[a-zü]+$/.test(sound)) groups.set(sound,(groups.get(sound) || '') + c)
}
const source = fs.readFileSync('client.user.js','utf8')
const license = fs.readFileSync(require.resolve(dir+'/LICENSE'),'utf8').trim().replace(/\r/g,'')
const table = [...groups.values()].join('|')
const alternatives = [...sounds.values()].join('|')
const readings = [...sounds.keys()].join('|')
fs.writeFileSync('client.user.js',source.replace(/(?:  \/\* pinyin-pro data\n[^]*?\*\/\n)?  const syllables = '[^']*'(?:\n  const nameSounds = '[^']*')?(?:\n  const namePinyin = '[^']*')?/,
  "  /* pinyin-pro data\n"+license+"\n  */\n  const syllables = '"+table+"'\n  const nameSounds = '"+alternatives+"'\n  const namePinyin = '"+readings+"'"))
