import {
  VIEW_ZOOM_MIN,
  clampViewZoom,
  defaultPaperView,
  normalizeRotation,
  readSharedZoomMax,
  type PaperViewSnapshot,
} from './paperView'
import { normalizeTextAnchor, type PaperTextAnchor } from './paperTextAnchor'

/**
 * Per-note camera memory: sheet zoom, rotation and the paper point under the
 * viewport centre. Stored in localStorage so a relaunch reopens the note at
 * the exact spot the user left, independent of window size or sidebar width
 * (the centre is a paper coordinate, not a scroll offset).
 *
 * Typed notes additionally remember the text under the viewport top edge
 * (`anchor`): the editor virtualises long documents and only estimates the
 * height of lines it has not rendered, so the pixel centre alone drifts.
 */
export const PAPER_VIEW_MEMORY_KEY = 'fanotes.paperView.v1'
/** Most recently used notes kept in memory; older cameras are dropped. */
export const PAPER_VIEW_MEMORY_MAX = 400
/** After a note opens, keep re-applying the remembered camera while layout settles. */
export const PAPER_VIEW_RESTORE_SETTLE_MS = 2200
/** Frames right after open on which the camera is re-applied unconditionally. */
export const PAPER_VIEW_RESTORE_WARM_FRAMES = 12
/** A programmatic scroll lands within this many px of the requested offset. */
export const PAPER_VIEW_PROGRAMMATIC_SCROLL_TOLERANCE = 1.5

export type PaperViewMemoryEntry = {
  zoom: number
  rotation: number
  /** Unzoomed write-page CSS px under the viewport centre. */
  centreX: number
  centreY: number
  /** Unzoomed write-page size when measured; lets a re-flowed page scale the centre. */
  pageWidth?: number
  pageHeight?: number
  /** Width of the pane (scroller) the camera was saved in; a split pane only reuses a camera from the same width. */
  viewWidth?: number
  /** Unzoomed write-page y under the top edge of the pane: what a PDF keeps in a pane of another width, where the middle is another line. */
  topY?: number
  /** Text under the viewport top edge (typed notes only). */
  anchor?: PaperTextAnchor
  /**
   * PDF notes: the camera was a fit ("Breite"/"Seite"), not a zoom of the user's own. A reopen fits the
   * pages as they are laid out then instead of restoring `zoom`, which was the fit of whatever layout the
   * pages had when the camera was saved (on a slow open, before the side pages were laid out).
   */
  fit?: PaperViewFit
  at: number
}

export type PaperViewFit = 'width' | 'page'
/** Set on the scroller by a PDF note while its camera is a fit; read when the camera is saved. */
export const PAPER_VIEW_FIT_ATTR = 'data-camera-fit'
export const paperViewFitOf = (value: unknown): PaperViewFit | undefined => (value === 'width' || value === 'page' ? value : undefined)

export type PaperViewMemoryStore = Record<string, PaperViewMemoryEntry>

const finite = (value: unknown, fallback: number) => (
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
)

export const normalizePaperViewMemoryEntry = (raw: unknown): PaperViewMemoryEntry | null => {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const zoom = finite(record.zoom, Number.NaN)
  if (!Number.isFinite(zoom) || zoom <= 0) return null
  const entry: PaperViewMemoryEntry = {
    zoom: Math.min(readSharedZoomMax(), Math.max(VIEW_ZOOM_MIN, Math.round(zoom * 1000) / 1000)),
    rotation: normalizeRotation(finite(record.rotation, 0)),
    centreX: Math.max(0, finite(record.centreX, 0)),
    centreY: Math.max(0, finite(record.centreY, 0)),
    at: Math.max(0, finite(record.at, 0)),
  }
  const pageWidth = finite(record.pageWidth, 0)
  const pageHeight = finite(record.pageHeight, 0)
  if (pageWidth > 0) entry.pageWidth = Math.round(pageWidth * 100) / 100
  if (pageHeight > 0) entry.pageHeight = Math.round(pageHeight * 100) / 100
  const viewWidth = finite(record.viewWidth, 0)
  if (viewWidth > 0) entry.viewWidth = Math.round(viewWidth)
  const topY = finite(record.topY, Number.NaN)
  if (Number.isFinite(topY)) entry.topY = Math.round(topY * 100) / 100
  const anchor = normalizeTextAnchor(record.anchor)
  if (anchor) entry.anchor = anchor
  const fit = paperViewFitOf(record.fit)
  if (fit) entry.fit = fit
  return entry
}

export const parsePaperViewMemory = (raw: string | null | undefined): PaperViewMemoryStore => {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const store: PaperViewMemoryStore = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!key) continue
    const entry = normalizePaperViewMemoryEntry(value)
    if (entry) store[key] = entry
  }
  return store
}

