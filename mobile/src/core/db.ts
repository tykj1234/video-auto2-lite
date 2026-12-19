// 移动端本地持久化：任务、参考素材、成片视频与同行监控数据存 IndexedDB，避免 localStorage 5MB 上限。
export type DbStore =
  | 'tasks'
  | 'media'
  | 'videos'
  | 'peer_accounts'
  | 'peer_works'
  | 'peer_transcripts'
  | 'peer_rewrites'

const DB_NAME = 'video2-mobile'
const DB_VERSION = 2
const KEY_PATHS: Record<DbStore, string> = {
  tasks: 'id',
  media: 'referenceId',
  videos: 'taskId',
  peer_accounts: 'id',
  peer_works: 'aweme_id',
  peer_transcripts: 'aweme_id',
  peer_rewrites: 'id',
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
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
  return dbPromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('本地数据库操作失败'))
  })
}

export async function dbGet<T>(store: DbStore, key: string): Promise<T | null> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readonly')
    const result = await requestToPromise(tx.objectStore(store).get(key))
    return (result as T | undefined) ?? null
  } catch {
    return null
  }
}

export async function dbPut<T>(store: DbStore, value: T): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readwrite')
    await requestToPromise(tx.objectStore(store).put(value as unknown as IDBValidKey))
  } catch {
    // 持久化失败不阻断主流程（内存里仍有当前会话数据）。
  }
}

export async function dbDelete(store: DbStore, key: string): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readwrite')
    await requestToPromise(tx.objectStore(store).delete(key))
  } catch {
    // 忽略删除失败。
  }
}

export async function dbGetAll<T>(store: DbStore): Promise<T[]> {
  try {
    const db = await openDb()
    const tx = db.transaction(store, 'readonly')
    const result = await requestToPromise(tx.objectStore(store).getAll())
    return (result as T[]) || []
  } catch {
    return []
  }
}
