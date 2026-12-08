/**
 * Hand-over of the typing focus from one note's text editor to the next one's.
 *
 * The editor is rebuilt for every note. When a note switch is under way (a tab click, a note opened) while a text editor
 * has the focus, the old editor's removal drops the focus to the page body; keys typed before the next editor mounts would
 * be lost. The switch announces that a text editor will follow and, if one has the focus, starts holding the keys that
 * reach the page body (a key aimed at an editor or an input is never touched, so the old editor keeps taking its keys until
 * it is gone). The next editor takes the focus and types what was held. A switch to a PDF announces the opposite, and an
 * editor that goes away for any other reason never starts a hold, so single-key shortcuts of the view that follows keep
 * working. The hold ends when the next editor mounts, and at the latest after HOLD_MS.
 */
const HOLD_MS = 2500

let announcedAt = -Infinity
let holding = false
let held: string[] = []

/** Lets the held-note-typing check follow a key through the hand-over: it sets `window.__handoffTrace` to an array. */
export const traceHandoff = (what: string) => {
  const sink = (window as unknown as { __handoffTrace?: string[] }).__handoffTrace
  if (Array.isArray(sink)) sink.push(`${Math.round(performance.now())}ms ${what}`)
}

const onKey = (event: KeyboardEvent) => {
  if (performance.now() - announcedAt > HOLD_MS) { stopHolding(); return }
  const target = event.target
  if (target instanceof HTMLElement && target !== document.body && target.closest('input, textarea, select, [contenteditable=true], .cm-content')) return
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  event.preventDefault()
  traceHandoff(`held ${event.key}`)
  held.push(event.key)
}
const stopHolding = () => {
  if (holding) window.removeEventListener('keydown', onKey, true)
  holding = false
}

/** A switch to another note begins: `willMountEditor` is false when the note has no text editor (a PDF). */
export const expectTextEditor = (willMountEditor: boolean) => {
  stopHolding()
  held = []
  announcedAt = willMountEditor ? performance.now() : -Infinity
  const focused = document.activeElement
  if (willMountEditor && focused instanceof Element && focused.closest('.cm-content')) {
    holding = true
    window.addEventListener('keydown', onKey, true)
  }
}

/** A text editor mounted: ends the hold. Returns the held keys, or null when no hold was running. */
export const textEditorArrived = (): string[] | null => {
  const wasHolding = holding && performance.now() - announcedAt <= HOLD_MS
  const keys = held
  stopHolding()
  held = []
  announcedAt = -Infinity
  return wasHolding ? keys : null
}
