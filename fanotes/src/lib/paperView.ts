import { clampCanvasScroll, paperScrollBoundsFromVisualRect } from './noteCanvas'
import { lockPaperViewportScrollStayPut } from './paperCaretScroll'
import {
  decideNoteTextGesture,
  paperNoteTextOf,
  retainPlainNoteText,
  type NoteTextLayer,
} from './noteTextStay'

export const VIEW_ZOOM_MIN = 0.45
export const VIEW_ZOOM_MAX = 8
export const VIEW_ZOOM_MAX_PERCENT_MIN = 50
export const VIEW_ZOOM_MAX_PERCENT_MAX = 1600
export const VIEW_ZOOM_MAX_PERCENT_DEFAULT = 800
/** The default before 2026.12: profiles still on it move to the new default once. */
export const VIEW_ZOOM_MAX_PERCENT_LEGACY_DEFAULT = 325
export const VIEW_ZOOM_STEP = 0.12
export const VIEW_ZOOM_SPEED_MIN = 1
export const VIEW_ZOOM_SPEED_MAX = 10
export const VIEW_ZOOM_SPEED_DEFAULT = 5
export const VIEW_ROTATE_STEP = 15

export type PaperViewSnapshot = {
  zoom: number
  rotation: number
  pan: { x: number; y: number }
}

export const defaultPaperView = (): PaperViewSnapshot => ({
  zoom: 1,
  rotation: 0,
  pan: { x: 0, y: 0 },
})

export const clampViewZoomMaxPercent = (value: number) => (
  Math.min(
    VIEW_ZOOM_MAX_PERCENT_MAX,
    Math.max(VIEW_ZOOM_MAX_PERCENT_MIN, Math.round(Number(value) || VIEW_ZOOM_MAX_PERCENT_DEFAULT)),
  )
)

export const viewZoomMaxFromPercent = (percent: number) => clampViewZoomMaxPercent(percent) / 100

export const clampViewZoom = (value: number) => (
  Math.min(readSharedZoomMax(), Math.max(VIEW_ZOOM_MIN, Math.round(value * 1000) / 1000))
)

export const clampViewZoomSpeed = (value: number) => (
  Math.min(VIEW_ZOOM_SPEED_MAX, Math.max(VIEW_ZOOM_SPEED_MIN, Math.round(Number(value) || VIEW_ZOOM_SPEED_DEFAULT)))
)

/** Map the 1–10 setting onto wheel sensitivity. 5 is the previous default. */
export const zoomSensitivityFromSpeed = (speed: number) => {
  const level = clampViewZoomSpeed(speed)
  return 0.28 + (level - 1) * (1.72 / 9)
}

export const zoomFactorFromWheel = (deltaY: number, deltaMode: number, speed: number) => {
  let dy = deltaY
  if (deltaMode === 1) dy *= 16
  if (deltaMode === 2) dy *= 800
  const clamped = Math.max(-420, Math.min(420, dy))
  return Math.exp(-clamped * 0.00095 * zoomSensitivityFromSpeed(speed))
}

/**
 * A trackpad pinch reaches the page as many small ctrl+wheel events with
 * fractional pixel deltas. Chromium builds them as `deltaY = -100 * ln(scale)`,
 * so `exp(-deltaY / 100)` is the finger scale itself. Mouse notches are whole
 * multiples of a line (100, 120, 53 px …) and keep the notch curve above;
 * feeding a pinch through that curve zoomed about a tenth of the finger spread.
 */
export const isPinchZoomWheel = (event: { deltaY: number; deltaMode: number }) => (
  event.deltaMode === 0 && Math.abs(event.deltaY) < 50 && !Number.isInteger(event.deltaY)
)

export const zoomFactorFromPinchWheel = (deltaY: number) => (
  Math.exp(-Math.max(-50, Math.min(50, deltaY)) / 100)
)

/** Notch or pinch: the zoom factor one ctrl+wheel event asks for. */
export const zoomFactorFromWheelEvent = (
  event: { deltaY: number; deltaMode: number },
  speed: number,
) => (
  isPinchZoomWheel(event)
    ? zoomFactorFromPinchWheel(event.deltaY)
    : zoomFactorFromWheel(event.deltaY, event.deltaMode, speed)
)

/** Ctrl/Meta+wheel and Chromium's trackpad pinch (also reported as ctrl+wheel). */
export const isSheetZoomWheel = (event: { ctrlKey?: boolean; metaKey?: boolean }) => (
  Boolean(event.ctrlKey || event.metaKey)
)

/** Electron `zoom-changed` is signed: "in" must enlarge the sheet. */
export const sheetZoomStepFromDirection = (direction: string, speed = readSharedZoomSpeed()) => {
  const step = zoomStepFromSpeed(speed)
  return direction === 'in' ? step : -step
}

export const zoomStepFromSpeed = (speed: number) => (
  Math.round(VIEW_ZOOM_STEP * zoomSensitivityFromSpeed(speed) * 1000) / 1000
)

let sharedZoomSpeed = VIEW_ZOOM_SPEED_DEFAULT
export const readSharedZoomSpeed = () => sharedZoomSpeed
export const writeSharedZoomSpeed = (value: number) => {
  sharedZoomSpeed = clampViewZoomSpeed(value)
}

let sharedZoomMax = VIEW_ZOOM_MAX
export const readSharedZoomMax = () => sharedZoomMax
export const writeSharedZoomMaxPercent = (percent: number) => {
  sharedZoomMax = viewZoomMaxFromPercent(percent)
}

