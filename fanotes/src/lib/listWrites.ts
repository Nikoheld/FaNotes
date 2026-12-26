// The writes of one list of a note (its links), of which each says only what it changed from the list known before it
// (electron/listMerge.mjs). Two can be on their way at once, and the first one can fail while the second is saved. Its change is
// on the screen but in no file then, and the saved list must not replace it there. So every write is sent at once (closing the
// app does not wait for it), the saved list is only taken over when all of them are back, and a change whose write failed goes
// once more with the next one, or by itself when a later write got through.

type Outcome<Entry> = { order: number; stored: readonly Entry[] | null }

interface Turn<Entry> {
  sent: number
  open: number
  /** The list wanted last, and the list before the first change that is in no file yet. */
  last: readonly Entry[]
  failed: { order: number; base: readonly Entry[] } | null
  saved: Outcome<Entry> | null
}

export interface ListWriterHost<Entry> {
  write: (path: string, list: readonly Entry[], base: readonly Entry[]) => Promise<readonly Entry[] | null | undefined>
  /** Everything is saved: `stored` is what the file holds now, `sent` the list it was made from. */
  take: (path: string, stored: readonly Entry[], sent: readonly Entry[]) => void
}

export const createListWriter = <Entry>(host: ListWriterHost<Entry>) => {
  const turns = new Map<string, Turn<Entry>>()

  const write = async (path: string, turn: Turn<Entry>, list: readonly Entry[], base: readonly Entry[], remember: boolean) => {
    const order = turn.sent += 1
    const from = turn.failed?.base ?? base
    turn.last = list
    turn.open += 1
    try {
      const stored = await host.write(path, list, from) ?? null
      if (turn.failed && turn.failed.base === from && turn.failed.order < order) turn.failed = null
      if (!turn.saved || turn.saved.order < order) turn.saved = { order, stored }
    } catch (error) {
      if (remember && (!turn.failed || order < turn.failed.order)) turn.failed = { order, base: from }
      throw error
    } finally {
      turn.open -= 1
    }
  }

  const settle = async (path: string, turn: Turn<Entry>) => {
    if (turn.open) return
    // A later change was saved: the file can be written again. If the last write failed, its change waits for the next one.
    if (turn.failed && turn.saved && turn.saved.order > turn.failed.order) {
      await write(path, turn, turn.last, turn.failed.base, true).catch(() => undefined)
      if (turn.open) return
    }
    if (turn.failed) return
    if (turns.get(path) === turn) turns.delete(path)
    if (turn.saved?.stored) host.take(path, turn.saved.stored, turn.last)
  }

  return {
    /** Fails when this very write failed. `remember` false: the list was not read from the note, so its `base` says nothing. */
    send: async (path: string, list: readonly Entry[], base: readonly Entry[], remember = true) => {
      const turn = turns.get(path) ?? { sent: 0, open: 0, last: list, failed: null, saved: null }
      turns.set(path, turn)
      try {
        await write(path, turn, list, base, remember)
      } finally {
        await settle(path, turn)
      }
    },
    /** Whether a change of this list is on its way, or could not be written yet: the file may hold an older list. */
    unsaved: (path: string) => turns.has(path),
    /**
     * Another note opens (`opened`, null for none): changes that could not be written go once more. The list of `opened` is read
     * anew, so a change of it that fails again is given up (whoever made it was told).
     */
    retry: (opened: string | null | undefined) => {
      for (const [path, turn] of [...turns]) {
        if (turn.open || !turn.failed) continue
        void write(path, turn, turn.last, turn.failed.base, true).catch(() => { if (path === opened && turns.get(path) === turn) turns.delete(path) }).then(() => settle(path, turn))
      }
    },
  }
}

export type ListWriter<Entry> = ReturnType<typeof createListWriter<Entry>>
