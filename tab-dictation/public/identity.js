(() => {
  const units = [[86400000,'d'],[3600000,'h'],[60000,'m'],[1000,'s']]
  let timer, updatedAt, source

  function render(event) {
    clearTimeout(timer)
    const node = document.getElementById('identity')
    if (!node) return
    const data = document.documentElement.dataset
    const version = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(data.version) ? data.version : '1.19.19'
    const now = Date.now()
    if (source !== data.updatedAt) {
      source = data.updatedAt
      updatedAt = /^\d{13}$/.test(source) ? Number(source) : undefined
    } else if (event?.type === 'tab-dictation:updated') {
      // A successful hot swap replaces body content but preserves <html>.
      updatedAt = now
    }
    let label = 'OTOJI.org v' + version
    if (updatedAt) {
      const age = Math.max(0,now - updatedAt)
      const [size,unit] = units.find(([ms]) => age >= ms) || units.at(-1)
      label += ' · ' + (age < 1000 ? '刚刚更新' : Math.floor(age / size) + unit + ' 前更新')
      node.title = '更新于 ' + new Date(updatedAt).toLocaleString('zh-CN',{hour12:false})
      if (!document.hidden) timer = setTimeout(render,size - age % size)
    } else node.title = ''
    if (node.textContent !== label) node.textContent = label
  }
  for (const name of ['tab-dictation:ready','tab-dictation:updated','visibilitychange'])
    document.addEventListener(name,render)
  render()

  // A version check only exposes the existing, recording-aware update action.
  let lastCheck = 0, pending = false
  async function check() {
    const data = document.documentElement.dataset
    if (document.hidden || pending || data.updateAvailable || Date.now()-lastCheck < 60000) return
    if (!/^\d+\.\d+\.\d+$/.test(data.version)) return
    pending = true
    lastCheck = Date.now()
    try {
      const response = await fetch('./',{cache:'no-store',mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(10000)})
      if (!response.ok) return
      const version = (await response.text()).match(/<html\b[^>]*\bdata-version="(\d+\.\d+\.\d+)"/i)?.[1]
      if (!version) return
      const current = data.version.split('.').map(Number)
      const delta = version.split('.').map((part,i)=>Number(part)-current[i]).find(n=>n!==0)
      if (delta > 0) {
        data.updateAvailable = version
        document.dispatchEvent(new Event('tab-dictation:refresh-required'))
      }
    } catch { /* Offline pages keep recording. */ }
    finally { pending = false }
  }
  if (typeof fetch === 'function') {
    document.addEventListener('visibilitychange',check)
    setInterval(check,60000)
    void check()
  }
})()