export const normalizeRotation = (value: number) => {
  const wrapped = ((value % 360) + 360) % 360
  return wrapped > 180 ? wrapped - 360 : wrapped
}

export const isPaperViewActive = (view: PaperViewSnapshot) => (
  view.zoom !== 1 || view.rotation !== 0 || view.pan.x !== 0 || view.pan.y !== 0
)

/**
 * Layers that must inherit the single camera zoom. Never assign `zoom` here —
 * a specified child zoom multiplies the plane (text shears) or `zoom: ''` / `1`
 * freezes that layer at 1× (ruling stays put while type grows).
 */
const SHEET_LAYER_SELECTOR = [
  '.unified-paper',
  '.editor-pane',
  '.worksheet-layer',
  '.pdf-note-view',
  '.pdf-note-pages',
  '.pdf-note-page',
  '.pdf-note-canvas-host',
  '.pdf-note-text-layer',
  '.lw-canvas-surface',
  '.lw-drawing-board',
  '.paper-ruling',
  '.markdown-editor',
  '.cm-editor',
  '.cm-scroller',
  '.cm-content',
].join(', ')

const clearInlineViewStyle = (element: HTMLElement | null) => {
  if (!element) return
  element.style.removeProperty('zoom')
  element.style.removeProperty('transform')
  element.style.removeProperty('transform-origin')
  element.style.removeProperty('will-change')
  element.style.removeProperty('--view-zoom')
  element.style.removeProperty('--view-live')
  element.classList.remove('is-view-transformed', 'is-view-zoomed', 'is-view-rotated')
}

const stripLocalSheetZoom = (element: HTMLElement | null) => {
  if (!element) return
  element.style.removeProperty('zoom')
  element.style.removeProperty('transform')
  element.style.removeProperty('transform-origin')
  element.style.removeProperty('will-change')
}

/**
 * Drop specified zoom on every sheet layer under the camera.
 * Must start from the plane: ruling is a sibling of `.unified-paper`, so
 * querying only the paper leaves leftover `zoom: 1` on the ruling (or the
 * reverse — frozen type while the dots grow).
 */
export const stripSheetLayerZooms = (root: HTMLElement | null) => {
  if (!root) return
  if (root.classList.contains('unified-paper') || root.matches(SHEET_LAYER_SELECTOR)) {
    stripLocalSheetZoom(root)
  }
  root.querySelectorAll<HTMLElement>(SHEET_LAYER_SELECTOR).forEach((element) => {
    if (element === root) return
    stripLocalSheetZoom(element)
  })
}

/** Prefer the dedicated plane so ruling, text and ink share one zoom node. */
export const resolvePaperViewTarget = (
  paper: HTMLElement | null,
  noteView: HTMLElement | null = null,
) => (
  (paper?.closest('.paper-sheet-plane') as HTMLElement | null)
  ?? noteView?.querySelector<HTMLElement>('.paper-sheet-plane')
  ?? paper
)

/** Native overflow scroller for the paper camera — not a nested editor layer. */
export const resolvePaperZoomScroller = (from: HTMLElement | null): HTMLElement | null => (
  (from?.closest('.paper-view') as HTMLElement | null)
  ?? (from?.closest('.unified-note-view') as HTMLElement | null)
  ?? null
)

/** Layout offset inside a scroller. CSS zoom must not be read from getBoundingClientRect. */
export const layoutOffsetInScroller = (node: HTMLElement | null, scroller: HTMLElement | null) => {
  if (!node || !scroller) return { left: 0, top: 0 }
  let left = 0
  let top = 0
  let current: HTMLElement | null = node
  while (current && current !== scroller) {
    left += current.offsetLeft
    top += current.offsetTop
    const parent = current.offsetParent as HTMLElement | null
    if (!parent || parent === scroller) break
    if (!scroller.contains(parent)) break
    current = parent
  }
  return { left, top }
}

/**
 * Used camera zoom for an element on the sheet.
 * Walks to the plane and reads the single specified zoom — children must not
 * carry their own zoom, so every layer reports the same factor.
 */
export const readUsedSheetZoom = (element: HTMLElement | null): number => {
  let node: HTMLElement | null = element
  while (node) {
    const inline = node.style.zoom
    if (inline) {
      const value = Number.parseFloat(inline)
      if (Number.isFinite(value) && value > 0) return value
    }
    if (node.classList.contains('paper-sheet-plane')) {
      const token = node.style.getPropertyValue('--view-zoom')
      const value = Number.parseFloat(token)
      if (Number.isFinite(value) && value > 0) return value
      return 1
    }
    node = node.parentElement
  }
  return 1
}

/**
 * Re-raster delay after the camera zoom changed. The sheet writes its zoom
 * once per gesture (the preview before it is a compositor scale), so this only
 * folds a burst of programmatic steps; the 180 ms resize debounce it used made
 * the PDF stay soft for that long after every zoom.
 */
export const SHEET_ZOOM_REPAINT_DEBOUNCE_MS = 32

/** CSS `zoom` does not resize layout boxes — re-raster PDF/ink when the camera moves. */
export const watchSheetZoom = (element: HTMLElement, onChange: () => void) => {
  const plane = (
    element.closest('.paper-sheet-plane')
    ?? element.closest('.unified-paper')
    ?? element
  ) as HTMLElement
  let last = readUsedSheetZoom(element)
  const fire = () => {
    const next = readUsedSheetZoom(element)
    if (Math.abs(next - last) < 0.01) return
    last = next
    onChange()
  }
  const observer = new MutationObserver(fire)
  observer.observe(plane, { attributes: true, attributeFilter: ['style', 'class'] })
  return () => observer.disconnect()
}

