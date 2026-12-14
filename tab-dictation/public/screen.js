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
    // Keep each native select as the source of truth for existing settings,
    // form restoration and hot updates. Model menus have separate multi-select logic.
    function singleChoice(id) {
      const select=document.getElementById(id)
      if(!select?.showPopover || select.hidden)return
      const button=document.createElement('button'), menu=document.createElement('div')
      const label=select.labels?.[0]
      const title=select.getAttribute('aria-label') || label?.textContent.trim() || id
      button.type='button'
      button.className='model-trigger single-trigger'
      button.id=id+'-trigger'
      button.setAttribute('aria-haspopup','listbox')
      button.setAttribute('aria-expanded','false')
      menu.id=id+'-menu'
      menu.className='model-menu single-menu'
      menu.popover='auto'
      menu.setAttribute('role','listbox')
      menu.setAttribute('aria-label',title)
      menu.setAttribute('data-no-dictation','')
      menu.setAttribute('data-no-reading','')
      button.setAttribute('aria-controls',menu.id)
      button.popoverTargetElement=menu
      select.hidden=true
      select.after(button,menu)
      const open=()=>menu.matches(':popover-open')
      function position(){
        if(!open())return
        const r=button.getBoundingClientRect()
        const top=r.top-10,bottom=innerHeight-r.bottom-10
        const above=bottom<menu.scrollHeight && top>bottom
        menu.style.maxHeight=Math.max(96,above?top:bottom)+'px'
        menu.style.top=Math.max(5,above?r.top-menu.offsetHeight-4:r.bottom+4)+'px'
        menu.style.left=Math.max(6,Math.min(innerWidth-menu.offsetWidth-6,r.left))+'px'
      }
      function sync(){
        const value=select.selectedOptions[0]?.textContent || ''
        button.textContent=value
        button.title=value
        button.disabled=select.disabled
        button.setAttribute('aria-label',title+' · '+value)
        for(const item of menu.children){
          const option=select.options[item.dataset.index]
          item.setAttribute('aria-selected',String(option.selected))
          item.disabled=option.disabled
          item.textContent=option.textContent
        }
      }
      for(const option of select.options){
        const item=document.createElement('button')
        item.type='button'
        item.dataset.index=option.index
        item.setAttribute('role','option')
        item.tabIndex=-1
        on(item,'click',()=>{
          if (select.disabled || option.disabled)return
          menu.hidePopover()
          if(!option.selected){
            select.value=option.value
            select.dispatchEvent(new Event('input',{bubbles:true}))
            select.dispatchEvent(new Event('change',{bubbles:true}))
          }
          sync()
          button.focus({preventScroll:true})
        })
        menu.append(item)
      }
      const selected=()=>menu.querySelector('[aria-selected=true]:enabled') || menu.querySelector(':enabled')
      on(menu,'toggle',()=>{
        button.setAttribute('aria-expanded',String(open()))
        if(open()){sync();position();selected()?.focus({preventScroll:true})}
      })
      on(button,'keydown',event=>{
        if(!['ArrowDown','ArrowUp'].includes(event.key))return
        event.preventDefault()
        if(!open())menu.showPopover()
      })
      on(menu,'keydown',event=>{
        const key=event.key
        if(key==='Tab'){menu.hidePopover();button.focus();return}
        if(!['ArrowDown','ArrowUp','Home','End'].includes(key))return
        event.preventDefault()
        const choices=[...menu.querySelectorAll('button:enabled')]
        const index=choices.indexOf(document.activeElement)
        choices[key==='Home'?0:key==='End'?choices.length-1:(index+(key==='ArrowDown'?1:-1)+choices.length)%choices.length]?.focus()
      })
      const watch=new MutationObserver(sync)
      watch.observe(select,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled','selected']})
      on(document,'change',()=>queueMicrotask(sync))
      on(window,'resize',position)
      document.addEventListener('scroll',position,{capture:true,signal:lifetime.signal})
      restore.push(()=>{watch.disconnect();button.remove();menu.remove();select.hidden=false})
      sync()
    }
    for(const id of ['polish-range','words-rule','name-style','reply-mode','reply-priority'])singleChoice(id)
    // Relocate the live settings only for the lifetime of the modal. The
    // userscript and microphone page retain their original nodes and listeners.
    function bindDialog(id,settings=id) {
      const config = main.querySelector('#' + id + '-config')
      const panel = main.querySelector('#' + settings + '-settings')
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
    bindDialog('reply','reading')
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
      ['朗读','#reply-mode'], ['唤醒','#wake-settings'], ['适配','#adapter-settings'], ['试写','#test']
    ].map(([label,selector]) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = label
      nav.appendChild(btn)
      const item = {btn,selector}
      on(btn,'click',() => {
        if (selector==='#reply-mode') return main.querySelector('#reply-config')?.click()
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