/** Newest `max` entries survive; the note that was just left is always kept. */
export const prunePaperViewMemory = (store: PaperViewMemoryStore, max = PAPER_VIEW_MEMORY_MAX): PaperViewMemoryStore => {
  const entries = Object.entries(store)
  if (entries.length <= max) return store
  entries.sort((a, b) => b[1].at - a[1].at)
  return Object.fromEntries(entries.slice(0, Math.max(1, max)))
}

export const serializePaperViewMemory = (store: PaperViewMemoryStore, max = PAPER_VIEW_MEMORY_MAX) => (
  JSON.stringify(prunePaperViewMemory(store, max))
)

export const rememberPaperView = (
  store: PaperViewMemoryStore,
  key: string,
  entry: Omit<PaperViewMemoryEntry, 'at'> & { at?: number },
  max = PAPER_VIEW_MEMORY_MAX,
): PaperViewMemoryStore => {
  if (!key) return store
  const normalized = normalizePaperViewMemoryEntry({ ...entry, at: entry.at ?? Date.now() })
  if (!normalized) return store
  return prunePaperViewMemory({ ...store, [key]: normalized }, max)
}

export const recallPaperView = (store: PaperViewMemoryStore, key: string | null | undefined): PaperViewMemoryEntry | null => (
  key ? store[key] ?? null : null
)

export const forgetPaperView = (store: PaperViewMemoryStore, key: string): PaperViewMemoryStore => {
  if (!(key in store)) return store
  const next = { ...store }
  delete next[key]
  return next
}

/** A renamed or moved note (or folder) keeps its camera, in the main and the split pane. */
export const remapPaperViewMemory = (store: PaperViewMemoryStore, from: string, to: string): PaperViewMemoryStore => {
  if (!from || !to || from === to) return store
  let changed = false
  const next: PaperViewMemoryStore = {}
  for (const [key, entry] of Object.entries(store)) {
    const prefix = key.startsWith('split:') ? 'split:' : ''
    const path = key.slice(prefix.length)
    if (path === from || path.startsWith(`${from}/`)) {
      next[`${prefix}${to}${path.slice(from.length)}`] = entry
      changed = true
    } else if (!(key in next)) {
      next[key] = entry
    }
  }
  return changed ? next : store
}

export const remapSavedPaperViewMemory = (from: string, to: string) => {
  const store = loadPaperViewMemory()
  const next = remapPaperViewMemory(store, from, to)
  if (next !== store) savePaperViewMemory(next)
}

/** Snapshot the camera applies to the sheet plane for a remembered entry. */
export const paperViewFromMemory = (entry: PaperViewMemoryEntry | null): PaperViewSnapshot => (
  entry
    ? { zoom: clampViewZoom(entry.zoom), rotation: normalizeRotation(entry.rotation), pan: { x: 0, y: 0 } }
    : defaultPaperView()
)

/**
 * Split panes keep their own camera under `split:<note>`. They are narrower than
 * the full-width pane, so a camera saved there (zoom 100%, scrolled sideways)
 * would open the second pane with its text cut off at the left edge.
 */
export const paperViewMemoryKey = (viewKey: string | null | undefined) => (
  typeof viewKey === 'string' && viewKey ? viewKey : ''
)

/**
 * A split pane camera is only valid for the pane width it was saved at. A PDF's is valid in every width: its page column
 * is centred again and a fit is fitted again, so only the place in the document counts.
 */
export const PAPER_VIEW_WIDTH_TOLERANCE = 24
export const recallPaperViewForWidth = (
  store: PaperViewMemoryStore,
  key: string | null | undefined,
  paneWidth: number,
): PaperViewMemoryEntry | null => {
  const entry = recallPaperView(store, key)
  if (!entry || typeof key !== 'string' || !key.startsWith('split:') || /\.pdf$/iu.test(key)) return entry
  if (!entry.viewWidth || !(paneWidth > 0)) return null
  return Math.abs(entry.viewWidth - paneWidth) <= PAPER_VIEW_WIDTH_TOLERANCE ? entry : null
}

type StorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