/**
 * Apply sheet zoom as one camera on the sheet plane.
 *
 * Chromium rasterizes `transform: scale()` at layout size and stretches the
 * bitmap — markdown shears. CSS `zoom` on a *single* node raises the raster
 * scale so type, ruling and ink stay sharp and the same size. Pan is native
 * scroll. Rotate stays on `transform` (unused at 0°). A turned sheet is one
 * bitmap, so typed text loses stem contrast; `is-view-rotated` lets CSS pull
 * that fringe back on the text only.
 *
 * Never pin `zoom` on children. A second specified zoom multiplies the camera
 * (text 4×, dots 2×). `zoom: ''` specifies 1 and freezes that layer.
 */
export const sheetLayerOriginOffset = (first: HTMLElement, second: HTMLElement) => {
  const a = first.getBoundingClientRect()
  const b = second.getBoundingClientRect()
  return { x: a.left - b.left, y: a.top - b.top }
}

export const applyPaperViewToElements = (
  paper: HTMLElement | null,
  noteView: HTMLElement | null,
  view: PaperViewSnapshot,
) => {
  const active = isPaperViewActive(view)
  const zoom = Math.max(0.01, view.zoom)
  const target = resolvePaperViewTarget(paper, noteView)
  if (target) {
    if (zoom === 1) target.style.removeProperty('zoom')
    else target.style.zoom = String(zoom)
    target.style.setProperty('--view-zoom', String(zoom))
    if (view.rotation) {
      target.style.transform = `rotate(${view.rotation}deg)`
      target.style.transformOrigin = 'center center'
    } else {
      target.style.removeProperty('transform')
      target.style.removeProperty('transform-origin')
    }
    target.style.willChange = 'auto'
    target.classList.toggle('is-view-transformed', active)
    target.classList.toggle('is-view-zoomed', zoom !== 1)
    target.classList.toggle('is-view-rotated', view.rotation !== 0)
    target.classList.remove('is-zoom-gesture')
    target.style.removeProperty('--view-live')
  }
  if (paper && paper !== target) {
    stripLocalSheetZoom(paper)
    paper.style.setProperty('--view-zoom', String(zoom))
    paper.classList.toggle('is-view-transformed', active)
    paper.classList.toggle('is-view-zoomed', zoom !== 1)
    paper.classList.toggle('is-view-rotated', view.rotation !== 0)
  }
  stripSheetLayerZooms(target)
  if (paper && paper !== target) stripSheetLayerZooms(paper)
  if (noteView) {
    noteView.classList.toggle('is-view-transformed', active)
    noteView.classList.toggle('is-view-zoomed', zoom !== 1)
  }
}

export const clearPaperViewFromElements = (
  paper: HTMLElement | null,
  noteView: HTMLElement | null,
  extra?: HTMLElement | null,
) => {
  const plane = resolvePaperViewTarget(paper, noteView)
  if (plane && plane !== paper) clearInlineViewStyle(plane)
  clearInlineViewStyle(paper)
  const root = plane ?? paper
  root?.querySelectorAll<HTMLElement>(SHEET_LAYER_SELECTOR).forEach((element) => {
    clearInlineViewStyle(element)
  })
  if (paper && paper !== root) {
    paper.querySelectorAll<HTMLElement>(SHEET_LAYER_SELECTOR).forEach((element) => {
      clearInlineViewStyle(element)
    })
  }
  if (noteView && noteView !== paper && noteView !== plane) {
    noteView.classList.remove('is-view-transformed', 'is-view-zoomed')
  }
  clearInlineViewStyle(extra ?? null)
}

export const zoomAroundPoint = (
  view: PaperViewSnapshot,
  nextZoom: number,
): PaperViewSnapshot => (
  nextZoom === view.zoom ? view : { zoom: nextZoom, rotation: view.rotation, pan: { x: 0, y: 0 } }
)

type PaperAnchor = {
  clientX: number
  clientY: number
  relX: number
  relY: number
  localX: number
  localY: number
  zoom: number
}

/** Remember the paper point under the cursor before CSS zoom changes layout. */
export const capturePaperAnchor = (
  scroller: HTMLElement,
  paper: HTMLElement | null,
  origin?: { x: number; y: number },
): PaperAnchor => {
  const scrollerRect = scroller.getBoundingClientRect()
  const clientX = origin?.x ?? scrollerRect.left + scrollerRect.width / 2
  const clientY = origin?.y ?? scrollerRect.top + scrollerRect.height / 2
  const paperRect = paper?.getBoundingClientRect()
  const zoom = Math.max(0.01, readUsedSheetZoom(paper))
  if (!paperRect || paperRect.width < 1 || paperRect.height < 1) {
    const relX = scrollerRect.width > 0
      ? (clientX - scrollerRect.left + scroller.scrollLeft) / Math.max(1, scroller.scrollWidth)
      : 0.5
    const relY = scrollerRect.height > 0
      ? (clientY - scrollerRect.top + scroller.scrollTop) / Math.max(1, scroller.scrollHeight)
      : 0.5
    return { clientX, clientY, relX, relY, localX: relX, localY: relY, zoom }
  }
  return {
    clientX,
    clientY,
    relX: (clientX - paperRect.left) / paperRect.width,
    relY: (clientY - paperRect.top) / paperRect.height,
    localX: (clientX - paperRect.left) / zoom,
    localY: (clientY - paperRect.top) / zoom,
    zoom,
  }
}

