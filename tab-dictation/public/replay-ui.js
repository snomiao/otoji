// Local calendar boundaries use wall dates, including short and long DST days.
(() => {
  'use strict'
  const hour = 3600000
  const pad = n => String(n).padStart(2,'0')
  function dayAt(t, offset=0) {
    const d = new Date(t)
    return +new Date(d.getFullYear(),d.getMonth(),d.getDate()+offset)
  }
  const date = t => {
    const d = new Date(t)
    return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
  }
  const clock = t => new Date(t).toTimeString().slice(0,8)
  const duration = ms => ms>=hour ? (ms/hour).toFixed(1)+' 小时'
    : ms>=60000 ? Math.round(ms/60000)+' 分' : ms ? Math.ceil(ms/1000)+' 秒' : '无录音'
  const bytes = n => n>=1048576 ? (n/1048576).toFixed(1)+' MB' : Math.ceil(n/1024)+' KB'
  function hours(day) {
    const end=dayAt(day,1), rows=[]
    for(let start=day;start<end;) {
      const next=start+hour
      const to=Math.min(end,next-new Date(next).getMinutes()*60000)
      const label=clock(start).slice(0,5)
      rows.push({start,end:to,label:rows.some(h=>h.label===label)?label+' ②':label})
      start=to
    }
    return rows
  }
  // Merge overlapping recordings for coverage and skip-ahead, but keep their actual sizes.
  function coverage(items,from,to) {
    const spans=[]
    let size=0, external=0
    for (const item of items) {
      const start=Math.max(item.start,from), end=Math.min(item.end,to)
      if (!(start<end)) continue
      const part=Math.round(item.size*(end-start)/(item.end-item.start))
      size+=part
      if (item.external) external+=part
      const prev=spans.at(-1)
      if (prev && prev.end>=start) prev.end=Math.max(prev.end,end)
      else spans.push({start,end})
    }
    return {spans,size,external,ms:spans.reduce((sum,r)=>sum+r.end-r.start,0)}
  }
  function mount(button,archive,signal) {
    if (!button || !archive || signal.aborted) return
    const panel=document.createElement('dialog')
    panel.id='replay-dialog'
    panel.setAttribute('data-no-dictation','')
    panel.setAttribute('data-no-reading','')
    panel.setAttribute('aria-labelledby','rp-heading')
    panel.innerHTML=`
      <div class="rp-line">
        <h2 id="rp-heading">录音回放</h2>
        <small id="rp-state"></small>
        <button id="rp-close" type="button" autofocus>关闭</button>
      </div>
      <fieldset>
        <div class="rp-line">
          <button id="rp-prev" aria-label="前一天">‹</button>
          <input type="date" id="rp-date" aria-label="录音日期">
          <button id="rp-next" aria-label="后一天">›</button>
          <button id="rp-today">今天</button>
          <button id="rp-refresh">刷新</button>
        </div>
        <div id="rp-calendar" aria-label="按天选择录音"></div>
        <div class="rp-line rp-legend"><small id="rp-period"></small>
          少 <i></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i> 多
        </div>
        <div class="rp-line">
          <select id="rp-period-select" aria-label="回放与管理时段"></select>
          <small id="rp-summary"></small>
        </div>
        <div id="rp-hours" aria-label="全天录音分布，点击选择小时"></div>
        <div id="rp-track">
          <canvas height="30" aria-hidden="true"></canvas>
          <input type="range" min="0" step="1" id="rp-seek" aria-label="定位录音时间">
        </div>
        <div class="rp-line rp-controls">
          <button id="rp-play" disabled>播放</button>
          <input id="rp-time" type="time" step="1" aria-label="从此时间播放">
          <button id="rp-skip" disabled>下一段</button>
          <small id="rp-gap"></small>
        </div>
        <div class="rp-line rp-actions">
          <small>绿色为录音，播放时跳过空白。</small>
          <button id="rp-download" disabled>下载 ZIP</button>
          <button id="rp-delete" disabled>删除</button>
        </div>
        <div class="rp-line rp-folder">
          <strong>文件夹备份</strong>
          <button id="rp-bind">绑定文件夹</button>
          <button id="rp-resume" hidden>重新授权</button>
          <button id="rp-unbind" hidden>解除绑定</button>
        </div>
        <p id="rp-location"></p>
        <p>回放文件仅保存在本地。开麦时请戴耳机回放，防止声音再次被拾取。浏览器空间不足或清理站点数据时可能丢失录音及文件索引，请及时下载。绑定后会自动将已有和新增录音移入文件夹，释放浏览器空间。</p>
      </fieldset>
      <p id="rp-message" role="status"></p>`
    document.body.append(panel)
    button.setAttribute('aria-controls',panel.id)
    button.setAttribute('aria-haspopup','dialog')
    const el=id=>panel.querySelector('#rp-'+id)
    const controls=panel.querySelector('fieldset')
    const canvas=panel.querySelector('canvas')
    const choose=el('period-select')
    let calendarStart=0, calendarEnd=0
    let day=dayAt(Date.now()), rows=[], items=[], from=day, to=dayAt(day,1), cursor=day
    let info=coverage([],from,to), playing=false, serial=0, busy=false, initialized=false
    const message=text=>{el('message').textContent=text}
    function stop() {
      serial++
      if (playing) archive.stop()
      playing=false
      el('play').textContent='播放'
    }
    function tile(t,record) {
      const cell=document.createElement('button')
      const ms=record?.duration||0
      const label=date(t)+' · '+duration(ms)+(ms?' · '+bytes(record.size):'')
      cell.title=label
      cell.setAttribute('aria-label',label)
      cell.setAttribute('aria-pressed',String(day===t))
      cell.dataset.level=ms>=3*hour?'4':ms>=hour?'3':ms>=10*60000?'2':ms?'1':'0'
      cell.onclick=()=>load(t)
      return cell
    }
    function calendar(start,end,stats) {
      const totals=new Map(stats.map(r=>[r.start,r]))
      const grid=el('calendar')
      grid.replaceChildren()
      let month=-1
      for (let t=start;t<end;t=dayAt(t,1)) {
        const d=new Date(t)
        if (d.getDay()===1) {
          const monthLabel=document.createElement('small')
          if (month!==d.getMonth()) monthLabel.textContent=(d.getMonth()+1)+'月'
          month=d.getMonth()
          grid.append(monthLabel)
        }
        grid.append(tile(t,totals.get(t)))
      }
      calendarStart=start
      calendarEnd=end
      el('period').textContent=date(start)+' – '+date(dayAt(end,-1))
    }
    function seek(t) {
      cursor=Math.min(to-1,Math.max(from,t))
      el('seek').value=Math.floor((cursor-from)/1000)
      el('seek').setAttribute('aria-valuetext',clock(cursor))
      el('time').value=clock(cursor)
      const next=info.spans.find(s=>s.end>cursor)
      el('gap').textContent=next?.start>cursor?'空白 → '+clock(next.start):next?'':'后面无录音'
      el('skip').disabled=!info.spans.some(s=>s.start>cursor)
      el('play').disabled=!info.ms
    }
    function paint() {
      const width=canvas.width=Math.max(1,Math.ceil(canvas.clientWidth*2))
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='#61b793'
      for (const s of info.spans)
        ctx.fillRect(width*(s.start-from)/(to-from),0,Math.max(2,width*(s.end-s.start)/(to-from)),canvas.height)
    }
    function select(index,keep) {
      stop()
      choose.value=String(index)
      from=rows[index]?.start??day
      to=rows[index]?.end??dayAt(day,1)
      info=coverage(items,from,to)
      el('summary').textContent=duration(info.ms)+(info.ms?' · '+bytes(info.size):'')+
        (info.external?' · 文件夹 '+bytes(info.external):'')
      el('seek').max=Math.ceil((to-from)/1000)-1
      for (const [i,b] of Array.from(el('hours').children).entries()) b.setAttribute('aria-pressed',String(i===index))
      el('download').disabled=el('delete').disabled=!info.ms
      el('delete').textContent=index===-1?'删除全天':'删除本小时'
      seek(keep && cursor>=from && cursor<to ? cursor : info.spans[0]?.start??from)
      paint()
    }
    function showStatus(s) {
      el('state').textContent=s.recording?'正在录音':'当前未录音'
      el('bind').hidden=!s.supported || !!s.folder
      el('resume').hidden=!s.folder || s.permission==='granted'
      el('unbind').hidden=!s.folder
      el('location').textContent=(s.folder?'已绑定 '+s.folder+' · '+
        (s.permission==='granted'?'自动转存中':'需要重新授权')+' · 待转存 '+s.pending+' 段':
        s.supported?'录音保存在此浏览器。':'此浏览器不支持绑定文件夹，请使用 ZIP 下载。')+
        (s.error?' · '+s.error:'')
    }
    async function refresh(t) {
      const today=dayAt(Date.now())
      const selected=Math.min(today,dayAt(t))
      const anchor=selected>=calendarStart && selected<calendarEnd ? dayAt(calendarEnd,-1) : selected
      const monday=dayAt(anchor,-((new Date(anchor).getDay()+6)%7))
      const start=dayAt(monday,-7*25), end=dayAt(anchor,1)
      const [stats,clips,state]=await Promise.all([archive.days(start,end),archive.list(selected,dayAt(selected,1)),archive.status()])
      if (signal.aborted) return
      const keep=initialized && day===selected
      const index=keep ? +choose.value : -1
      day=selected
      initialized=true
      items=clips.slice().sort((a,b)=>a.start-b.start)
      rows=hours(day)
      showStatus(state)
      el('date').value=date(day)
      el('date').max=date(today)
      el('next').disabled=day===today
      calendar(start,end,stats)
      choose.replaceChildren(new Option('全天','-1'))
      el('hours').replaceChildren()
      rows.forEach((r,index)=>{
        const b=document.createElement('button')
        const ms=coverage(items,r.start,r.end).ms
        b.title=r.label+' · '+duration(ms)
        b.setAttribute('aria-label',b.title)
        b.textContent=r.label.slice(0,2)
        b.dataset.filled=String(!!ms)
        b.onclick=()=>select(index)
        el('hours').append(b)
        choose.add(new Option(b.title,String(index)))
      })
      select(index,keep)
    }
    async function task(fn,progress='读取中…') {
      if (busy) return
      stop()
      busy=controls.disabled=true
      message(progress)
      try {
        message(await fn() || '')
      } catch(e) {
        el('date').value=date(day)
        message(e?.name==='AbortError'?'已取消。':e?.name==='QuotaExceededError'?'存储空间不足。请下载备份并释放空间。':
          '操作失败，请检查存储权限、可用空间和备份文件，再刷新列表。')
      } finally {
        busy=controls.disabled=false
      }
    }
    const load=t=>task(()=>refresh(t))
    async function play() {
      if (playing) return stop()
      if (!info.spans.some(s=>s.end>cursor)) {
        message('此后无录音。请重新选取开始时间。')
        return
      }
      message('')
      const id=++serial
      playing=true
      el('play').textContent='暂停'
      try {
        await archive.play(cursor,to,t=>{if (id===serial) seek(t)})
        if (id===serial) {
          message('播放完毕。')
          seek(info.spans[0].start)
        }
      } catch {
        if (id===serial) message('无法播放，请检查文件是否可用及文件夹权限。')
      } finally {
        if (id===serial) stop()
      }
    }
    el('play').onclick=play
    el('skip').onclick=()=>{
      const next=info.spans.find(s=>s.start>cursor)
      if (next) {stop(); seek(next.start)}
    }
    el('seek').oninput=()=>{stop(); seek(from+1000*Number(el('seek').value))}
    el('time').onchange=()=>{
      stop()
      const [h,m,s=0]=el('time').value.split(':').map(Number)
      const d=new Date(day)
      d.setHours(h,m,s,0)
      if (d.getHours()!==h || d.getMinutes()!==m) {
        message('本地时间无效。')
        return seek(cursor)
      }
      const offset=+d<from && clock(+d+hour)===clock(+d)?hour:0
      if (+d+offset<from || +d+offset>=to) select(-1)
      seek(+d+offset)
    }
    choose.onchange=()=>select(+choose.value)
    el('date').onchange=()=>{
      const d=el('date').value
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d<=date(Date.now())) load(+new Date(d+'T00:00:00'))
      else el('date').value=date(day)
    }
    el('prev').onclick=()=>load(dayAt(day,-1))
    el('next').onclick=()=>load(dayAt(day,1))
    el('today').onclick=()=>load(Date.now())
    el('refresh').onclick=()=>load(day)
    el('download').onclick=()=>task(async()=>{
      await archive.download(from,to)
      return '已请求下载 ZIP，内含 WAV 录音和时间清单。'
    },'正在打包…')
    el('delete').onclick=()=>{
      const range=choose.value==='-1'?'全天':rows[+choose.value].label+' 时段'
      if (confirm('永久删除 '+date(day)+' '+range+' 的录音？文件夹中的对应备份也会删除，无法撤销。'))
        task(async()=>{await archive.remove(from,to); await refresh(day); return '已删除。'},'正在删除…')
    }
    el('bind').onclick=()=>{
      if (confirm('允许写入所选文件夹？已有和后续录音将自动转存，转存成功后删除浏览器内的音频副本。请勿选择共享目录。'))
        task(async()=>{await archive.bind(); await refresh(day)},'正在绑定…')
    }
    el('resume').onclick=()=>task(async()=>{await archive.bind({resume:true}); await refresh(day)},'正在授权…')
    el('unbind').onclick=()=>{
      if (confirm('停止自动转存？已转存的录音保留在原文件夹，回放仍需访问这些文件。'))
        task(async()=>{await archive.unbind(); await refresh(day)})
    }
    el('close').onclick=()=>panel.close()
    panel.onclose=stop
    // The closed dialog must not keep an active playback or stale audio position.
    panel.addEventListener('cancel',stop)
    const resize=new ResizeObserver(()=>{if (panel.open) paint()})
    resize.observe(canvas)
    button.addEventListener('click',()=>{
      if (!panel.open) panel.showModal()
      load(initialized?day:Date.now())
    },{signal})
    signal.addEventListener('abort',()=>{
      stop()
      resize.disconnect()
      panel.remove()
    },{once:true})
  }
  window.OtojiReplayUI={mount}
})()
