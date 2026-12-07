/**
 * Remembers per note where the text caret or selection was left, so a reopen (a tab switch, a later open, an app
 * restart) puts it back. Device-local (localStorage), never part of the note file and never an edit: the note is not
 * marked dirty and nothing is synced. Bounded to the most recently used notes.
 */
export const NOTE_CARET_KEY = 'fanotes.noteCaret.v1'
export const NOTE_CARET_MAX = 500

export type NoteCaret = { anchor: number; head: number }
type Store = Record<string, NoteCaret>

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
const defaultStorage = (): StorageLike | null => {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

const offset = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1e9 ? value : null)

export const parseNoteCarets = (raw: string | null | undefined): Store => {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const store: Store = {}
    for (const [path, value] of Object.entries(parsed as Record<string, unknown>)) {
      const record = value as Record<string, unknown> | null
      const anchor = offset(record?.anchor)
      const head = offset(record?.head)
      if (path && anchor !== null && head !== null) store[path] = { anchor, head }
    }
    return store
  } catch {
    return {}
  }
}

/** Oldest entries first: an entry written again moves to the end, the front is dropped past the limit. */
export const pruneNoteCarets = (store: Store, max = NOTE_CARET_MAX): Store => {
  const keys = Object.keys(store)
  if (keys.length <= max) return store
  const next: Store = {}
  for (const key of keys.slice(keys.length - max)) next[key] = store[key]
  return next
}

export const withNoteCaret = (store: Store, path: string, caret: NoteCaret, max = NOTE_CARET_MAX): Store => {
  const next = { ...store }
  delete next[path]
  next[path] = { anchor: caret.anchor, head: caret.head }
  return pruneNoteCarets(next, max)
}

/** A renamed or moved note (or folder) keeps its caret. */
export const remapNoteCarets = (store: Store, from: string, to: string): Store => {
  if (!from || !to || from === to) return store
  let changed = false
  const next: Store = {}
  for (const [key, value] of Object.entries(store)) {
    if (key === from || key.startsWith(`${from}/`)) { next[`${to}${key.slice(from.length)}`] = value; changed = true } else next[key] = value
  }
  return changed ? next : store
}

const load = (storage: StorageLike | null) => {
  try { return parseNoteCarets(storage?.getItem(NOTE_CARET_KEY)) } catch { return {} }
}
const save = (storage: StorageLike | null, store: Store) => {
  try { storage?.setItem(NOTE_CARET_KEY, JSON.stringify(store)) } catch { /* the caret is simply not remembered */ }
}

export const recallNoteCaret = (path: string, storage: StorageLike | null = defaultStorage()): NoteCaret | null => (path ? load(storage)[path] ?? null : null)

export const rememberNoteCaret = (path: string, caret: NoteCaret, storage: StorageLike | null = defaultStorage()) => {
  if (!path) return
  const store = load(storage)
  const known = store[path]
  if (known && known.anchor === caret.anchor && known.head === caret.head) return
  save(storage, withNoteCaret(store, path, caret))
}

export const remapSavedNoteCarets = (from: string, to: string, storage: StorageLike | null = defaultStorage()) => {
  const store = load(storage)
  const next = remapNoteCarets(store, from, to)
  if (next !== store) save(storage, next)
}
