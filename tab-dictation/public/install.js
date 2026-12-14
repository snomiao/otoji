// Keep a single install prompt across DEV dashboard markup replacements.
// Use browser-managed installation without a caching service worker.
(() => {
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
