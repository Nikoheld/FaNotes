/**
 * Where a handwriting board's note is now. A board writes to the note it was made for (`inkSaveNote`), whatever is open by then.
 * That note can be renamed, moved or deleted while something on the board is still unsaved: the save follows it, and it never
 * makes a file under the old name again. Only what happened after the board was made counts: a new note under a freed name is
 * not the old one.
 */
type Move = { from: string; to: string | null }

const moves: Move[] = []
/** Entries whose files are being moved right now. */
const moving = new Set<{ path: string; done: Promise<void> }>()
/** Saves that are being written right now. */
const writing = new Set<{ path: string; done: Promise<unknown> }>()

const covers = (entry: string, path: string) => entry === '' || path === entry || path.startsWith(`${entry}/`)

/** A mark for "now": a board keeps the one of its start. */
export const noteMoveTurn = () => moves.length

/** The entry `from` (a note or a folder) is at `to`; null: it is gone. The same move may be told twice. */
export const recordNoteMove = (from: string, to: string | null) => { if (from !== to) moves.push({ from, to }) }

/** Another vault is open: no board made before may write anything in it. */
export const recordVaultLeft = () => { moves.push({ from: '', to: null }) }

/** The path of a note known as `path` at `turn`, or null when it is gone. */
export const notePathNow = (path: string, turn: number): string | null => {
  let now = path
  for (const { from, to } of moves.slice(turn)) {
    if (!covers(from, now)) continue
    if (to === null) return null
    now = `${to}${now.slice(from.length)}`
  }
  return now
}

/** A save of ink for the note known as `path` at `turn`: after a move that is under way, and to the note's name of then. */
export const writeNoteInk = async <T>(path: string, turn: number, write: (path: string) => Promise<T>): Promise<T> => {
  for (;;) {
    const now = notePathNow(path, turn)
    if (now === null) throw new Error('Diese Notiz gibt es nicht mehr.')
    const busy = [...moving].find((entry) => covers(entry.path, now))
    if (!busy) {
      const done = write(now)
      const entry = { path: now, done }
      writing.add(entry)
      try { return await done } finally { writing.delete(entry) }
    }
    await busy.done
  }
}

/** Runs the file operation that renames, moves or deletes `path`: after the saves being written, before those that come. */
export const whileNoteMoves = async <T>(path: string, move: () => Promise<T>, target: (result: T) => string | null | undefined): Promise<T> => {
  let end: () => void = () => undefined
  const entry = { path, done: new Promise<void>((resolve) => { end = resolve }) }
  moving.add(entry)
  try {
    await Promise.allSettled([...writing].filter((save) => covers(path, save.path)).map((save) => save.done))
    const result = await move()
    const to = target(result)
    if (to !== undefined) recordNoteMove(path, to)
    return result
  } finally {
    moving.delete(entry)
    end()
  }
}