/** After zoom, scroll so the captured paper point is still under the cursor. */
export const restorePaperAnchor = (scroller: HTMLElement, paper: HTMLElement | null, anchor: PaperAnchor) => {
  if (!paper) return
  const next = paper.getBoundingClientRect()
  if (next.width < 1 || next.height < 1) return
  const used = Math.max(0.01, readUsedSheetZoom(paper))
  // Map unzoomed local coords through the *used* camera zoom. Multiplying the
  // post-zoom bounding width (relX * next.width) no-ops when layout is stale.
  const pointX = next.left + anchor.localX * used
  const pointY = next.top + anchor.localY * used
  scroller.scrollLeft += pointX - anchor.clientX
  scroller.scrollTop += pointY - anchor.clientY
}

/**
 * Keeps the text under the zoom origin in place while the camera zooms.
 *
 * CodeMirror lays out only the lines near the viewport and estimates the
 * rest. A zoom (the compositor preview, then the CSS zoom commit) makes it
 * re-measure, and the estimate above the origin can change by hundreds of px:
 * the line under the cursor jumped about 500 px when a wheel zoom on a long
 * note settled. The note scroller is the paper view, not CodeMirror's own, so
 * CodeMirror cannot anchor its scroll, and the paper view turns Chromium's
 * scroll anchoring off (`overflow-anchor: none`).
 *
 * The guard records the line's layout offset inside the sheet plane. That
 * offset is in unzoomed px and does not change when anything scrolls, only
 * when the text above it re-lays out, so a pan or the stay-put scroll is never
 * mistaken for a shift. The owner moves the camera by the shift (see
 * `scrollPaperByContentShift`; a live preview also moves its scale origin).
 * A ResizeObserver on the text checks again after CodeMirror's own measure,
 * before the frame is painted. Shifts under a pixel are CodeMirror measuring
 * a scaled line slightly differently each frame; following them only made
 * the camera shimmer.
 */
export type PaperContentGuard = {
  readonly element: HTMLElement
  /** Correct a layout shift of the anchored line. */
  check: () => void
  /** Keep checking for `frames` more animation frames, then stop. */
  release: (frames?: number) => void
}

const CONTENT_ANCHOR_SELECTOR = '.cm-line'

/** Frames after a commit in which CodeMirror may still re-measure. */
export const PAPER_CONTENT_GUARD_FRAMES = 8
/** Layout px a line must move before the camera follows it. */
export const PAPER_CONTENT_GUARD_MIN_SHIFT = 1.5

/** Settled camera: a layout shift of `shift` px is `shift × zoom` px on screen. */
export const scrollPaperByContentShift = (scroller: HTMLElement, shift: number, zoom: number) => {
  scroller.scrollTop += shift * Math.max(0.01, zoom)
}

const offsetWithin = (node: HTMLElement, stop: HTMLElement | null) => {
  let top = 0
  let current: HTMLElement | null = node
  while (current && current !== stop) {
    top += current.offsetTop
    const parent = current.offsetParent as HTMLElement | null
    if (!parent || (stop && !stop.contains(parent))) break
    current = parent
  }
  return top
}

