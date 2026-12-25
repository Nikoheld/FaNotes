// Another note took the place of an open one: its old note was renamed or trashed on another device, and the name used again.
// The main process keeps the old note in its working copy until the window has saved into it what it still held (text, strokes),
// then puts the new note there (electron/fanote-sessions.cjs, waitsForWindow). This file is the order of the steps.

export type ReplacedNoteIo = {
  /** Saves everything the window has of the note through its usual saves and locks its tab. */
  saveAndLock: () => Promise<void>
  /** Something typed or drawn is not in the working copy yet. */
  unsaved: () => boolean
  /** Lets the tab be edited again. */
  unlock: () => void
  /**
   * Whoever this path is shared with had the old note: live sessions of it end, and nothing joins or is sent from here until the
   * shares have looked at the new one. Before the new note can be read, so no lookup that fails or comes late matters.
   */
  leaveShares: () => Promise<void>
  /** `copyPath`: the conflict copy of the old note, when something of it was edited here. */
  take: () => Promise<{ taken: boolean; notePath?: string | null; copyPath?: string }>
  /**
   * The tab goes on with the note that is there now, read from its file as on opening. Keys that waited in the locked editor go
   * into the copy first; returns that copy, also when it was made for them.
   */
  load: (notePath: string | null, copyPath?: string) => Promise<string | undefined>
  /** The window has nothing of the old note left. */
  loaded: () => Promise<void>
}

export type ReplacedNoteResult = { taken: false } | { taken: true; copyPath?: string }

/** Keys or a stroke can slip in between the save and the lock: they are saved in another round. */
const SAVE_ROUNDS = 3

/**
 * `taken` false: something could not be saved. Then nothing was loaded, the tab still has everything, and its saves still go
 * to the old note. The main process asks again.
 */
export async function takeReplacedNote(io: ReplacedNoteIo): Promise<ReplacedNoteResult> {
  for (let round = 1; ; round += 1) {
    await io.saveAndLock()
    if (!io.unsaved()) break
    io.unlock()
    if (round >= SAVE_ROUNDS) return { taken: false }
  }
  try {
    await io.leaveShares()
    const { taken, notePath = null, copyPath: kept } = await io.take()
    if (!taken) return { taken: false }
    const copyPath = await io.load(notePath, kept)
    await io.loaded()
    return { taken: true, ...(copyPath ? { copyPath } : {}) }
  } catch {
    return { taken: false }
  } finally {
    io.unlock()
  }
}
