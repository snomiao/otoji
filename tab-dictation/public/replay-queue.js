// Unsent 20 ms audio only. This database has no relationship to saved recordings.
;(() => {
  if (window.OtojiReplayQueue) return
  const name = 'otoji-pending-v1'
  const bytes = 648, batch = 100, recent = 500, limit = 15000
  let opening
  const range = owner => IDBKeyRange.bound([owner], [owner, []])

  function request(db, write, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('pending', write ? 'readwrite' : 'readonly')
      const result = action(tx.objectStore('pending'))
      tx.oncomplete = () => resolve(result.result)
      tx.onabort = () => reject(tx.error || Error('临时存储失败'))
    })
  }

  // Each queue holds an exclusive Web Lock before the first write. Only reclaim
  // an abandoned owner's ciphertext while holding that same lock ourselves.
  async function collect(db) {
    const owners = []
    await request(db, false, store => {
      const cursor = store.openKeyCursor()
      cursor.onsuccess = () => {
        const item = cursor.result
        if (!item) return
        const owner = item.key[0]
        owners.push(owner)
        item.continue([owner, []])
      }
      return cursor
    })
    for (const owner of owners) {
      await navigator.locks.request(name + owner, { ifAvailable: true }, lock =>
        lock && request(db, true, store => store.delete(range(owner))))
    }
  }

  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('pending')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        db.onversionchange = () => { db.close(); opening = null }
        db.onclose = () => { opening = null }
        resolve(db)
      }
    })
    return opening
  }

  async function acquire() {
    const db = await open()
    const owner = crypto.randomUUID()
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    return new Promise((resolve, reject) => {
      navigator.locks.request(name + owner, () => new Promise(release => {
        resolve({ db, owner, key, release })
      })).catch(reject)
    })
  }

  function cipher(index, iv) {
    return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(String(index)) }
  }

  async function load({ db, owner, key }, index) {
    const { iv, data } = await request(db, false, store => store.get([owner, index]))
    const plain = await crypto.subtle.decrypt(cipher(index, iv), key, data)
    return Array.from({ length: batch }, (_, i) => plain.slice(i * bytes, (i + 1) * bytes))
  }

  function create(onReadable = () => {}, onError = () => {}) {
    let head = 0, tail = 0, next = 0, resident = 0
    let blocks = new Map(), active, storage, writing = false, reading = false
    let failed = false, overflow = false
    if (navigator.locks && window.indexedDB) open().then(collect).catch(() => {})
    const report = (text, cause) => onError(new Error(text, { cause }))

    async function spill() {
      if (writing || failed || tail - next < recent + batch) return
      const session = blocks
      writing = true
      try {
        storage ??= acquire()
        const disk = await storage
        if (session !== blocks) return
        active = disk
        while (tail - next >= recent + batch) {
          const index = next
          next += batch
          if (index < head) continue
          const frames = blocks.get(index)
          const plain = new Uint8Array(bytes * batch)
          frames.forEach((frame, i) => plain.set(new Uint8Array(frame), i * bytes))
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const data = await crypto.subtle.encrypt(cipher(index, iv), disk.key, plain)
          if (session !== blocks) return
          if (index < head) continue
          await request(disk.db, true, store => store.put({ iv, data }, [disk.owner, index]))
          if (session !== blocks) return
          // The consumer may have advanced while the transaction committed.
          if (index < head) {
            await request(disk.db, true, store => store.delete([disk.owner, index]))
            if (session !== blocks) return
          } else {
            blocks.delete(index)
            resident -= batch
          }
        }
      } catch (cause) {
        if (session !== blocks) return
        failed = true
        report('临时存储不可用，后续语音仅在内存中暂存，最多 5 分钟', cause)
      } finally {
        if (session === blocks) writing = false
      }
    }

    async function restore(index) {
      const session = blocks, disk = active
      reading = true
      try {
        const frames = await load(disk, index)
        if (session !== blocks) return
        blocks.set(index, frames)
        resident += batch
      } catch (cause) {
        if (session !== blocks) return
        head += batch
        report('一段暂存语音无法读取，已跳过 2 秒', cause)
      }
      if (session !== blocks) return
      reading = false
      request(disk.db, true, store => store.delete([disk.owner, index]))
        .catch(cause => report('无法清理临时语音', cause))
      onReadable()
    }

    function clear() {
      const prior = storage
      blocks = new Map()
      head = tail = next = resident = 0
      writing = reading = failed = overflow = false
      active = storage = null
      prior?.then(async disk => {
        try { await request(disk.db, true, store => store.delete(range(disk.owner))) }
        finally { disk.release() }
      }, () => {}).catch(cause => report('无法清理临时语音', cause))
    }

    return {
      get length() { return tail - head },
      push(frame) {
        if (!(frame instanceof ArrayBuffer) || frame.byteLength !== bytes) throw TypeError('无效音频帧')
        if (resident >= limit + (failed ? 0 : batch)) {
          if (!overflow) report('暂存内存已满，已丢弃新语音')
          overflow = true
          return
        }
        overflow = false
        const index = tail - tail % batch
        if (!blocks.has(index)) blocks.set(index, [])
        blocks.get(index)[tail % batch] = frame
        tail++
        resident++
        spill()
      },
      peek() {
        if (head === tail) return null
        const index = head - head % batch
        const frames = blocks.get(index)
        if (frames) return frames[head % batch]
        if (!reading) restore(index)
        return null
      },
      shift() {
        const index = head - head % batch
        const frames = blocks.get(index)
        if (!frames || head === tail) return
        frames[head % batch] = undefined
        resident--
        head++
        if (head % batch === 0) {
          blocks.delete(index)
          next = Math.max(head, next)
        }
      },
      clear,
      async snapshot() {
        if (tail - head > limit) throw RangeError('待识别语音超过 5 分钟，暂时无法交接')
        const parts = []
        const session = blocks
        for (let i = head - head % batch; i < tail; i += batch) {
          const frames = blocks.get(i)
          // Start all reads now, before a concurrent drain can trim those rows.
          parts.push(frames ? frames.slice(Math.max(0, head - i)).map(frame => frame.slice(0))
                            : load(active, i))
        }
        const result = await Promise.all(parts)
        if (session !== blocks) throw Error('语音队列已清空')
        return result.flat()
      },
    }
  }
  window.OtojiReplayQueue = { create }
})()

