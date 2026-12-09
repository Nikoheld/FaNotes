/**
 * Bookkeeping for queued homework saves. Every finished write is a fact about the disk, whatever its generation:
 * a superseded save still lands, and the next edit (built from it) has to start from it. Only the newest
 * generation may touch the visible state.
 */
export type HomeworkPersistTracker<T> = {
  begin: (next: T) => number
  isCurrent: (generation: number) => boolean
  /** The write of `next` went through. Returns true when the UI should show it (newest generation). */
  written: (generation: number, next: T) => boolean
  /** The write failed. Returns the document the UI and the next edit must go back to, or undefined when superseded. */
  failed: (generation: number) => { rollbackTo: T | null } | undefined
  pending: () => T | null
  committed: () => T | null
  reset: (document: T | null) => void
}

export const createHomeworkPersistTracker = <T>(): HomeworkPersistTracker<T> => {
  let generation = 0
  let committed: T | null = null
  let pending: T | null = null
  return {
    begin: (next) => {
      generation += 1
      pending = next
      return generation
    },
    isCurrent: (value) => value === generation,
    written: (value, next) => {
      committed = next
      return value === generation
    },
    failed: (value) => {
      if (value !== generation) return undefined
      pending = committed
      return { rollbackTo: committed }
    },
    pending: () => pending,
    committed: () => committed,
    reset: (document) => {
      committed = document
      pending = document
    },
  }
}
