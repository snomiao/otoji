// The private gateway serves a fixed allowlist. Bundle into the existing
// screen asset so both online and offline dashboards have the same runtime.
import {readFileSync,writeFileSync} from 'node:fs'
const marker='// GENERATED NOTES BUNDLE'
const file='public/screen.js'
const source=readFileSync(file,'utf8').split(marker)[0].trimEnd()
const build=await Bun.build({entrypoints:['notes.js'],target:'browser',format:'iife',minify:true})
if(!build.success)throw new AggregateError(build.logs)
const sdk=await import('./build-browser-sdk.js').then(m=>m.packBrowserSDK())
const replay = await Bun.build({define:{OTOJI_BROWSER_PACKAGE:JSON.stringify(sdk.toString('base64'))},entrypoints:['replay-entry.js'],target:'browser',format:'iife',minify:true})
if(!replay.success)throw new AggregateError(replay.logs)
const styles='public/screen.css'
const cssMarker='/* GENERATED REPLAY STYLES */'
const base=readFileSync(styles,'utf8').split(cssMarker)[0].trimEnd()
writeFileSync(styles,base+'\n\n'+cssMarker+'\n'+readFileSync('public/replay.css','utf8').trim()+'\n')
const licenses=['yjs','lib0'].map(name=>readFileSync('node_modules/'+name+'/LICENSE','utf8')).join('\n')
// Reuse exactly the same offline pronunciation groups as the editor matcher.
const editor=readFileSync('client.user.js','utf8')
const sound=(from,to)=>editor.slice(editor.indexOf(from),editor.indexOf(to,editor.indexOf(from)))
const phonetic=sound('  /* pinyin-pro data','  const syllables =')+sound('  const nameSounds =','  function homophones(')
if(!phonetic.includes('function soundsAlike')||phonetic.includes('GM_getValue'))throw Error('Invalid pronunciation data')
const bundle=';(()=>{'+phonetic+';window.otojiSoundsAlike=soundsAlike})()\n;'+(await build.outputs[0].text()).trimEnd()+'\n;'+(await replay.outputs[0].text()).trimEnd()
writeFileSync(file,source+'\n\n'+marker+' · run bun run build:notes to regenerate\n/*\n'+licenses+'*/\n;'+bundle+'\n')

// The userscript runs in isolated worlds. Inline the same pure classifier
// used by Yjs without importing the notebook, storage or DOM modules.
const notes=readFileSync('notes.js','utf8')
const rules=notes.slice(notes.indexOf('const filler='),notes.indexOf('export function mount('))
  .trimEnd().replace('export function quietNotes','function quietNotes')
if(!rules.includes('function quietNotes('))throw Error('Missing short fragment classifier')
const client=readFileSync('client.user.js','utf8')
const updated=client.replace(/    \/\/ GENERATED SHORT FILTER[\s\S]*?    \/\/ END SHORT FILTER/,()=>
  ['    // GENERATED SHORT FILTER',...rules.split(/\r?\n/).map(line=>line?'    '+line:''),'    // END SHORT FILTER'].join('\n'))
if(updated!==client)writeFileSync('client.user.js',updated)
