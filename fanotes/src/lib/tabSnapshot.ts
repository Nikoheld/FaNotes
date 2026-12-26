/**
 * Tab snapshots: the last settled picture of a note with handwriting, shown at once when its tab is activated again
 * while the live board mounts, paints and restores the camera underneath. A heavy ink page needs a few hundred ms
 * for that (mount, canvas raster); the picture is on screen in the first frame.
 *
 * Rules that keep it honest:
 *  - The picture is only an overlay without pointer events. The first real input (press, key, wheel, touch) removes
 *    it at once, so input always reaches the live note, never the picture.
 *  - A snapshot is taken only after the note was quiet for a moment, and dropped by every input in that note, by a
 *    scroll or zoom, and by a change of the note text, the window size, the pixel ratio, the theme or the input mode.
 *  - Memory is bounded: SNAPSHOT_MAX_ENTRIES pictures, SNAPSHOT_MAX_BYTES of decoded pixels, oldest first.
 *  - The overlay goes away when the live board has painted and nothing moved for SETTLE_MS, or after MAX_SHOWN_MS.
 */

export const SNAPSHOT_MAX_ENTRIES = 5
export const SNAPSHOT_MAX_BYTES = 48 * 1024 * 1024
const IDLE_BEFORE_CAPTURE_MS = 1200
const SETTLE_MS = 160
const MAX_SHOWN_MS = 2500
const PAINT_ATTR = 'data-ink-painted-at'

type Rect = { x: number; y: number; width: number; height: number }
type Snapshot = {
  path: string
  content: string
  bitmap: ImageBitmap
  rect: Rect
  environment: string
  pen: boolean
  bytes: number
}

export type TabSnapshotHost = {
  activePath: () => string | null
  /** The open text of the tab, or null when it is not open. */
  contentOf: (path: string) => string | null
  /** True when the note has handwriting (only those gain from a snapshot). */
  hasInk: () => boolean
  penMode: () => boolean
}

const entries: Snapshot[] = []
let host: TabSnapshotHost | null = null
let timer = 0
let epoch = 0
/** `waiting`: right now the note of the picture is not the open one yet, the note that leaves still is. */
let overlay: { element: HTMLCanvasElement; shownAt: number; waiting: () => boolean; stop: () => void } | null = null

const environmentKey = () => `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}:${document.documentElement.dataset.theme ?? ''}:${document.documentElement.style.zoom ?? ''}`
const viewRect = (): Rect | null => {
  const view = document.querySelector('.paper-view')
  if (!(view instanceof HTMLElement)) return null
  const box = view.getBoundingClientRect()
  return { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }
}
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const publish = () => { document.documentElement.dataset.tabSnapshots = String(entries.length) }

const drop = (path: string | null) => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (path === null || entries[index].path === path) {
      entries[index].bitmap.close?.()
      entries.splice(index, 1)
    }
  }
  publish()
}

const store = (snapshot: Snapshot) => {
  drop(snapshot.path)
  entries.push(snapshot)
  let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  while (entries.length > SNAPSHOT_MAX_ENTRIES || bytes > SNAPSHOT_MAX_BYTES) {
    const oldest = entries.shift()
    if (!oldest) break
    bytes -= oldest.bytes
    oldest.bitmap.close?.()
  }
  publish()
}

/** The live board's last paint, from the board itself (see DrawingBoard markInkPainted). */
const livePaintedAt = () => {
  const board = document.querySelector('.lw-drawing-board.is-inline')
  const value = board?.getAttribute(PAINT_ATTR)
  return value ? Number(value) : null
}

const capture = async () => {
  timer = 0
  const current = host
  const path = current?.activePath() ?? null
  if (!current || !path || overlay || document.hidden || !current.hasInk() || typeof window.fanotes?.captureRect !== 'function') return
  const painted = livePaintedAt()
  const now = performance.now()
  // A page still painting or restoring is not a state worth keeping.
  if (painted === null || now - painted < IDLE_BEFORE_CAPTURE_MS) { schedule(); return }
  const content = current.contentOf(path)
  const rect = viewRect()
  if (content === null || !rect || rect.width < 200 || rect.height < 200) return
  const startedAt = epoch
  const environment = environmentKey()
  const pen = current.penMode()
  try {
    const result = await window.fanotes.captureRect(rect)
    if (!result || startedAt !== epoch || host !== current || current.activePath() !== path) return
    const bitmap = await createImageBitmap(new Blob([result.png as BlobPart], { type: 'image/png' }))
    if (startedAt !== epoch || environment !== environmentKey()) { bitmap.close?.(); return }
    store({ path, content, bitmap, rect, environment, pen, bytes: bitmap.width * bitmap.height * 4 })
  } catch {
    // No snapshot this time; the switch simply paints live.
  }
}

function schedule() {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => { void capture() }, IDLE_BEFORE_CAPTURE_MS)
}

const hide = () => {
  const shown = overlay
  overlay = null
  if (!shown) return
  shown.stop()
  shown.element.remove()
}

