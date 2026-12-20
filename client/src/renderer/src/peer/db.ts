// 同行监控的本地持久化：账号、作品、文案与改写记录存 IndexedDB。
// 电脑版数据独立于手机版（库名不同），「清除界面缓存」只清 HTTP 缓存，不会动这里。
export type PeerDbStore = 'peer_accounts' | 'peer_works' | 'peer_transcripts' | 'peer_rewrites'

const DB_NAME = 'video2-desktop'
const DB_VERSION = 1
const KEY_PATHS: Record<PeerDbStore, string> = {
  peer_accounts: 'id',
  peer_works: 'aweme_id',
  peer_transcripts: 'aweme_id',
  peer_rewrites: 'id',
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const [store, keyPath] of Object.entries(KEY_PATHS)) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('打开本地数据库失败'))
  })
  dbPromise = opening
  // 打开失败时清掉缓存，下次操作还能重试。
  opening.catch(() => {
    if (dbPromise === opening) dbPromise = null
  })
  return opening
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('本地数据库操作失败'))
  })
}

export async function dbGet<T>(store: PeerDbStore, key: string): Promise<T | null> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readonly')
    const result = await requestToPromise(tx.objectStore(store).get(key))
    return (result as T | undefined) ?? null
  } catch {
    return null
  }
}

/** 写入并等事务真正落盘；失败时抛错，由调用方决定是提示用户还是继续。 */
export async function dbPut<T>(store: PeerDbStore, value: T): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('本地数据库写入失败'))
    tx.onerror = () => reject(tx.error || new Error('本地数据库写入失败'))
    tx.objectStore(store).put(value as unknown as IDBValidKey)
  })
}

/** 删除并等事务真正落盘；失败时抛错。 */
export async function dbDelete(store: PeerDbStore, key: string): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error || new Error('本地数据库删除失败'))
    tx.onerror = () => reject(tx.error || new Error('本地数据库删除失败'))
    tx.objectStore(store).delete(key)
  })
}

export async function dbGetAll<T>(store: PeerDbStore): Promise<T[]> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readonly')
    const result = await requestToPromise(tx.objectStore(store).getAll())
    return (result as T[]) || []
  } catch {
    return []
  }
}
