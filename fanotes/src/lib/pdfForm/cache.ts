/**
 * Small on-disk cache of detected form fields, one record per PDF (keyed by a fingerprint of its bytes), so a
 * worksheet that was opened before shows its fields without reading every page again. IndexedDB in the window;
 * any failure just means "not cached". The newest documents are kept, older ones are dropped.
 */
import type { PdfFormField } from './types'

const DATABASE = 'fanotes-pdf-form-fields'
const STORE = 'documents'
/** Bump when the detector changes what it finds, so old results are not served. */
export const PDF_FORM_CACHE_VERSION = 1
const KEEP_DOCUMENTS = 24
const MAX_RECORD_FIELDS = 6000

export type PdfFormCachedPage = { fields: PdfFormField[]; widthPt: number; heightPt: number }
type CacheRecord = { key: string; version: number; at: number; pages: Record<string, PdfFormCachedPage> }

const openDatabase = (): Promise<IDBDatabase | null> => new Promise((resolve) => {
  try {
    if (typeof indexedDB === 'undefined') { resolve(null); return }
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  } catch {
    resolve(null)
  }
})

const done = <T,>(request: IDBRequest<T>): Promise<T | null> => new Promise((resolve) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => resolve(null)
})

export const readPdfFormCache = async (key: string): Promise<Map<string, PdfFormCachedPage>> => {
  const pages = new Map<string, PdfFormCachedPage>()
  if (!key) return pages
  const database = await openDatabase()
  if (!database) return pages
  try {
    const record = await done<CacheRecord | undefined>(database.transaction(STORE, 'readonly').objectStore(STORE).get(key))
    if (record && record.version === PDF_FORM_CACHE_VERSION && record.pages && typeof record.pages === 'object') {
      for (const [pageKey, page] of Object.entries(record.pages)) {
        if (page && Array.isArray(page.fields) && page.widthPt > 0 && page.heightPt > 0) pages.set(pageKey, page)
      }
    }
  } catch {
    // Unreadable record: detect again.
  } finally {
    database.close()
  }
  return pages
}

export const writePdfFormCache = async (key: string, pages: ReadonlyMap<string, PdfFormCachedPage>): Promise<void> => {
  if (!key || !pages.size) return
  let total = 0
  for (const page of pages.values()) total += page.fields.length
  if (total > MAX_RECORD_FIELDS) return
  const database = await openDatabase()
  if (!database) return
  try {
    const store = database.transaction(STORE, 'readwrite').objectStore(STORE)
    const record: CacheRecord = { key, version: PDF_FORM_CACHE_VERSION, at: Date.now(), pages: Object.fromEntries(pages) }
    await done(store.put(record))
    const all = (await done<CacheRecord[]>(database.transaction(STORE, 'readonly').objectStore(STORE).getAll())) ?? []
    if (all.length > KEEP_DOCUMENTS) {
      const stale = all.sort((a, b) => b.at - a.at).slice(KEEP_DOCUMENTS)
      const cleanup = database.transaction(STORE, 'readwrite').objectStore(STORE)
      for (const entry of stale) cleanup.delete(entry.key)
    }
  } catch {
    // A full or blocked database: the cache is optional.
  } finally {
    database.close()
  }
}
