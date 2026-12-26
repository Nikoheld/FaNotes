/** How many undo or redo steps a page keeps, in memory and on disk. */
export const INK_HISTORY_LIMIT = 80

/**
 * Every persisted step lists a reference for each stroke the page had at that moment, so the saved history grows with
 * steps x strokes (80 x 8000 strokes = 8.6 MB of JSON written, sent and uploaded on every autosave of a big page, and
 * 90 ms to build it). A page keeps all 80 steps until that product reaches this budget; a bigger page saves its newest
 * steps only (at least INK_HISTORY_MIN_STEPS of undo). The session itself still undoes 80 steps in memory.
 */
export const INK_HISTORY_REF_BUDGET = 60_000
export const INK_HISTORY_MIN_STEPS = 5

export type InkStrokeRef =
  | { readonly live: number }
  | { readonly extra: number }

export type EncodedInkHistory<T> = {
  extras: T[]
  undo: InkStrokeRef[][]
  redo: InkStrokeRef[][]
  /** Which strokes the places stand for (electron/inkHistoryMark.mjs). Without it, or on another page, the steps are not used. */
  page?: string
}

const isIndex = (value: unknown, length: number): value is number => (
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < length
)

const refCount = (stack: readonly (readonly unknown[])[]): number => stack.reduce((sum, step) => sum + step.length, 0)

/** The newest steps whose references fit the budget; the newest `minKeep` steps stay whatever their size. */
const withinRefBudget = <T>(stack: readonly (readonly T[])[], budget: number, minKeep: number): (readonly T[])[] => {
  let used = 0
  let keep = 0
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    used += stack[index].length
    if (keep >= minKeep && used > budget) break
    keep += 1
  }
  return stack.slice(stack.length - keep)
}

/**
 * Stroke snapshots share objects with the live page. Persist that sharing as
 * indexes so a closed app can undo without storing the whole page 80 times.
 * Strokes that exist only in history (erased or undone) are the extras.
 */
export const encodeInkHistory = <T extends object>(
  live: readonly T[],
  undo: readonly (readonly T[])[],
  redo: readonly (readonly T[])[],
): EncodedInkHistory<T> | null => {
  const undoStack = withinRefBudget(undo.slice(-INK_HISTORY_LIMIT), INK_HISTORY_REF_BUDGET, INK_HISTORY_MIN_STEPS)
  const redoStack = withinRefBudget(redo.slice(-INK_HISTORY_LIMIT), Math.max(0, INK_HISTORY_REF_BUDGET - refCount(undoStack)), 1)
  if (!undoStack.length && !redoStack.length) return null
  const liveIndex = new Map<T, number>()
  live.forEach((stroke, index) => {
    if (!liveIndex.has(stroke)) liveIndex.set(stroke, index)
  })
  const extras: T[] = []
  const extraIndex = new Map<T, number>()
  const refOf = (stroke: T): InkStrokeRef => {
    const liveAt = liveIndex.get(stroke)
    if (liveAt !== undefined) return { live: liveAt }
    let extraAt = extraIndex.get(stroke)
    if (extraAt === undefined) {
      extraAt = extras.length
      extras.push(stroke)
      extraIndex.set(stroke, extraAt)
    }
    return { extra: extraAt }
  }
  return {
    extras,
    undo: undoStack.map((snapshot) => snapshot.map(refOf)),
    redo: redoStack.map((snapshot) => snapshot.map(refOf)),
  }
}

const emptyHistory = <T>(): { undo: T[][]; redo: T[][] } => ({ undo: [], redo: [] })

