// Offline only. Reuse the dashboard's public FLEURS decoder and scoring code.
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'

const asset=name=>new URL('../../public/'+name,import.meta.url)
const window={}
for(const name of ['benchmark-audio.js','latency.js'])
  runInNewContext(readFileSync(asset(name),'utf8'),{window},{filename:name})
const {accuracy,benchmarkQuality}=window.TabDictationLatency
const clips=window.otojiDemoClips.slice(0,8)
export const cases=[
  ...Array.from(clips,({label},index)=>({id:'0'+index,label,parts:[index]})),
  {id:'08',label:'普通话 · 观点 + WiFi',parts:[0,2]},
  {id:'09',label:'zh-en-ja',parts:[0,1,4]},
  {id:'10',label:'zh-en-zh-en-ja-yue-ko-fr',parts:[0,1,2,3,4,5,6,7]}
].map(row=>({...row,reference:row.parts.map(i=>clips[i].reference).join(' ')}))

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex')
async function prepare(dir){
  const {chromium}=await import('playwright-core')
  const browser=await chromium.launch({headless:true,
    ...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'}),
    args:['--disable-background-networking','--mute-audio']})
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block'})
    await page.route('**/*',route=>route.abort())
    await page.addScriptTag({path:fileURLToPath(asset('benchmark-audio.js'))})
    const audio=await page.evaluate(async()=>{
      const demos=await window.otojiDemoAudio('human')
      return demos.map(clip=>Array.from(clip.pcm))
    })
    if(audio.length!==8||audio.some(p=>!p.length))throw Error('Expected eight human clips')
    const pcm=audio.map(samples=>{
      const bytes=Buffer.alloc(samples.length*2)
      samples.forEach((value,i)=>bytes.writeInt16LE(value,2*i))
      return bytes
    })
    mkdirSync(dir,{recursive:true})
    const manifest=cases.map(({id,parts})=>{
      const bytes=Buffer.concat(parts.map(i=>pcm[i]))
      writeFileSync(join(dir,id+'.s16le'),bytes,{flag:'wx'})
      return {id,samples:bytes.length/2,sha256:sha256(bytes)}
    })
    writeFileSync(join(dir,'clips.json'),JSON.stringify({decoder:browser.version(),manifest},null,2)+'\n',{flag:'wx'})
  }finally{await browser.close()}
}

function integer(s){
  const value=Number(s)
  if(!/^\d+$/.test(s)||!Number.isSafeInteger(value))throw Error('Invalid unsigned integer')
  return value
}
const ms=us=>Number((us/1000).toFixed(3))
function median(values){
  if(!values.length)return null
  const a=[...values].sort((x,y)=>x-y),mid=Math.floor(a.length/2)
  return ms(a.length%2?a[mid]:(a[mid-1]+a[mid])/2)
}

export function score(line,clip,entry){
  const [kind,id,n,setup,busy,final,drafts,hex,...extra]=line.split('\t')
  if(extra.length||kind!=='clip'||id!==clip.id||entry.id!==id||integer(n)!==entry.samples||
    entry.samples<=0||!/^(?:[0-9a-f]{2})*$/.test(hex))throw Error('Invalid clip record')
  const audioUs=entry.samples*62.5,finalUs=integer(final),busyUs=integer(busy)
  const times=drafts===''?[]:drafts.split(',').map(integer)
  if(finalUs+1<audioUs||!busyUs||busyUs>finalUs||
    times.some((v,i)=>!v||v>finalUs||(i&&v<times[i-1])))throw Error('Invalid timing')
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(hex,'hex'))
  return {...clip,pcmSha256:entry.sha256,audioMs:ms(audioUs),streamSetupMs:ms(integer(setup)),
    firstDraftMs:times.length?ms(times[0]):null,changedDraftMs:times.map(ms),
    medianGapMs:median(times.slice(1).map((value,i)=>value-times[i])),
    finalDelayMs:ms(Math.max(0,finalUs-audioUs)),busyMs:ms(busyUs),
    computeRealtimeX:Number((audioUs/busyUs).toFixed(3)),
    raw,rawAccuracy:accuracy(raw,clip.reference),normalizedAccuracy:benchmarkQuality(raw,clip)}
}

export function report(dir,tsv){
  const {decoder,manifest}=JSON.parse(readFileSync(join(dir,'clips.json')))
  const [header,...rows]=tsv.replace(/\r/g,'').replace(/\n$/,'').split('\n')
  const [device,load,cache,...extra]=header.split('\t')
  if(device!=='metal'||extra.length||!integer(cache)||!integer(load)||
    rows.length!==cases.length||manifest.length!==cases.length)throw Error('Incomplete Metal run')
  const results=cases.map((clip,i)=>{
    const pcm=readFileSync(join(dir,clip.id+'.s16le'))
    if(sha256(pcm)!==manifest[i].sha256||pcm.length!==manifest[i].samples*2)
      throw Error('Mismatched PCM manifest')
    return score(rows[i],clip,manifest[i])
  })
  return {decoder,backend:'voxtral.c Metal',coldLoadMs:ms(integer(load)),
    metalWeightCacheBytes:integer(cache),results}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [cmd,dir,file]=process.argv.slice(2)
  if(cmd==='prepare'&&dir)await prepare(dir)
  else if(cmd==='score'&&dir&&file)console.log(JSON.stringify(report(dir,readFileSync(file,'utf8')),null,2))
  else throw Error('Use prepare <empty-directory> or score <directory> <timings.tsv>')
}
