// How the Tasks page and the calendar save. Each of them shows a list that lives in one note (Hausaufgaben, Kalender),
// and the sync, an add-on, the AI access or another program may rewrite that note at any time. So a save never writes
// the list from memory over the file: it reads the file, puts the user's change on top of what is there, writes, and
// starts again when the file was replaced in between.
import { noteTextFingerprint } from './externalTabs.mjs'
import { isMissingNoteError } from './calendarModel'
import { popHistory, pushHistory } from './calendarQol'
import { createHomeworkPersistTracker } from './homeworkPersistState'
import { isStaleNoteError } from './tabSaveFlow'

const WRITE_ATTEMPTS = 5

export class DamagedNoteError extends Error {}
/** The file was changed elsewhere in the same place: the user's change could not be put on top of it. */
export class ManagedClashError extends Error {}

/** Another note (a PDF, a handwriting page) has the name of the list and could not be moved aside: nothing was written. */
export class ManagedNameTakenError extends Error {}

type NameClearer = (title: string) => Promise<void>
let clearName: NameClearer = async () => undefined
/**
 * How a note of another kind that sits at the list's place (`Kalender.pdf`, stored as `Kalender.fanote`) gets out of the
 * way: the app renames it to `Kalender (PDF)`, as the user would, so open tabs, links, history and the sync follow.
 */
export const setManagedNameClearer = (clearer: NameClearer) => { clearName = clearer }
export const clearManagedName = (title: string) => clearName(title)

const readOrNull = async (path: string): Promise<string | null> => {
  try {
    return await window.fanotes.readFile(path)
  } catch (error) {
    if (!isMissingNoteError(error)) throw error
    return null
  }
}

/**
 * Read, change, write. `change` gets the file's text (null: there is none) and gives the new text, or null to leave
 * the file alone; it runs again when another version landed meanwhile. Returns the text the file holds afterwards.
 */
export const rewriteManagedNote = async (path: string, title: string, change: (text: string | null) => string | null): Promise<string | null> => {
  for (let attempt = 1; ; attempt += 1) {
    const text = await readOrNull(path)
    const next = change(text)
    if (next === null || next === text) return text
    try {
      let target = path
      let held = text
      if (held === null) {
        await clearManagedName(title)
        // Never into `Kalender 2.md`: nobody would find the entry there.
        target = (await window.fanotes.createNote('', title, { exact: true }).catch((error: unknown) => {
          if (isMissingNoteError(error) || !/EEXIST/u.test(String((error as Error)?.message))) throw error
          throw new ManagedNameTakenError(`Eine andere Notiz heißt „${title}“. Benenne sie um, dann lässt sich der Eintrag speichern.`)
        })).relativePath
        held = await window.fanotes.readFile(target)
      }
      await window.fanotes.writeFile(target, next, { expect: [noteTextFingerprint(held)] })
      // The app may store the text normalised (line endings, BOM): the file as a read returns it.
      return await window.fanotes.readFile(target).catch(() => next)
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS || !(isStaleNoteError(error) || (text !== null && isMissingNoteError(error)))) throw error
    }
  }
}

export type ManagedNoteFormat<T> = {
  path: string
  title: string
  /** What the list's block starts with. */
  marker: string
  empty: () => T
  load: (text: string) => { ok: true; document: T } | { ok: false }
  serialize: (document: T, previous?: string | null) => string
  /** The user's version `edited`, made from `base`, on top of the file's `disk`; null when that is not certain. */
  merge: (base: T, edited: T, disk: T) => T | null
  /** The list the undo step `snapshot` stands for, as a new edit of `current`. */
  undoTo?: (current: T, snapshot: T) => T
  /** Runs after a save, before it is shown. Its failure does not undo the save. */
  afterWrite?: (document: T) => Promise<void>
}

export type ManagedNoteState<T> = { document: T; saving: boolean; undoCount: number; /** The file is there but damaged. */ damaged: boolean; error: unknown }

