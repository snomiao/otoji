import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import monkey from 'vite-plugin-monkey'
import { dictationHot } from './vite-hot.js'

// Build only the installer. The ASR server supplies the latest client on demand.
// Use Vite's bundle watcher instead of injecting a privileged ESM bridge into
// every website's page realm. Neither Vite's filesystem nor its HMR server is
// exposed on the network.
export default defineConfig({
  publicDir: false,
  build: { outDir: 'dist', minify: false },
  server: {
    host:'127.0.0.1', port:17863, strictPort:true, open:false, cors:false,
    fs:{deny:['**/.run/**','**/models/**','**/.venv/**','**/.git/**','**/.env*','**/*.pem']},
    watch:{ignored:['**/.run/**','**/.venv/**','**/models/**','**/dist/**','**/public/tab-dictation.user.js']},
  },
  plugins: [dictationHot(), {
    name:'dictation-edition',
    enforce:'pre',
    transform(code, file) {
      if (file.endsWith('/loader.js') && code.includes('/*__TD_EDITION__*/'))
        return code.replace('/*__TD_EDITION__*/', () => readFileSync(new URL('./edition.js', import.meta.url),'utf8'))
    },
  }, monkey({
    entry: 'loader.js',
    userscript: {
      name: '随页听写 · Tab Dictation [Dev]',
      namespace: 'http://127.0.0.1:17860/',
      description: '开发版 · 可与正式版同时启用。加载成功后自动暂停本页正式版，首次加载失败时继续使用正式版。最近更新: 2026-12-15 · 静音时自动热更新，保留页面和草稿。',
      'run-at': 'document-start',
      'inject-into': 'content',
      sandbox: 'DOM',
      match: ['https://*/*', 'http://*/*'],
      connect: ['127.0.0.1','otoji.org'],
      grant: ['GM_getValue','GM_setValue','GM_addValueChangeListener','GM_xmlhttpRequest',
        'window.close','GM_registerMenuCommand','GM_openInTab','GM_unregisterMenuCommand',
        'GM_removeValueChangeListener','GM_deleteValue'],
    },
    server: {open: false, mountGmApi: false},
    build: {fileName: 'tab-dictation.dev.user.js', autoGrant: false},
  })],
})
