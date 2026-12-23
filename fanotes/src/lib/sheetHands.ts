/**
 * Whether a hand is at work on the open sheet: a pen, an eraser, a lasso, a finger or the mouse held down on it, or keys
 * going into a text box. While it is, the ink board must not be made again: what the hand is doing would be gone.
 */

/** A text box counts as being written in for this long after a key. A box that only has the caret holds nothing back. */
export const TEXT_BOX_REST_MS = 3000

const SHEET = '.unified-paper, .lw-drawing-board'
const TEXT_BOX = '[data-note-text-field-editor]'

const held = new Set<number>()
let lastBoxKeyAt = Number.NEGATIVE_INFINITY

export const handOnSheet = (now = performance.now()) => held.size > 0 || now - lastBoxKeyAt < TEXT_BOX_REST_MS

const inside = (target: EventTarget | null, selector: string) => Boolean((target as Element | null)?.closest?.(selector))

/** Starts watching; returns the end of it. The listeners run before the board's own and change nothing. */
export const watchSheetHands = (host: EventTarget = window) => {
  const down = (event: Event) => { if (inside(event.target, SHEET)) held.add((event as PointerEvent).pointerId) }
  const up = (event: Event) => { held.delete((event as PointerEvent).pointerId) }
  // A lift the window never heard of (released outside, a system dialog): the pointer comes back with nothing pressed.
  const move = (event: Event) => { if (held.size && (event as PointerEvent).buttons === 0) up(event) }
  const key = (event: Event) => { if (inside(event.target, TEXT_BOX)) lastBoxKeyAt = performance.now() }
  const away = () => held.clear()
  const list: Array<[string, (event: Event) => void]> = [['pointerdown', down], ['pointerup', up], ['pointercancel', up], ['pointermove', move], ['keydown', key], ['beforeinput', key], ['blur', away]]
  const options = { capture: true, passive: true }
  // `blur` is also sent for every element that loses the focus; only the window's own means that the hand is gone.
  const wrapped = list.map(([name, handler]) => [name, name === 'blur' ? (event: Event) => { if (event.target === host) handler(event) } : handler] as const)
  for (const [name, handler] of wrapped) host.addEventListener(name, handler, options)
  return () => {
    for (const [name, handler] of wrapped) host.removeEventListener(name, handler, options)
    held.clear()
    lastBoxKeyAt = Number.NEGATIVE_INFINITY
  }
}