export const createManagedNoteStore = <T>(format: ManagedNoteFormat<T>, onState: (state: ManagedNoteState<T>) => void) => {
  const tracker = createHomeworkPersistTracker<T>()
  let shown = format.empty()
  let saving = false
  let damaged = false
  let error: unknown = null
  let history: T[] = []
  let queue: Promise<unknown> = Promise.resolve()
  let queued = 0
  /** The file as last read or written here; undefined before the first read. Our own saves are recognised by it. */
  let diskText: string | null | undefined
  let writable = false

  const publish = () => onState({ document: shown, saving, undoCount: history.length, damaged, error })
  const enqueue = <R>(run: () => Promise<R>): Promise<R> => {
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }
  /** Undo steps made from `from` keep only what they undo, on top of `to`. */
  const moveHistory = (from: T, to: T) => {
    const moved = history.map((step) => format.merge(from, step, to))
    history = moved.every((step) => step !== null) ? moved as T[] : []
  }
  const markDamaged = () => { writable = false; damaged = true; error = null; publish() }

  const readDisk = async () => {
    const text = await readOrNull(format.path)
    // Our own save also shows up as a change.
    if (diskText !== undefined && text === diskText) return
    const loaded = text === null ? { ok: true as const, document: format.empty() } : format.load(text)
    diskText = text
    if (!loaded.ok) { markDamaged(); return }
    const before = tracker.committed()
    if (before !== null) moveHistory(before, loaded.document)
    tracker.reset(loaded.document)
    shown = loaded.document
    writable = true
    damaged = false
    error = null
    publish()
  }

  /** Puts `next` (made from what `committed` holds) on top of the file. */
  const writeOver = async (next: T) => {
    let result = next
    const text = await rewriteManagedNote(format.path, format.title, (current) => {
      const base = tracker.committed()
      result = next
      if (current !== null) {
        const disk = format.load(current)
        if (!disk.ok) throw new DamagedNoteError(format.path)
        // A file that was emptied or cut off is no list of deletions: the whole list is written again.
        if (base !== null && current.includes(format.marker) && format.serialize(disk.document) !== format.serialize(base)) {
          const merged = format.merge(base, next, disk.document)
          if (merged === null) throw new ManagedClashError(format.path)
          result = merged
        }
      }
      return format.serialize(result, current)
    })
    return { result, text }
  }

  /** Resolves to true when the change is in the file. */
  const save = async (next: T): Promise<boolean> => {
    if (!writable) { publish(); return false }
    const generation = tracker.begin(next)
    queued += 1
    return enqueue(async () => {
      // A newer edit was asked for meanwhile: it is built from this one and saves both.
      if (!tracker.isCurrent(generation)) { queued -= 1; return true }
      saving = true
      error = null
      publish()
      try {
        const { result, text } = await writeOver(next)
        diskText = text
        if (result !== next) moveHistory(next, result)
        await format.afterWrite?.(result).catch(() => undefined)
        const current = tracker.isCurrent(generation)
        // A newer edit asked for while this one was written is made from `next`, so that stays its starting point.
        tracker.written(generation, current ? result : next)
        if (current) {
          tracker.reset(result)
          shown = result
        }
        return true
      } catch (failure) {
        if (failure instanceof DamagedNoteError) { markDamaged(); return false }
        const rollback = tracker.failed(generation)
        if (!rollback) return false
        if (rollback.rollbackTo) shown = rollback.rollbackTo
        diskText = undefined
        await readDisk().catch(() => undefined)
        if (!damaged) error = failure
        return false
      } finally {
        queued -= 1
        if (tracker.isCurrent(generation)) saving = false
        publish()
      }
    })
  }

  const saveStep = async (next: T, steps: T[]) => {
    const before = history
    history = steps
    const saved = await save(next)
    if (!saved && history === steps) history = before
    publish()
    return saved
  }

  return {
    /** Reads the file: at the start, and after every change of it. A queued save reads it itself. */
    open: () => enqueue(async () => { if (diskText === undefined || queued === 0) await readDisk() }),
    /** The list as of the latest edit asked for: the next edit is made from it. */
    pending: () => tracker.pending() ?? shown,
    committed: () => tracker.committed() ?? shown,
    /** Saves an edit made from `pending()` and remembers how to undo it. */
    edit: (next: T) => saveStep(next, pushHistory(history, tracker.pending() ?? shown)),
    undo: () => {
      const { snapshot, rest } = popHistory(history)
      if (!snapshot) return Promise.resolve(false)
      const current = tracker.pending() ?? shown
      return saveStep(format.undoTo ? format.undoTo(current, snapshot) : snapshot, rest)
    },
    /** Writes `document`, a version from the note's history, over the damaged file. */
    restore: (document: T) => enqueue(async () => {
      const text = await rewriteManagedNote(format.path, format.title, (current) => {
        // Repaired meanwhile (another device's version arrived): that one stays.
        if (current !== null && format.load(current).ok) return null
        return format.serialize(document)
      })
      diskText = undefined
      await readDisk()
      return text
    }),
  }
}

export type ManagedVersion<T> = { document: T; createdAt: string }

/** The newest saved version of a damaged list that reads and holds something; null when there is none. */
export const lastGoodVersion = async <T>(format: Pick<ManagedNoteFormat<T>, 'path' | 'load'>, hasEntries: (document: T) => boolean): Promise<ManagedVersion<T> | null> => {
  const api = window.fanotes
  const good = (content: string, createdAt: string) => {
    const loaded = format.load(content)
    return loaded.ok && hasEntries(loaded.document) ? { document: loaded.document, createdAt } : null
  }
  if (api.managedNoteVersions) {
    for (const version of await api.managedNoteVersions(format.path)) {
      const found = good(version.content, version.createdAt)
      if (found) return found
    }
    return null
  }
  if (!api.listNoteHistory || !api.readNoteHistory) return null
  for (const { id } of await api.listNoteHistory(format.path)) {
    const version = await api.readNoteHistory(format.path, id).catch(() => null)
    const found = version && good(version.content, version.createdAt)
    if (found) return found
  }
  return null
}
