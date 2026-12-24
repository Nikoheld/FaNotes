/**
 * An insertion, its undo or redo rewrites the files of a note and lays its sheet out anew. A live document must not join in
 * that time: it tells the strokes of the file and its own apart by their place on the page, and would add all of them again.
 * Only this window writes notes, so it is enough that a join waits here (useLiveNote, publicShareLive).
 */
const running = new Set<Promise<void>>()
const waiting = new Map<string, Promise<void>>()

/** Until the returned function is called nothing joins; with `path` only this note does not. */
export const holdLive = (path?: string): (() => void) => {
  let end = () => {}
  const done = new Promise<void>((resolve) => { end = resolve })
  if (path === undefined) running.add(done)
  else waiting.set(path, done)
  return () => {
    if (path === undefined) running.delete(done)
    else if (waiting.get(path) === done) waiting.delete(path)
    end()
  }
}

/** A page that could not be measured for this long (it cannot be saved) no longer keeps the note from the others. */
const MEASURE_MS = 10_000

export const liveMayJoin = async (path: string): Promise<void> => {
  const end = Date.now() + MEASURE_MS
  for (;;) {
    if (running.size) { await Promise.all(running); continue }
    const measured = waiting.get(path)
    const left = end - Date.now()
    if (!measured || left <= 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([measured, new Promise<void>((resolve) => { timer = setTimeout(resolve, left) })])
    clearTimeout(timer)
  }
}