const resolveStorage = (storage?: StorageLike | null): StorageLike | null => {
  if (storage) return storage
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const loadPaperViewMemory = (storage?: StorageLike | null): PaperViewMemoryStore => {
  const target = resolveStorage(storage)
  if (!target) return {}
  try {
    return parsePaperViewMemory(target.getItem(PAPER_VIEW_MEMORY_KEY))
  } catch {
    return {}
  }
}

export const savePaperViewMemory = (store: PaperViewMemoryStore, storage?: StorageLike | null) => {
  const target = resolveStorage(storage)
  if (!target) return false
  try {
    target.setItem(PAPER_VIEW_MEMORY_KEY, serializePaperViewMemory(store))
    return true
  } catch {
    return false
  }
}

type RectLike = { left: number; top: number; width: number; height: number }
type ScrollerLike = {
  clientWidth: number
  clientHeight: number
  scrollLeft: number
  scrollTop: number
}

/**
 * Write-page point (unzoomed CSS px) under the viewport centre. The page rect
 * comes from getBoundingClientRect, so it already includes the camera zoom.
 */
export const paperCentreFromCamera = (
  scroller: ScrollerLike,
  scrollerRect: RectLike,
  pageRect: RectLike,
  zoom: number,
) => {
  const used = Math.max(0.01, Number.isFinite(zoom) && zoom > 0 ? zoom : 1)
  const viewCentreX = scrollerRect.left + scroller.clientWidth / 2
  const viewCentreY = scrollerRect.top + scroller.clientHeight / 2
  return {
    centreX: Math.max(0, Math.round(((viewCentreX - pageRect.left) / used) * 100) / 100),
    centreY: Math.max(0, Math.round(((viewCentreY - pageRect.top) / used) * 100) / 100),
  }
}

/** Scroll offsets that put a remembered page point back under the viewport centre. */
export const cameraForPaperCentre = (
  scroller: ScrollerLike,
  scrollerRect: RectLike,
  pageRect: RectLike,
  zoom: number,
  centre: { centreX: number; centreY: number },
) => {
  const used = Math.max(0.01, Number.isFinite(zoom) && zoom > 0 ? zoom : 1)
  const pointX = pageRect.left + centre.centreX * used
  const pointY = pageRect.top + centre.centreY * used
  const viewCentreX = scrollerRect.left + scroller.clientWidth / 2
  const viewCentreY = scrollerRect.top + scroller.clientHeight / 2
  return {
    scrollLeft: Math.max(0, Math.round((scroller.scrollLeft + pointX - viewCentreX) * 100) / 100),
    scrollTop: Math.max(0, Math.round((scroller.scrollTop + pointY - viewCentreY) * 100) / 100),
  }
}

/**
 * Remembered centre mapped onto the page as it is laid out now. A page that
 * re-flowed to another width (window resized, sidebar toggled) keeps the same
 * relative horizontal spot; proportional content (PDF pages) also scales
 * vertically with the width, typed text re-wraps and relies on `anchor`.
 */
export const scaledPaperCentre = (
  entry: Pick<PaperViewMemoryEntry, 'centreX' | 'centreY' | 'pageWidth'>,
  pageWidthNow: number,
  proportional: boolean,
) => {
  const saved = entry.pageWidth ?? 0
  if (!(saved > 0) || !(pageWidthNow > 0) || Math.abs(saved - pageWidthNow) <= 0.5) {
    return { centreX: entry.centreX, centreY: entry.centreY }
  }
  const ratio = pageWidthNow / saved
  return {
    centreX: Math.round(entry.centreX * ratio * 100) / 100,
    centreY: proportional ? Math.round(entry.centreY * ratio * 100) / 100 : entry.centreY,
  }
}

/** Scroll top that puts the anchored text's client y back on the viewport top edge. */
export const scrollTopForAnchorClientY = (
  scroller: Pick<ScrollerLike, 'scrollTop'>,
  scrollerRect: Pick<RectLike, 'top'>,
  anchorClientY: number,
) => Math.max(0, Math.round((scroller.scrollTop + anchorClientY - scrollerRect.top) * 100) / 100)

/** A scroll event that lands on the last programmatic target is not the user's. */
export const isProgrammaticScroll = (
  current: { scrollLeft: number; scrollTop: number },
  requested: { scrollLeft: number; scrollTop: number } | null,
  tolerance = PAPER_VIEW_PROGRAMMATIC_SCROLL_TOLERANCE,
) => (
  requested !== null
  && Math.abs(current.scrollLeft - requested.scrollLeft) <= tolerance
  && Math.abs(current.scrollTop - requested.scrollTop) <= tolerance
)

/**
 * Restore keeps re-applying while the page is still laying out (lazy editor,
 * PDF pages measuring their ratio) and stops at the first user input or once
 * the settle window is over.
 */
export const shouldKeepRestoringPaperView = (input: {
  startedAt: number
  now: number
  userInteracted: boolean
  settleMs?: number
}) => (
  !input.userInteracted && input.now - input.startedAt <= (input.settleMs ?? PAPER_VIEW_RESTORE_SETTLE_MS)
)

/**
 * Upper bound for re-applying a camera while the note is still laying out
 * (PDF pages, ink extent, editor line heights). The short settle window stays
 * in `shouldKeepRestoringPaperView`; this only covers a camera that has not
 * landed yet.
 */
export const PAPER_VIEW_RESTORE_MAX_MS = 12_000

/** The scroller is actually at the offset the restore asked for. */
export const paperCameraLanded = (
  actual: { scrollLeft: number; scrollTop: number },
  requested: { scrollLeft: number; scrollTop: number } | null,
) => isProgrammaticScroll(actual, requested)

/**
 * The saved spot fits in the current scroll range. A wheel or pan before this
 * is true is the page still loading, not a new camera — storing it would
 * replace the spot the user left with the top of a short sheet.
 */
export const paperScrollerCanReach = (
  scroller: { scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number },
  requested: { scrollLeft: number; scrollTop: number } | null,
  tolerance = PAPER_VIEW_PROGRAMMATIC_SCROLL_TOLERANCE,
) => {
  if (!requested) return true
  const maxLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  return requested.scrollLeft <= maxLeft + tolerance && requested.scrollTop <= maxTop + tolerance
}

/**
 * A wheel, scrollbar, or finger pan takes the camera immediately, even when
 * the saved spot does not fit yet. The browser clamps that spot to the bottom
 * of a short sheet and the next scroll was undone until a pen stroke grew the
 * page enough to land. The clamp is not the camera the user left, so it is
 * not saved.
 */
export const paperGestureTakesCamera = (input: {
  fromGesture: boolean
  spotReachable: boolean
}): { stopRestore: boolean; saveCamera: boolean } => ({
  stopRestore: input.fromGesture,
  saveCamera: input.fromGesture && input.spotReachable,
})

/**
 * Keep restoring past the short settle window when the page was too short to
 * reach the saved spot (content still loading). Stops once the spot is on
 * screen, the user takes the camera, or the cap is reached.
 */
export const shouldExtendPaperViewRestore = (input: {
  startedAt: number
  now: number
  userInteracted: boolean
  landed: boolean
  maxMs?: number
}) => (
  !input.userInteracted
  && !input.landed
  && input.now - input.startedAt <= (input.maxMs ?? PAPER_VIEW_RESTORE_MAX_MS)
)

type PaperViewMemoryFlush = () => void

const paperViewMemoryFlushes = new Set<PaperViewMemoryFlush>()

/** The open note registers this so a quit can save the camera before the page is torn down. */
export const registerPaperViewMemoryFlush = (flush: PaperViewMemoryFlush) => {
  paperViewMemoryFlushes.add(flush)
  return () => { paperViewMemoryFlushes.delete(flush) }
}

const paperViewSettles = new Set<PaperViewMemoryFlush>()

/** The open note registers this so a zoom or pan that is not saved yet is saved when the note is left. */
export const registerPaperViewSettle = (settle: PaperViewMemoryFlush) => {
  paperViewSettles.add(settle)
  return () => { paperViewSettles.delete(settle) }
}

/** The note is about to be left, its sheet still on the screen. Costs nothing when no zoom or pan is pending. */
export const settlePaperViewMemory = () => {
  for (const settle of [...paperViewSettles]) {
    try { settle() } catch { /* A pane that is already gone must not keep the note open. */ }
  }
}

/** Fired on a note's scroller when something other than the user's hand moved its camera on purpose (a find match revealed). */
export const PAPER_CAMERA_MOVED_EVENT = 'fanotes:paper-camera-moved'

/** The camera of the sheet inside `scroller` was moved on purpose; the sheet remembers where it ended up. */
export const announcePaperCameraMoved = (scroller: Element | null | undefined) => {
  scroller?.dispatchEvent(new Event(PAPER_CAMERA_MOVED_EVENT))
}

/** Fired on a note's scroller when the user sent its camera somewhere and it takes some frames to get there (a PDF page turned by key, button or number). */
export const PAPER_CAMERA_TRAVELS_EVENT = 'fanotes:paper-camera-travels'
/** Scrolls this long after the last sign of the travel still belong to it. */
export const PAPER_CAMERA_TRAVEL_MS = 1500

/**
 * The user sent the camera inside `scroller` somewhere: every scroll of the way counts as theirs, so the sheet remembers where
 * it ends up. `arrive` jumps there at once, for a note that is left on the way.
 */
export const announcePaperCameraTravels = (scroller: Element | null | undefined, arrive?: () => void) => {
  scroller?.dispatchEvent(new CustomEvent(PAPER_CAMERA_TRAVELS_EVENT, { detail: { arrive } }))
}

/** Save every open note's camera. Safe to call when nothing is registered. */
export const flushPaperViewMemory = () => {
  paperViewMemoryFlushes.forEach((flush) => {
    try {
      flush()
    } catch {
      // A pane that is already gone must not block the others.
    }
  })
}

const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'Hyper', 'Super', 'OS'])

/**
 * A key press anywhere hands the camera to the user (outline jump, search hit,
 * caret move). Not the keys still in flight from the note switch itself: held
 * repeats of Ctrl+Tab / Ctrl+PageDown and bare modifiers.
 */
export const isPaperViewTakeoverKey = (event: { key: string; repeat?: boolean }) => (
  !event.repeat && !MODIFIER_KEYS.has(event.key)
)
