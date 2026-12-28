// Keeps the sidebar still while one of its rows is dragged (part of the calm sidebar, see sidebarCalm.ts).

let dragging = false
let watchingDrags = false
/** What waits for the end of the drag. */
const afterDrag = new Set<() => void>()
/** The same, wherever the drag ends. */
const onceOver = new Set<() => void>()
/** Pointer events come again only when the drag is over; `dragend` is lost when the dragged row went away with its note. */
const DRAG_OVER = ['dragend', 'drop', 'pointermove', 'pointerdown'] as const

const endDrag = (event: MouseEvent) => {
  for (const name of DRAG_OVER) window.removeEventListener(name, endDrag, true)
  dragging = false
  const waiting = [...afterDrag]
  afterDrag.clear()
  const over = [...onceOver]
  onceOver.clear()
  // After the drop itself, as below.
  if (over.length) window.setTimeout(() => { for (const run of over) run() })
  const box = document.querySelector('.sidebar')?.getBoundingClientRect()
  const inside = box && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom
  // After the drop itself: its target must still be the row under the pointer. Still in the sidebar: the next leave does it.
  if (!inside) window.setTimeout(() => { for (const run of waiting) run() })
}

/** Knows of drags from now on. */
export const watchDrags = () => {
  if (watchingDrags) return
  watchingDrags = true
  window.addEventListener('dragstart', (event) => {
    if (!(event.target as Element | null)?.closest?.('.sidebar')) return
    dragging = true
    for (const name of DRAG_OVER) window.addEventListener(name, endDrag, true)
  }, true)
}

/** True from the start of a drag that began in the sidebar until it is over. */
export const sidebarDragIsOn = () => dragging

/** Runs `run` now, or once the drag that is going on is over. Returns the function that takes it back. */
export function withoutSidebarDrag(run: () => void): () => void {
  if (!dragging) { run(); return () => undefined }
  onceOver.add(run)
  return () => { onceOver.delete(run) }
}

/**
 * Calls `run` each time the pointer leaves the sidebar: the moment for changes that move rows. The browser also reports
 * a leave when a row is picked up to be dragged; moving the rows then would put another folder under the pointer, and the
 * note would land there. So a drag counts as "still in the sidebar", and `run` comes after it if it ended elsewhere.
 */
export function whenPointerLeavesSidebar(sidebar: Element, run: () => void): () => void {
  watchDrags()
  const leave = () => { if (dragging) afterDrag.add(run); else run() }
  sidebar.addEventListener('pointerleave', leave)
  return () => {
    afterDrag.delete(run)
    sidebar.removeEventListener('pointerleave', leave)
  }
}
