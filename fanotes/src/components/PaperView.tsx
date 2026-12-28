import { RotateCcw, RotateCw, ZoomIn, ZoomOut } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  VIEW_ROTATE_STEP,
  VIEW_ZOOM_MIN,
  PDF_PAGE_COLUMN_SELECTOR,
  PAPER_ZOOM_GESTURE_SETTLE_MS,
  PAPER_ZOOM_PINCH_SETTLE_MS,
  PAPER_ZOOM_TOUCH_SETTLE_MS,
  applyPaperViewToElements,
  applyPaperZoomGestureFrame,
  applyPaperZoomStayPut,
  beginPaperZoomGesture,
  keepPaperTextOnCameraMove,
  centrePageInViewportIfFits,
  hiddenPageStart,
  pageStartScrollLeft,
  PAPER_CENTRED_ATTR,
  PAPER_KEPT_IN_PLACE_ATTR,
  paperSidewaysPanHeld,
  syncPaperCentreHold,
  clearPaperZoomGestureFrame,
  centredScrollLeftForPage,
  clampPaperScrollerToZoomedSheet,
  clampViewZoom,
  defaultPaperView,
  isPaperViewActive,
  normalizeRotation,
  readSharedZoomMax,
  readSharedZoomSpeed,
  sharedPaperViewStore,
  isPinchZoomWheel,
  paperZoomGestureScreenAnchor,
  zoomFactorFromWheelEvent,
  zoomStepFromSpeed,
  isSheetZoomWheel,
  paperZoomPreviewStyle,
  scrollPaperByContentShift,
  startPaperContentGuard,
  type PaperContentGuard,
  resolvePaperViewTarget,
  sheetZoomStepFromDirection,
  stepPaperZoomGesture,
  type PaperViewSnapshot,
  type PaperViewStore,
  type PaperZoomGesture,
} from '../lib/paperView'
import { bindHandGestures, shouldTakeSheetZoom } from '../../../src/lib/handGestures'
import {
  fingerPanReleaseVelocity,
  pushFingerPanSample,
  stepFingerPanFling,
  type FingerPanSample,
} from '../lib/fingerPanFling'
import { SCROLL_ROOM } from '../lib/noteCanvas'
import {
  PAPER_VIEW_RESTORE_SETTLE_MS,
  PAPER_VIEW_RESTORE_WARM_FRAMES,
  cameraForPaperCentre,
  isPaperViewTakeoverKey,
  isProgrammaticScroll,
  loadPaperViewMemory,
  paperCameraLanded,
  paperCentreFromCamera,
  paperGestureTakesCamera,
  paperScrollerCanReach,
  paperViewFromMemory,
  paperViewMemoryKey,
  recallPaperViewForWidth,
  registerPaperViewMemoryFlush,
  registerPaperViewSettle,
  PAPER_CAMERA_MOVED_EVENT,
  PAPER_CAMERA_TRAVEL_MS,
  PAPER_CAMERA_TRAVELS_EVENT,
  rememberPaperView,
  savePaperViewMemory,
  scaledPaperCentre,
  scrollTopForAnchorClientY,
  shouldExtendPaperViewRestore,
  shouldKeepRestoringPaperView,
  type PaperViewMemoryEntry,
  PAPER_VIEW_FIT_ATTR,
  paperViewFitOf,
} from '../lib/paperViewMemory'
import { findPaperTextAnchorProvider } from '../lib/paperTextAnchor'
import { paperNoteTextOf } from '../lib/noteTextStay'
import { pdfOpenCameraFromScroller } from '../lib/pdfOpenCamera'
import { pdfScrollTopWithoutGap } from '../lib/pdfCamera'
import {
  captureGhostTextAroundLock,
  ghostTextDiagnosticFields,
  lockPaperEditorScrollIfNeeded,
  lockPaperViewportScrollStayPut,
  PAPER_EDITOR_FLING_HOLD_FRAMES,
  paperEditorScrollSealed,
  pinPaperViewportAfterColumnResize,
  tickPaperViewportEditorScrollHold,
} from '../lib/paperCaretScroll'
import { buildTextMotionDiagnosticEvent, recordTextMotionDiagnostic } from '../lib/bugReport'
import { uiText } from '../i18n'
import { NOTE_EDITOR_SELECTOR, NOTE_TEXT_SELECTOR } from '../lib/noteTextFieldEditors'

export type PaperViewApi = PaperViewSnapshot & {
  zoomBy: (delta: number, originClient?: { x: number; y: number }) => void
  /** Absolute camera zoom around a client point (default: the last pointer position). */
  zoomTo: (zoom: number, originClient?: { x: number; y: number }) => void
  rotateBy: (delta: number) => void
  resetView: () => void
  setView: (next: Partial<PaperViewSnapshot>) => void
  /** Zoom the in-flight pinch has reached. Falls back to the committed camera. */
  liveZoom: () => number
  /**
   * The current note came back with a remembered camera. False on a first
   * open — memory written while the note is loading does not count.
   */
  recalled: boolean
  /** Where this pane remembers its camera; the second pane and a window of its own each have their own place. */
  memoryKey: string
}

/**
 * The camera's controls without its state. Identity never changes while the
 * host lives, so a consumer can hold it without re-rendering on every zoom
 * step; the current snapshot comes from `getView`, changes from `subscribe`.
 */
export type PaperViewController = Pick<PaperViewApi, 'zoomBy' | 'zoomTo' | 'rotateBy' | 'resetView' | 'setView' | 'liveZoom'> & {
  getView: () => PaperViewSnapshot
  subscribe: (listener: (view: PaperViewSnapshot) => void) => () => void
  /**
   * The zoom on screen, frame by frame: called after every preview frame of a
   * wheel or pinch zoom (`preview` true, the sheet is a compositor scale of
   * the committed camera; `settleMs` is how long the preview waits for a next
   * step before it commits) and once when the gesture ends (`preview` false).
   * The committed camera still comes through `subscribe`.
   */
  subscribeLiveZoom: (listener: PaperLiveZoomListener) => () => void
}

export type PaperLiveZoomListener = (zoom: number, preview: boolean, settleMs: number) => void

/** Longest the sheet stays hidden while the remembered camera is applied. */
const PAPER_VIEW_REVEAL_CAP_MS = 450
/** How long a freshly opened note keeps its top text line in place while the editor measures. */
const PAPER_OPEN_TEXT_HOLD_MS = 1500

const PaperViewContext = createContext<PaperViewApi | null>(null)
const PaperViewControllerContext = createContext<PaperViewController | null>(null)

/** Camera state and controls; re-renders the consumer on every camera change. */
export const usePaperView = () => useContext(PaperViewContext)

/**
 * Controls only. Heavy consumers (the ink board) use this so a wheel zoom
 * does not rebuild their whole tree per step; they follow the camera through
 * `subscribe` and refs instead.
 */
export const usePaperViewController = () => useContext(PaperViewControllerContext)

/**
 * The zoom percentage as the screen shows it. It follows a pinch or wheel
 * zoom frame by frame; the camera itself is only committed once the gesture
 * rests, and a label that waited for that trailed the picture by half a second.
 * The text is written straight into the span, in the frame that scales the
 * sheet: no React render per frame, here or in the host.
 */
export function PaperZoomPercent({ controller, zoom }: { controller: PaperViewController | null; zoom: number }) {
  const spanRef = useRef<HTMLSpanElement | null>(null)
  const write = useCallback((value: number) => {
    const span = spanRef.current
    const text = `${Math.round(value * 100)}\u00a0%`
    if (span && span.textContent !== text) span.textContent = text
  }, [])
  // The host's zoom state changed: show the zoom on screen now, which is the
  // preview's while a gesture runs.
  useLayoutEffect(() => {
    write(controller ? controller.liveZoom() : zoom)
  }, [controller, write, zoom])
  useEffect(() => {
    if (!controller) return
    const unsubscribeLive = controller.subscribeLiveZoom((next) => write(next))
    const unsubscribe = controller.subscribe((view) => write(view.zoom))
    return () => {
      unsubscribeLive()
      unsubscribe()
    }
  }, [controller, write])
  return <span ref={spanRef} className="paper-zoom-percent" />
}

type PaperViewProps = {
  children: ReactNode
  className?: string
  /** Reset view when this identity changes (usually the note path). */
  viewKey?: string
  /** The note itself, when `viewKey` can change with its path: the view is reset by this one then. */
  noteName?: string
  showHud?: boolean
  /** The toolbar of the note has the zoom (a PDF): the floating control only turns the sheet. */
  hudTurnsOnly?: boolean
  /** Split view: the app tracks which pane the user last touched. */
  onPointerDownCapture?: () => void
  onFocusCapture?: () => void
  /**
   * The camera this pane drives. Defaults to the shared store the main note,
   * ink board and settings use; a second pane passes its own so its zoom stays
   * its own. Must not change while the pane lives.
   */
  store?: PaperViewStore
  /**
   * Electron pinch (`zoom-changed`) and the window-wide Ctrl+/- / Ctrl+0 keys
   * land on this pane. In a split the app points them at the focused pane.
   */
  globalShortcuts?: boolean
  /** One-finger swipe from the left or right screen edge steps through notes. */
  onEdgeSwipe?: (direction: 'back' | 'forward') => void
  /**
   * Zoom a note without a remembered view opens at, from the pane width (the
   * split pane's fit). Applied before the open camera, so the pane's first
   * frame already shows it.
   */
  openZoom?: (paneWidth: number) => number
}

const WHEEL_ARM_MS = 200
const SCROLL_KEYS = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp', 'Home', 'End', ' '])
/** A scroll key pressed in the sheet: the editor and the browser scroll some frames later, smoothly. */
const KEY_TRAVEL_MS = 600

/** How long a non-cancelable ctrl+wheel notch waits for Chromium's own scroll before it zooms (see zoomAfterStrayScroll). */
const STRAY_SCROLL_WAIT_MS = 120

