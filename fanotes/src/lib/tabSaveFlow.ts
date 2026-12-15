// Steps of a tab's save that meet another version of its file, kept apart from React so a check can run them with the
// order of events fixed (scripts/check-typing-arrival.mjs).
import { sameNoteText, type TabDiskState } from './externalTabs.mjs'

export type KeepMineIo = {
  /** The file now. */
  readDisk: () => Promise<TabDiskState>
  /** The version the conflict banner was shown for (when the file cannot be read now). */
  heldExternal: string | null
  /** Sets `text` aside as a conflict copy; false or a throw: nothing could be written. */
  writeConflictCopy: (text: string) => Promise<boolean>
  /** The tab counts `version` as the file's version it is based on, so its save may replace it. */
  rebase: (version: string) => void
  /** Lifts the conflict hold. */
  release: () => void
  save: (text: string) => Promise<boolean>
}

export type KeepMineResult = 'deleted' | 'no-copy' | 'saved' | 'not-saved'

/**
 * "Meine Fassung behalten": the file's version is set aside as one conflict copy, then the typed text replaces it. The
 * tab is rebased on that version first: its save expects the versions it was made from, and the base it was typed on
 * is no longer in the file (2026-12-15: every click was refused, put back on hold and wrote one more copy). A version
 * that arrives after the read below is still refused by the save and merged.
 */
export const keepTypedVersion = async (mine: string, io: KeepMineIo): Promise<KeepMineResult> => {
  const disk = await io.readDisk()
  if (disk && !disk.exists) return 'deleted'
  const theirs = disk?.exists ? disk.content : (io.heldExternal ?? '')
  try {
    if (!sameNoteText(theirs, mine) && !await io.writeConflictCopy(theirs)) return 'no-copy'
  } catch {
    return 'no-copy'
  }
  io.rebase(theirs)
  io.release()
  return await io.save(mine) ? 'saved' : 'not-saved'
}

export type StaleSaveIo = {
  /** Reconciles the tab with its file now (merge, adopt, or a conflict hold). */
  settle: () => Promise<void>
  /** The text still waiting to be written, if any. */
  pending: () => string | undefined
  /** The tab waits for the person (conflict or deleted banner). */
  held: () => boolean
  /** Other notes still have text waiting. */
  othersPending: () => boolean
  save: (text: string) => Promise<boolean>
  setState: (state: 'saved' | 'saving') => void
}

/** A save refused because the file holds a version the tab had not seen (NOTE_STALE). */
export const isStaleNoteError = (error: unknown) => /NOTE_STALE/u.test(error instanceof Error ? error.message : String(error ?? ''))

/**
 * After NOTE_STALE: the tab takes the file's version in, then saves what it holds now. The save indicator always ends:
 * in the next save, in "saved" (the file already holds the text, or the banner now asks the person), never in a
 * "Speichern…" that nothing finishes.
 */
export const saveAfterStale = async (io: StaleSaveIo): Promise<boolean> => {
  await io.settle()
  const latest = io.pending()
  if (latest !== undefined && !io.held()) return io.save(latest)
  io.setState(io.othersPending() ? 'saving' : 'saved')
  return latest === undefined
}
