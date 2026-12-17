// Serve exactly the public assets from an already built Otoji checkout.
// The disposable browser uses a loopback origin instead of modifying live DNS.
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'

export async function serveSite() {
  const dist = resolve(process.env.SITE_DIST || '../web/dist/dictation')
  const assets = new Map(['index.html','app.js','style.css','engine.js','worker.js','meter.js','polish.js',
    'identity.js','locations.js','latency.js','reading.js','reading.css','screen.js','screen.css',
    'ort-wasm-simd-threaded.wasm','ort-wasm-simd-threaded.mjs','manifest.webmanifest','install.js','icon-192.png','icon-512.png','tab-dictation.user.js']
    .map(name=>[name,readFileSync(resolve(dist,name),/\.(png|wasm)$/.test(name) ? null : 'utf8')]))
  const unexpected = []
  const server = createServer((req,res) => {
    const path = req.url.slice('/dictation/'.length) || 'index.html'
    const name = ['worker.js?mode=vad','worker.js?mode=vad-webrtc','worker.js?mode=smart-turn'].includes(path)?'worker.js':path
    if (req.method !== 'GET' || !req.url.startsWith('/dictation/') || !assets.has(name)) {
      unexpected.push(req.method + ' ' + req.url)
      res.writeHead(404).end()
      return
    }
    const type = name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.png') ? 'image/png' : name.endsWith('.webmanifest') ? 'application/manifest+json' :
      name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript'
    res.writeHead(200, {'Content-Type':type === 'image/png' || type === 'application/wasm' ? type : type + '; charset=utf-8', 'Cache-Control':'no-store'})
    const body = assets.get(name)
    res.end(name.endsWith('.user.js') ? body.replaceAll('https://otoji.org/dictation',base) : body)
  })
  await new Promise((ready,reject)=>server.once('error',reject).listen(0,'127.0.0.1',ready))
  server.unref()
  const base = 'http://127.0.0.1:' + server.address().port + '/dictation'
  return {root:base + '/', unexpected, close:()=>{server.close();server.closeAllConnections()}}
}

export const mockWorker = String.raw`
self.onmessage = ({data}) => {
  if (data.type === 'prepare') return self.postMessage({type:'ready'})
  const polarity = data.samples.reduce((sum,x)=>sum+x,0)
  const text = (polarity >= 0 ? 'Alpha' : 'Beta') + (data.final ? ' done' : '')
  setTimeout(()=>self.postMessage({type:'result', id:data.id, text}), data.final ? 110 : 10)
}
`
