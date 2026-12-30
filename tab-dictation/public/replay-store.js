// Private to this browser origin. Never send recordings or folder handles over the network.
;(() => {
  if (window.OtojiReplayStore) return
  const name = 'otoji-replay-v1'
  const mode = { mode: 'readwrite' }
  const supported = !!(window.showDirectoryPicker && navigator.locks && crypto.subtle)
  let opening, scheduled, error = ''

  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => {
        const clips = req.result.createObjectStore('clips', { keyPath: 'id' })
        clips.createIndex('end', 'end')
        clips.createIndex('local', 'local')
        req.result.createObjectStore('audio')
        req.result.createObjectStore('config')
      }
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => { db.close(); opening = null }
        db.onclose = () => { opening = null }
        resolve(db)
      }
      req.onerror = () => { opening = null; reject(req.error) }
    })
    return opening
  }

  // Resolve only on commit. Audio and its index entry must always change together.
  async function tx(stores, task, write = false) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, write ? 'readwrite' : 'readonly')
      let result
      transaction.oncomplete = () => resolve(result?.result)
      transaction.onabort = () => reject(transaction.error || Error('录音存储失败'))
      try {
        result = task(...stores.map(store => transaction.objectStore(store)))
      } catch (cause) {
        transaction.abort()
        reject(cause)
      }
    })
  }

  const locked = task => navigator.locks ? navigator.locks.request(name, task) : task()
  const folder = () => tx(['config'], config => config.get('folder'))
  const pending = () => tx(['clips'], clips => clips.index('local').count(1))
  const message = cause => cause?.message || '无法访问录音目录'
  const digest = async blob => {
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
  }

  async function status() {
    const [dir, count] = await Promise.all([folder(), pending()])
    let permission = 'unbound', reason = error
    if (dir) {
      try { permission = await dir.queryPermission(mode) }
      catch (cause) { permission = 'denied'; reason = message(cause) }
    }
    return { supported, folder: dir?.name || '', permission, pending: count, error: reason }
  }

  async function put({ id = crypto.randomUUID(), start, end, blob }) {
    if (typeof id !== 'string' || !id || !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) || end-start>30000 || start < 0 || end > 8640000000000000 || end <= start || !(blob instanceof Blob) || !blob.size) {
      throw TypeError('无效录音')
    }
    await tx(['clips', 'audio'], (clips, audio) => {
      clips.add({ id, start, end, size: blob.size, local: 1 })
      audio.add(blob, id)
    }, true)
    schedule()
    return id
  }

  // A clip spans at most 30 seconds. Bound both ends of an old-day lookup
  // so it never reads every metadata entry recorded since that day.
  const range=(from,to)=>Number.isFinite(to) ? IDBKeyRange.bound(from,to+30000,true) : IDBKeyRange.lowerBound(from,true)
  async function list(from = 0, to = Infinity) {
    if (!(from < to)) return []
    const rows = await tx(['clips'], clips => clips.index('end').getAll(range(from,to)))
    return rows.filter(row => row.start < to)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
      .map(({ id, start, end, size, local }) => ({ id, start, end, size, external: !local }))
  }

  // Scan metadata once, without loading audio or sorting individual clips.
  // Split clips across local calendar boundaries, including daylight-saving days.
  async function days(from = 0, to = Infinity) {
    if (!(from < to)) return []
    const rows = await tx(['clips'], clips => clips.index('end').getAll(range(from,to)))
    const groups = new Map()
    for (const { start, end, size } of rows) {
      let at = Math.max(start, from)
      const bytes = t => Math.round((t - start) / (end - start) * size)
      while (at < Math.min(end, to)) {
        const d = new Date(at)
        const midnight = d.setHours(0, 0, 0, 0)
        const until = Math.min(end, to, d.setHours(24, 0, 0, 0))
        const group = groups.get(midnight) || { start: midnight, duration: 0, size: 0 }
        group.duration += until - at
        group.size += bytes(until) - bytes(at)
        groups.set(midnight, group)
        at = until
      }
    }
    return [...groups.values()].sort((a, b) => a.start - b.start)
  }
  async function verified(record) {
    const { dir, filename, file, hash } = record
    if (!/^otoji-\d+-[0-9a-f-]{36}\.wav$/.test(filename)) throw Error('录音路径无效')
    const current = await dir.getFileHandle(filename)
    if (!await current.isSameEntry(file)) throw Error('录音文件已替换')
    const blob = await current.getFile()
    if (await digest(blob) !== hash) throw Error('录音文件已变更')
    return blob
  }

  async function read(id) {
    if (typeof id !== 'string') throw TypeError('无效录音编号')
    const record = await tx(['audio'], audio => audio.get(id))
    if (!record) throw new DOMException('录音不存在', 'NotFoundError')
    return record instanceof Blob ? record : verified(record)
  }

  // Store review documents beside the local archive, never in the user's
  // backup directory. Composite keys allow listing results without loading text.
  const reviewKey=({start,end,model,sourceKey})=>['review',start,end,model,sourceKey]
  const reviewKeys=until=>IDBKeyRange.bound(['review'],['review',until])
  async function reviewed() {
    const keys=await tx(['config'],config=>config.getAllKeys(reviewKeys(Infinity)))
    return keys.map(([,start,end,model,sourceKey])=>({start,end,model,sourceKey}))
  }
  const readReview=meta=>tx(['config'],config=>config.get(reviewKey(meta)))
  async function putReview({start,end,model='',sourceKey='',text='',summary='',method='',status=''}) {
    if(!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || start>=end ||
      ![model,sourceKey,text,summary,method,status].every(value=>typeof value==='string'))
      throw TypeError('无效重听结果')
    const sources=JSON.parse(sourceKey)
    if(!Array.isArray(sources) || !sources.length || !sources.every(id=>typeof id==='string' && id))
      throw TypeError('无效重听来源')
    const entry={start,end,model,sourceKey,text,summary,method,status}
    return tx(['clips','config'],(clips,config)=>{
      const rows=clips.index('end').getAll(range(start,end))
      rows.onsuccess=()=>{
        // A different tab may have removed part of this recording while ASR ran.
        // Verify every source and save the result in one transaction.
        const ids=new Set(rows.result.filter(row=>row.start<end).map(row=>row.id))
        if(!sources.every(id=>ids.has(id)))return rows.transaction.abort()
        config.put(entry,reviewKey(entry))
      }
    },true)
  }

  async function remove(id) {
    if (typeof id !== 'string') throw TypeError('无效录音编号')
    return locked(async () => {
      const record = await tx(['audio'], audio => audio.get(id))
      if (!record) return
      if (!(record instanceof Blob)) {
        try {
          await verified(record)
          await record.dir.removeEntry(record.filename)
        } catch (cause) {
          // A user may have already removed this file outside the app.
          if (cause.name !== 'NotFoundError') throw cause
        }
      }
      await tx(['clips','audio','config'],(clips,audio,config)=>{
        const item=clips.get(id)
        item.onsuccess=()=>{
          if(!item.result)return
          const {start,end}=item.result
          const keys=config.getAllKeys(reviewKeys(end))
          keys.onsuccess=()=>{
            for(const key of keys.result)if(key[2]>start)config.delete(key)
          }
        }
        clips.delete(id)
        audio.delete(id)
      },true)
    })
  }

  async function migrateOne() {
    const dir = await folder()
    if (!dir || await dir.queryPermission(mode) !== 'granted') return false
    const clip = await tx(['clips'], clips => clips.index('local').get(1))
    if (!clip) return false
    const blob = await read(clip.id)
    // Never use caller-supplied identifiers as paths. Refuse to overwrite existing entries.
    const filename = 'otoji-' + clip.start + '-' + crypto.randomUUID() + '.wav'
    try {
      await dir.getFileHandle(filename)
      throw Error('录音文件已存在')
    } catch (cause) {
      if (cause.name !== 'NotFoundError') throw cause
    }
    const file = await dir.getFileHandle(filename, { create: true })
    const writer = await file.createWritable()
    try {
      await writer.write(blob)
      await writer.close()
    } catch (cause) {
      await writer.abort().catch(() => {})
      throw cause
    }
    const record = { dir, filename, file, hash: await digest(blob) }
    await verified(record)
    await tx(['clips', 'audio'], (clips, audio) => {
      audio.put(record, clip.id)
      clips.put({ ...clip, local: 0 })
    }, true)
    return true
  }

  async function flush() {
    error = ''
    try {
      // Give unbind/remove and other tabs a turn between clips.
      if (supported) while (await locked(migrateOne)) {}
    } catch (cause) {
      error = message(cause)
    }
    return status()
  }

  function schedule() {
    if (!supported || scheduled) return
    scheduled = setTimeout(() => {
      scheduled = null
      flush().catch(cause => { error = message(cause) })
    }, 0)
  }

  async function bind({ resume = false } = {}) {
    if (!supported) throw Error('浏览器不支持录音目录')
    const dir = resume ? await folder() : await window.showDirectoryPicker(mode)
    if (!dir || await dir.requestPermission(mode) !== 'granted') throw Error('未获得目录读写权限')
    await locked(() => tx(['config'], config => config.put(dir, 'folder'), true))
    error = ''
    schedule()
    return status()
  }

  async function unbind() {
    await locked(() => tx(['config'], config => config.delete('folder'), true))
    error = ''
    return status()
  }

  window.OtojiReplayStore = { reviewed, readReview, putReview, put, list, days, read, remove, bind, unbind, status, flush }
  schedule()
})()


