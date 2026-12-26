// Another note took the place of an open one: its old note was renamed or trashed on another device, and the name used again.
// The main process keeps the old note in its working copy until the window has saved into it what it still held (text, strokes),
// then puts the new note there (electron/fanote-sessions.cjs, waitsForWindow). This file is the order of the steps.

/** The new note was taken. `copyPath`: the conflict copy of the old one, when something of it was edited here. */
export type TakenNote = { notePath: string | null; copyPath?: string }

export type ReplacedNoteIo = {
  /** Saves everything the window has of the note through its usual saves and locks its tab. */
  saveAndLock: () => Promise<void>
  /** Something typed or drawn is not in the working copy yet. */
  unsaved: () => boolean
  /** Lets the tab be edited again. `taken`: with the new note. */
  unlock: (taken?: TakenNote) => void
  /**
   * Whoever this path is shared with had the old note: live sessions of it end, and nothing joins or is sent from here until the
   * shares have looked at the new one. Before the new note can be read, so no lookup that fails or comes late matters.
   */
  leaveShares: () => Promise<void>
  /** `current`: nothing waits any more, the tab has the note that is there. */
  take: () => Promise<{ taken: boolean; current?: boolean; notePath?: string | null; copyPath?: string }>
  /**
   * The tab goes on with the note that is there now, read from its file as on opening. Keys that waited in the locked editor go
   * into the copy first; sets `copyPath` when it was made for them. Changes nothing in the tab when it fails.
   */
  load: (taken: TakenNote) => Promise<void>
  /** The window has nothing of the old note left. */
  loaded: () => Promise<void>
}

/** What is done already. Kept by the caller from one try to the next while the result is 'locked'. */
export type ReplacedNoteProgress = { taken?: TakenNote; loaded?: boolean }

/**
 * 'kept': something could not be saved. Nothing was loaded, the tab still has everything, and its saves still go to the old note.
 * 'locked': the new note was taken, but not shown yet. Saves of the old one are refused by now, so the tab stays locked with what it has.
 * The main process asks again after both.
 */
export type ReplacedNoteResult = { result: 'kept' | 'locked' | 'current' } | { result: 'shown'; copyPath?: string }

/** Keys or a stroke can slip in between the save and the lock: they are saved in another round. */
const SAVE_ROUNDS = 3

export async function takeReplacedNote(io: ReplacedNoteIo, progress: ReplacedNoteProgress = {}): Promise<ReplacedNoteResult> {
  if (!progress.taken) {
    for (let round = 1; ; round += 1) {
      await io.saveAndLock()
      if (!io.unsaved()) break
      io.unlock()
      if (round >= SAVE_ROUNDS) return { result: 'kept' }
    }
    try {
      await io.leaveShares()
      const { taken, current, notePath = null, copyPath } = await io.take()
      if (!taken || current) { io.unlock(); return { result: current ? 'current' : 'kept' } }
      progress.taken = { notePath, ...(copyPath ? { copyPath } : {}) }
    } catch {
      io.unlock()
      return { result: 'kept' }
    }
  }
  const { taken } = progress
  try {
    if (!progress.loaded) await io.load(taken)
    progress.loaded = true
    await io.loaded()
  } catch {
    return { result: 'locked' }
  }
  io.unlock(taken)
  return { result: 'shown', ...(taken.copyPath ? { copyPath: taken.copyPath } : {}) }
}