export const startPaperContentGuard = (
  scroller: HTMLElement | null,
  origin: { x: number; y: number } | undefined,
  /** Move the camera so the line is back where it was; `shift` is layout px. */
  onShift: (shift: number) => void,
): PaperContentGuard | null => {
  if (!scroller || !origin || typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return null
  // Through the ink canvas: in pen mode the text under it is still what moves.
  let element: HTMLElement | null = null
  for (const hit of document.elementsFromPoint(origin.x, origin.y)) {
    element = hit.closest<HTMLElement>(CONTENT_ANCHOR_SELECTOR)
    if (element) break
  }
  if (!element || !scroller.contains(element)) return null
  const line = element
  const plane = line.closest<HTMLElement>('.paper-sheet-plane')
  let top = offsetWithin(line, plane)
  let stopped = false
  let frame = 0
  const check = () => {
    if (stopped || !line.isConnected) return
    const next = offsetWithin(line, plane)
    const shift = next - top
    if (Math.abs(shift) < PAPER_CONTENT_GUARD_MIN_SHIFT) return
    top = next
    onShift(shift)
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(check) : null
  if (line.parentElement) observer?.observe(line.parentElement)
  const stop = () => {
    if (stopped) return
    stopped = true
    if (frame) window.cancelAnimationFrame(frame)
    frame = 0
    observer?.disconnect()
  }
  const release = (frames = PAPER_CONTENT_GUARD_FRAMES) => {
    if (stopped) return
    if (frame) window.cancelAnimationFrame(frame)
    frame = 0
    if (frames <= 0) {
      stop()
      return
    }
    let left = frames
    const tick = () => {
      frame = 0
      check()
      left -= 1
      if (left > 0 && !stopped) frame = window.requestAnimationFrame(tick)
      else stop()
    }
    frame = window.requestAnimationFrame(tick)
  }
  return { element: line, check, release }
}

/**
 * Do not clamp away a just-restored camera. CSS zoom can leave scrollWidth
 * stale while the visual sheet is already larger; shrinking then jumps writing.
 */
export const clampPaperScrollerToZoomedSheet = (
  scroller: HTMLElement | null,
  paper: HTMLElement | null,
) => {
  if (!scroller || !paper) return
  const scrollerRect = scroller.getBoundingClientRect()
  const sheetRect = paper.getBoundingClientRect()
  const used = Math.max(0.01, readUsedSheetZoom(paper))
  const visual = paperScrollBoundsFromVisualRect(sheetRect, {
    left: scrollerRect.left,
    top: scrollerRect.top,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
  })
  const zoomedWidth = Math.max(sheetRect.width, (paper.offsetWidth || 0) * used)
  const zoomedHeight = Math.max(sheetRect.height, (paper.offsetHeight || 0) * used)
  const next = clampCanvasScroll(
    { x: scroller.scrollLeft, y: scroller.scrollTop },
    {
      minX: 0,
      minY: 0,
      maxX: Math.max(
        scroller.scrollWidth,
        visual.maxX,
        visual.minX + zoomedWidth,
        scroller.scrollLeft + scroller.clientWidth,
      ),
      maxY: Math.max(
        scroller.scrollHeight,
        visual.maxY,
        visual.minY + zoomedHeight,
        scroller.scrollTop + scroller.clientHeight,
      ),
    },
    { width: scroller.clientWidth, height: scroller.clientHeight },
  )
  if (next.x !== scroller.scrollLeft) scroller.scrollLeft = next.x
  if (next.y !== scroller.scrollTop) scroller.scrollTop = next.y
}

/** The write page inside the camera target (plane → `.unified-paper`). */
const resolveWritePage = (sheet: HTMLElement | null) => (
  sheet?.classList.contains('unified-paper')
    ? sheet
    : sheet?.querySelector<HTMLElement>('.unified-paper') ?? sheet
)

/** The white PDF page column. The write plane around it is wider than the sheet. */
export const PDF_PAGE_COLUMN_SELECTOR = '.pdf-note-pages'

/**
 * Horizontal camera after a zoom step. A page narrower than the viewport is
 * centred (like every PDF viewer); a wider page keeps the anchor. Without this
 * a zoom-out or reset left the page half under the sidebar with camera room
 * filling the other side. On a PDF the box is the page column: the plane stays
 * at least as wide as the viewport, so empty stage on the sides is the column
 * being narrower, not the plane.
 */
export const centredScrollLeftForPage = (
  scroller: { clientWidth: number; scrollLeft: number },
  scrollerLeft: number,
  page: { left: number; width: number },
) => {
  if (!(page.width > 0) || !(scroller.clientWidth > 0)) return scroller.scrollLeft
  if (page.width > scroller.clientWidth + 1) return scroller.scrollLeft
  const pageCentre = page.left + page.width / 2
  const viewCentre = scrollerLeft + scroller.clientWidth / 2
  return Math.max(0, Math.round((scroller.scrollLeft + pageCentre - viewCentre) * 100) / 100)
}

/** Scroll offset that puts the left edge of a page wider than the window at the window's left edge. Null: it fits, or stands there. */
export const pageStartScrollLeft = (
  scroller: { clientWidth: number; scrollLeft: number },
  scrollerLeft: number,
  page: { left: number; width: number },
) => {
  if (!(scroller.clientWidth > 0) || page.width <= scroller.clientWidth + 1) return null
  const next = Math.max(0, Math.round((scroller.scrollLeft + page.left - scrollerLeft) * 100) / 100)
  return Math.abs(next - scroller.scrollLeft) < 0.5 ? null : next
}

/**
 * How much of a wide page is hidden on the left after the window grew by `grew` again. `wide`: how wide the window was before
 * it became narrower, and how much was hidden then. What was scrolled in the narrow window (the caret at the end of a line)
 * goes back step by step, and never further than it was.
 */
export const hiddenPageStart = (hidden: number, grew: number, clientWidth: number, wide: { width: number; hidden: number }) => (
  hidden <= wide.hidden ? hidden : clientWidth >= wide.width - 1 ? wide.hidden : Math.max(wide.hidden, hidden - Math.max(0, grew))
)

const pageBoxToCentre = (scroller: HTMLElement, sheet: HTMLElement | null) => (
  sheet?.querySelector<HTMLElement>(PDF_PAGE_COLUMN_SELECTOR)
  ?? scroller.querySelector<HTMLElement>(PDF_PAGE_COLUMN_SELECTOR)
  ?? resolveWritePage(sheet)
)

const centredScrollLeftInViewport = (scroller: HTMLElement, sheet: HTMLElement | null) => {
  const page = pageBoxToCentre(scroller, sheet)
  if (!page) return null
  const next = centredScrollLeftForPage(scroller, scroller.getBoundingClientRect().left, page.getBoundingClientRect())
  return Math.abs(next - scroller.scrollLeft) < 0.5 ? null : next
}

/** Scrollers easing to the centre; a per-scroll re-centre must not snap them. */
const centreGliding = new WeakSet<HTMLElement>()

export const centrePageInViewportIfFits = (scroller: HTMLElement | null, sheet: HTMLElement | null) => {
  if (!scroller || centreGliding.has(scroller)) return false
  // A zoom, a view reset or a sheet that no longer fits where it was: centre it again.
  scroller.removeAttribute?.(PAPER_KEPT_IN_PLACE_ATTR)
  const next = centredScrollLeftInViewport(scroller, sheet)
  if (next === null) return false
  scroller.scrollLeft = next
  return true
}

/**
 * Set on the scroller while the sheet fits the window and is held in the
 * middle. The value is the sheet's width on screen.
 */
export const PAPER_CENTRED_ATTR = 'data-page-centred'

/**
 * Set on the scroller when the held sheet grew while a pointer was down on it (a stroke, a compass arc or a picture
 * drag crossed the edge). The grow pans the camera so that everything on the sheet stays where it is on screen;
 * centring the wider sheet again moved it, with the ink already drawn, by half the new width while the pen kept
 * going, so the stroke bent or broke. The sheet keeps its place (no jump on the lift either) until a zoom or a view
 * reset centres it, or until it is no longer fully inside the window.
 */
export const PAPER_KEPT_IN_PLACE_ATTR = 'data-page-kept-in-place'

/**
 * Whether the centre hold leaves a held sheet where it is. `grewUnderPointer` is a sheet wider on screen than at the
 * last hold while a pointer is down; `kept` is the attribute from an earlier such grow. While the pointer is down it
 * never moves; after the lift it stays as long as it is fully inside the window.
 */
export const paperCentreHoldKeepsPlace = (
  state: { kept: boolean; grewUnderPointer: boolean; pointerHeld: boolean },
  page: { left: number; right: number },
  view: { left: number; right: number },
) => {
  if (!state.kept && !state.grewUnderPointer) return false
  if (state.pointerHeld) return true
  return page.left >= view.left - 0.5 && page.right <= view.right + 0.5
}

/**
 * Re-centring a sheet after a sideways pan showed one frame off centre and the
 * next one back, so the page jittered under the fingers. While the sheet is
 * held the scroller takes no sideways pan at all: the attribute turns the
 * native horizontal scroll off (styles.css), and finger pans, which write the
 * scroll offset themselves, ask `paperSidewaysPanHeld`. `centres` is false
 * for a sheet that is never re-centred (a typed note at 100%).
 */
export const syncPaperCentreHold = (scroller: HTMLElement, sheet: HTMLElement | null, centres: boolean, pointerHeld = false) => {
  const box = centres ? pageBoxToCentre(scroller, sheet)?.getBoundingClientRect() ?? null : null
  const width = box?.width ?? 0
  const held = width > 0 && scroller.clientWidth > 0 && width <= scroller.clientWidth + 1
  if (!held) {
    scroller.removeAttribute(PAPER_CENTRED_ATTR)
    scroller.removeAttribute(PAPER_KEPT_IN_PLACE_ATTR)
    return false
  }
  const heldBefore = Number(scroller.getAttribute(PAPER_CENTRED_ATTR) ?? 0)
  scroller.setAttribute(PAPER_CENTRED_ATTR, String(width))
  if (box) {
    const view = scroller.getBoundingClientRect()
    const keep = paperCentreHoldKeepsPlace({
      kept: scroller.getAttribute(PAPER_KEPT_IN_PLACE_ATTR) != null,
      grewUnderPointer: pointerHeld && heldBefore > 0 && width > heldBefore + 0.5,
      pointerHeld,
    }, { left: box.left, right: box.left + width }, { left: view.left, right: view.left + scroller.clientWidth })
    if (keep) {
      scroller.setAttribute(PAPER_KEPT_IN_PLACE_ATTR, '')
      return true
    }
  }
  // Nothing else can move it sideways now, so it must not stay off centre.
  centrePageInViewportIfFits(scroller, sheet)
  return true
}

/** `previewScale` is a running pinch: a sheet it grows past the window pans again. */
export const paperSidewaysPanHeld = (scroller: HTMLElement, previewScale = 1) => {
  const width = Number(scroller.getAttribute(PAPER_CENTRED_ATTR) ?? 0)
  return width > 0 && width * previewScale <= scroller.clientWidth + 1
}

const glideToken = new WeakMap<HTMLElement, number>()

/** Length of the glide that centres a page after a zoom gesture. */
export const PAPER_CENTRE_GLIDE_MS = 180

/**
 * Ease the camera to `target` instead of snapping. A zoom-out that leaves the
 * page narrower than the view centres it; snapping there after the gesture
 * moved the page 35–100 px in one frame. Any scroll that is not ours ends it.
 */
export const glideScrollLeft = (scroller: HTMLElement, target: number, ms = PAPER_CENTRE_GLIDE_MS) => {
  const start = scroller.scrollLeft
  const delta = target - start
  if (Math.abs(delta) < 0.5 || typeof window === 'undefined') return
  // The clock starts on the first frame: the commit frame itself is long
  // (reflow and re-raster), and counting it skipped most of the glide.
  let t0 = -1
  let expected = start
  // Only the newest glide of a scroller runs. An older one used to keep writing scrollLeft, which made the newer
  // one see a foreign scroll and stop, so the page ended on the old target.
  const token = (glideToken.get(scroller) ?? 0) + 1
  glideToken.set(scroller, token)
  centreGliding.add(scroller)
  const step = (now: number) => {
    if (glideToken.get(scroller) !== token) return
    if (Math.abs(scroller.scrollLeft - expected) > 1) {
      centreGliding.delete(scroller)
      return
    }
    if (t0 < 0) t0 = now
    const k = Math.min(1, Math.max(0, (now - t0 + 16) / ms))
    const eased = 1 - (1 - k) ** 3
    scroller.scrollLeft = start + delta * eased
    expected = scroller.scrollLeft
    if (k < 1) window.requestAnimationFrame(step)
    else centreGliding.delete(scroller)
  }
  window.requestAnimationFrame(step)
}

/**
 * One camera zoom: CSS zoom on the sheet plane, pan as native scroller offset.
 * Capture the paper point under the origin, apply zoom, restore that point.
 *
 * Wheel notches, pinch samples and zoom-button repeats often arrive more than
 * one frame apart. Committing CSS zoom in that gap reflows the sheet and
 * re-rasterizes type on every step — the hitch while zooming in or out.
 * The preview stays a compositor scale until the burst has been quiet for this
 * long, then one sharp camera is committed.
 */
export const PAPER_ZOOM_GESTURE_SETTLE_MS = 240
/** A trackpad pinch streams a wheel event every frame, so a short pause ends it. */
export const PAPER_ZOOM_PINCH_SETTLE_MS = 150
/**
 * A touch pinch commits when the fingers lift. Resting fingers mid-pinch must
 * not commit (a reflow and re-raster while the hand is still on the glass).
 */
export const PAPER_ZOOM_TOUCH_SETTLE_MS = 900

/**
 * A wheel or pinch burst. `zoom` is the camera the gesture has reached;
 * `baseZoom` is the CSS zoom still on the sheet. Frames in between are a
 * compositor scale around the anchor, so the page does not reflow per tick.
 */
export type PaperZoomGesture = {
  baseZoom: number
  zoom: number
  rotation: number
  origin: { x: number; y: number }
  anchorLocalX: number
  anchorLocalY: number
}

export const beginPaperZoomGesture = (
  scroller: HTMLElement,
  sheet: HTMLElement | null,
  view: PaperViewSnapshot,
  origin: { x: number; y: number },
): PaperZoomGesture => {
  const plane = resolvePaperViewTarget(sheet, scroller) ?? sheet
  const anchor = capturePaperAnchor(scroller, plane, origin)
  return {
    baseZoom: Math.max(0.01, view.zoom),
    zoom: view.zoom,
    rotation: view.rotation,
    origin,
    anchorLocalX: anchor.localX,
    anchorLocalY: anchor.localY,
  }
}

/**
 * Where the preview anchor is on screen now. A two-finger pan scrolls the
 * scaled plane, so this is not the origin the gesture started at. The commit
 * must zoom around this point: around the start origin it jumped by
 * pan × (scale − 1). Read before the preview transform is cleared.
 */
export const paperZoomGestureScreenAnchor = (
  plane: HTMLElement | null,
  gesture: Pick<PaperZoomGesture, 'zoom' | 'anchorLocalX' | 'anchorLocalY' | 'origin'>,
) => {
  if (!plane) return gesture.origin
  const rect = plane.getBoundingClientRect()
  if (!(rect.width > 0) || !(rect.height > 0)) return gesture.origin
  // With transform-origin O (unzoomed px) and scale s on CSS zoom b, local
  // point P is at layoutLeft + O·b + (P − O)·b·s, so O itself is at
  // rect.left + O·b·s = rect.left + O·zoom.
  return {
    x: rect.left + gesture.anchorLocalX * gesture.zoom,
    y: rect.top + gesture.anchorLocalY * gesture.zoom,
  }
}

/** Multiply the running zoom. The anchor stays the point captured at the start. */
export const stepPaperZoomGesture = (gesture: PaperZoomGesture, factor: number): PaperZoomGesture => ({
  ...gesture,
  zoom: clampViewZoom(gesture.zoom * factor),
})

/**
 * Scale around the unzoomed paper point. Chromium treats transform-origin
 * lengths as CSS px before `zoom`, which is the same space as `anchor.localX`.
 */
export const paperZoomPreviewStyle = (
  gesture: Pick<PaperZoomGesture, 'baseZoom' | 'zoom' | 'anchorLocalX' | 'anchorLocalY'>,
) => {
  const scale = gesture.zoom / Math.max(0.01, gesture.baseZoom)
  return {
    scale,
    transform: `scale(${scale})`,
    transformOrigin: `${gesture.anchorLocalX}px ${gesture.anchorLocalY}px`,
  }
}

/**
 * False when the sheet is rotated: one transform-origin cannot serve both.
 * Only the scale string is written on later frames. `will-change: transform`
 * on this plane rasterizes the note at 1×, so the gesture must not set it.
 */
export const applyPaperZoomGestureFrame = (
  plane: HTMLElement | null,
  gesture: PaperZoomGesture,
  text?: { textContent: string | null; style?: { visibility?: string; display?: string }; querySelector?: (selector: string) => unknown } | null,
) => {
  const decision = decideNoteTextGesture({
    note: paperNoteTextOf(plane),
    anchorX: gesture.anchorLocalX,
    anchorY: gesture.anchorLocalY,
  }, { kind: 'zoom' })
  if (!plane || gesture.rotation !== 0) return false
  const preview = paperZoomPreviewStyle(gesture)
  if (Math.abs(preview.scale - 1) < 0.0005) {
    clearPaperZoomGestureFrame(plane, gesture.rotation)
    retainPlainNoteText(text ?? null, decision)
    return true
  }
  if (plane.style.transformOrigin !== preview.transformOrigin) {
    plane.style.transformOrigin = preview.transformOrigin
  }
  if (plane.style.willChange === 'transform') plane.style.willChange = 'auto'
  if (!plane.classList.contains('is-zoom-gesture')) plane.classList.add('is-zoom-gesture')
  if (plane.style.transform !== preview.transform) plane.style.transform = preview.transform
  // Chrome that keeps its on-screen size (selection grips, handles) divides by this on top of --view-zoom.
  plane.style.setProperty('--view-live', String(preview.scale))
  retainPlainNoteText(text ?? null, decision)
  return true
}

export const clearPaperZoomGestureFrame = (plane: HTMLElement | null, rotation: number) => {
  if (!plane) return
  plane.classList.remove('is-zoom-gesture')
  plane.style.removeProperty('--view-live')
  if (plane.style.willChange === 'transform') plane.style.willChange = 'auto'
  if (rotation) {
    plane.style.transform = `rotate(${rotation}deg)`
    plane.style.transformOrigin = 'center center'
  } else {
    plane.style.removeProperty('transform')
    plane.style.removeProperty('transform-origin')
  }
}

type PlainNoteNode = {
  textContent: string | null
  style?: { visibility?: string; display?: string }
  querySelector?: (selector: string) => unknown
}

/**
 * Move the camera and leave the note mounted. Pan only assigns scroll when it
 * changed. Zoom uses the compositor scale and never promotes the text layer.
 */
export const keepPaperTextOnCameraMove = (
  layer: NoteTextLayer,
  move: { kind: 'pan'; scrollLeft: number; scrollTop: number } | { kind: 'zoom'; factor: number; originX: number; originY: number },
  nodes?: { scroller?: HTMLElement | null; plane?: HTMLElement | null; text?: PlainNoteNode | null },
) => {
  const decision = decideNoteTextGesture(layer, { kind: move.kind })
  if (move.kind === 'pan' && nodes?.scroller) {
    if (nodes.scroller.scrollLeft !== move.scrollLeft) nodes.scroller.scrollLeft = move.scrollLeft
    if (nodes.scroller.scrollTop !== move.scrollTop) nodes.scroller.scrollTop = move.scrollTop
  }
  if (move.kind === 'zoom' && nodes?.plane) {
    const base = Math.max(0.01, readUsedSheetZoom(nodes.plane))
    applyPaperZoomGestureFrame(nodes.plane, {
      baseZoom: base,
      zoom: clampViewZoom(base * (Number.isFinite(move.factor) ? move.factor : 1)),
      rotation: 0,
      origin: { x: move.originX, y: move.originY },
      anchorLocalX: move.originX,
      anchorLocalY: move.originY,
    }, nodes.text ?? null)
  }
  retainPlainNoteText(nodes?.text ?? null, decision)
  return decision
}

export const applyPaperZoomStayPut = (
  scroller: HTMLElement | null,
  paper: HTMLElement | null,
  view: PaperViewSnapshot,
  nextZoom: number,
  origin?: { x: number; y: number },
  applyView?: (next: PaperViewSnapshot) => void,
  options: {
    /** A zoom gesture hands over the guard it started with its preview. */
    guard?: PaperContentGuard | null
    /** Ease a page that now fits to the middle instead of snapping it there. */
    glideCentre?: boolean
  } = {},
) => {
  const zoom = clampViewZoom(nextZoom)
  const next = zoomAroundPoint(view, zoom)
  const { guard } = options
  if (!scroller || next === view) {
    guard?.release(0)
    return { view, anchor: null as PaperAnchor | null, zoom }
  }
  const sheet = resolvePaperViewTarget(paper, scroller)
  lockPaperViewportScrollStayPut(scroller)
  const anchor = capturePaperAnchor(scroller, sheet, origin)
  const content = guard === undefined
    ? startPaperContentGuard(scroller, origin, (shift) => scrollPaperByContentShift(scroller, shift, readUsedSheetZoom(sheet)))
    : guard
  if (applyView) applyView(next)
  else applyPaperViewToElements(paper, scroller, next)
  if (sheet) void sheet.offsetWidth
  restorePaperAnchor(scroller, sheet, anchor)
  lockPaperViewportScrollStayPut(scroller)
  restorePaperAnchor(scroller, sheet, anchor)
  clampPaperScrollerToZoomedSheet(scroller, sheet)
  restorePaperAnchor(scroller, sheet, anchor)
  if (options.glideCentre) {
    const centred = centredScrollLeftInViewport(scroller, sheet)
    if (centred !== null) glideScrollLeft(scroller, centred)
  } else {
    centrePageInViewportIfFits(scroller, sheet)
  }
  content?.check()
  content?.release()
  return { view: next, anchor, zoom }
}

/** Keep the cursor (or viewport centre) on the same paper point after CSS zoom. */
export const scrollViewportToZoomPoint = (
  scroller: HTMLElement,
  previousZoom: number,
  nextZoom: number,
  origin?: { x: number; y: number },
) => {
  if (previousZoom <= 0 || nextZoom <= 0 || previousZoom === nextZoom) return
  const paper = scroller.querySelector<HTMLElement>('.paper-sheet-plane, .unified-paper')
  const anchor = capturePaperAnchor(scroller, paper, origin)
  restorePaperAnchor(scroller, paper, anchor)
}

type SharedViewListener = (view: PaperViewSnapshot) => void

/**
 * One camera: the current snapshot plus its listeners. Every pane that shows a
 * sheet owns one — the main note uses the shared store below so the ink board,
 * PDF view and settings find it; a split pane gets its own, so zooming one
 * sheet never moves the other.
 */
export type PaperViewStore = {
  read: () => PaperViewSnapshot
  write: (view: PaperViewSnapshot) => void
  subscribe: (listener: SharedViewListener) => () => void
}

export const createPaperViewStore = (initial: PaperViewSnapshot = defaultPaperView()): PaperViewStore => {
  let current = initial
  const listeners = new Set<SharedViewListener>()
  return {
    read: () => current,
    write: (view) => {
      current = view
      listeners.forEach((listener) => listener(view))
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export const sharedPaperViewStore = createPaperViewStore()

export const readSharedPaperView = () => sharedPaperViewStore.read()

export const writeSharedPaperView = (view: PaperViewSnapshot) => { sharedPaperViewStore.write(view) }

export const subscribeSharedPaperView = (listener: SharedViewListener) => sharedPaperViewStore.subscribe(listener)
