// Keep a single install prompt across DEV dashboard markup replacements.
(() => {
  // The homepage uses a /dictation/ base URL. Register by the actual
  // address so the two public entry points share one worker and one runtime.
  if (isSecureContext && navigator.serviceWorker && document.documentElement.dataset.managed!=='true') {
    const path = location.pathname
    const scope = /^\/otoji\/(index\.html)?$/.test(path) ? '/otoji/' :
      document.documentElement.dataset.browser==='true' && /^\/(dictation\/)?(index\.html)?$/.test(path) ? '/' : ''
    if (scope) {
      let registration, busy=false, ready=false
      function status(){
        const update=document.getElementById('refresh-app')
        if (!ready || !update) return
        let node=document.getElementById('offline-status')
        if (!node) {
          node=document.createElement('small')
          node.id='offline-status'
          node.setAttribute('role','status')
          update.after(node)
        }
        const offline=navigator.onLine===false || document.documentElement.dataset.offlineJr==='true'
        node.textContent=offline?'离线':'可离线'
        node.title='已保存离线页面。离线听写需要预先下载浏览器识别模型。'
      }
      async function check(){
        try {
          const live=await navigator.serviceWorker.ready
          if (live.scope!==new URL(scope,location.origin).href || !live.active) return
          const port=new MessageChannel()
          port.port1.onmessage=event=>{
            port.port1.close()
            if (event.data!==true) return
            ready=true
            status()
            document.dispatchEvent(new Event('tab-dictation:offline-ready'))
          }
          live.active.postMessage('otoji:offline-ready',[port.port2])
        } catch { /* A missing cache cannot interrupt recording. */ }
      }
      void check()
      navigator.serviceWorker.addEventListener('controllerchange',check)
      document.addEventListener('tab-dictation:updated',status)
      window.addEventListener('offline',status)
      window.addEventListener('online',status)
      async function update(){
        if (busy || navigator.onLine===false) return
        busy=true
        try {
          if (registration) await registration.update()
          else registration=await navigator.serviceWorker.register(scope+'dictation-sw.js',{scope,updateViaCache:'none'})
        } catch { /* Private mode, denied storage or offline. Keep live capture available. */ }
        finally { busy=false }
      }
      void update()
      window.addEventListener('online',update)
      setInterval(()=>{ if(!document.hidden) void update() },30*60*1000)
    }
  }
  const standalone = matchMedia('(display-mode: standalone)')
  let prompt, installed = false
  function sync() {
    const button = document.getElementById('install-app')
    if (button) button.hidden = installed || standalone.matches || !!navigator.standalone || !isSecureContext
  }
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault()
    prompt = event
    sync()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    prompt = null
    sync()
  })
  standalone.addEventListener('change', sync)
  document.addEventListener('tab-dictation:updated', sync)
  document.addEventListener('click', async event => {
    if (event.target !== document.getElementById('install-app') || !event.isTrusted) return
    if (prompt) {
      const request = prompt
      prompt = null
      try {
        await request.prompt()
        return
      } catch { /* The browser may have withdrawn the offer. */ }
    }
    document.getElementById('install-help')?.showModal()
  })
  sync()
})()
