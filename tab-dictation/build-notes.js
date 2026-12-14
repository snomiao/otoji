// The private gateway serves a fixed allowlist. Bundle into the existing
// screen asset so both online and offline dashboards have the same runtime.
import {readFileSync,writeFileSync} from 'node:fs'
const marker='// GENERATED NOTES BUNDLE'
const file='public/screen.js'
const source=readFileSync(file,'utf8').split(marker)[0].trimEnd()
const build=await Bun.build({entrypoints:['notes.js'],target:'browser',format:'iife',minify:true})
if(!build.success)throw new AggregateError(build.logs)
const licenses=['yjs','lib0'].map(name=>readFileSync('node_modules/'+name+'/LICENSE','utf8')).join('\n')
const bundle=(await build.outputs[0].text()).trimEnd()
writeFileSync(file,source+'\n\n'+marker+' · run bun run build:notes to regenerate\n/*\n'+licenses+'*/\n;'+bundle+'\n')
