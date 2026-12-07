/**
 * Lets background work step aside while the reader scrolls, types or writes.
 * Recognizing a long scanned PDF takes minutes of processor time; run next to
 * input it made every scroll and pen stroke late.
 */

/** Idle time before background recognition continues: long enough to scroll, zoom or think, short enough to finish. */
export const INPUT_QUIET_MS = 3_000

let lastInput = 0
let installed = false

const install = () => {
  if (installed || typeof window === 'undefined') return
  installed = true
  const mark = () => { lastInput = performance.now() }
  // The action that started the work (opening the document) counts as input.
  mark()
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart', 'touchmove', 'scroll', 'input', 'compositionupdate', 'gesturechange'] as const) {
    window.addEventListener(type, mark, { capture: true, passive: true })
  }
  // A pen or a pressed mouse moving across a page is writing.
  window.addEventListener('pointermove', (event) => { if (event.buttons || event.pointerType === 'pen') mark() }, { capture: true, passive: true })
}

/** Starts watching input (idempotent); the document index and the open PDF share this one clock. */
export const watchInput = () => install()

/** Milliseconds since the last scroll, zoom, key, touch or pen/mouse drag; the time since the app started watching otherwise. */
export const msSinceInput = () => { install(); return performance.now() - lastInput }

/** How long to keep waiting at `now`; 0 once the input has been quiet long enough. */
export const inputQuietWait = (now: number, last: number, quietMs = INPUT_QUIET_MS) => Math.max(0, quietMs - (now - last))

/** Resolves once there was no input for `quietMs`, or at once when the window is hidden or the work is cancelled. */
export const waitForQuietInput = async (cancelled: () => boolean = () => false, quietMs = INPUT_QUIET_MS) => {
  install()
  while (!cancelled() && !document.hidden) {
    const wait = inputQuietWait(performance.now(), lastInput, quietMs)
    if (wait <= 0) return
    // Short slices, so a cancelled job does not linger.
    await new Promise<void>((resolve) => { window.setTimeout(resolve, Math.min(wait, 300) + 20) })
  }
}
