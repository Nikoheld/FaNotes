// Restorable trash of the web vault. Deleted entries are kept for 30 days in their own IndexedDB database, so the
// vault database (and its schema version) stays untouched and nothing here is part of the server backup.
export const WEB_TRASH_DATABASE = 'fanotes-web-trash'
export const WEB_TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** Entries larger than this are deleted without a way back (the toast then says so). */
export const WEB_TRASH_MAX_BYTES = 256 * 1024 * 1024

export type TrashSnapshot = {
  token: string
  deletedAt: number
  files: Array<{ path: string; content: string; modifiedAt: string }>
  folders: Array<{ path: string; color?: string }>
  assets: Array<{ path: string; value: Blob }>
  paper: Array<{ path: string; style: unknown }>
  /** Linked-folder mappings the trash forgot (logical folder -> stored folders); put back on restore. */
  locations?: Record<string, string[]>
  /** The note or PDF was deleted from beside the other file of its name: it may go back there. */
  sharedName?: boolean
}

const request = <T,>(value: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  value.onsuccess = () => resolve(value.result)
  value.onerror = () => reject(value.error ?? new Error('Der Papierkorb konnte nicht gelesen werden.'))
})
const finished = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve()
  transaction.onabort = () => reject(transaction.error ?? new Error('Der Papierkorb konnte nicht gespeichert werden.'))
})

export const trashTokenPattern = /^[0-9a-f]{32}$/u

export const snapshotBytes = (snapshot: Pick<TrashSnapshot, 'files' | 'assets'>) => (
  snapshot.files.reduce((sum, row) => sum + row.content.length * 2, 0) + snapshot.assets.reduce((sum, row) => sum + row.value.size, 0)
)

export function createWebTrash(factory: IDBFactory = indexedDB) {
  let opened: Promise<IDBDatabase> | null = null
  const open = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const opening = factory.open(WEB_TRASH_DATABASE, 1)
      opening.onupgradeneeded = () => { opening.result.createObjectStore('entries', { keyPath: 'token' }) }
      opening.onsuccess = () => resolve(opening.result)
      opening.onerror = () => { opened = null; reject(opening.error ?? new Error('Der Papierkorb konnte nicht geöffnet werden.')) }
    })
    return opened
  }
  const store = async (mode: IDBTransactionMode) => {
    const transaction = (await open()).transaction('entries', mode)
    return { transaction, entries: transaction.objectStore('entries') }
  }
  return {
    async put(snapshot: TrashSnapshot) {
      const { transaction, entries } = await store('readwrite')
      entries.put(snapshot)
      await finished(transaction)
    },
    async get(token: string): Promise<TrashSnapshot | null> {
      const { entries } = await store('readonly')
      return (await request(entries.get(token)) as TrashSnapshot | undefined) ?? null
    },
    async remove(token: string) {
      const { transaction, entries } = await store('readwrite')
      entries.delete(token)
      await finished(transaction)
    },
    /** Drops entries older than the retention; returns how many. */
    async purge(now = Date.now()) {
      const { transaction, entries } = await store('readwrite')
      const all = await request(entries.getAll()) as TrashSnapshot[]
      let removed = 0
      for (const row of all) {
        if (now - row.deletedAt > WEB_TRASH_KEEP_MS) { entries.delete(row.token); removed += 1 }
      }
      await finished(transaction)
      return removed
    },
  }
}