export function PaperView({ children, className = '', viewKey, noteName = viewKey, showHud = true, hudTurnsOnly = false, onPointerDownCapture, onFocusCapture, store = sharedPaperViewStore, globalShortcuts = true, onEdgeSwipe, openZoom }: PaperViewProps) {
  const openZoomRef = useRef(openZoom)
  openZoomRef.current = openZoom
  const noteViewRef = useRef<HTMLDivElement>(null)
  const storeRef = useRef(store)
  storeRef.current = store
  const viewRef = useRef(store.read())
  const lastWheelZoomAtRef = useRef(0)
  const lastPanWheelAtRef = useRef(0)
  const lastZoomOriginRef = useRef<{ x: number; y: number } | null>(null)
  const zoomGestureRef = useRef<PaperZoomGesture | null>(null)
  const zoomGestureTimerRef = useRef(0)
  const zoomGestureCommitFrameRef = useRef(0)
  /** Quiet time before the preview commits: shorter for a trackpad pinch. */
  const zoomGestureSettleMsRef = useRef(PAPER_ZOOM_GESTURE_SETTLE_MS)
  /** While set, scroll listeners must not measure the sheet. Stay-put already does. */
  const zoomGestureActiveRef = useRef(false)
  const zoomPlaneRef = useRef<HTMLElement | null>(null)
  /** Keeps the text under the origin in place from the first preview frame to after the commit. */
  const zoomContentGuardRef = useRef<PaperContentGuard | null>(null)
  const noteTextRef = useRef<HTMLElement | null>(null)
  const noteTextMissRef = useRef(false)
  const commitZoomGestureRef = useRef(() => {})
  /** Wheel steps that still wait for their frame become part of the zoom now. */
  const flushPendingZoomRef = useRef(() => {})
  const liveZoomListenersRef = useRef(new Set<PaperLiveZoomListener>())
  const notifyLiveZoomRef = useRef((zoom: number, preview: boolean, settleMs = 0) => {
    for (const listener of [...liveZoomListenersRef.current]) listener(zoom, preview, settleMs)
  })
  const cancelZoomGestureRef = useRef(() => {})
  const pushZoomGestureRef = useRef<(factor: number, origin: { x: number; y: number }) => void>(() => {})
  const onEdgeSwipeRef = useRef(onEdgeSwipe)
  onEdgeSwipeRef.current = onEdgeSwipe
  // Set by a user zoom/rotate/reset immediately before the store write. PDF
  // fit calls zoomTo and must not set this — that zoom is not the user's.
  const userAdjustedRef = useRef(false)
  const settleSidewaysRef = useRef(() => {})
  const [view, setViewState] = useState(store.read)
  const [recalled, setRecalled] = useState(false)

  const paint = useCallback((next: PaperViewSnapshot) => {
    viewRef.current = next
    setViewState(next)
    const noteView = noteViewRef.current
    const paper = noteView?.querySelector<HTMLElement>('.unified-paper') ?? null
    applyPaperViewToElements(paper, noteView, next)
  }, [])

  const apply = useCallback((next: PaperViewSnapshot) => {
    storeRef.current.write(next)
  }, [])

  // Layout effects, before the open below: a zoom written while the pane
  // mounts (its fit, openZoom) is on the sheet, and under its camera, in the
  // pane's first frame instead of one frame later.
  useLayoutEffect(() => store.subscribe(paint), [paint, store])

  /** Where the camera of the note on the screen is remembered. */
  const memoryRef = useRef({ key: paperViewMemoryKey(viewKey) })

  useLayoutEffect(() => {
    paint(store.read())
  }, [paint, store])

  // Layout effects: a note opened after an async read would otherwise paint
  // one frame at 100% / scroll 0 before the remembered camera lands.
  useLayoutEffect(() => {
    // Only when the note identity changes. Toggling the HUD (pen vs keyboard)
    // must keep the same sheet zoom so ruling, ink and text stay one. A note
    // that was open before comes back at its remembered zoom.
    // The plane element survives a note switch. An in-flight pinch must not
    // commit its CSS zoom onto the note that just opened.
    cancelZoomGestureRef.current()
    const paneWidth = noteViewRef.current?.clientWidth ?? 0
    const remembered = recallPaperViewForWidth(loadPaperViewMemory(), paperViewMemoryKey(viewKey), paneWidth)
    setRecalled(remembered !== null)
    const view = paperViewFromMemory(remembered)
    const fitted = !remembered && paneWidth > 0 ? openZoomRef.current?.(paneWidth) : undefined
    storeRef.current.write(fitted && Number.isFinite(fitted) && fitted > 0 ? { ...view, zoom: fitted } : view)
  }, [noteName])

  useLayoutEffect(() => {
    const scroller = noteViewRef.current
    if (!scroller) return
    const memory = { key: paperViewMemoryKey(viewKey) }
    memoryRef.current = memory
    const remembered = memory.key ? recallPaperViewForWidth(loadPaperViewMemory(), memory.key, scroller.clientWidth) : null
    let lastProgrammatic: { scrollLeft: number; scrollTop: number } | null = null
    let userInteracted = false
    let saveTimer = 0
    let restoring = false
    let alive = true
    // Wheel, scrollbar, zoom and scroll keys. A click alone is not a pan.
    let userOwned = false
    let gaveUp = false
    let pointerHeld = false
    // A touch pan: the browser cancels the pointer events once it starts to scroll, so the finger is tracked by its
    // touch events, and the momentum after it lifted still belongs to the pan. Taps never count.
    let touchHeld = false
    let touchPanned = false
    let touchStartAt: { x: number; y: number } | null = null
    let touchMomentumUntil = 0
    let scrollArm = false
    noteTextRef.current = null
    noteTextMissRef.current = false
    const readNoteText = () => {
      const cached = noteTextRef.current
      if (cached?.isConnected) return cached
      if (noteTextMissRef.current) return null
      const found = scroller.querySelector<HTMLElement>(NOTE_TEXT_SELECTOR)
      if (found) noteTextRef.current = found
      else if (!scroller.querySelector(NOTE_EDITOR_SELECTOR)) noteTextMissRef.current = true
      return found
    }
    // Set for one turn by a wheel, key, click, or scrollbar. A later layout
    // scroll must not inherit it.
    let gestureArm = 0
    let gestureTimer = 0
    // Where the user sent the camera, while it is on its way (a PDF page turned by key, button or number).
    let travel: { until: number; arrive?: () => void } | null = null
    const travelling = () => travel !== null && performance.now() < travel.until
    userAdjustedRef.current = false
    const ownCamera = () => {
      userOwned = true
      gaveUp = false
    }
    const claimUserCamera = () => {
      ownCamera()
      userInteracted = true
    }
    const armGesture = (holdMs = 0) => {
      gestureArm = 1
      if (gestureTimer) window.clearTimeout(gestureTimer)
      gestureTimer = window.setTimeout(() => {
        gestureTimer = 0
        gestureArm = 0
      }, holdMs)
    }
    const rememberedSpotReachable = () => (
      !remembered
      || !lastProgrammatic
      || paperCameraLanded(scroller, lastProgrammatic)
      || paperScrollerCanReach(scroller, lastProgrammatic)
    )
    // Measured while this note's sheet is still in the DOM. The effect cleanup
    // runs after React swapped in the next note, so it must not measure then.
    let latestEntry: Omit<PaperViewMemoryEntry, 'at'> | null = null
    // The zoom the page was given without the user, so the only one a fit mark can stand for: the PDF takes its mark away
    // with the next render, and a zoom saved before that would be fitted again the next time.
    let fittedZoom = viewRef.current.zoom
    const writePage = () => (
      scroller.querySelector<HTMLElement>('.unified-paper')
      ?? scroller.querySelector<HTMLElement>('.paper-sheet-plane')
    )
    const scrollTo = (next: { scrollLeft: number; scrollTop: number }) => {
      lastProgrammatic = next
      if (Math.abs(scroller.scrollLeft - next.scrollLeft) >= 0.5) scroller.scrollLeft = next.scrollLeft
      if (Math.abs(scroller.scrollTop - next.scrollTop) >= 0.5) scroller.scrollTop = next.scrollTop
    }
    const measureEntry = () => {
      const page = writePage()
      if (!page) return null
      const pageRect = page.getBoundingClientRect()
      if (pageRect.width < 1 || pageRect.height < 1) return null
      const view = viewRef.current
      const scrollerRect = scroller.getBoundingClientRect()
      const zoom = Math.max(0.01, view.zoom)
      const centre = paperCentreFromCamera(scroller, scrollerRect, pageRect, view.zoom)
      const anchor = findPaperTextAnchorProvider(scroller)?.anchorAtClientY(scrollerRect.top) ?? null
      const fit = Math.abs(view.zoom - fittedZoom) <= 0.006 ? paperViewFitOf(scroller.getAttribute(PAPER_VIEW_FIT_ATTR)) : null
      latestEntry = {
        zoom: view.zoom,
        rotation: view.rotation,
        ...centre,
        pageWidth: Math.round((pageRect.width / zoom) * 100) / 100,
        pageHeight: Math.round((pageRect.height / zoom) * 100) / 100,
        viewWidth: Math.round(scroller.clientWidth),
        ...(scroller.querySelector(PDF_PAGE_COLUMN_SELECTOR) ? { topY: (scrollerRect.top - pageRect.top) / zoom } : {}),
        ...(anchor ? { anchor } : {}),
        ...(fit ? { fit } : {}),
      }
      return latestEntry
    }
    const persist = (entry: Omit<PaperViewMemoryEntry, 'at'> | null) => {
      if (!memory.key || !entry) return
      savePaperViewMemory(rememberPaperView(loadPaperViewMemory(), memory.key, entry))
    }
    const saveNow = () => {
      if (saveTimer) {
        window.clearTimeout(saveTimer)
        saveTimer = 0
      }
      // A sheet that is still too short to reach the saved spot, or a layout
      // scroll after open, would record the top of the page over the camera
      // the user left. Quit also remeasures a scroller that has already
      // collapsed — keep the entry captured while this sheet was on screen.
      if (gaveUp && !userOwned) return
      if (!userOwned && remembered && !paperCameraLanded(scroller, lastProgrammatic)) return
      if (!userOwned) return
      // Measure when the pan has stopped. Doing it on every scroll event
      // forced a layout in the middle of the compositor scroll.
      // Zoomed while the remembered spot is still being restored: what is on screen is a half-restored place. The spot stays
      // the remembered one, with the new zoom (`latestEntry`, set by the zoom).
      if (remembered && restoring && !userInteracted && latestEntry) {
        persist(latestEntry)
        return
      }
      persist(measureEntry() ?? latestEntry)
    }
    const scheduleSave = () => {
      if (!memory.key || !alive) return
      if (saveTimer) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(saveNow, 220)
    }
    const cameraBody = (entry: Omit<PaperViewMemoryEntry, 'at'> & { at?: number }) => {
      const rest = { ...entry }
      delete rest.at
      return rest
    }
    // Remembered camera: put the same paper point back under the viewport
    // centre. Layout is still settling (lazy editor, PDF page ratios), so the
    // camera is re-applied on every plane resize until the user takes over
    // or the saved spot is actually on screen.
    let restoreFrame = 0
    const restoreRemembered = () => {
      if (!remembered) return false
      const page = writePage()
      if (!page) return false
      const pageRect = page.getBoundingClientRect()
      if (pageRect.width < 1 || pageRect.height < 1) return false
      const zoom = Math.max(0.01, viewRef.current.zoom)
      const scrollerRect = scroller.getBoundingClientRect()
      const centre = scaledPaperCentre(remembered, pageRect.width / zoom, Boolean(scroller.querySelector('.pdf-note-view')))
      const camera = cameraForPaperCentre(scroller, scrollerRect, pageRect, zoom, centre)
      // Typed text: the line that was under the viewport edge wins over the
      // pixel centre — the editor's height estimate for unrendered lines is
      // still moving while it measures.
      const anchorY = remembered.anchor
        ? findPaperTextAnchorProvider(scroller)?.clientYForAnchor(remembered.anchor) ?? null
        : null
      if (anchorY !== null && Number.isFinite(anchorY)) {
        camera.scrollTop = scrollTopForAnchorClientY(scroller, scrollerRect, anchorY)
      }
      // The left edge was on screen when the camera was saved: a window of another width does not cut it off.
      if (remembered.viewWidth && remembered.centreX * zoom <= remembered.viewWidth / 2 + 1 && !remembered.rotation
        && pageRect.width > scroller.clientWidth + 1 && !scroller.querySelector('.pdf-note-view')) {
        const start = pageStartScrollLeft(scroller, scrollerRect.left, pageRect) ?? scroller.scrollLeft
        camera.scrollLeft = Math.abs(remembered.viewWidth - scroller.clientWidth) > 1 ? start : Math.min(camera.scrollLeft, start)
      }
      scrollTo(camera)
      // A sheet that fits the pane never rests scrolled sideways: the remembered
      // spot may come from a pane of another width, and the scroll room around
      // the sheet would leave its text cut off at the left edge.
      if (!scroller.querySelector(PDF_PAGE_COLUMN_SELECTOR)) {
        const fitted = centredScrollLeftForPage(scroller, scroller.getBoundingClientRect().left, page.getBoundingClientRect())
        if (Math.abs(fitted - scroller.scrollLeft) >= 0.5) scrollTo({ scrollLeft: fitted, scrollTop: scroller.scrollTop })
      }
      // A PDF column narrower than the window stays in the middle. The saved
      // horizontal spot is the wide plane, which would leave the sheet on one side.
      const pdfColumn = scroller.querySelector<HTMLElement>(PDF_PAGE_COLUMN_SELECTOR)
      if (pdfColumn) {
        const left = centredScrollLeftForPage(scroller, scrollerRect.left, pdfColumn.getBoundingClientRect())
        if (Math.abs(left - scroller.scrollLeft) >= 0.5) scrollTo({ scrollLeft: left, scrollTop: scroller.scrollTop })
        // In a pane of another width the line at the top stays, as when a pane is made wider or narrower; the same middle would
        // be further down in a wide pane, and with empty room above the first page in a narrow one.
        if (remembered.viewWidth && Math.abs(remembered.viewWidth - scroller.clientWidth) > 1) {
          const paper = page.getBoundingClientRect()
          const scale = zoom * (remembered.pageWidth ? paper.width / zoom / remembered.pageWidth : 1)
          const held = remembered.topY === undefined ? scroller.scrollTop : scroller.scrollTop + paper.top + remembered.topY * scale - scrollerRect.top
          if (Math.abs(held - scroller.scrollTop) >= 0.5) scrollTo({ scrollLeft: scroller.scrollLeft, scrollTop: Math.max(0, held) })
          const first = pdfColumn.querySelector<HTMLElement>('[data-pdf-page="1"]')
          const top = first ? pdfScrollTopWithoutGap(scroller, scrollerRect.top, first.getBoundingClientRect()) : scroller.scrollTop
          if (Math.abs(top - scroller.scrollTop) >= 0.5) scrollTo({ scrollLeft: scroller.scrollLeft, scrollTop: top })
        }
      }
      return true
    }
    let flingFrames = 0
    let flingId = 0
    let scrollLayoutFrame = 0
    // The plane lives for this note. Reading its class is not a layout.
    const gesturePlane = scroller.querySelector<HTMLElement>('.paper-sheet-plane')
    let editorMissing = false
    const holdFling = () => {
      const tick = tickPaperViewportEditorScrollHold(scroller, flingFrames)
      flingFrames = tick.remainingFrames
      flingId = flingFrames > 0 ? window.requestAnimationFrame(holdFling) : 0
    }
    const sealEditorOnce = () => {
      if (paperEditorScrollSealed(scroller) || editorMissing) return
      const editor = scroller.querySelector<HTMLElement>('.markdown-editor, .cm-scroller')
      if (!editor) {
        editorMissing = true
        return
      }
      const captured = captureGhostTextAroundLock(scroller, editor)
      const now = Date.now()
      if (captured.slip.slip) {
        recordTextMotionDiagnostic(buildTextMotionDiagnosticEvent({
          at: now,
          ...ghostTextDiagnosticFields(captured.before, captured.slip),
        }), now)
      }
      if (captured.back.back) {
        recordTextMotionDiagnostic(buildTextMotionDiagnosticEvent({
          at: now + 1,
          ...ghostTextDiagnosticFields(captured.after, captured.back),
        }), now + 1)
      }
      // The seal freezes nested scroll. Repeating it for 16 frames after
      // every wheel tick kept the main thread busy for the whole pan.
      if (paperEditorScrollSealed(scroller)) return
      flingFrames = PAPER_EDITOR_FLING_HOLD_FRAMES
      if (!flingId) flingId = window.requestAnimationFrame(holdFling)
    }
    const runScrollLayout = () => {
      scrollLayoutFrame = 0
      if (zoomGestureActiveRef.current || gesturePlane?.classList.contains('is-zoom-gesture')) return
      const plane = gesturePlane
        ?? scroller.querySelector<HTMLElement>('.unified-paper')
      // At 100% the browser's scroll range matches the sheet. A zoomed sheet,
      // and a PDF page narrower than the window, still get one clamp per frame.
      if (!sheetRecentres()) return
      clampPaperScrollerToZoomedSheet(scroller, plane)
      syncPaperCentreHold(scroller, plane, true, pointerHeld)
    }
    const sheetRecentres = () => (
      Math.abs(viewRef.current.zoom - 1) >= 0.001 || scroller.classList.contains('is-pdf-note')
    )
    // The sideways hold follows the zoom, the window and the page's own size,
    // so it is in place before the first pan and gone once the page is wider.
    let centreHoldFrame = 0
    let centreHoldObserver: ResizeObserver | null = null
    const scheduleCentreHold = () => {
      if (centreHoldFrame) return
      centreHoldFrame = window.requestAnimationFrame(() => {
        centreHoldFrame = 0
        // A pinch preview keeps the hold of the zoom it started from.
        if (zoomGestureActiveRef.current || gesturePlane?.classList.contains('is-zoom-gesture')) return
        const page = scroller.querySelector<HTMLElement>(PDF_PAGE_COLUMN_SELECTOR)
        if (page) centreHoldObserver?.observe(page)
        syncPaperCentreHold(scroller, gesturePlane ?? scroller.querySelector<HTMLElement>('.unified-paper'), sheetRecentres(), pointerHeld)
        settleSidewaysRef.current()
      })
    }
    const clampScroll = () => {
      // A zoom preview does not scroll. Stay-put then writes scroll several
      // times; measuring the sheet on each write is the hitch at the end of
      // the gesture. The preview class is set before the pinch pan, so this
      // frame does not measure either. Claiming the camera does not need
      // those rectangles.
      if (zoomGestureActiveRef.current || gesturePlane?.classList.contains('is-zoom-gesture')) {
        const fromGesture = travelling() || userAdjustedRef.current || gestureArm > 0 || ((pointerHeld || touchHeld || performance.now() < touchMomentumUntil) && scrollArm)
        if (userAdjustedRef.current) userAdjustedRef.current = false
        if (gestureArm > 0) gestureArm = 0
        if (fromGesture) claimUserCamera()
        return
      }
      sealEditorOnce()
      const fromGesture = travelling() || userAdjustedRef.current || gestureArm > 0 || ((pointerHeld || touchHeld || performance.now() < touchMomentumUntil) && scrollArm)
      if (userAdjustedRef.current) userAdjustedRef.current = false
      if (gestureArm > 0) gestureArm = 0
      // Scrollbar and touch pan: the button is still down on a later frame.
      // The scroll on the pointerdown turn itself is focus or layout, unless
      // it came from the scrollbar (armed in markInteraction).
      // A short page cannot show the saved spot yet. Scrolling still has to
      // stick — the clamp is the bottom, and putting it back trapped the
      // sheet there until a pen stroke grew the page. Do not store that clamp.
      const taken = paperGestureTakesCamera({
        fromGesture,
        spotReachable: rememberedSpotReachable(),
      })
      if (taken.stopRestore) userInteracted = true
      if (taken.saveCamera) claimUserCamera()
      if (restoring && !userInteracted) {
        // Layout is still settling: the camera is not the user's yet, so it
        // must not overwrite the remembered one. Another scroller (browser
        // clamp, editor measure, PDF page-into-view) that moved it gets undone
        // next frame.
        if (!isProgrammaticScroll(scroller, lastProgrammatic) && !restoreFrame) {
          restoreFrame = window.requestAnimationFrame(() => {
            restoreFrame = 0
            if (restoring && !userInteracted) restoreRemembered()
          })
        }
        return
      }
      if (sheetRecentres() && !scrollLayoutFrame) scrollLayoutFrame = window.requestAnimationFrame(runScrollLayout)
      keepPaperTextOnCameraMove(
        { note: paperNoteTextOf(scroller), anchorX: scroller.scrollLeft, anchorY: scroller.scrollTop },
        { kind: 'pan', scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop },
        { scroller, text: readNoteText() },
      )
      // Layout and focus scrolls are not the user's camera — not even after
      // a real pan, or the next open would restore the jump.
      if (!fromGesture || !userOwned) return
      scheduleSave()
    }
    scroller.addEventListener('scroll', clampScroll, { passive: true })
    // A find match revealed by the PDF find bar: the camera the user is looking at now, not a layout scroll. Without
    // this the note remembers the last wheel or key camera and a reopen lands on another page.
    const cameraMovedOnPurpose = () => {
      claimUserCamera()
      // Measured now, not only when the debounced save fires: a tab closed within that delay leaves the unmount path
      // with the camera measured before this move, and the note reopens at the old spot.
      measureEntry()
      scheduleSave()
    }
    scroller.addEventListener(PAPER_CAMERA_MOVED_EVENT, cameraMovedOnPurpose)
    // The scrolls of the way come on later frames than the key or the click: without this the page turned to last was not
    // remembered, and the note reopened one page before it or where it was opened.
    const cameraTravels = (event: Event) => {
      claimUserCamera()
      travel = { until: performance.now() + PAPER_CAMERA_TRAVEL_MS, arrive: (event as CustomEvent<{ arrive?: () => void }>).detail?.arrive }
    }
    scroller.addEventListener(PAPER_CAMERA_TRAVELS_EVENT, cameraTravels)
    // The user takes the camera over with any input — also outside the
    // scroller: an outline jump or a search hit right after opening must not be
    // undone as a "foreign" scroll. The listeners attach after the pointerdown
    // that switched the note, so the switch itself never counts. A click before
    // the saved spot is on screen is not a pan and must not be stored.
    const markInteraction = (event: Event) => {
      pointerHeld = true
      scrollArm = false
      window.requestAnimationFrame(() => { scrollArm = true })
      // The scrollbar is the scroller itself. A track click scrolls once, on
      // this turn, before the arming frame — and that spot is where the user left.
      if (event.target === scroller) { travel = null; armGesture() }
      if (!restoring || paperCameraLanded(scroller, lastProgrammatic)) userInteracted = true
    }
    const releasePointer = () => { pointerHeld = false }
    const markTouchStart = (event: TouchEvent) => {
      const point = event.touches[0]
      touchStartAt = point ? { x: point.clientX, y: point.clientY } : null
      touchPanned = false
      touchHeld = true
      markInteraction(event)
    }
    const markTouchMove = (event: TouchEvent) => {
      const point = event.touches[0]
      if (touchPanned || !touchStartAt || !point) return
      if (Math.hypot(point.clientX - touchStartAt.x, point.clientY - touchStartAt.y) > 8) { touchPanned = true; travel = null }
    }
    const markTouchEnd = () => {
      touchHeld = false
      touchStartAt = null
      if (touchPanned) touchMomentumUntil = performance.now() + 2500
      touchPanned = false
    }
    // The browser scrolls a wheel turn on the compositor and fires the scroll event on a later frame, after a zero-delay
    // timer has run: a turn armed for one task was never seen as the user's camera, so a note scrolled by the wheel
    // alone saved nothing and reopened at its old spot.
    const markWheel = () => { travel = null; armGesture(WHEEL_ARM_MS) }
    const markClick = () => { armGesture() }
    const markKeyInteraction = (event: KeyboardEvent) => {
      const scrolls = SCROLL_KEYS.has(event.key)
      // A key that goes to this sheet (or to nothing: the browser scrolls the sheet then) scrolls it on later frames, and goes on as long as it is held.
      const travels = () => {
        if (scrolls && event.target instanceof Node && (event.target === document.body || scroller.contains(event.target))) travel = { until: performance.now() + KEY_TRAVEL_MS }
      }
      if (!isPaperViewTakeoverKey(event)) {
        if (event.repeat && userInteracted && !event.ctrlKey && !event.metaKey) travels()
        return
      }
      userInteracted = true
      if (scrolls) armGesture()
      travels()
    }
    scroller.addEventListener('wheel', markWheel, { passive: true })
    window.addEventListener('click', markClick, true)
    window.addEventListener('pointerdown', markInteraction, { passive: true, capture: true })
    window.addEventListener('pointerup', releasePointer, { passive: true, capture: true })
    window.addEventListener('pointercancel', releasePointer, { passive: true, capture: true })
    window.addEventListener('touchstart', markTouchStart, { passive: true, capture: true })
    window.addEventListener('touchmove', markTouchMove, { passive: true, capture: true })
    window.addEventListener('touchend', markTouchEnd, { passive: true, capture: true })
    window.addEventListener('touchcancel', markTouchEnd, { passive: true, capture: true })
    window.addEventListener('keydown', markKeyInteraction, true)
    const applyOpenCamera = (force = false) => {
      const plane = scroller.querySelector<HTMLElement>('.paper-sheet-plane')
      const paper = scroller.querySelector<HTMLElement>('.unified-paper')
      let room = Number.parseFloat(plane?.style.getPropertyValue('--paper-scroll-room') || '') || SCROLL_ROOM
      let pageWidth = paper?.offsetWidth || Math.max(0, (plane?.offsetWidth || 0) - room * 2)
      let pageHeight = paper?.offsetHeight || Math.max(0, (plane?.offsetHeight || 0) - room * 2)
      if (paper && plane && Math.abs(viewRef.current.zoom - 1) > 0.001) {
        // A pane that opens at its fit zoom (openZoom): the sheet, its room and
        // the scroll offsets are all screen px there.
        const paperBox = paper.getBoundingClientRect()
        const planeBox = plane.getBoundingClientRect()
        pageWidth = paperBox.width
        pageHeight = paperBox.height
        room = Math.max(0, paperBox.left - planeBox.left)
      }
      // The scroller element is reused. The previous note's offset is not
      // this note's camera, and a non-zero scroll makes the helper refuse —
      // a shorter note stayed clamped to the bottom. The retry still reads
      // the live offset so a scroll in that frame is kept.
      const camera = pdfOpenCameraFromScroller({
        scrollLeft: force ? 0 : scroller.scrollLeft,
        scrollTop: force ? 0 : scroller.scrollTop,
        scrollWidth: scroller.scrollWidth,
        scrollHeight: scroller.scrollHeight,
        clientWidth: scroller.clientWidth,
        clientHeight: scroller.clientHeight,
        pageWidth,
        pageHeight,
        room,
      })
      if (!camera) return false
      // A sheet wider than the window opens at its left edge: in the middle, the first letters of every line are cut off.
      const wide = pageWidth > scroller.clientWidth + 1 && !scroller.querySelector('.pdf-note-view')
      scrollTo({ scrollLeft: wide ? room : camera.x, scrollTop: camera.y })
      return true
    }
    let openCameraId = 0
    // A note opened without a remembered camera keeps the text line at the
    // top of the viewport where it first showed. The editor only estimates
    // the height of lines it has not drawn; a long note opened in its middle
    // moved by a paragraph or two when it measured them a moment later.
    let openTextObserver: ResizeObserver | null = null
    let openTextTimer = 0
    const stopOpenText = () => {
      openTextObserver?.disconnect()
      openTextObserver = null
      if (openTextTimer) {
        window.clearTimeout(openTextTimer)
        openTextTimer = 0
      }
    }
    const holdOpenText = () => {
      if (userInteracted || typeof ResizeObserver !== 'function') return
      const provider = findPaperTextAnchorProvider(scroller)
      const text = readNoteText()
      if (!provider || !text) return
      // The first line actually drawn: above it the editor may still show a
      // gap of estimated height.
      const top = scroller.getBoundingClientRect().top
      let lineY = top
      for (const line of text.querySelectorAll<HTMLElement>('.cm-line')) {
        const rect = line.getBoundingClientRect()
        if (rect.bottom > top) {
          lineY = Math.max(top, rect.top)
          break
        }
      }
      const anchor = provider.anchorAtClientY(lineY)
      const anchorY = anchor ? provider.clientYForAnchor(anchor) : null
      if (!anchor || anchorY === null || !Number.isFinite(anchorY)) return
      // Runs after layout and before paint: the corrected frame is the first one shown.
      openTextObserver = new ResizeObserver(() => {
        if (userInteracted || userOwned) {
          stopOpenText()
          return
        }
        const nowY = provider.clientYForAnchor(anchor)
        if (nowY === null || !Number.isFinite(nowY) || Math.abs(nowY - anchorY) < 1) return
        scrollTo({ scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop + nowY - anchorY })
      })
      openTextObserver.observe(text)
      openTextTimer = window.setTimeout(stopOpenText, PAPER_OPEN_TEXT_HOLD_MS)
    }
    let restoreObserver: ResizeObserver | null = null
    let restoreTimer = 0
    const restoreStartedAt = performance.now()
    // Hide the sheet until the remembered camera has landed, so the note
    // never shows at scroll 0 and then jumps. Capped so a spot that cannot be
    // reached (shorter page) never leaves the note invisible.
    let revealTimer = 0
    const reveal = () => {
      if (revealTimer) {
        window.clearTimeout(revealTimer)
        revealTimer = 0
      }
      delete scroller.dataset.cameraRestoring
    }
    const stopRestoring = () => {
      reveal()
      restoring = false
      restoreObserver?.disconnect()
      restoreObserver = null
      if (restoreTimer) {
        window.clearTimeout(restoreTimer)
        restoreTimer = 0
      }
    }
    const stillRestoring = (now = performance.now()) => (
      !userInteracted && (
        shouldKeepRestoringPaperView({ startedAt: restoreStartedAt, now, userInteracted })
        || shouldExtendPaperViewRestore({
          startedAt: restoreStartedAt,
          now,
          userInteracted,
          landed: paperCameraLanded(scroller, lastProgrammatic),
        })
      )
    )
    const finishRestore = () => {
      const landed = paperCameraLanded(scroller, lastProgrammatic)
      stopRestoring()
      if (landed) measureEntry()
      else if (!userOwned) gaveUp = true
    }
    if (remembered) {
      restoring = true
      scroller.dataset.cameraRestoring = '1'
      revealTimer = window.setTimeout(reveal, PAPER_VIEW_REVEAL_CAP_MS)
      restoreRemembered()
      // The editor measures its first line heights a frame or two after
      // mount and the ink layer resizes the sheet: re-apply on the first
      // frames regardless of whether a resize was observed.
      let warmFrames = PAPER_VIEW_RESTORE_WARM_FRAMES
      const warm = () => {
        openCameraId = 0
        if (!restoring || userInteracted) return
        restoreRemembered()
        if (paperCameraLanded(scroller, lastProgrammatic)) reveal()
        warmFrames -= 1
        if (warmFrames > 0) openCameraId = window.requestAnimationFrame(warm)
      }
      openCameraId = window.requestAnimationFrame(warm)
      const plane = scroller.querySelector<HTMLElement>('.paper-sheet-plane')
      if (plane && typeof ResizeObserver === 'function') {
        restoreObserver = new ResizeObserver(() => {
          if (!stillRestoring()) {
            finishRestore()
            return
          }
          restoreRemembered()
        })
        restoreObserver.observe(plane)
      }
      const considerRestored = () => {
        restoreTimer = 0
        if (!restoring) return
        if (stillRestoring() && !paperCameraLanded(scroller, lastProgrammatic)) {
          restoreRemembered()
          restoreTimer = window.setTimeout(considerRestored, 280)
          return
        }
        finishRestore()
      }
      restoreTimer = window.setTimeout(considerRestored, PAPER_VIEW_RESTORE_SETTLE_MS)
    } else {
      applyOpenCamera(true)
      const openZoom = viewRef.current.zoom
      // This runs in the commit that swaps the note's text in. The sheet
      // still carries the last note's page box until the new ink layer
      // mounts in the follow-up commit of the same task, so the camera above
      // can be the previous page's (a short note then opened scrolled to its
      // empty bottom, a narrow one shifted sideways). Place it again before
      // the first frame paints, from the sheet that frame shows. A zoom set
      // in between (the split pane's fit) placed the camera itself.
      openCameraId = window.requestAnimationFrame(() => {
        openCameraId = 0
        if (Math.abs(viewRef.current.zoom - openZoom) < 0.001) {
          if (!userInteracted) applyOpenCamera(true)
        }
        clampScroll()
        holdOpenText()
      })
    }
    clampScroll()
    let lastColumn = { width: scroller.clientWidth, height: scroller.clientHeight }
    // The window before it became narrower, and how much of a wide sheet it hid on the left; `grew` since then.
    let wideColumn: { width: number; hidden: number } | null = null
    let columnGrew = 0
    let columnChangedAt = -Infinity
    /** After a new window size the start of the lines is where it was: nothing scrolled for the narrow window stays. */
    const settleSideways = () => {
      if (performance.now() - columnChangedAt > 1000 || pointerHeld || touchHeld || (restoring && !userInteracted)) return
      const page = writePage()
      if (!page || scroller.querySelector('.pdf-note-view')) return
      const box = page.getBoundingClientRect()
      if (!(box.width > 0)) return
      if (box.width <= scroller.clientWidth + 1) {
        if (Math.abs(viewRef.current.rotation) < 0.01) centrePageInViewportIfFits(scroller, gesturePlane)
      } else if (wideColumn && columnGrew > 0) {
        const hidden = scroller.getBoundingClientRect().left - box.left
        const next = hiddenPageStart(hidden, columnGrew, scroller.clientWidth, wideColumn)
        if (hidden - next >= 0.5) scrollTo({ scrollLeft: scroller.scrollLeft - (hidden - next), scrollTop: scroller.scrollTop })
      }
      columnGrew = 0
      if (wideColumn && scroller.clientWidth >= wideColumn.width - 1) wideColumn = null
    }
    const pinColumnStayPut = () => {
      const nextColumn = { width: scroller.clientWidth, height: scroller.clientHeight }
      if (
        Math.abs(nextColumn.width - lastColumn.width) < 0.5
        && Math.abs(nextColumn.height - lastColumn.height) < 0.5
      ) return
      const widthChange = nextColumn.width - lastColumn.width
      if (Math.abs(widthChange) >= 0.5) {
        columnChangedAt = performance.now()
        if (widthChange > 0) columnGrew += widthChange
        else {
          columnGrew = 0
          const page = writePage()
          if (page) wideColumn ??= { width: lastColumn.width, hidden: Math.max(0, scroller.getBoundingClientRect().left - page.getBoundingClientRect().left) }
        }
        settleSidewaysRef.current = settleSideways
      }
      lastColumn = nextColumn
      if (restoring && !userInteracted) return
      pinPaperViewportAfterColumnResize(scroller, nextColumn, {
        paperX: 0,
        paperY: 0,
        camX: scroller.scrollLeft,
        camY: scroller.scrollTop,
        width: Math.max(1, scroller.scrollWidth),
        height: Math.max(1, scroller.scrollHeight),
        originX: 0,
        originY: 0,
        editorX: 0,
        editorY: 0,
      })
      lockPaperEditorScrollIfNeeded(scroller.querySelector('.markdown-editor, .cm-scroller'))
    }
    let columnObserver: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      columnObserver = new ResizeObserver(pinColumnStayPut)
      columnObserver.observe(scroller)
    }
    if (typeof ResizeObserver === 'function') {
      // After the column observer: a resized window is pinned, then centred.
      centreHoldObserver = new ResizeObserver(scheduleCentreHold)
      centreHoldObserver.observe(scroller)
      if (gesturePlane) centreHoldObserver.observe(gesturePlane)
      const paper = scroller.querySelector<HTMLElement>('.unified-paper')
      if (paper) centreHoldObserver.observe(paper)
    }
    const unsubscribeCentreHold = storeRef.current.subscribe(scheduleCentreHold)
    scheduleCentreHold()
    const unsubscribeZoom = storeRef.current.subscribe(() => {
      const view = viewRef.current
      if (!userAdjustedRef.current) {
        fittedZoom = view.zoom
        return
      }
      userAdjustedRef.current = false
      travel = null
      const last = latestEntry ?? remembered
      const base = last && Math.abs(view.zoom - fittedZoom) > 0.006 ? { ...last, fit: undefined } : last
      // Zoom before the saved spot fits: keep that spot and only store the
      // new zoom. Stopping the restore here would leave the short page on screen.
      if (base && !rememberedSpotReachable()) {
        latestEntry = { ...cameraBody(base), topY: undefined, zoom: view.zoom, rotation: view.rotation }
        ownCamera()
        scheduleSave()
        return
      }
      latestEntry = base
        ? { ...cameraBody(base), topY: undefined, zoom: view.zoom, rotation: view.rotation }
        : { zoom: view.zoom, rotation: view.rotation, centreX: 0, centreY: 0 }
      claimUserCamera()
      // The write happens before stay-put restores the anchor. Measure after
      // this stack so the centre is the one the user is actually looking at.
      queueMicrotask(() => {
        if (!alive) return
        measureEntry()
        scheduleSave()
      })
    })
    /** The note is left or the app closed on the way to a page: the page counts, not the spot between two pages. */
    const arriveNow = () => {
      if (!travelling()) return false
      travel?.arrive?.()
      travel = null
      return true
    }
    const unregisterFlush = registerPaperViewMemoryFlush(() => { arriveNow(); saveNow() })
    const unregisterSettle = registerPaperViewSettle(() => {
      flushPendingZoomRef.current()
      const zooming = zoomGestureRef.current !== null
      if (zooming) commitZoomGestureRef.current()
      if (arriveNow() || zooming || saveTimer) saveNow()
    })
    window.addEventListener('pagehide', saveNow)
    return () => {
      alive = false
      unregisterFlush()
      unregisterSettle()
      unsubscribeZoom()
      unsubscribeCentreHold()
      centreHoldObserver?.disconnect()
      if (centreHoldFrame) window.cancelAnimationFrame(centreHoldFrame)
      scroller.removeAttribute(PAPER_CENTRED_ATTR)
      scroller.removeAttribute(PAPER_KEPT_IN_PLACE_ATTR)
      window.removeEventListener('pagehide', saveNow)
      scroller.removeEventListener('scroll', clampScroll)
      scroller.removeEventListener(PAPER_CAMERA_MOVED_EVENT, cameraMovedOnPurpose)
      scroller.removeEventListener(PAPER_CAMERA_TRAVELS_EVENT, cameraTravels)
      scroller.removeEventListener('wheel', markWheel)
      window.removeEventListener('click', markClick, true)
      window.removeEventListener('pointerdown', markInteraction, true)
      window.removeEventListener('pointerup', releasePointer, true)
      window.removeEventListener('pointercancel', releasePointer, true)
      window.removeEventListener('touchstart', markTouchStart, true)
      window.removeEventListener('touchmove', markTouchMove, true)
      window.removeEventListener('touchend', markTouchEnd, true)
      window.removeEventListener('touchcancel', markTouchEnd, true)
      window.removeEventListener('keydown', markKeyInteraction, true)
      columnObserver?.disconnect()
      if (flingId) window.cancelAnimationFrame(flingId)
      if (scrollLayoutFrame) window.cancelAnimationFrame(scrollLayoutFrame)
      if (openCameraId) window.cancelAnimationFrame(openCameraId)
      stopOpenText()
      if (restoreFrame) window.cancelAnimationFrame(restoreFrame)
      if (saveTimer) window.clearTimeout(saveTimer)
      if (gestureTimer) window.clearTimeout(gestureTimer)
      stopRestoring()
      // Leaving the note: remember the last camera measured on this note's sheet.
      // The DOM is already the next note, so this must not measure again.
      // A visit that only restored the stored camera leaves that entry as it is.
      if (userOwned) persist(latestEntry)
    }
  }, [noteName])
  // Renamed or moved: the camera stays, and is remembered under the new path from now on.
  useLayoutEffect(() => { memoryRef.current.key = paperViewMemoryKey(viewKey) }, [viewKey])

  const clearZoomGestureClock = () => {
    if (zoomGestureTimerRef.current) {
      window.clearTimeout(zoomGestureTimerRef.current)
      zoomGestureTimerRef.current = 0
    }
    if (zoomGestureCommitFrameRef.current) {
      window.cancelAnimationFrame(zoomGestureCommitFrameRef.current)
      zoomGestureCommitFrameRef.current = 0
    }
  }

  const liveZoom = useCallback(() => (
    zoomGestureRef.current?.zoom ?? viewRef.current.zoom
  ), [])

  const setView = useCallback((next: Partial<PaperViewSnapshot>) => {
    commitZoomGestureRef.current()
    userAdjustedRef.current = true
    const current = viewRef.current
    const zoom = clampViewZoom(next.zoom ?? current.zoom)
    const rotation = normalizeRotation(next.rotation ?? current.rotation)
    if (zoom !== current.zoom) {
      const scroller = noteViewRef.current
      const sheet = scroller?.querySelector<HTMLElement>('.paper-sheet-plane')
        ?? scroller?.querySelector<HTMLElement>('.unified-paper')
        ?? null
      applyPaperZoomStayPut(
        scroller,
        sheet,
        current,
        zoom,
        lastZoomOriginRef.current ?? undefined,
        (view) => apply({ ...view, rotation, pan: { x: 0, y: 0 } }),
      )
      return
    }
    apply({ zoom, rotation, pan: { x: 0, y: 0 } })
  }, [apply])

  const zoomTo = useCallback((nextZoom: number, originClient?: { x: number; y: number }) => {
    commitZoomGestureRef.current()
    const current = viewRef.current
    const zoom = clampViewZoom(nextZoom)
    if (zoom === current.zoom) return
    const scroller = noteViewRef.current
    const sheet = scroller?.querySelector<HTMLElement>('.paper-sheet-plane')
      ?? scroller?.querySelector<HTMLElement>('.unified-paper')
      ?? null
    const origin = originClient ?? lastZoomOriginRef.current ?? undefined
    if (origin) lastZoomOriginRef.current = origin
    applyPaperZoomStayPut(scroller, sheet, current, zoom, origin, apply)
  }, [apply])

  const zoomBy = useCallback((delta: number, originClient?: { x: number; y: number }) => {
    const live = zoomGestureRef.current?.zoom ?? viewRef.current.zoom
    const next = clampViewZoom(live + delta)
    if (Math.abs(next - live) < 0.0005) return
    userAdjustedRef.current = true
    let origin = originClient ?? lastZoomOriginRef.current
    if (!origin) {
      const scroller = noteViewRef.current
      const box = scroller?.getBoundingClientRect()
      origin = box
        ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
        : { x: 0, y: 0 }
    }
    pushZoomGestureRef.current(next / Math.max(0.01, live), origin)
  }, [])

  cancelZoomGestureRef.current = () => {
    clearZoomGestureClock()
    zoomContentGuardRef.current?.release(0)
    zoomContentGuardRef.current = null
    const plane = zoomPlaneRef.current
    const cancelled = zoomGestureRef.current
    zoomGestureRef.current = null
    zoomGestureActiveRef.current = false
    zoomPlaneRef.current = null
    if (plane) clearPaperZoomGestureFrame(plane, 0)
    if (cancelled) notifyLiveZoomRef.current(viewRef.current.zoom, false)
  }

  commitZoomGestureRef.current = () => {
    clearZoomGestureClock()
    const gesture = zoomGestureRef.current
    const plane = zoomPlaneRef.current
    const guard = zoomContentGuardRef.current
    zoomGestureRef.current = null
    zoomPlaneRef.current = null
    zoomContentGuardRef.current = null
    if (!gesture) {
      guard?.release(0)
      zoomGestureActiveRef.current = false
      return
    }
    const scroller = noteViewRef.current
    const sheet = plane
      ?? scroller?.querySelector<HTMLElement>('.paper-sheet-plane')
      ?? scroller?.querySelector<HTMLElement>('.unified-paper')
      ?? null
    // Zoom around the point the preview shows under the fingers or cursor now.
    const origin = plane && plane.classList.contains('is-zoom-gesture')
      ? paperZoomGestureScreenAnchor(plane, gesture)
      : gesture.origin
    clearPaperZoomGestureFrame(plane ?? resolvePaperViewTarget(sheet, scroller), gesture.rotation)
    if (Math.abs(gesture.zoom - gesture.baseZoom) < 0.0005) {
      guard?.release(0)
      zoomGestureActiveRef.current = false
      notifyLiveZoomRef.current(viewRef.current.zoom, false)
      return
    }
    userAdjustedRef.current = true
    lastWheelZoomAtRef.current = performance.now()
    lastZoomOriginRef.current = origin
    // Stay-put scrolls. Keep the scroll listener from measuring on each write.
    zoomGestureActiveRef.current = true
    applyPaperZoomStayPut(
      scroller,
      sheet,
      { zoom: gesture.baseZoom, rotation: gesture.rotation, pan: { x: 0, y: 0 } },
      gesture.zoom,
      origin,
      apply,
      { guard, glideCentre: true },
    )
    zoomGestureActiveRef.current = false
    notifyLiveZoomRef.current(viewRef.current.zoom, false)
  }
  pushZoomGestureRef.current = (factor, origin) => {
    if (!(factor > 0) || Math.abs(factor - 1) < 1e-8) {
      if (!zoomGestureRef.current) {
        const idlePlane = noteViewRef.current?.querySelector<HTMLElement>('.paper-sheet-plane')
        if (idlePlane && !idlePlane.style.transform) idlePlane.classList.remove('is-zoom-gesture')
      }
      return
    }
    const scroller = noteViewRef.current
    if (!scroller) return
    lastZoomOriginRef.current = origin
    lastWheelZoomAtRef.current = performance.now()
    const current = zoomGestureRef.current
    if ((current?.rotation ?? viewRef.current.rotation) !== 0) {
      if (current) commitZoomGestureRef.current()
      userAdjustedRef.current = true
      zoomTo((current?.zoom ?? viewRef.current.zoom) * factor, origin)
      return
    }
    if (!current) {
      const sheet = scroller.querySelector<HTMLElement>('.paper-sheet-plane')
        ?? scroller.querySelector<HTMLElement>('.unified-paper')
      zoomPlaneRef.current = resolvePaperViewTarget(sheet, scroller)
      zoomGestureActiveRef.current = true
      zoomGestureRef.current = beginPaperZoomGesture(scroller, sheet, viewRef.current, origin)
      zoomContentGuardRef.current?.release(0)
      zoomContentGuardRef.current = startPaperContentGuard(scroller, origin, (shift) => {
        const live = zoomGestureRef.current
        const livePlane = zoomPlaneRef.current
        if (live && livePlane?.classList.contains('is-zoom-gesture')) {
          // The text moved inside the scaled plane. Move the scale origin with
          // it, so the line stays the centre of the pinch, and scroll by the
          // shift at the zoom the plane is laid out in.
          const moved = { ...live, anchorLocalY: live.anchorLocalY + shift }
          zoomGestureRef.current = moved
          livePlane.style.transformOrigin = paperZoomPreviewStyle(moved).transformOrigin
          scrollPaperByContentShift(scroller, shift, moved.baseZoom)
          return
        }
        scrollPaperByContentShift(scroller, shift, viewRef.current.zoom)
      })
    }
    const gesture = stepPaperZoomGesture(zoomGestureRef.current!, factor)
    zoomGestureRef.current = gesture
    const plane = zoomPlaneRef.current
    const cachedText = noteTextRef.current
    const noteText = cachedText?.isConnected
      ? cachedText
      : (noteTextMissRef.current ? null : scroller.querySelector<HTMLElement>(NOTE_TEXT_SELECTOR))
    if (noteText) noteTextRef.current = noteText
    else if (!cachedText && !scroller.querySelector(NOTE_EDITOR_SELECTOR)) noteTextMissRef.current = true
    if (!applyPaperZoomGestureFrame(plane, gesture, noteText)) {
      zoomContentGuardRef.current?.release(0)
      zoomContentGuardRef.current = null
      zoomGestureRef.current = null
      zoomPlaneRef.current = null
      clearPaperZoomGestureFrame(plane, gesture.rotation)
      userAdjustedRef.current = true
      zoomTo(gesture.zoom, gesture.origin)
      zoomGestureActiveRef.current = false
      notifyLiveZoomRef.current(viewRef.current.zoom, false)
      return
    }
    // No guard check here: reading the line's offset each preview frame
    // forces a layout. CodeMirror's re-measure resizes the text, and the
    // guard's ResizeObserver catches that before paint.
    clearZoomGestureClock()
    const settleMs = zoomGestureSettleMsRef.current
    zoomGestureSettleMsRef.current = PAPER_ZOOM_GESTURE_SETTLE_MS
    notifyLiveZoomRef.current(gesture.zoom, true, settleMs)
    zoomGestureTimerRef.current = window.setTimeout(() => {
      zoomGestureTimerRef.current = 0
      zoomGestureCommitFrameRef.current = window.requestAnimationFrame(() => {
        zoomGestureCommitFrameRef.current = 0
        commitZoomGestureRef.current()
      })
    }, settleMs)
  }

  const rotateBy = useCallback((delta: number) => {
    commitZoomGestureRef.current()
    userAdjustedRef.current = true
    apply({ ...viewRef.current, rotation: normalizeRotation(viewRef.current.rotation + delta), pan: { x: 0, y: 0 } })
  }, [apply])

  const resetView = useCallback(() => {
    commitZoomGestureRef.current()
    userAdjustedRef.current = true
    const current = viewRef.current
    const scroller = noteViewRef.current
    const sheet = scroller?.querySelector<HTMLElement>('.paper-sheet-plane')
      ?? scroller?.querySelector<HTMLElement>('.unified-paper')
      ?? null
    if (current.zoom !== 1) {
      // Back to 100% around the cursor, then centre a page that fits — never
      // leave the sheet half under the sidebar with camera room on the other side.
      applyPaperZoomStayPut(
        scroller,
        sheet,
        current,
        1,
        lastZoomOriginRef.current ?? undefined,
        (view) => apply({ ...view, rotation: 0, pan: { x: 0, y: 0 } }),
      )
      return
    }
    apply(defaultPaperView())
    if (centrePageInViewportIfFits(scroller, sheet) || !scroller || scroller.querySelector('.pdf-note-view')) return
    // A sheet wider than the window cannot be centred without cutting off its lines: it goes to their start.
    const page = scroller.querySelector<HTMLElement>('.unified-paper')
    const start = page ? pageStartScrollLeft(scroller, scroller.getBoundingClientRect().left, page.getBoundingClientRect()) : null
    if (start !== null) scroller.scrollLeft = start
  }, [apply])

  const api = useMemo<PaperViewApi>(() => ({
    ...view,
    zoomBy,
    zoomTo,
    rotateBy,
    resetView,
    setView,
    liveZoom,
    recalled,
    memoryKey: paperViewMemoryKey(viewKey),
  }), [liveZoom, recalled, resetView, rotateBy, setView, view, viewKey, zoomBy, zoomTo])

  const controller = useMemo<PaperViewController>(() => ({
    zoomBy,
    zoomTo,
    rotateBy,
    resetView,
    setView,
    liveZoom,
    getView: () => viewRef.current,
    subscribe: store.subscribe,
    subscribeLiveZoom: (listener) => {
      liveZoomListenersRef.current.add(listener)
      return () => { liveZoomListenersRef.current.delete(listener) }
    },
  }), [liveZoom, resetView, rotateBy, setView, store, zoomBy, zoomTo])

  useEffect(() => {
    const root = noteViewRef.current
    if (!root) return

    // A permanent {passive:false} wheel listener on the note scroller forces
    // main-thread scrolling. Chromium then re-rasterizes markdown on every
    // subpixel frame — the text looks stretched/warped. Keep the scroller
    // compositor-owned and only intercept Ctrl/Alt (zoom/rotate).
    let pendingFactor = 1
    let pendingPinch = false
    let pendingOrigin: { x: number; y: number } | null = null
    let zoomFrame = 0
    const flushZoom = () => {
      zoomFrame = 0
      const factor = pendingFactor
      const origin = pendingOrigin
      pendingFactor = 1
      pendingOrigin = null
      if (factor === 1 || !origin) {
        if (!zoomGestureRef.current) {
          const idlePlane = root.querySelector<HTMLElement>('.paper-sheet-plane')
          if (idlePlane && !idlePlane.style.transform) idlePlane.classList.remove('is-zoom-gesture')
        }
        return
      }
      if (pendingPinch) zoomGestureSettleMsRef.current = PAPER_ZOOM_PINCH_SETTLE_MS
      // Scale on the compositor for this frame. CSS zoom, which reflows the
      // sheet and resizes the ink bitmap, runs once the burst has paused.
      pushZoomGestureRef.current(factor, origin)
    }
    flushPendingZoomRef.current = () => {
      if (!zoomFrame) return
      window.cancelAnimationFrame(zoomFrame)
      flushZoom()
    }
    const onInterceptWheel = (event: WheelEvent) => {
      if (isSheetZoomWheel(event)) {
        if (event.cancelable) event.preventDefault()
        event.stopPropagation()
        // Before the coalesced frame, so a scroll in this same turn does not
        // measure the sheet or re-slice the ink.
        root.querySelector<HTMLElement>('.paper-sheet-plane')?.classList.add('is-zoom-gesture')
        pendingFactor *= zoomFactorFromWheelEvent(event, readSharedZoomSpeed())
        // A pinch streams events every frame; its pause is the end sooner.
        pendingPinch = isPinchZoomWheel(event)
        pendingOrigin = { x: event.clientX, y: event.clientY }
        lastZoomOriginRef.current = pendingOrigin
        lastWheelZoomAtRef.current = performance.now()
        if (!zoomFrame) zoomFrame = window.requestAnimationFrame(flushZoom)
        return
      }
      if (event.altKey) {
        if (event.cancelable) event.preventDefault()
        event.stopPropagation()
        rotateBy(event.deltaY > 0 ? VIEW_ROTATE_STEP : -VIEW_ROTATE_STEP)
      }
    }

    let intercepting = false
    // The blocking (non-passive) listener is attached only while Ctrl/Meta/Alt is held, so a plain wheel scroll
    // over the sheet never waits for the main thread (the Windows scroll lag of #1911). A held modifier is seen
    // before the wheel (keydown, or the modifier state of pointer events when the window has no focus), so the
    // first ctrl+wheel tick of a gesture is already cancelable. A trackpad pinch arrives as ctrl+wheel with no
    // key held: the passive probe zooms from its first tick and attaches the blocking listener for the rest of
    // the pinch; the first tick's default action is harmless because Electron locks the visual zoom
    // (setVisualZoomLevelLimits(1, 1)) and its page zoom request (zoom-changed) is ignored right after a wheel
    // zoom (lastWheelZoomAtRef). A ctrl+wheel notch with no key seen (synthetic input, or Ctrl pressed while
    // another window had focus and the pointer still) is also scrolled by Chromium: zoomAfterStrayScroll undoes
    // that scroll before it zooms.
    let modifierHeld = false
    let releaseTimer = 0
    const attachIntercept = () => {
      if (releaseTimer) {
        window.clearTimeout(releaseTimer)
        releaseTimer = 0
      }
      if (intercepting) return
      intercepting = true
      root.addEventListener('wheel', onInterceptWheel, { capture: true, passive: false })
    }
    const releaseIntercept = () => {
      if (releaseTimer) {
        window.clearTimeout(releaseTimer)
        releaseTimer = 0
      }
      if (!intercepting || modifierHeld) return
      intercepting = false
      root.removeEventListener('wheel', onInterceptWheel, { capture: true })
    }
    const scheduleRelease = () => {
      if (releaseTimer) window.clearTimeout(releaseTimer)
      releaseTimer = window.setTimeout(releaseIntercept, 200)
    }
    const heldIn = (event: { ctrlKey: boolean; metaKey: boolean; altKey: boolean }) => event.ctrlKey || event.metaKey || event.altKey
    const noteModifiers = (held: boolean) => {
      if (held === modifierHeld) {
        if (held && !intercepting) attachIntercept()
        return
      }
      modifierHeld = held
      if (held) attachIntercept()
      else scheduleRelease()
    }

    let strayTimer = 0
    // Scroll positions as of the last scroll event. A non-blocking wheel is scrolled on the compositor before the
    // page sees the wheel event, so at that point only this record still holds the position from before it.
    const seenScroll = new WeakMap<EventTarget, { top: number; left: number }>()
    const onSeenScroll = (event: Event) => {
      const node = event.target
      if (node instanceof Element) seenScroll.set(node, { top: node.scrollTop, left: node.scrollLeft })
    }
    const zoomAfterStrayScroll = (event: WheelEvent) => {
      // Electron's own zoom request for this notch (zoom-changed) is ignored meanwhile.
      lastWheelZoomAtRef.current = performance.now()
      const scrollers: Array<{ node: Element; top: number; left: number }> = []
      for (let node = event.target instanceof Element ? event.target : null; node; node = node === root ? null : node.parentElement) {
        if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) {
          const seen = seenScroll.get(node)
          scrollers.push({ node, top: seen?.top ?? node.scrollTop, left: seen?.left ?? node.scrollLeft })
        }
      }
      const restore = () => {
        for (const { node, top, left } of scrollers) {
          if (node.scrollTop !== top) node.scrollTop = top
          if (node.scrollLeft !== left) node.scrollLeft = left
        }
      }
      const onStrayScroll = (scrolled: Event) => {
        if (scrollers.some((entry) => entry.node === scrolled.target)) restore()
      }
      root.addEventListener('scroll', onStrayScroll, { capture: true, passive: true })
      if (strayTimer) window.clearTimeout(strayTimer)
      strayTimer = window.setTimeout(() => {
        strayTimer = 0
        root.removeEventListener('scroll', onStrayScroll, { capture: true })
        restore()
        onInterceptWheel(event)
      }, STRAY_SCROLL_WAIT_MS)
    }

    const onProbe = (event: WheelEvent) => {
      if (isSheetZoomWheel(event) || event.altKey) {
        const firstTick = !intercepting
        attachIntercept()
        // Newly added listeners skip this event. Always apply the first
        // pinch tick — Chromium may already have defaultPrevented a visual
        // zoom it cannot perform (limits 1–1), which used to drop zoom-in.
        if (firstTick && !event.cancelable && isSheetZoomWheel(event) && !isPinchZoomWheel(event)) {
          // A ctrl+wheel notch that could not be cancelled (no key was seen before it): Chromium scrolls by its
          // delta once the wheel is acknowledged (a pinch only asks for the locked visual zoom). Undo that scroll
          // when it lands, then zoom, so the zoom stays anchored under the pointer.
          zoomAfterStrayScroll(event)
        } else if (firstTick) onInterceptWheel(event)
        // A pinch (no key held): keep blocking until it pauses, then scroll passively again.
        if (!modifierHeld) scheduleRelease()
        return
      }
      // A pan after a zoom: settle the camera now, before this wheel scrolls.
      // Left to the settle timer, the commit (a reflow, an ink re-slice and a
      // scroll remap) landed in the middle of the pan, and until then the page
      // scrolled as a stretched compositor scale of the old raster.
      if (zoomGestureRef.current || pendingFactor !== 1) {
        flushPendingZoomRef.current()
        commitZoomGestureRef.current()
      }
      lastPanWheelAtRef.current = performance.now()
      if (intercepting) scheduleRelease()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Control' || event.key === 'Meta' || event.key === 'Alt' || heldIn(event)) noteModifiers(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      // On keyup of the modifier itself its own flag is already clear.
      noteModifiers(heldIn(event))
    }
    const onBlur = () => {
      modifierHeld = false
      releaseIntercept()
    }

    const onPointer = (event: PointerEvent) => {
      // The HUD is not a point on the sheet: zooming around it pushed the
      // page towards the bottom-right corner.
      noteModifiers(heldIn(event))
      if (event.target instanceof Element && event.target.closest('.paper-view-hud')) return
      lastZoomOriginRef.current = { x: event.clientX, y: event.clientY }
    }
    root.addEventListener('wheel', onProbe, { capture: true, passive: true })
    root.addEventListener('scroll', onSeenScroll, { capture: true, passive: true })
    root.addEventListener('pointermove', onPointer, { passive: true })
    const onEnter = (event: PointerEvent) => noteModifiers(heldIn(event))
    root.addEventListener('pointerenter', onEnter, { passive: true })
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      root.removeEventListener('wheel', onProbe, { capture: true })
      root.removeEventListener('scroll', onSeenScroll, { capture: true })
      root.removeEventListener('pointermove', onPointer)
      root.removeEventListener('pointerenter', onEnter)
      modifierHeld = false
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
      if (zoomFrame) window.cancelAnimationFrame(zoomFrame)
      zoomFrame = 0
      if (strayTimer) window.clearTimeout(strayTimer)
      releaseIntercept()
      commitZoomGestureRef.current()
    }
  }, [rotateBy, zoomTo])

  useEffect(() => {
    if (!globalShortcuts) return undefined
    const subscribe = window.fanotes?.onSheetZoom
    if (typeof subscribe !== 'function') return undefined
    return subscribe((direction) => {
      if (performance.now() - lastWheelZoomAtRef.current < 80) return
      const root = noteViewRef.current
      if (!root || !shouldTakeSheetZoom(root, true)) return
      const box = root.getBoundingClientRect()
      const origin = lastZoomOriginRef.current ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      const base = zoomGestureRef.current?.zoom ?? viewRef.current.zoom
      const step = sheetZoomStepFromDirection(direction)
      if (!(base > 0)) return
      pushZoomGestureRef.current((base + step) / base, origin)
    })
  }, [globalShortcuts])

  useEffect(() => {
    const root = noteViewRef.current
    if (!root) return undefined
    // Two-finger frames come once per animation frame (handGestures samples
    // all fingers together), so they are applied as they arrive.
    // Release speed of a two-finger pan: the same coast a one-finger pan in
    // pen mode and a native text scroll already have.
    let panSamples: FingerPanSample[] = []
    let panX = 0
    let panY = 0
    let lastPinchAt = 0
    let flingId = 0
    const stopFling = () => {
      if (flingId) window.cancelAnimationFrame(flingId)
      flingId = 0
    }
    const sidewaysHeld = () => {
      const gesture = zoomGestureRef.current
      return paperSidewaysPanHeld(root, gesture ? gesture.zoom / Math.max(0.01, gesture.baseZoom) : 1)
    }
    const startFling = () => {
      const now = performance.now()
      // Speed at the last move. On a busy main thread the lift is handled a
      // frame or two after it, which must not read as a finger that stopped;
      // a lift long after the last move still does.
      const lastMove = panSamples.at(-1)?.t ?? 0
      const velocity = now - lastPinchAt < 120 || now - lastMove > 120
        ? { vx: 0, vy: 0 }
        : fingerPanReleaseVelocity(panSamples, lastMove)
      panSamples = []
      if (!velocity.vx && !velocity.vy) return
      let { vx, vy } = velocity
      let last = now
      const tick = (time: number) => {
        const step = stepFingerPanFling({ vx, vy }, time - last)
        last = time
        vx = step.vx
        vy = step.vy
        const left = root.scrollLeft
        const top = root.scrollTop
        if (!sidewaysHeld()) root.scrollLeft = left - step.dx
        root.scrollTop = top - step.dy
        // The first frame can carry no time yet; only a step that should have
        // moved and did not is the edge of the sheet.
        const wanted = Math.abs(step.dx) + Math.abs(step.dy) > 0.5
        const moved = Math.abs(root.scrollLeft - left) + Math.abs(root.scrollTop - top) > 0.01
        flingId = step.done || (wanted && !moved) ? 0 : window.requestAnimationFrame(tick)
      }
      flingId = window.requestAnimationFrame(tick)
    }
    // Any new touch, click or wheel holds the coast, like a native scroll.
    const holdFling = () => { stopFling() }
    root.addEventListener('pointerdown', holdFling, { capture: true, passive: true })
    root.addEventListener('wheel', holdFling, { capture: true, passive: true })
    const unbind = bindHandGestures(root, {
      captureNavigation: true,
      onPan: (dx, dy) => {
        if (performance.now() - lastPanWheelAtRef.current < 48) return
        userAdjustedRef.current = true
        stopFling()
        if (!sidewaysHeld()) root.scrollLeft -= dx
        root.scrollTop -= dy
        panX += dx
        panY += dy
        const now = performance.now()
        panSamples = pushFingerPanSample(panSamples, { t: now, x: panX, y: panY }, now)
      },
      onPinch: (factor, origin) => {
        root.querySelector<HTMLElement>('.paper-sheet-plane')?.classList.add('is-zoom-gesture')
        lastPinchAt = performance.now()
        zoomGestureSettleMsRef.current = PAPER_ZOOM_TOUCH_SETTLE_MS
        pushZoomGestureRef.current(factor, origin)
      },
      onGestureEnd: () => {
        // Fingers up: the pinch is over, so commit the sharp camera on the
        // next frame instead of waiting out the wheel settle time.
        if (zoomGestureRef.current) {
          clearZoomGestureClock()
          zoomGestureCommitFrameRef.current = window.requestAnimationFrame(() => {
            zoomGestureCommitFrameRef.current = 0
            commitZoomGestureRef.current()
          })
        }
        startFling()
      },
      onSwipe: (direction, origin) => {
        if (origin.target instanceof Element && getComputedStyle(origin.target).touchAction.split(/\s+/u).includes('none')) return false
        const box = root.getBoundingClientRect()
        const x = origin.x - box.left
        if (direction === 'right' && x <= 36) onEdgeSwipeRef.current?.('back')
        else if (direction === 'left' && x >= root.clientWidth - 36) onEdgeSwipeRef.current?.('forward')
      },
    })
    return () => {
      stopFling()
      root.removeEventListener('pointerdown', holdFling, { capture: true })
      root.removeEventListener('wheel', holdFling, { capture: true })
      unbind()
      commitZoomGestureRef.current()
    }
  }, [zoomTo])

  useEffect(() => {
    if (!showHud || !globalShortcuts) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (!(event.ctrlKey || event.metaKey) && (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable)) {
          return
        }
      }
      if (event.key === 'Escape' && isPaperViewActive(viewRef.current)) {
        const active = document.activeElement
        if (active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) {
          return
        }
        event.preventDefault()
        resetView()
        return
      }
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key === '=' || event.key === '+') {
        event.preventDefault()
        zoomBy(zoomStepFromSpeed(readSharedZoomSpeed()), lastZoomOriginRef.current ?? undefined)
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        zoomBy(-zoomStepFromSpeed(readSharedZoomSpeed()), lastZoomOriginRef.current ?? undefined)
      } else if (event.key === '0') {
        event.preventDefault()
        resetView()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [globalShortcuts, resetView, showHud, zoomBy])

  const active = isPaperViewActive(view)
  /** HUD buttons zoom around the middle of the view, like every viewer. */
  const viewCentre = () => {
    const root = noteViewRef.current
    if (!root) return undefined
    const box = root.getBoundingClientRect()
    return { x: box.left + root.clientWidth / 2, y: box.top + root.clientHeight / 2 }
  }

  return (
    <PaperViewContext.Provider value={api}>
      <PaperViewControllerContext.Provider value={controller}>
      <div
        ref={noteViewRef}
        className={`paper-view ${className}`}
        data-hand-gesture-root=""
        data-paper-zoom={view.zoom}
        onPointerDownCapture={onPointerDownCapture}
        onFocusCapture={onFocusCapture}
      >
        <div className="paper-sheet-plane">
          <div className="paper-ruling" aria-hidden="true" />
          {children}
        </div>
        {showHud && (
          <div className={`paper-view-hud ${active ? 'is-active' : ''}`} aria-label="Blattansicht">
            {!hudTurnsOnly && <>
              <button type="button" aria-label="Herauszoomen" title="Herauszoomen (Strg+- · Strg+Mausrad)" onClick={() => zoomBy(-zoomStepFromSpeed(readSharedZoomSpeed()), viewCentre())} disabled={view.zoom <= VIEW_ZOOM_MIN}>
                <ZoomOut size={15} />
              </button>
              <button type="button" aria-label="Hineinzoomen" title="Hineinzoomen (Strg++ · Strg+Mausrad)" onClick={() => zoomBy(zoomStepFromSpeed(readSharedZoomSpeed()), viewCentre())} disabled={view.zoom >= readSharedZoomMax()}>
                <ZoomIn size={15} />
              </button>
            </>}
            <button type="button" aria-label="Blatt gegen den Uhrzeigersinn drehen" title="Drehen (Alt+Mausrad)" onClick={() => rotateBy(-VIEW_ROTATE_STEP)}>
              <RotateCcw size={15} />
            </button>
            <button type="button" aria-label="Blatt im Uhrzeigersinn drehen" title="Drehen (Alt+Mausrad)" onClick={() => rotateBy(VIEW_ROTATE_STEP)}>
              <RotateCw size={15} />
            </button>
            {(!hudTurnsOnly || view.rotation !== 0) && (
              <button
                type="button"
                className="paper-view-hud-reset"
                aria-label={`${Math.round(view.zoom * 100)} %${view.rotation ? ` · ${view.rotation}°` : ''}, ${uiText('Ansicht zurücksetzen', 'Reset view')}`}
                title="Zoom und Drehung zurücksetzen (Strg+0)"
                onClick={resetView}
                disabled={!active}
              >
                <PaperZoomPercent controller={controller} zoom={view.zoom} />{view.rotation ? ` · ${view.rotation}°` : ''}
              </button>
            )}
          </div>
        )}
      </div>
      </PaperViewControllerContext.Provider>
    </PaperViewContext.Provider>
  )
}
