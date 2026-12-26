/**
 * A calm sidebar: what the person sees in the file list stays exactly where it is unless the person acts in the
 * sidebar, or the note they opened from elsewhere has no visible row (then the list moves by the least amount,
 * smoothly, once).
 *
 * Two small pieces live here:
 *  - where a note was opened from ("tab" and "sidebar" never move the list; anything else may reveal the row), and
 *  - `keepRowsInPlace`, which pins the visible rows of the list: when rows are added, removed, renamed or reordered
 *    above them, or the area above the list grows or shrinks, the scroll position is corrected before the frame is
 *    painted so no visible row moves by even one pixel.
 */

export type NoteOpenOrigin = 'tab' | 'sidebar' | 'other'

const ORIGIN_WINDOW_MS = 4_000
let pendingOrigin: { origin: 'tab' | 'sidebar'; path: string; at: number } | null = null

/** Called by the tab strip and the sidebar lists right before they ask to open `path`. */
export const markNoteOpenOrigin = (origin: 'tab' | 'sidebar', path: string) => {
  pendingOrigin = { origin, path, at: performance.now() }
}

/**
 * The origin of the note that just became active. The mark belongs to one path: a mark left by a click on the
 * tab that was already active (nothing changed) never applies to another note opened later by search or a link.
 */
export const takeNoteOpenOrigin = (activePath: string): NoteOpenOrigin => {
  const pending = pendingOrigin
  pendingOrigin = null
  return pending && pending.path === activePath && performance.now() - pending.at < ORIGIN_WINDOW_MS ? pending.origin : 'other'
}

const ROW_SELECTOR = '.file-tree__row [data-path]'
const TRACKED_ROWS = 60
/** The person's own sidebar actions (a folder opening, a drag, a rename) own the movement for this long. */
const OWN_ACTION_MS = 700

/** The row element of a list entry. */
const rowOf = (button: Element) => button.closest<HTMLElement>('.file-tree__row') ?? (button as HTMLElement)

/** Scroll the list (only it) so `row` is fully visible, by the smallest amount. Smooth unless `instant`. */
export function revealRowInList(row: HTMLElement | null | undefined, instant = false) {
  const scroller = row?.closest<HTMLElement>('.file-tree-wrap')
  if (!row || !scroller) return false
  const box = row.getBoundingClientRect()
  const frame = scroller.getBoundingClientRect()
  let delta = 0
  if (box.top < frame.top) delta = box.top - frame.top
  else if (box.bottom > frame.bottom) delta = box.bottom - frame.bottom
  if (!delta) return false
  suspendUntil = performance.now() + (instant ? 0 : 700)
  scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: instant ? 'instant' : 'smooth' })
  return true
}
let suspendUntil = 0

/**
 * Pins the rows visible in `scroller` (the `.file-tree-wrap`). Returns the function that stops it.
 * Rows are matched by path, so a note that moved in the order does not drag the view along: the most common
 * movement of the rows that are still there is what gets undone.
 */
export function keepRowsInPlace(scroller: HTMLElement): () => void {
  let tracked = new Map<string, number>()
  let trackedScroll = 0
  let lastOwnAction = -Infinity
  let correcting = false

  const visibleRows = () => {
    const frame = scroller.getBoundingClientRect()
    const rows = scroller.querySelectorAll<HTMLElement>(ROW_SELECTOR)
    // Rows are in document order, so their tops grow: binary search for the first one that ends below the frame top.
    let low = 0
    let high = rows.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (rowOf(rows[middle]).getBoundingClientRect().bottom <= frame.top) low = middle + 1
      else high = middle
    }
    const found = new Map<string, number>()
    for (let index = low; index < rows.length && found.size < TRACKED_ROWS; index += 1) {
      const box = rowOf(rows[index]).getBoundingClientRect()
      if (box.top >= frame.bottom) break
      const path = rows[index].getAttribute('data-path')
      if (path) found.set(path, box.top)
    }
    return found
  }

  const capture = () => { tracked = visibleRows(); trackedScroll = scroller.scrollTop }

  const settle = () => {
    if (correcting || !tracked.size) { capture(); return }
    if (performance.now() - lastOwnAction < OWN_ACTION_MS || performance.now() < suspendUntil) { capture(); return }
    // The list was scrolled and its scroll event is still to come: that part of the movement stays, only what the rows
    // themselves moved is undone. (At the end of a list that became shorter the browser scrolls up: nobody's scroll.)
    const scrolled = scroller.scrollTop - trackedScroll
    const shortened = scrolled < 0 && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1
    const ownScroll = shortened ? 0 : scrolled
    const shifts = new Map<number, number>()
    for (const [path, top] of tracked) {
      const button = scroller.querySelector(`[data-path="${CSS.escape(path)}"]`)
      if (!button) continue
      const shift = Math.round((rowOf(button).getBoundingClientRect().top - top + ownScroll) * 2) / 2
      shifts.set(shift, (shifts.get(shift) ?? 0) + 1)
    }
    let best = 0
    let bestCount = 0
    for (const [shift, count] of shifts) if (count > bestCount) { best = shift; bestCount = count }
    if (Math.abs(best) >= 0.5) {
      correcting = true
      scroller.scrollTop += best
      correcting = false
    }
    capture()
  }

  const markOwnAction = () => { lastOwnAction = performance.now() }
  const sidebar = scroller.closest('.sidebar') ?? scroller
  // The click, not the press: a folder opens on the click, and a row that slides away under a finger already down would
  // put another note in the hand. From the press on the rows are held, whatever was done just before.
  const markPress = () => { lastOwnAction = -Infinity }
  sidebar.addEventListener('pointerdown', markPress, true)
  sidebar.addEventListener('click', markOwnAction, true)
  sidebar.addEventListener('keydown', markOwnAction, true)
  sidebar.addEventListener('dragstart', markOwnAction, true)
  sidebar.addEventListener('drop', markOwnAction, true)
  sidebar.addEventListener('wheel', markOwnAction, { capture: true, passive: true })
  scroller.addEventListener('scroll', capture, { passive: true })
  // A row that draws its icons as it scrolls into view (lib/rowsInView.ts) moves nothing: correcting the position for
  // that would stop the scrolling that is under way.
  const mutations = new MutationObserver((records) => {
    if (records.some((record) => !(record.target as Element).closest('.file-tree__row'))) settle()
  })
  mutations.observe(scroller, { childList: true, subtree: true })
  const sizes = new ResizeObserver(settle)
  sizes.observe(scroller)
  for (const sibling of Array.from(scroller.parentElement?.children ?? [])) if (sibling !== scroller) sizes.observe(sibling)
  capture()

  return () => {
    sidebar.removeEventListener('pointerdown', markPress, true)
    sidebar.removeEventListener('click', markOwnAction, true)
    sidebar.removeEventListener('keydown', markOwnAction, true)
    sidebar.removeEventListener('dragstart', markOwnAction, true)
    sidebar.removeEventListener('drop', markOwnAction, true)
    sidebar.removeEventListener('wheel', markOwnAction, true)
    scroller.removeEventListener('scroll', capture)
    mutations.disconnect()
    sizes.disconnect()
  }
}
