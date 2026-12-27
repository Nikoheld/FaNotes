/**
 * An insertion, its undo or redo writes several files of a note, the text first. Until the last one is written and shown, the
 * folder watcher's look at that note would take the app's own half-written step for someone else's change (useExternalTabChanges).
 */
const steps = new Map<string, Set<Promise<void>>>()
const ends = new Set<() => void>()

/** A step of the note at `path` writes and shows its files until the returned function is called (App.tsx, `hold`). */
export const holdLooks = (path: string): (() => void) => {
  let end = () => {}
  const done = new Promise<void>((resolve) => { end = resolve })
  const running = steps.get(path) ?? new Set()
  steps.set(path, running.add(done))
  ends.add(end)
  return () => {
    ends.delete(end)
    running.delete(done)
    if (!running.size && steps.get(path) === running) steps.delete(path)
    end()
  }
}

/** FaNotes closes and does not wait for the step any longer: nothing else may either. */
export const waitNoLonger = () => {
  steps.clear()
  for (const end of ends) end()
  ends.clear()
}

export const stepRuns = (path: string) => steps.has(path)

/** A step that takes longer (a hanging network drive) no longer keeps changes from outside waiting. */
const LOOK_AFTER_MS = 10_000

/** Resolves when no step of that note runs any more, and in every case after the time above. */
export const stepOver = async (path: string): Promise<void> => {
  const end = Date.now() + LOOK_AFTER_MS
  for (let left = LOOK_AFTER_MS; steps.has(path) && left > 0; left = end - Date.now()) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.all(steps.get(path)!), new Promise<void>((resolve) => { timer = setTimeout(resolve, left) })])
    clearTimeout(timer)
  }
}
