import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Script } from 'node:vm'

const files = new Set([
  'client.user.js', 'loader.js', 'edition.js', 'wake-client.js', 'reading-client.js', 'badge-panel.js', 'badge-data.js', 'public/identity.js', 'common-words.bloom', 'public/index.html',
  'public/app.js', 'public/meter.js', 'public/polish.js', 'public/reading.css', 'public/reading.js', 'public/screen.css', 'public/screen.js', 'public/style.css',
])

// Vite owns change detection. The Python service relays only this small
// revision map to its already authenticated origin. Never expose Vite's
// filesystem or websocket token through the HTTPS reverse proxy.
export function dictationHot() {
  let versions = {}
  let manifest
  return {
    name:'tab-dictation-hmr',
    apply:'serve',
    enforce:'pre',
    configureServer(server) {
      const root = server.config.root
      const run = join(root,'.run')
      mkdirSync(run,{recursive:true})
      manifest = join(run,'vite-hot.json')
      try {
        const existing = JSON.parse(readFileSync(manifest, 'utf8'))
        versions = Object.fromEntries(Object.entries(existing).filter(([file])=>files.has(file)))
      } catch { /* first start */ }
      server.watcher.add([...files].map(name=>join(root,name)))
    },
    async handleHotUpdate({file,server,read,timestamp}) {
      const name = relative(server.config.root,file).replaceAll('\\','/')
      if (!files.has(name)) return []
      if (name.endsWith('.js')) {
        // A syntax error must leave the running client and stream in place.
        const code = await read()
        new Script(code, {filename:name})
        if (name === 'client.user.js' && !code.includes('__COMMON_WORDS_BLOOM__'))
          throw new Error('Missing common-word filter marker')
      }
      const revision = String(timestamp)
      versions[name] = revision
      const staging = manifest + '.' + process.pid + '.tmp'
      writeFileSync(staging, JSON.stringify(versions))
      renameSync(staging, manifest)
      server.ws.send({type:'custom',event:'tab-dictation:update',data:{revision, files:[name]}})
      return []
    },
  }
}
