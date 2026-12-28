/**
 * Where a handwriting board's note is now. A board writes to the note it was made for (`inkSaveNote`), whatever is open by then.
 * That note can be renamed, moved or deleted while something on the board is still unsaved: the save follows it, and it never
 * makes a file under the old name again. Only what happened after the board was made counts: a new note under a freed name is
 * not the old one.
 */
type Move = { from: string; to: string | null }

const moves: Move[] = []
type Busy = { path: string; turn: number; done: Promise<void>; end: () => void }
/** Entries on their way to another name: from the start of a move until the tabs have followed it. */
const moving = new Set<Busy>()
/** How long ink waits for a move that hangs. The page stays unsaved on the board, which says so and tries again. */
const INK_WAIT_MS = 15_000
/** Saves that are being written right now. */
const writing = new Set<{ path: string; done: Promise<unknown> }>()

const busy = (path: string): Busy => {
  let end: () => void = () => undefined
  const done = new Promise<void>((resolve) => { end = resolve })
  return { path, turn: moves.length, done, end }
}
const over = (entry: Busy) => { if (moving.delete(entry)) entry.end() }

const covers = (entry: string, path: string) => entry === '' || path === entry || path.startsWith(`${entry}/`)

/** A mark for "now": a board keeps the one of its start. */
export const noteMoveTurn = () => moves.length

/**
 * Names of open notes that stay the same when the note is renamed or moved. What is on the screen for a note (its editor, its
 * board, its camera) goes by this name: a new path is no other note, and nothing that is being typed or drawn is thrown away.
 */
const names = new Map<string, string>()
let freed = 0
export const noteName = (path: string) => names.get(path) ?? path
/** Where the note `name` is now. */
export const pathOfNote = (name: string) => {
  for (const [path, own] of names) if (own === name) return path
  return name
}
/** The open notes at `paths` take their names along. A note made under a freed path later is another one, with a name of its own. */
export const carryNoteNames = (paths: readonly string[], follow: (path: string) => string | null) => {
  const moved = [...new Set(paths)].flatMap((path) => { const to = follow(path); return to === null || to === path ? [] : [{ path, to, name: noteName(path) }] })
  for (const { path } of moved) names.set(path, `${path}\n${freed += 1}`)
  for (const { to, name } of moved) names.set(to, name)
}

/** The entry `from` (a note or a folder) is at `to`; null: it is gone. The same move may be told twice. */
export const recordNoteMove = (from: string, to: string | null) => { if (from !== to) moves.push({ from, to }) }

/** Another vault is open: no board made before may write anything in it, and nothing in it waits for a move of the old one. */
export const recordVaultLeft = () => {
  moves.push({ from: '', to: null })
  writing.clear()
  for (const entry of [...moving]) over(entry)
}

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

/**
 * A save of ink for the note known as `path` at `turn`: after a move that is under way, and to the note's name of then. Not before the
 * tabs have followed: the save also puts the mark of the ink into the text of the tab, which it looks up by that name.
 */
export const writeNoteInk = async <T>(path: string, turn: number, write: (path: string) => Promise<T>): Promise<T> => {
  for (;;) {
    const now = notePathNow(path, turn)
    if (now === null) throw new Error('Diese Notiz gibt es nicht mehr.')
    const held = [...moving].find((entry) => covers(entry.path, now))
    if (!held) return writingNote(now, write(now))
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), INK_WAIT_MS) })
    try { if (await Promise.race([held.done, late])) throw new Error('Die Notiz wird gerade umbenannt oder verschoben.') } finally { clearTimeout(timer) }
  }
}

/** A write to the file of `path` that has begun: a move of the note waits for it. */
export const writingNote = async <T>(path: string, done: Promise<T>): Promise<T> => {
  const entry = { path, done }
  writing.add(entry)
  try { return await done } finally { writing.delete(entry) }
}

/**
 * For a save of the text, which goes by the path of the tab: undefined when that path can be written. While the note is on its way
 * to another name, the path it has once the tabs have followed (the same one when the move failed), or null when it is gone.
 */
export const noteAfterMove = (path: string): Promise<string | null> | undefined => {
  const entry = [...moving].find((candidate) => covers(candidate.path, path))
  return entry?.done.then(() => notePathNow(path, entry.turn))
}

/** The tabs have followed the move of `path` (or are closed), or it is over some other way. */
export const noteMoveShown = (path: string) => { for (const entry of [...moving]) if (entry.path === path) over(entry) }

/**
 * Runs the file operation that renames, moves or deletes `path`: after the saves being written, before those that come. After one that
 * worked, saves wait on until `noteMoveShown`; the caller sees to it that this comes in every case.
 */
export const whileNoteMoves = async <T>(path: string, move: () => Promise<T>, target: (result: T) => string | null | undefined): Promise<T> => {
  const entry = busy(path)
  moving.add(entry)
  let moved = false
  try {
    await Promise.allSettled([...writing].filter((save) => covers(path, save.path)).map((save) => save.done))
    const result = await move()
    const to = target(result)
    // Another vault was opened meanwhile: this move says nothing about the notes in it.
    if (to !== undefined && to !== path && moving.has(entry)) { recordNoteMove(path, to); moved = true }
    return result
  } finally {
    if (!moved) over(entry)
  }
}
