// Keep the microphone and log visible while navigating the settings.
(() => {
  let dispose
  function mount({signal}) {
    dispose?.()
    const body = document.body
    const main = body.querySelector('main')
    const mic = main?.querySelector('.panel')
    const log = main?.querySelector('.log-panel')
    if (!mic || !log || signal.aborted) return
    const lifetime = new AbortController()
    const on = (node,type,fn) => node?.addEventListener(type,fn,{signal:lifetime.signal})
    const restore = [mic,log].map(card => {
      const marker = document.createComment('dashboard')
      card.before(marker)
      main.before(card)
      return () => marker.replaceWith(card)
    })
    // Relocate the live settings only for the lifetime of the modal. The
    // userscript and microphone page retain their original nodes and listeners.
    function bindDialog(id) {
      const config = main.querySelector('#' + id + '-config')
      const panel = main.querySelector('#' + id + '-settings')
      const dialog = body.querySelector('#' + id + '-dialog')
      if (!config || !panel || !dialog) return
      let anchor
      function restorePanel() {
        if (dialog.open || !anchor) return
        anchor.replaceWith(panel)
        anchor = null
        config.setAttribute('aria-expanded','false')
      }
      function closePanel() {
        if (dialog.open) dialog.close()
        restorePanel()
      }
      on(config,'click',() => {
        if (dialog.open) return
        restorePanel()
        anchor = document.createComment(id + '-settings')
        panel.before(anchor)
        dialog.appendChild(panel)
        try {
          dialog.showModal()
          dialog.scrollTop = 0
          config.setAttribute('aria-expanded','true')
        } catch {
          restorePanel()
          panel.scrollIntoView({block:'start'})
        }
      })
      on(dialog.querySelector('#' + id + '-close'),'click',closePanel)
      on(dialog,'close',restorePanel)
      on(dialog,'click',event => {
        if (event.target !== dialog) return
        const rect = dialog.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) closePanel()
      })
      restore.push(closePanel)
    }
    bindDialog('words')
    bindDialog('wake')
    bindDialog('adapter')
    const nav = document.createElement('nav')
    nav.id = 'screen-nav'
    nav.setAttribute('aria-label','听写设置导航')
    main.before(nav)
    body.classList.add('td-screen')
    const items = [
      ['模型','.intro'], ['连接','.guide'], ['热词','#words-rule'],
      ['润稿','#polish-settings'], ['发送','.send-settings'],
      ['朗读','#reading-settings'], ['唤醒','#wake-settings'], ['适配','#adapter-settings'], ['试写','#test']
    ].map(([label,selector]) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      nav.appendChild(btn)
      const item = {btn,selector}
      on(btn,'click',() => {
        if (selector==='#words-rule') return main.querySelector('#words-config')?.click()
        const panel = item.panel
        if (!panel || panel.hidden) return
        if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1
        panel.focus({preventScroll:true})
        main.scrollTop += panel.getBoundingClientRect().top - main.getBoundingClientRect().top
        btn.scrollIntoView({block:'nearest',inline:'nearest'})
      })
      return item
    })
    function highlight() {
      const top = main.getBoundingClientRect().top
      let active
      for (const item of items) {
        if (item.btn.hidden) continue
        if (!active || item.panel.getBoundingClientRect().top <= top + 16) active = item
      }
      for (const item of items) {
        if (item === active) item.btn.setAttribute('aria-current','location')
        else item.btn.removeAttribute('aria-current')
      }
    }
    function refresh() {
      for (const item of items) {
        const node = main.querySelector(item.selector)
        item.panel = item.selector === '#test' ? node?.closest('section') : node
        item.btn.hidden = !item.panel || item.panel.hidden
      }
      highlight()
    }
    const observer = new MutationObserver(refresh)
    // User scripts may insert or remove #td-catalog after dashboard setup.
    observer.observe(main,{childList:true})
    for (const node of main.children) observer.observe(node,{attributes:true,attributeFilter:['hidden']})
    const viewport = window.visualViewport
    function fit() {
      const height = Math.floor(viewport?.height || window.innerHeight)
      body.style.setProperty('--screen-height',height + 'px')
      body.classList.toggle('td-short',height < 600)
      body.classList.toggle('td-keyboard',height < 390)
      if (main.contains(document.activeElement)) document.activeElement.scrollIntoView({block:'nearest'})
    }
    on(viewport,'resize',fit)
    on(window,'resize',fit)
    on(main,'scroll',highlight)
    on(document,'tab-dictation:reading-picked',() => {
      const panel = main.querySelector('#reading-settings')
      if (panel && !panel.hidden && !main.contains(document.activeElement))
        main.scrollTop += panel.getBoundingClientRect().top - main.getBoundingClientRect().top
    })
    fit()
    refresh()
    dispose = () => {
      lifetime.abort()
      observer.disconnect()
      nav.remove()
      for (const reset of restore) reset()
      body.style.removeProperty('--screen-height')
      body.classList.remove('td-screen','td-short','td-keyboard')
      dispose = null
    }
    on(signal,'abort',dispose)
  }
  window.TabDictationScreen = {mount}
})()
