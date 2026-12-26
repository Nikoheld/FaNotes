/**
 * After something was done in the window and it has been quiet for a moment, what the app remembers in localStorage
 * (pen or keyboard per note, open folders, the place in a note) is written to disk, so that a crash does not bring back
 * an older state (electron/remembered-state.cjs). Never while a finger, pen or mouse button is down: a stroke that is
 * being drawn has the machine to itself. Somebody who works without a pause gets a write every MAX_WAIT_MS.
 */
export const QUIET_MS = 2000
export const MAX_WAIT_MS = 30_000

export function installKeepRemembered(view: Window, write: () => void): () => void {
  let timer = 0
  let since = 0
  const down = new Set<number>()
  const due = () => {
    timer = 0
    if (down.size) return
    since = 0
    write()
  }
  const done = () => {
    if (down.size) return
    const now = performance.now()
    if (!since) since = now
    if (timer) view.clearTimeout(timer)
    timer = view.setTimeout(due, Math.max(0, Math.min(QUIET_MS, since + MAX_WAIT_MS - now)))
  }
  const onDown = (event: PointerEvent) => {
    down.add(event.pointerId)
    if (timer) { view.clearTimeout(timer); timer = 0 }
  }
  const onUp = (event: PointerEvent) => { down.delete(event.pointerId); done() }
  // A release outside the window may never arrive.
  const onBlur = () => { down.clear(); done() }
  view.addEventListener('pointerdown', onDown, { capture: true })
  view.addEventListener('pointerup', onUp, { capture: true })
  view.addEventListener('pointercancel', onUp, { capture: true })
  view.addEventListener('keyup', done, { capture: true })
  view.addEventListener('wheel', done, { capture: true, passive: true })
  view.addEventListener('blur', onBlur)
  return () => {
    if (timer) view.clearTimeout(timer)
    view.removeEventListener('pointerdown', onDown, { capture: true })
    view.removeEventListener('pointerup', onUp, { capture: true })
    view.removeEventListener('pointercancel', onUp, { capture: true })
    view.removeEventListener('keyup', done, { capture: true })
    view.removeEventListener('wheel', done, { capture: true })
    view.removeEventListener('blur', onBlur)
  }
}