/** Restore undo and redo. A broken history is dropped so the page itself still opens. */
export const decodeInkHistory = <T>(
  live: readonly T[],
  encoded: unknown,
  sanitizeExtra: (value: unknown) => T | null,
): { undo: T[][]; redo: T[][] } => {
  if (!encoded || typeof encoded !== 'object') return emptyHistory()
  const raw = encoded as { extras?: unknown; undo?: unknown; redo?: unknown }
  if (!Array.isArray(raw.extras) || !Array.isArray(raw.undo) || !Array.isArray(raw.redo)) return emptyHistory()
  if (raw.undo.length > INK_HISTORY_LIMIT || raw.redo.length > INK_HISTORY_LIMIT) return emptyHistory()
  const extras: T[] = []
  for (const entry of raw.extras) {
    const stroke = sanitizeExtra(entry)
    if (!stroke) return emptyHistory()
    extras.push(stroke)
  }
  const resolve = (ref: unknown): T | null => {
    if (!ref || typeof ref !== 'object') return null
    const record = ref as { live?: unknown; extra?: unknown }
    const hasLive = Object.prototype.hasOwnProperty.call(record, 'live')
    const hasExtra = Object.prototype.hasOwnProperty.call(record, 'extra')
    if (hasLive === hasExtra) return null
    if (hasLive) {
      const index = record.live
      if (!isIndex(index, live.length)) return null
      return live[index]
    }
    const index = record.extra
    if (!isIndex(index, extras.length)) return null
    return extras[index]
  }
  const stack = (value: unknown[]): T[][] | null => {
    const snapshots: T[][] = []
    for (const snapshot of value) {
      if (!Array.isArray(snapshot)) return null
      const strokes: T[] = []
      for (const ref of snapshot) {
        const stroke = resolve(ref)
        if (!stroke) return null
        strokes.push(stroke)
      }
      snapshots.push(strokes)
    }
    return snapshots
  }
  const undo = stack(raw.undo)
  const redo = stack(raw.redo)
  if (!undo || !redo) return emptyHistory()
  return { undo, redo }
}

/**
 * Adds one undo step and drops the oldest ones past the limit. Every edit that
 * records a step goes through here; a few paths used to push without the cap,
 * so a long session of section moves or page clears grew the stack unbounded.
 */
export const pushInkUndoStep = <T>(stack: T[], entry: T): void => {
  stack.push(entry)
  if (stack.length > INK_HISTORY_LIMIT) stack.splice(0, stack.length - INK_HISTORY_LIMIT)
}

/**
 * Drops the part of a history that cannot be replayed after a reload. A step of that kind (a section move
 * or resize) lives only in memory; its entry and everything older than it in the undo stack go. In the redo
 * stack the last entry is the next one redone, so the entries above the newest such step stay.
 */
export const trimUnreplayableHistory = <T>(
  undo: readonly T[],
  redo: readonly T[],
  isUnreplayable: (entry: T) => boolean,
): { undo: T[]; redo: T[] } => {
  let undoFrom = 0
  for (let index = undo.length - 1; index >= 0; index -= 1) {
    if (isUnreplayable(undo[index])) { undoFrom = index + 1; break }
  }
  let redoFrom = 0
  for (let index = redo.length - 1; index >= 0; index -= 1) {
    if (isUnreplayable(redo[index])) { redoFrom = index + 1; break }
  }
  return { undo: undo.slice(undoFrom), redo: redo.slice(redoFrom) }
}

/**
 * The history a page stores: the part that can be replayed after a reload.
 *
 * An empty page is the exception. Main refuses an empty page without an undo or redo step over stored strokes
 * (`ink-save-guard.cjs`): that is what a board sends whose stored page never loaded. A page the user emptied
 * and then changed with a section move has steps in memory, but none that can be replayed, and its save was
 * refused the same way: the erased handwriting came back at the next open. Such a page stores one empty undo
 * step. It restores nothing, and it tells the guard that the page is empty on purpose.
 */
export const encodePersistedInkHistory = <T extends object>(
  live: readonly T[],
  undo: readonly T[][],
  redo: readonly T[][],
  isUnreplayable: (entry: T[]) => boolean,
): EncodedInkHistory<T> | null => {
  const replayable = trimUnreplayableHistory(undo, redo, isUnreplayable)
  const encoded = encodeInkHistory(live, replayable.undo, replayable.redo)
  if (encoded || live.length > 0 || (!undo.length && !redo.length)) return encoded
  return { extras: [], undo: [[]], redo: [] }
}