/** The screen shows the picture of a note. */
export const tabSnapshotShown = () => overlay !== null

/** Removes the picture now (the switch it was shown for did not happen). */
export const hideTabSnapshot = () => hide()

/** Anything the person does in the note invalidates what was captured of it. */
const noteInput = (contact = false) => {
  epoch += 1
  // A pen on the picture of a note that is still being opened: the stroke is kept for that note (`keepStrokes`), and taking
  // the picture away would show the note that leaves under the pen.
  if (!(contact && overlay?.waiting())) hide()
  const path = host?.activePath() ?? null
  if (path) drop(path)
  schedule()
}
const noteMoved = (event: Event) => {
  const target = event.target
  if (!(target instanceof Element) || !target.closest('.paper-view')) return
  epoch += 1
  const path = host?.activePath() ?? null
  if (path) drop(path)
  schedule()
}

export const startTabSnapshots = (next: TabSnapshotHost) => {
  host = next
  const input = (event: Event) => {
    // Chrome outside the note (tabs, sidebar) is not input to the note; the switch itself must not drop its target.
    const target = event.target
    if (target instanceof Element && target.closest('.note-tab, .sidebar, .tabs-bar')) { if (overlay) hide(); return }
    noteInput(event.type === 'pointerdown' || event.type === 'touchstart')
  }
  const options = { capture: true, passive: true } as const
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'] as const
  for (const type of events) window.addEventListener(type, input, options)
  window.addEventListener('scroll', noteMoved, options)
  const resize = () => { drop(null); hide() }
  window.addEventListener('resize', resize)
  schedule()
  return () => {
    for (const type of events) window.removeEventListener(type, input, options)
    window.removeEventListener('scroll', noteMoved, options)
    window.removeEventListener('resize', resize)
    window.clearTimeout(timer)
    hide()
    drop(null)
    host = null
  }
}

/** The tab list changed: the pictures of tabs that are no longer open go. (Returns nothing, so an effect may call it.) */
export const pruneTabSnapshots = (openPaths: readonly string[]): void => {
  const open = new Set(openPaths)
  for (const path of [...new Set(entries.map((entry) => entry.path))]) if (!open.has(path)) drop(path)
}

/** Another note has this path now: a picture of the old one must not stand for it, whatever its text is. */
export const forgetTabSnapshot = (path: string): void => { epoch += 1; drop(path) }

/** The note was left: schedules a picture of the one now shown (after it settled). */
export const noteActivated = () => {
  epoch += 1
  schedule()
}

/**
 * Shows the picture of `path` over the note view, if it is still exactly what the note will show: same text, same
 * window and view box, same input mode. Returns whether it was shown. Call it just before activating the tab.
 */
export const showTabSnapshot = (path: string, content: string, pen: boolean) => {
  hide()
  const snapshot = entries.find((entry) => entry.path === path)
  const rect = viewRect()
  if (!snapshot || !rect || snapshot.content !== content || snapshot.pen !== pen || snapshot.environment !== environmentKey() || !sameRect(snapshot.rect, rect)) {
    if (snapshot) drop(path)
    return false
  }
  const element = document.createElement('canvas')
  element.className = 'tab-snapshot'
  element.setAttribute('aria-hidden', 'true')
  element.width = snapshot.bitmap.width
  element.height = snapshot.bitmap.height
  Object.assign(element.style, {
    position: 'fixed', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px`,
    zIndex: '8', pointerEvents: 'none',
  })
  element.getContext('2d')?.drawImage(snapshot.bitmap, 0, 0)
  document.body.append(element)
  const shownAt = performance.now()
  // The next note is still being read: until it is the open one, the note that leaves is.
  const leaving = host?.activePath() ?? null
  let opened = leaving === path
  const waiting = () => {
    const active = host?.activePath() ?? null
    if (active === path) opened = true
    return !opened && active === leaving
  }
  let frame = 0
  let lastMoved = shownAt
  let lastTop = -1
  const poll = () => {
    const now = performance.now()
    const view = document.querySelector('.paper-view')
    const top = view instanceof HTMLElement ? view.scrollTop : -1
    if (top !== lastTop) { lastTop = top; lastMoved = now }
    // Test hook (real-app check): hold the picture so it can be compared with the live note.
    if (document.documentElement.hasAttribute('data-tab-snapshot-hold')) { frame = requestAnimationFrame(poll); return }
    const painted = livePaintedAt()
    const settled = painted !== null && painted >= shownAt && now - painted >= SETTLE_MS && now - lastMoved >= SETTLE_MS
    if (settled || now - shownAt > MAX_SHOWN_MS || (host?.activePath() !== path && !waiting())) { hide(); schedule(); return }
    frame = requestAnimationFrame(poll)
  }
  frame = requestAnimationFrame(poll)
  overlay = { element, shownAt, waiting, stop: () => cancelAnimationFrame(frame) }
  return true
}
