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
/** A text editor that lost the focus this recently (a click on a note tab) still counts as the one the user types in. */
const RECENT_EDITOR_MS = 5000
/** The focus after a tab click: the tab button, or nothing (the page body). */
const isTabOrBody = (element: Element | null) => element === null || element === document.body || element.closest('.note-tab-main') !== null

let announcedAt = -Infinity
let holding = false
let held: string[] = []
let editorBlurredAt = -Infinity
if (typeof window !== 'undefined') {
  window.addEventListener('focusout', (event) => {
    if (event.target instanceof Element && event.target.closest('.cm-content')) editorBlurredAt = performance.now()
  }, true)
}

/** Lets the held-note-typing check follow a key through the hand-over: it sets `window.__handoffTrace` to an array. */
export const traceHandoff = (what: string) => {
  const sink = (window as unknown as { __handoffTrace?: string[] }).__handoffTrace
  if (Array.isArray(sink)) sink.push(`${Math.round(performance.now())}ms ${what}`)
}

const onKey = (event: KeyboardEvent) => {
  if (performance.now() - announcedAt > HOLD_MS) { stopHolding(); return }
  const target = event.target
  // Only keys that land on the page body or a note tab (where a tab click leaves the focus) belong to the typing in flight.
  // A focused toolbar, menu or panel control, an input or an editor keeps its keys.
  if (target instanceof Element && target !== document.body && !isTabOrBody(target)) return
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  event.preventDefault()
  traceHandoff(`held ${event.key}`)
  held.push(event.key)
}
const stopHolding = () => {
  if (holding) window.removeEventListener('keydown', onKey, true)
  holding = false
}

/** What was typed was meant for a note that is gone from here: the next editor takes neither the focus nor keys. */
export const forgetTyping = () => {
  stopHolding()
  editorBlurredAt = -Infinity
}

/** A switch to another note begins: `willMountEditor` is false when the note has no text editor (a PDF). */
export const expectTextEditor = (willMountEditor: boolean) => {
  stopHolding()
  held = []
  announcedAt = willMountEditor ? performance.now() : -Infinity
  const focused = document.activeElement
  // A tab click moves the focus from the editor to the tab button first; the user is still typing into the note.
  const typing = (focused instanceof Element && focused.closest('.cm-content') !== null)
    || (isTabOrBody(focused) && performance.now() - editorBlurredAt < RECENT_EDITOR_MS)
  traceHandoff(`announce willMount=${willMountEditor} typing=${typing} active=${focused?.tagName}.${String(focused?.className).slice(0, 14)}`)
  if (willMountEditor && typing) {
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

/** True when the focus sits where a tab click leaves it: the tab button or the page body. */
export const focusIsAtTabOrBody = () => isTabOrBody(document.activeElement)

/**
 * After a hand-over: for a short time the new editor wins the focus back when it falls to the page body (the tab button that
 * had it blurs a moment after the mount) and takes plain keys that reach the body or the tab button. A click anywhere ends it.
 */
export const guardEditorFocus = (focusEditor: () => void, typeInEditor: (text: string) => void, stillMounted: () => boolean) => {
  const until = performance.now() + 1500
  let ended = false
  let swallowMouseDown = false
  const end = () => {
    if (ended) return
    ended = true
    window.removeEventListener('focusout', onOut, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('pointerdown', onPointer, true)
    window.removeEventListener('mousedown', onMouse, true)
  }
  // The sheet stays hidden (and unclickable) while its remembered camera is restored (PaperView). A click on the picture or the
  // empty page that is shown meanwhile hits nothing and would drop the focus to the page body, so the keys that follow would
  // go nowhere: keep the focus where it is. A click on a control, or anywhere outside the hidden sheet, works as usual.
  const hitsHiddenSheet = (event: PointerEvent) => {
    const sheet = document.querySelector('.paper-view[data-camera-restoring]')
    if (!sheet || !(event.target instanceof Element)) return false
    const box = sheet.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return false
    return event.target.closest('button, a, input, textarea, select, summary, [tabindex], [contenteditable], [role]') === null
  }
  const onPointer = (event: PointerEvent) => {
    if (live() && hitsHiddenSheet(event)) { swallowMouseDown = true; traceHandoff('click on the hidden sheet keeps the focus'); return }
    end()
  }
  const onMouse = (event: MouseEvent) => {
    if (!swallowMouseDown) return
    swallowMouseDown = false
    event.preventDefault()
  }
  const live = () => !ended && stillMounted() && performance.now() < until
  const onOut = () => {
    queueMicrotask(() => {
      if (!live()) { if (!ended && !stillMounted()) end(); return }
      if (document.activeElement === null || document.activeElement === document.body) { traceHandoff('refocus after blur'); focusEditor() }
    })
  }
  const onKey = (event: KeyboardEvent) => {
    if (!live()) { end(); return }
    const target = event.target
    if (!(target instanceof Element) || !isTabOrBody(target)) return
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    event.preventDefault()
    traceHandoff(`typed ${event.key} for a key on ${target.tagName}`)
    focusEditor()
    typeInEditor(event.key)
  }
  window.addEventListener('focusout', onOut, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('pointerdown', onPointer, true)
  window.addEventListener('mousedown', onMouse, true)
  window.setTimeout(end, 1500)
}
