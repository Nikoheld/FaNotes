import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useToolbarSurface } from '../lib/toolbar/layout'
import {
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  FileText,
  LayoutGrid,
  ListTree,
  LoaderCircle,
  Highlighter,
  Maximize2,
  MoveHorizontal,
  MoreHorizontal,
  SlidersHorizontal,
  RotateCcw,
  PanelLeft,
  RotateCw,
  Search,
  SquareSplitHorizontal,
  RectangleEllipsis,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { TextLayer } from 'pdfjs-dist'
import {
  DEFAULT_PDF_PAGE_RATIO,
  PDF_THUMBNAIL_CSS_WIDTH,
  PDF_THUMBNAIL_ROOT_MARGIN,
  pdfThumbnailRenderScale,
  applyPdfTextOverlayScale,
  enqueuePdfRender,
  renderLivePdfPage,
  pdfThumbnailRailScrollTop,
  loadVaultPdfBytes,
  openPdfDocument,
  pdfStartPageForLoad,
} from '../lib/pdfDocument'
import { createAdoptHold } from '../lib/pdfAdoptHold'
import { rotatePdfTurn } from '../lib/pdfRotateTurn'
import { createPdfPagePainter, type PdfBasePaintInfo, type PdfPagePainter } from '../lib/pdfPagePainter'
import { pdfHasOwnRotation, pdfViewRotation } from '../lib/pdfViewRotation'
import type { PdfFrame } from '../lib/pdfFrame'
import { markSegmentsForQuotes, type PdfQuoteRef, type PdfTextMark } from '../lib/pdfTextMarks'
import { paintPdfMarks, pdfTextLeafSpans } from '../lib/pdfMarkErase'
import { drawPdfMarkLayers, pdfHostTones } from '../lib/pdfMarkLayer'
import type { PdfPageTones } from '../lib/pdfMarkPaint'
import type { PdfNoteMarkRequest } from '../lib/pdfMarkHistory'
import { usePdfMarkTools } from './usePdfMarkTools'
import { bindPdfTextSelection, releasePdfTextSelection } from '../lib/pdfTextSelection'
import {
  PDF_FIT_GUTTER,
  pdfColumnCentreScrollLeft,
  pdfFitPageZoom,
  pdfFitWidthZoom,
  pdfPageInView,
  pdfPageTopScrollTop,
  pdfScrollTopWithoutGap,
  pdfZoomModeForZoom,
  pdfZoomStep,
  type PdfZoomMode,
} from '../lib/pdfCamera'
import { pdfPageScrollIntoViewBlock } from '../lib/pdfOpenCamera'
import { EMPTY_PDF_JUMP_HISTORY, pdfZoomPresetsWithin, recordPdfJump, stepPdfJumpBack, stepPdfJumpForward, type PdfJumpHistory } from '../lib/pdfNavigation'
import { claimPreparingPdfDocument, returnPreparedPdfDocument, takePreparedPdfDocument } from '../lib/pdfPrepare'
import { PDF_INKING_CLASS, PDF_TOOLBAR_SLOT_ID } from '../lib/pdfInkHit'
import { pageNeedsLocalOcr, pdfByteStamp } from '../lib/pdfOcr'
import { friendlyFileError } from '../lib/fileErrors'
import { usePdfFind } from './usePdfFind'
import type { NoteTextField } from '../lib/noteTextField'
import { subscribePdfReveal } from '../lib/docSearch/reveal'
import { runLocalPdfOcr } from '../lib/pdfOcrRun'
import { resolvePdfDestinationPage, type PdfLinkDocument, type PdfLinkTarget } from '../lib/pdfLinks'
import { PdfLinkContext, PdfPageLinks } from './PdfPageLinks'
import { ToolbarMenu } from './ToolbarMenu'
import {
  SHEET_ZOOM_REPAINT_DEBOUNCE_MS,
  VIEW_ZOOM_MIN,
  isPinchZoomWheel,
  readSharedZoomMax,
  resolvePaperZoomScroller,
  watchSheetZoom,
  zoomFactorFromPinchWheel,
} from '../lib/paperView'
import { announcePaperCameraMoved, announcePaperCameraTravels, loadPaperViewMemory, PAPER_VIEW_FIT_ATTR, recallPaperView } from '../lib/paperViewMemory'
import { loadPdfTurn, savePdfTurn } from '../lib/pdfTurnMemory'
import { loadPdfReadingSpot, pdfScrollDeltaForSpot, pdfSpotFromBoxes, savePdfReadingSpot } from '../lib/pdfReadingSpot'
import { bindHandGestures, pinchFactorFromWheel, shouldTakeSheetZoom } from '../../../src/lib/handGestures'
import { usePaperView } from './PaperView'
import { PdfPageOrganizer } from './PdfPageOrganizer'
import { PDF_PAGES_SIZED_CLASS, holdPaperClass } from '../lib/watchPaperPages'
import { pdfSidePageRatio, type PaperBox, type PdfSideLayout, type PdfSidePageSize } from '../lib/pdfSidePages'
import type { PdfSideLayoutHandle } from './usePdfSidePages'
import type { PaperStyle } from '../types'
import { sidePagePaperStepPercent } from '../lib/paperStyles'
import { windowIsInactive } from '../lib/windowFocus'
import { keyOf } from '../lib/shortcutGuards'
import { PdfFormContext, PdfFormPageLayer, usePdfFormFields, type PdfFormContextValue } from './PdfFormFields'
import type { PdfFormHit } from '../lib/pdfForm/session'

type PdfNoteViewProps = {
  path: string
  /** Stays the same when the note is renamed or moved: the pages stay open then. */
  noteName?: string
  title: string
  inputDisabled?: boolean
  onLayoutChange?: () => void
  toolbarSlotId?: string
  initialPage?: number
  onPageChange?: (page: number, pageCount: number) => void
  quotes?: PdfTextMark[]
  /**
   * Marks the user made: the exact selected characters in a colour, a mark taken off, or a mark recoloured.
   * "Markieren" on text that is already marked in the chosen colour takes the mark off.
   * Undo and redo of these edits come the same way; false means there was no step to take.
   */
  onEditMarks?: (edit: PdfNoteMarkRequest) => boolean | void
  /** Blank writing pages beside every PDF page ("Leere Seiten daneben"). */
  sidePages?: boolean
  /** Shows the toolbar toggle; desktop only. */
  onToggleSidePages?: () => void
  /** The laid-out pairs, for the ink board's frame; null while they are not on screen. */
  onSideLayout?: (handle: PdfSideLayoutHandle | null) => void
  /** Desktop only: shows "Seiten verwalten"; called with the path of the new PDF note once saved. */
  onPagesOrganized?: (relativePath: string) => void
  /** Called before a re-layout of the pairs (rotation), so the ink can be saved first. */
  beforeSideRelayout?: () => Promise<boolean>
  /** Saves the side board first; false (error shown) blocks the turn. */
  canSideRelayout?: () => Promise<boolean>
  /** Paper style of the side pages (the note's own, else the settings'). */
  sidePaper?: PaperStyle
  /** Custom square size in mm for squares/grid; 0 keeps the built-in size. */
  sidePaperMm?: number
  /** False in a window that must not write to the note (its own window, NotePopoutWindow): the frame is only read. */
  recordFrame?: boolean
  /** 'legacy' keeps pages without their own /Rotate (a book whose ink lives elsewhere); 'note' reads the note's frame (pdfFrame.ts). */
  frameMode?: 'note' | 'legacy'
  /** The note's text boxes (find searches them; page and position are fractions of the page). */
  textFields?: ReadonlyArray<NoteTextField>
  /** Writes a text box's new text (find and replace on text boxes). Without it find is search-only. */
  onReplaceTextField?: (id: string, text: string) => void
  /** Desktop only: makes the PDF's own links clickable; web addresses go here, page jumps stay in the view. */
  onOpenUrl?: (url: string) => void
  /** Desktop only: shows "Link zu dieser Seite kopieren". */
  onCopyPageLink?: (page: number) => void
  /** "Formularfelder": the writing places of the pages are found and offered for typing. */
  formFields?: boolean
  /** Shows the toolbar toggle; desktop only. */
  onToggleFormFields?: () => void
  /** A field was clicked: put a text box in it (or go to the one that is there). Without it nothing is detected. */
  onFormField?: (hit: PdfFormHit) => void
  /** The text tool is placing a box: fields show on hover, the click belongs to the tool. */
  formFieldPlacing?: boolean
}

const SIDE_PAGES_PAPER_CLASS = 'has-pdf-side-pages'

/** Box of `node` in the paper's layout pixels (camera zoom divided out). */
const paperBoxOf = (node: Element, paperRect: DOMRect, scale: number): PaperBox => {
  const rect = node.getBoundingClientRect()
  return {
    left: (rect.left - paperRect.left) * scale,
    top: (rect.top - paperRect.top) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  }
}

type OutlineItem = {
  title: string
  page: number | null
  items: OutlineItem[]
}

const RESIZE_DEBOUNCE_MS = 180
/** The element that scrolls the PDF pages (the pages box itself or its nearest scrolling ancestor). */
const pdfScroller = (pages: HTMLElement | null): HTMLElement | null => {
  for (let node: HTMLElement | null = pages; node; node = node.parentElement) {
    const style = getComputedStyle(node)
    if (/(auto|scroll)/u.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node
  }
  return null
}

/** Scroll re-plan cadence; the plan itself is a no-op while the painted window still covers the viewport. */
const SCROLL_PAINT_THROTTLE_MS = 140
const HIDE_DEBOUNCE_MS = 360
/**
 * A freshly opened document stays hidden until a page bitmap is on its canvas,
 * so the sheet appears once, painted, instead of as grey then white frames that
 * fill in. Longest hold before the frames show anyway (huge or broken page).
 */

export const PDF_OPEN_REVEAL_CAP_MS = 320
/** Class on the sheet (or the bare view) while that first bitmap is pending. */
export const PDF_OPENING_CLASS = 'is-pdf-opening'
/** A prepared document dropped this soon after adoption goes back to the hand-off slot. */
const PDF_RETURN_WINDOW_MS = 250
const VIEWPORT_ROOT_MARGIN = '400px 0px'
/**
 * A page paints once it stayed near the viewport this long. A fast scroll
 * through a long PDF used to render every page it flew past.
 */
const SHOW_DELAY_MS = 50
const NO_QUOTES: PdfQuoteRef[] = []
const MIN_SCALE = 0.5
const MAX_SCALE = 2.5
const SCALE_STEP = 0.1
/** `.pdf-note-page` bottom margin, part of one page's advance in the column. */
const PAGE_GAP_PX = 16

type ZoomMode = PdfZoomMode

type FitZoom = { width: number; page: number; measured: boolean }

const UNMEASURED_FIT: FitZoom = { width: 1, page: 1, measured: false }

/** Frame per note path for this session: a note keeps its frame once seen, whatever its ink looks like later. */
const pdfFrameMemory = new Map<string, PdfFrame>()
/** Notes whose frame is known to be stored in the note itself. */
const pdfFrameStored = new Set<string>()
/** The open views, each asks for its frame again. */
const pdfFrameAsks = new Map<string, Set<() => Promise<void>>>()
/** The handwriting of this PDF was not shown until now, and its frame was answered without it. */
export const pdfFrameAgain = async (path: string) => {
  pdfFrameMemory.delete(path)
  pdfFrameStored.delete(path)
  await Promise.all([...(pdfFrameAsks.get(path) ?? [])].map((ask) => ask()))
}
const knownPdfFrame = (path: string, mode: 'note' | 'legacy'): PdfFrame | null => {
  if (mode === 'legacy' || typeof window === 'undefined' || typeof window.fanotes?.resolvePdfFrame !== 'function') return 'legacy'
  return pdfFrameMemory.get(path) ?? null
}

/** True while the note's ink frame is the legacy one: pages are shown without their own /Rotate (see pdfFrame.ts). */
const PdfFrameContext = createContext(false)

/** Everything about a mark that changes how it is painted. */
const quoteRefKey = (entry: PdfQuoteRef) => [entry.id ?? '', entry.nth ?? '', entry.color ?? '', entry.kind ?? '', entry.pre ?? '', entry.post ?? '', entry.quote].join('\u0002')

/** Paints `quotes` onto a rendered text layer in place; true when any run changed. */
const paintQuoteMarks = (textHost: HTMLElement, quotes: readonly PdfQuoteRef[]) => {
  // Marked-content wrappers are spans too. Only the leaf runs carry the glyphs.
  const spans = pdfTextLeafSpans(textHost)
  return paintPdfMarks(spans, markSegmentsForQuotes(spans.map((span) => span.textContent ?? ''), quotes))
}

/** Nothing is above the first page: after a zoom it starts at the top of the view, not somewhere below it. */
const closeGapAbovePages = (scroller: HTMLElement, pages: HTMLElement) => {
  const first = pages.querySelector<HTMLElement>('[data-pdf-page="1"]')
  if (!first) return
  const top = pdfScrollTopWithoutGap(scroller, scroller.getBoundingClientRect().top, first.getBoundingClientRect())
  if (top !== scroller.scrollTop) scroller.scrollTop = top
}

function PdfPageCanvas({
  pdf,
  number,
  rotation,
  textEnabled,
  onTextLayer,
  quotes = [],
  sourcePath,
  password,
  onRatio,
  onReady,
}: {
  pdf: PDFDocumentProxy
  number: number
  rotation: number
  textEnabled: boolean
  /** The page's text layer was (re)built; null when it is gone. Find in the PDF paints its highlights there. */
  onTextLayer?: (page: number, host: HTMLElement | null) => void
  quotes?: PdfQuoteRef[]
  sourcePath: string
  password?: string
  onRatio: (ratio: number) => void
  onReady: () => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const baseARef = useRef<HTMLCanvasElement>(null)
  const baseBRef = useRef<HTMLCanvasElement>(null)
  const detailARef = useRef<HTMLCanvasElement>(null)
  const detailBRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const textLayerRef = useRef<TextLayer | null>(null)
  /** The text layer is fully rendered, so its highlights can be changed in place. */
  const textReadyRef = useRef(false)
  const releaseTextSelectionRef = useRef<(() => void) | null>(null)
  const painterRef = useRef<PdfPagePainter | null>(null)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onTextLayerRef = useRef(onTextLayer)
  onTextLayerRef.current = onTextLayer
  useEffect(() => () => { onTextLayerRef.current?.(number, null) }, [number])
  // The highlights under the text layer, and the page brightness that chooses their look (read once per base paint).
  const tonesRef = useRef<PdfPageTones | null>(null)
  const marksWaitRef = useRef(false)
  const drawMarks = useCallback(() => {
    const host = hostRef.current
    const textHost = textRef.current
    if (host && textHost) marksWaitRef.current = !drawPdfMarkLayers(host, textHost, () => (tonesRef.current ??= pdfHostTones(host)))
  }, [])
  const textEnabledRef = useRef(textEnabled)
  textEnabledRef.current = textEnabled
  const lastBaseRef = useRef<PdfBasePaintInfo | null>(null)
  // Parent renders pass a fresh quotes array. That must not rebuild the painter:
  // the page proxy lives in the other effect, so a new painter would stay blank.
  const quotesRef = useRef(quotes)
  quotesRef.current = quotes
  const pageRef = useRef<PDFPageProxy | null>(null)
  const rotationRef = useRef(rotation)
  rotationRef.current = rotation
  const legacyFrame = useContext(PdfFrameContext)
  const legacyFrameRef = useRef(legacyFrame)
  legacyFrameRef.current = legacyFrame

  // The selectable text layer follows the page box, not the camera: it is
  // rebuilt with the base bitmap and left alone by scroll and zoom.
  const paintTextLayer = useCallback(async (info: PdfBasePaintInfo) => {
    const { page, cssWidth, naturalWidth, rotation: used } = info
    lastBaseRef.current = info
    tonesRef.current = null
    const textHost = textRef.current
    if (!textHost) return
    if (!(textEnabledRef.current || textHost.childElementCount > 0)) return
    try { textLayerRef.current?.cancel() } catch { /* ignore */ }
    releaseTextSelectionRef.current?.()
    releaseTextSelectionRef.current = null
    releasePdfTextSelection(textHost)
    textReadyRef.current = false
    textHost.replaceChildren()
    const overlayScale = applyPdfTextOverlayScale(textHost, cssWidth, naturalWidth)
    const viewport = page.getViewport({ scale: overlayScale, rotation: pdfViewRotation(page, used, info.legacyFrame) })
    const layer = new TextLayer({
      textContentSource: page.streamTextContent({
        includeMarkedContent: true,
        disableNormalization: true,
      }),
      container: textHost,
      viewport,
    })
    // pdf.js rounds the layer box down to a whole pixel. The page bitmap fills
    // the host, so the glyph percentages have to use that same box.
    // A turned page (90 / 270 degrees): pdf.js lays the glyphs out in the unturned page box and the
    // data-main-rotation rule turns that box into the host, so the layer is the host with width and height swapped.
    const frame = textHost.parentElement
    if (viewport.rotation % 180 !== 0 && frame && frame.clientWidth > 0 && frame.clientHeight > 0) {
      textHost.style.width = `${frame.clientHeight}px`
      textHost.style.height = `${frame.clientWidth}px`
    } else {
      textHost.style.width = '100%'
      textHost.style.height = '100%'
    }
    textLayerRef.current = layer
    try {
      await layer.render()
      if (textLayerRef.current !== layer) return
      paintQuoteMarks(textHost, quotesRef.current)
      drawMarks()
      textReadyRef.current = true
      releaseTextSelectionRef.current = bindPdfTextSelection(textHost)
      onTextLayerRef.current?.(number, textHost)
    } catch (error: unknown) {
      if (!(error instanceof Error) || !/cancel/iu.test(error.name)) {
        console.error(`Textebene der PDF-Seite ${number} konnte nicht aufgebaut werden.`, error)
      }
    }
  }, [drawMarks, number])

  // Another file comes with other pages; a new path alone is the same file.
  const sourcePathRef = useRef(sourcePath)
  sourcePathRef.current = sourcePath
  useEffect(() => {
    const host = hostRef.current
    const baseA = baseARef.current
    const baseB = baseBRef.current
    const detailA = detailARef.current
    const detailB = detailBRef.current
    if (!host || !baseA || !baseB || !detailA || !detailB) return
    const painter = createPdfPagePainter({
      host,
      base: [baseA, baseB],
      detail: [detailA, detailB],
      label: `PDF-Seite ${number}`,
      pdfium: () => ({ path: sourcePathRef.current, pageIndex: number - 1, password }),
      legacyFrame: () => legacyFrameRef.current,
      onBasePainted: paintTextLayer,
      onFirstPaint: () => onReadyRef.current(),
    })
    painterRef.current = painter
    const loadedPage = pageRef.current
    if (loadedPage) {
      painter.setPage(loadedPage, rotationRef.current)
      void painter.paint()
    }
    return () => {
      painterRef.current = null
      lastBaseRef.current = null
      painter.dispose()
      try { textLayerRef.current?.cancel() } catch { /* ignore */ }
      textLayerRef.current = null
      textReadyRef.current = false
      releaseTextSelectionRef.current?.()
      releaseTextSelectionRef.current = null
    }
  }, [number, paintTextLayer, password])

  // Text selection switched on after the page was painted: build the layer now.
  useEffect(() => {
    const info = lastBaseRef.current
    if (!textEnabled || !info || (textRef.current?.childElementCount ?? 0) > 0) return
    void paintTextLayer(info)
  }, [paintTextLayer, textEnabled])

  // Marks changed: repaint them on the standing text layer. A layer still being
  // rendered picks up the latest marks itself.
  const quotesKey = quotes.map(quoteRefKey).join('\u0001')
  useEffect(() => {
    const textHost = textRef.current
    if (!textHost || !textReadyRef.current) return
    // Find in the PDF holds ranges into the runs that just changed.
    if (!paintQuoteMarks(textHost, quotesRef.current)) return
    drawMarks()
    onTextLayerRef.current?.(number, textHost)
  }, [drawMarks, number, quotesKey])

  useEffect(() => {
    let alive = true
    let loaded: PDFPageProxy | null = null
    void pdf.getPage(number).then((page) => {
      if (!alive) {
        page.cleanup()
        return
      }
      loaded = page
      pageRef.current = page
      const viewport = page.getViewport({ scale: 1, rotation: pdfViewRotation(page, rotation, legacyFrame) })
      onRatio(viewport.height / Math.max(1, viewport.width))
      painterRef.current?.setPage(page, rotation)
      void painterRef.current?.paint()
    }).catch((error: unknown) => {
      if (alive) console.error(`PDF-Seite ${number} konnte nicht geladen werden.`, error)
    })
    return () => {
      alive = false
      pageRef.current = null
      painterRef.current?.setPage(null, rotation)
      try { loaded?.cleanup() } catch { /* ignore */ }
      loaded = null
    }
  }, [legacyFrame, number, onRatio, pdf, rotation])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let layoutTimer = 0
    let scrollTimer = 0
    const paint = () => { void painterRef.current?.paint() }
    const scheduleLayout = () => {
      // Marks changed while the page had no size (a hidden tab): draw them now that it has one.
      if (marksWaitRef.current) drawMarks()
      if (layoutTimer) window.clearTimeout(layoutTimer)
      layoutTimer = window.setTimeout(() => {
        layoutTimer = 0
        paint()
      }, RESIZE_DEBOUNCE_MS)
    }
    // Scroll: planning is cheap and only re-paints once the viewport leaves
    // the painted window, so throttle (not debounce) — a long scroll at high
    // zoom keeps receiving sharp windows instead of waiting for a pause.
    const scheduleScroll = () => {
      if (scrollTimer) return
      scrollTimer = window.setTimeout(() => {
        scrollTimer = 0
        paint()
      }, SCROLL_PAINT_THROTTLE_MS)
    }
    const observer = new ResizeObserver(scheduleLayout)
    observer.observe(host)
    const scheduleZoom = () => {
      if (layoutTimer) window.clearTimeout(layoutTimer)
      layoutTimer = window.setTimeout(() => {
        layoutTimer = 0
        paint()
      }, SHEET_ZOOM_REPAINT_DEBOUNCE_MS)
    }
    const stopZoom = watchSheetZoom(host, scheduleZoom)
    const scroller = resolvePaperZoomScroller(host)
    scroller?.addEventListener('scroll', scheduleScroll, { passive: true })
    return () => {
      observer.disconnect()
      stopZoom()
      scroller?.removeEventListener('scroll', scheduleScroll)
      if (layoutTimer) window.clearTimeout(layoutTimer)
      if (scrollTimer) window.clearTimeout(scrollTimer)
    }
  }, [])

  return (
    <div className="pdf-note-canvas-host" ref={hostRef}>
      <canvas ref={baseARef} aria-label={`PDF-Seite ${number}`} />
      <canvas ref={baseBRef} aria-hidden="true" />
      <canvas ref={detailARef} aria-hidden="true" />
      <canvas ref={detailBRef} aria-hidden="true" />
      <div
        className="pdf-note-text-layer"
        ref={textRef}
      />
    </div>
  )
}

/** Memoized: a page change or zoom step must not re-render every page of a long PDF. */
const PdfPage = memo(function PdfPage({
  pdf,
  number,
  rotation,
  textEnabled,
  onTextLayer,
  quotes,
  defaultRatio,
  knownRatio,
  active,
  sourcePath,
  password,
  onRatio,
  onReady,
}: {
  pdf: PDFDocumentProxy
  number: number
  rotation: number
  textEnabled: boolean
  onTextLayer?: (page: number, host: HTMLElement | null) => void
  quotes?: PdfQuoteRef[]
  defaultRatio: number
  /** Exact page ratio known up front (side pages load every page size). */
  knownRatio?: number
  active: boolean
  sourcePath: string
  password?: string
  onRatio: (number: number, ratio: number) => void
  onReady: () => void
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const legacyFrame = useContext(PdfFrameContext)
  const hideTimerRef = useRef<number | null>(null)
  const showTimerRef = useRef<number | null>(null)
  // The start page paints without waiting a frame for its first intersection.
  const [mounted, setMounted] = useState(active)
  const [ratio, setRatio] = useState(knownRatio ?? defaultRatio)
  useEffect(() => {
    if (knownRatio && Number.isFinite(knownRatio) && knownRatio > 0) setRatio(knownRatio)
  }, [knownRatio])

  const handleRatio = useCallback((next: number) => {
    if (!Number.isFinite(next) || next <= 0) return
    setRatio((current) => {
      if (Math.abs(current - next) < 0.002) return current
      onRatio(number, next)
      return next
    })
  }, [number, onRatio])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const cancelShow = () => {
      if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
    const observer = new IntersectionObserver(
      (entries) => {
        // A busy frame (a fling) delivers several entries at once: the newest one is the page's state now.
        // Reading the first left pages that flew past mounted, each holding its bitmaps.
        const latest = entries[entries.length - 1]
        const next = Boolean(latest?.isIntersecting)
        if (next) {
          if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current)
            hideTimerRef.current = null
          }
          if (showTimerRef.current === null) {
            showTimerRef.current = window.setTimeout(() => {
              showTimerRef.current = null
              setMounted(true)
            }, SHOW_DELAY_MS)
          }
          return
        }
        cancelShow()
        if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
        hideTimerRef.current = window.setTimeout(() => {
          hideTimerRef.current = null
          setMounted(false)
        }, HIDE_DEBOUNCE_MS)
      },
      { root: host.closest('.unified-note-view') as Element | null, rootMargin: VIEWPORT_ROOT_MARGIN, threshold: [0, 0.01, 0.35, 0.6] },
    )
    observer.observe(host)
    return () => {
      observer.disconnect()
      cancelShow()
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    }
  }, [])

  // The page jumped to (page box, outline, thumbnail, search) paints without the delay.
  useEffect(() => {
    if (active) setMounted(true)
  }, [active])

  return (
    <article
      className={`pdf-note-page ${mounted ? 'is-visible' : 'is-virtualized'} ${active ? 'is-current' : ''}`}
      data-pdf-page={number}
      data-pdf-view-rotation={rotation}
      ref={hostRef}
      style={{ aspectRatio: `1 / ${ratio}` }}
    >
      <span className="pdf-note-page-label">{number}</span>
      {mounted && <PdfFormPageLayer number={number} />}
      {mounted && <PdfPageLinks pdf={pdf} number={number} rotation={rotation} legacyFrame={legacyFrame} />}
      {mounted && (
        <PdfPageCanvas
          pdf={pdf}
          number={number}
          rotation={rotation}
          textEnabled={textEnabled}
          onTextLayer={onTextLayer}
          quotes={quotes}
          sourcePath={sourcePath}
          password={password}
          onRatio={handleRatio}
          onReady={onReady}
        />
      )}
    </article>
  )
})

type PdfThumbWatch = (node: Element, onNear: (near: boolean) => void) => () => void

/** One observer for the whole rail instead of one per thumbnail. */
const createPdfThumbWatch = (root: HTMLElement): { watch: PdfThumbWatch; disconnect: () => void } => {
  const listeners = new Map<Element, (near: boolean) => void>()
  if (typeof IntersectionObserver === 'undefined') {
    return { watch: (_node, onNear) => { onNear(true); return () => {} }, disconnect: () => {} }
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
  }, { root, rootMargin: PDF_THUMBNAIL_ROOT_MARGIN })
  return {
    watch: (node, onNear) => {
      listeners.set(node, onNear)
      observer.observe(node)
      return () => {
        observer.unobserve(node)
        listeners.delete(node)
      }
    },
    disconnect: () => {
      observer.disconnect()
      listeners.clear()
    },
  }
}

const thumbnailCssHeight = (width: number, height: number) => (
  Math.max(48, Math.round(PDF_THUMBNAIL_CSS_WIDTH * (height / Math.max(1, width))))
)

const Thumbnail = memo(function Thumbnail({
  pdf,
  number,
  rotation,
  active,
  ratio,
  watch,
  onOpen,
}: {
  pdf: PDFDocumentProxy
  number: number
  rotation: number
  active: boolean
  ratio: number
  watch: PdfThumbWatch | null
  onOpen: (page: number) => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const legacyFrame = useContext(PdfFrameContext)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Rotation of the bitmap on the canvas; empty while there is none.
  const paintedRef = useRef('')
  const [near, setNear] = useState(false)

  useEffect(() => {
    const node = buttonRef.current
    if (!node || !watch) return
    return watch(node, setNear)
  }, [watch])

  // An empty canvas is 0px tall. Every thumbnail would then sit in the rail's
  // view and paint at once, so the box keeps the shared page shape until its
  // own bitmap lands.
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || paintedRef.current) return
    canvas.style.width = `${PDF_THUMBNAIL_CSS_WIDTH}px`
    canvas.style.height = `${thumbnailCssHeight(1, ratio)}px`
  }, [ratio])

  useEffect(() => {
    if (!near) {
      // Far from the rail's view: the bitmap goes, the box stays.
      const canvas = canvasRef.current
      if (canvas && canvas.width > 0) {
        canvas.width = 0
        canvas.height = 0
      }
      paintedRef.current = ''
      return
    }
    const renderScale = pdfThumbnailRenderScale(window.devicePixelRatio)
    const key = `${rotation}:${legacyFrame ? 1 : 2}:${renderScale}`
    if (paintedRef.current === key) return
    let alive = true
    let page: PDFPageProxy | null = null
    const closing = new AbortController()
    void enqueuePdfRender(async () => {
      if (!alive || !canvasRef.current) return
      page = await pdf.getPage(number)
      if (!alive) {
        page.cleanup()
        return
      }
      const effectiveRotation = pdfViewRotation(page, rotation, legacyFrame)
      const base = page.getViewport({ scale: 1, rotation: effectiveRotation })
      const cssWidth = PDF_THUMBNAIL_CSS_WIDTH
      const cssHeight = thumbnailCssHeight(base.width, base.height)
      const viewport = page.getViewport({ scale: (cssWidth * renderScale) / Math.max(1, base.width), rotation: effectiveRotation })
      const canvas = canvasRef.current
      if (!canvas) return
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      canvas.style.width = `${cssWidth}px`
      canvas.style.height = `${cssHeight}px`
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) return
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await renderLivePdfPage(page, { canvas, canvasContext: context, viewport, intent: 'display' }, closing.signal).promise
      if (alive) paintedRef.current = key
    }, 'thumbnail', { signal: closing.signal }).catch(() => undefined)
    return () => {
      alive = false
      closing.abort()
      try { page?.cleanup() } catch { /* ignore */ }
    }
  }, [legacyFrame, near, number, pdf, rotation])

  return (
    <button
      type="button"
      ref={buttonRef}
      className={`pdf-note-thumb ${active ? 'is-active' : ''}`}
      data-pdf-thumb={number}
      onClick={() => onOpen(number)}
      aria-current={active ? 'page' : undefined}
      aria-label={`Seite ${number}`}
    >
      <canvas ref={canvasRef} />
      <small>{number}</small>
    </button>
  )
})

async function outlineFromPdf(pdf: PDFDocumentProxy): Promise<OutlineItem[]> {
  const raw = await pdf.getOutline()
  if (!raw?.length) return []

  const walk = async (items: Array<{ title?: string; dest?: unknown; items?: unknown }>): Promise<OutlineItem[]> => {
    const next: OutlineItem[] = []
    for (const item of items.slice(0, 200)) {
      next.push({
        title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'Abschnitt',
        page: await resolvePdfDestinationPage(pdf as unknown as PdfLinkDocument, item.dest),
        items: Array.isArray(item.items) ? await walk(item.items as Array<{ title?: string; dest?: unknown; items?: unknown }>) : [],
      })
    }
    return next
  }
  return walk(raw as Array<{ title?: string; dest?: unknown; items?: unknown }>)
}

export function PdfNoteView({
  path,
  noteName = path,
  title,
  inputDisabled = false,
  onLayoutChange,
  toolbarSlotId = PDF_TOOLBAR_SLOT_ID,
  recordFrame = true,
  initialPage,
  onPageChange,
  quotes = [],
  onEditMarks,
  sidePages = false,
  onToggleSidePages,
  onPagesOrganized,
  onSideLayout,
  beforeSideRelayout,
  canSideRelayout,
  sidePaper = 'blank',
  sidePaperMm = 0,
  frameMode = 'note',
  textFields,
  onReplaceTextField,
  onOpenUrl,
  onCopyPageLink,
  formFields,
  onToggleFormFields,
  onFormField,
  formFieldPlacing,
}: PdfNoteViewProps) {
  // Boxes on hidden side pages are not on screen, so find and replace leave them alone.
  const sideFieldsHidden = Boolean(onToggleSidePages) && !sidePages
  const findFields = useMemo(() => (textFields ?? []).filter((field) => !(sideFieldsHidden && field.side)).map((field) => ({ id: field.id, page: field.page, text: field.text, x: field.x, y: field.y })), [sideFieldsHidden, textFields])
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [passwordDraft, setPasswordDraft] = useState('')
  // The password belongs to the note it was typed for. The viewer stays mounted when another PDF opens, and a
  // password kept across notes opened the next protected file unasked and skipped the prepared-document hand-off.
  const [passwordEntry, setPasswordEntry] = useState({ noteName, value: '' })
  const password = passwordEntry.noteName === noteName ? passwordEntry.value : ''
  const [needsPassword, setNeedsPassword] = useState(false)
  // The password just tried was refused: the form stays, so it has to say why.
  const [passwordWrong, setPasswordWrong] = useState(false)
  const [pageCount, setPageCount] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [toolbarHost, setToolbarHost] = useState<HTMLElement | null>(null)
  // Re-resolve on every commit: the slot can be re-created (note switch, pen mode), and a host that is no longer
  // in the document would swallow the whole bar.
  useLayoutEffect(() => {
    const live = document.getElementById(toolbarSlotId)
    setToolbarHost((current) => (current === live ? current : live))
  })
  const [pageDraft, setPageDraft] = useState('1')
  const pageInputRef = useRef<HTMLInputElement>(null)
  const [rotation, setRotation] = useState(() => loadPdfTurn(path))
  const [frame, setFrame] = useState<PdfFrame | null>(() => knownPdfFrame(path, frameMode))
  const legacyFrame = frame === 'legacy'
  // The document is adopted only once the frame is known, so no page is laid out in the wrong frame.
  const frameRef = useRef<PdfFrame | null>(frame)
  frameRef.current = frame
  const adoptWhenFrameKnownRef = useRef<(() => void) | null>(null)
  const legacyFrameRef = useRef(legacyFrame)
  legacyFrameRef.current = legacyFrame
  // Renamed or moved: the same file in the same frame. Whatever gets the old path later is another one.
  const wasRef = useRef({ noteName, path })
  useLayoutEffect(() => {
    const was = wasRef.current
    wasRef.current = { noteName, path }
    if (was.noteName !== noteName || was.path === path) return
    const seen = pdfFrameMemory.get(was.path)
    if (seen) pdfFrameMemory.set(path, seen)
    pdfFrameMemory.delete(was.path)
    // Told again under its new name.
    pdfFrameStored.delete(was.path)
  }, [noteName, path])
  useLayoutEffect(() => {
    const known = knownPdfFrame(path, frameMode)
    frameRef.current = known
    setFrame(known)
    if (known) return undefined
    let alive = true
    void window.fanotes.resolvePdfFrame!(path).then((result) => {
      pdfFrameMemory.set(path, result.frame)
      if (result.marked) pdfFrameStored.add(path)
      if (!alive) return
      frameRef.current = result.frame
      setFrame(result.frame)
      const adoptNow = adoptWhenFrameKnownRef.current
      adoptWhenFrameKnownRef.current = null
      adoptNow?.()
    }).catch(() => {
      // Unknown: the old frame is the one that never moves existing ink.
      pdfFrameMemory.set(path, 'legacy')
      if (!alive) return
      frameRef.current = 'legacy'
      setFrame('legacy')
      const adoptNow = adoptWhenFrameKnownRef.current
      adoptWhenFrameKnownRef.current = null
      adoptNow?.()
    })
    return () => { alive = false }
  }, [frameMode, path])
  useEffect(() => {
    if (frameMode === 'legacy' || typeof window.fanotes?.resolvePdfFrame !== 'function') return undefined
    let alive = true
    const ask = async () => {
      const result = await window.fanotes.resolvePdfFrame!(path).catch(() => ({ frame: 'legacy' as const, marked: false }))
      pdfFrameMemory.set(path, result.frame)
      if (result.marked) pdfFrameStored.add(path)
      if (!alive) return
      frameRef.current = result.frame
      setFrame(result.frame)
    }
    const asks = pdfFrameAsks.get(path) ?? new Set()
    pdfFrameAsks.set(path, asks.add(ask))
    return () => {
      alive = false
      asks.delete(ask)
      if (!asks.size && pdfFrameAsks.get(path) === asks) pdfFrameAsks.delete(path)
    }
  }, [frameMode, path])
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width')
  const [scale, setScale] = useState(1)
  const [sidebar, setSidebar] = useState<'none' | 'thumbs' | 'outline'>('none')
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [ocrRunning, setOcrRunning] = useState(false)
  const [ocrPages, setOcrPages] = useState<ReadonlyMap<number, string>>(() => new Map())
  const [pageRatio, setPageRatio] = useState(DEFAULT_PDF_PAGE_RATIO)
  const [fitPageScale, setFitPageScale] = useState(1)
  const pagesRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLElement>(null)
  const scaleRef = useRef(1)
  const changeScaleRef = useRef<(next: number) => void>(() => {})
  const scrollToPageRef = useRef<(page: number) => void>(() => {})
  const layoutTimerRef = useRef<number | null>(null)
  /** Document search asked for this page; the in-document search lands there instead of on the first hit. */
  const revealRef = useRef<{ page: number; query: string; onShown?: () => void } | null>(null)
  const [revealToken, setRevealToken] = useState(0)
  const pdfTaskRef = useRef<PDFDocumentLoadingTask | null>(null)
  const loadedPathRef = useRef('')
  const pdfIdentityRef = useRef<{ noteName: string; size: number; stamp: string } | null>(null)

  // Inside a PaperView the toolbar zoom is the sheet camera: the page column
  // keeps its layout width (ink is 0–1 of the paper) and the camera scales it.
  // Without a camera host (subject book pane) the column width is scaled.
  const camera = usePaperView()
  const cameraHosted = camera !== null
  const cameraZoom = camera?.zoom ?? 1
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const [fit, setFit] = useState<FitZoom>(UNMEASURED_FIT)
  const [cameraMode, setCameraModeState] = useState<ZoomMode>('custom')
  const cameraModeRef = useRef<ZoomMode>('custom')
  const setCameraMode = useCallback((mode: ZoomMode) => {
    cameraModeRef.current = mode
    setCameraModeState(mode)
    // Right away, not with the next render: a camera saved in between would be taken for the fit it was before.
    const scroller = resolvePaperZoomScroller(pagesRef.current)
    if (scroller?.hasAttribute(PAPER_VIEW_FIT_ATTR) && mode === 'custom') scroller.removeAttribute(PAPER_VIEW_FIT_ATTR)
  }, [])
  /** Zoom this view asked the camera for; anything else is the user's own zoom. */
  const expectedZoomRef = useRef<number | null>(null)
  const currentPageRef = useRef(1)
  const jumpHistoryRef = useRef<PdfJumpHistory>(EMPTY_PDF_JUMP_HISTORY)
  const markSelectionRef = useRef<() => void>(() => {})
  const markStepRef = useRef<(direction: 'undo' | 'redo') => boolean>(() => false)
  const zoomKeyRef = useRef<(action: 'in' | 'out' | 'reset') => void>(() => {})
  const [zoomMenu, setZoomMenu] = useState<{ left: number; top: number } | null>(null)

  const measureFit = useCallback((): FitZoom | null => {
    const pages = pagesRef.current
    const scroller = resolvePaperZoomScroller(pages)
    if (!pages || !scroller || !(pages.offsetWidth > 8) || !(scroller.clientWidth > 8)) return null
    const firstPage = pages.querySelector<HTMLElement>('.pdf-note-page')
    const input = {
      viewWidth: scroller.clientWidth,
      viewHeight: scroller.clientHeight,
      columnWidth: pages.offsetWidth,
      pageHeight: firstPage ? firstPage.offsetHeight + PAGE_GAP_PX : 0,
      min: VIEW_ZOOM_MIN,
      max: readSharedZoomMax(),
    }
    return { width: pdfFitWidthZoom(input), page: pdfFitPageZoom(input), measured: true }
  }, [])

  const applyCameraZoom = useCallback((zoom: number, mode: ZoomMode, options: { pageTop?: number; hold?: 'centre' | 'top' } = {}) => {
    const cam = cameraRef.current
    const pages = pagesRef.current
    const scroller = resolvePaperZoomScroller(pages)
    if (!cam || !pages || !scroller) return
    setCameraMode(mode)
    expectedZoomRef.current = zoom
    const viewRect = scroller.getBoundingClientRect()
    // Client box, not the border box: the scrollbar is not part of the viewport.
    cam.zoomTo(zoom, {
      x: viewRect.left + scroller.clientWidth / 2,
      y: viewRect.top + (options.hold === 'top' ? PDF_FIT_GUTTER : scroller.clientHeight / 2),
    })
    // Fit modes centre the column like every PDF viewer; ± steps keep the
    // point under the viewport centre, which is already centred then.
    if (mode !== 'custom') {
      scroller.scrollLeft = pdfColumnCentreScrollLeft(scroller, viewRect.left, pages.getBoundingClientRect())
    }
    if (options.pageTop) {
      const node = pages.querySelector<HTMLElement>(`[data-pdf-page="${options.pageTop}"]`)
      if (node) scroller.scrollTop = pdfPageTopScrollTop(scroller, viewRect.top, node.getBoundingClientRect())
    }
    closeGapAbovePages(scroller, pages)
  }, [setCameraMode])

  const notifyLayout = useCallback(() => {
    if (!onLayoutChange) return
    if (layoutTimerRef.current !== null) window.clearTimeout(layoutTimerRef.current)
    layoutTimerRef.current = window.setTimeout(() => {
      layoutTimerRef.current = null
      onLayoutChange()
    }, 80)
  }, [onLayoutChange])

  // False from the commit that lays out a new document until its first page
  // bitmap (or the cap). See PDF_OPEN_REVEAL_CAP_MS.
  const [firstPaintDone, setFirstPaintDone] = useState(false)
  const handlePageReady = useCallback(() => {
    setFirstPaintDone(true)
    notifyLayout()
  }, [notifyLayout])

  // The file that is open stays open when the note is renamed or moved; one that is still being read is read under its new path.
  const openedRef = useRef({ noteName, path })
  if (openedRef.current.noteName !== noteName || !pdf) openedRef.current = { noteName, path }
  const openedPath = openedRef.current.path

  // A layout effect: a document the app prepared before the switch is adopted
  // before the first paint, so the pages (and the camera fitted to them) are
  // the first frame instead of a loading box that jumps away.
  useLayoutEffect(() => {
    const path = openedPath
    let alive = true
    setLoading(true)
    setFirstPaintDone(false)
    setError(null)
    setNeedsPassword(false)
    setPasswordDraft('')
    if (!password) setPasswordWrong(false)
    setPdf(null)
    setOutline([])
    setOcrPages(new Map())
    setOcrRunning(false)
    pdfIdentityRef.current = null
    setSidebar('none')
    // The turn the user left this note in; set in this layout effect, before the first paint.
    setRotation(loadPdfTurn(path))
    setZoomMode('fit-width')
    setScale(1)
    // Decided once the document is in the DOM (see the layout effect below):
    // a remembered camera is the user's, a first open fits the column.
    setCameraMode('custom')
    expectedZoomRef.current = null
    setFit(UNMEASURED_FIT)
    // The open document; the ratio is page 1 at rotation 0 (rotation was just reset).
    const adoptNow = (loaded: PDFDocumentProxy, task: PDFDocumentLoadingTask, pageRatio: number | null, legacyRatio: number | null = pageRatio) => {
      // A legacy-frame note shows the page without its own /Rotate: use the matching placeholder ratio.
      const ratio = frameRef.current === 'legacy' ? legacyRatio ?? pageRatio : pageRatio
      pdfTaskRef.current = task
      setPdf(loaded)
      setPageCount(loaded.numPages)
      const restored = pdfStartPageForLoad(path, loadedPathRef.current, initialPage)
      loadedPathRef.current = path
      const start = Math.max(1, Math.min(loaded.numPages, restored ?? 1))
      setCurrentPage(start)
      setPageDraft(String(start))
      if (ratio !== null && Number.isFinite(ratio) && ratio > 0) setPageRatio(ratio)
      void outlineFromPdf(loaded).then((items) => { if (alive) setOutline(items) }).catch(() => undefined)
      setLoading(false)
      notifyLayout()
    }
    // A document that waits for the note's frame belongs to nobody yet: torn down in that gap, it is destroyed below.
    const waiting = createAdoptHold()
    const adopt = (loaded: PDFDocumentProxy, task: PDFDocumentLoadingTask, ratio: number | null, legacyRatio: number | null = ratio) => {
      if (frameRef.current !== null) adoptNow(loaded, task, ratio, legacyRatio)
      else {
        waiting.hold(task, () => adoptNow(loaded, task, ratio, legacyRatio))
        adoptWhenFrameKnownRef.current = () => { if (alive) waiting.release() }
      }
    }
    const ready = password ? null : takePreparedPdfDocument(path)
    const adoptedAt = performance.now()
    if (ready) {
      pdfIdentityRef.current = { noteName, size: ready.size, stamp: ready.stamp }
      adopt(ready.pdf, ready.task, ready.ratio, ready.legacyRatio ?? ready.ratio)
    } else {
      void (password ? Promise.resolve(null) : claimPreparingPdfDocument(path)).then(async (claimed) => {
        if (!alive) {
          if (claimed) void claimed.task.destroy().catch(() => undefined)
          return
        }
        if (claimed) {
          pdfIdentityRef.current = { noteName, size: claimed.size, stamp: claimed.stamp }
          adopt(claimed.pdf, claimed.task, claimed.ratio, claimed.legacyRatio ?? claimed.ratio)
          return
        }
        const bytes = await loadVaultPdfBytes(path)
        if (!alive) return
        if (!bytes.length) throw new Error('Die PDF-Datei ist leer.')
        pdfIdentityRef.current = { noteName, size: bytes.byteLength, stamp: pdfByteStamp(bytes) }
        try {
          const { pdf: loaded, task } = await openPdfDocument(bytes, password || undefined, { viewer: true })
          if (!alive) {
            await task.destroy()
            return
          }
          let ratio: number | null = null
          try {
            const firstPage = await loaded.getPage(1)
            const viewport = firstPage.getViewport({ scale: 1, rotation: pdfViewRotation(firstPage, 0, legacyFrameRef.current) })
            ratio = viewport.height / Math.max(1, viewport.width)
          } catch {
            // Keep the A4 fallback.
          }
          if (!alive) {
            await task.destroy()
            return
          }
          adopt(loaded, task, ratio)
        } catch (reason: unknown) {
          const name = reason && typeof reason === 'object' && 'name' in reason ? String(reason.name) : ''
          if (name === 'PasswordException') {
            setPasswordWrong(Boolean(password))
            setNeedsPassword(true)
            setLoading(false)
            setError(null)
            return
          }
          throw reason
        }
      })
      .catch((reason: unknown) => {
        if (!alive) return
        const message = reason instanceof Error ? reason.message : 'Das PDF konnte nicht geöffnet werden.'
        setError(/failed to fetch/iu.test(message)
          ? 'PDF konnte nicht gelesen werden. Bitte erneut importieren oder eine kleinere Datei wählen.'
          : friendlyFileError(message, 'Das PDF konnte nicht geöffnet werden.'))
        // The counter must not keep the previous PDF's page and count (QA D-41).
        setPageCount(0)
        setCurrentPage(1)
        setPageDraft('0')
        setLoading(false)
      })
    }
    return () => {
      alive = false
      waiting.discard()
      adoptWhenFrameKnownRef.current = null
      if (layoutTimerRef.current !== null) window.clearTimeout(layoutTimerRef.current)
      const task = pdfTaskRef.current
      pdfTaskRef.current = null
      // Torn down in the same breath as it was adopted (StrictMode's replay):
      // hand the document back so the replay does not read the file again.
      if (ready && task === ready.task && performance.now() - adoptedAt < PDF_RETURN_WINDOW_MS) {
        returnPreparedPdfDocument(ready)
        return
      }
      void task?.destroy().catch(() => undefined)
    }
  }, [noteName, notifyLayout, openedPath, password, setCameraMode])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || !pdf || firstPaintDone) return
    const sheet = view.closest<HTMLElement>('.unified-paper') ?? view
    sheet.classList.add(PDF_OPENING_CLASS)
    const timer = window.setTimeout(() => setFirstPaintDone(true), PDF_OPEN_REVEAL_CAP_MS)
    return () => {
      window.clearTimeout(timer)
      sheet.classList.remove(PDF_OPENING_CLASS)
    }
  }, [firstPaintDone, pdf])

  useEffect(() => {
    if (!pdf) return undefined
    const identity = pdfIdentityRef.current
    if (!identity || identity.noteName !== noteName) return undefined
    const signal = { cancelled: false }
    void runLocalPdfOcr({
      path,
      pdf,
      size: identity.size,
      stamp: identity.stamp,
      signal: { cancelled: () => signal.cancelled },
      focusPage: () => currentPageRef.current,
      onPages: (pages) => {
        if (!signal.cancelled) setOcrPages(pages)
      },
      onState: (running) => {
        if (!signal.cancelled) setOcrRunning(running)
      },
    })
    return () => {
      signal.cancelled = true
      setOcrRunning(false)
    }
  }, [noteName, path, pdf])

  useEffect(() => {
    if (!onPageChange || pageCount < 1) return
    onPageChange(currentPage, pageCount)
  }, [currentPage, onPageChange, pageCount])

  useEffect(() => {
    const stage = pagesRef.current?.closest('.unified-note-view') as HTMLElement | null
    if (!stage) return
    const update = () => {
      const width = Math.max(1, stage.clientWidth - 48)
      const height = Math.max(1, stage.clientHeight - 96)
      const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, (height / Math.max(1, width * pageRatio))))
      setFitPageScale(Number.isFinite(next) ? next : 1)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [pageRatio])

  const appliedScale = zoomMode === 'fit-page' ? fitPageScale : scale
  scaleRef.current = appliedScale
  currentPageRef.current = currentPage

  useLayoutEffect(() => {
    if (!pdf) return
    const cam = cameraRef.current
    // A remembered camera (PaperView) reopens the exact spot; page-into-view
    // would yank it to the page centre and a fit would overrule the user.
    // A remembered fit ("Breite"/"Seite") is fitted again to the pages as they are now: its zoom was the fit
    // of the layout the pages had when it was saved, which on a slow open with side pages was the layout
    // before the side pages came (136 % instead of 68 %).
    // The pane's own camera: the second pane and a window of its own do not take over the main pane's fit.
    const remembered = recallPaperView(loadPaperViewMemory(), cam ? cam.memoryKey : path)
    if ((cam ? cam.recalled : remembered) && !(cam && remembered?.fit)) {
      if (cam) setCameraMode('custom')
      return
    }
    if (cam && remembered?.fit) {
      const measured = measureFit()
      const mode = remembered.fit === 'page' ? 'fit-page' : 'fit-width'
      if (measured) {
        setFit(measured)
        applyCameraZoom(mode === 'fit-page' ? measured.page : measured.width, mode)
      } else {
        setCameraMode(mode)
      }
      return
    }
    if (cam) {
      // First open: the page column fills the viewport width, the start page
      // sits at the top — no empty stage beside a 900px column on a wide window.
      const measured = measureFit()
      if (measured) {
        setFit(measured)
        applyCameraZoom(measured.width, 'fit-width', { pageTop: currentPageRef.current })
      } else {
        setCameraMode('fit-width')
      }
      return
    }
    const node = pagesRef.current?.querySelector(`[data-pdf-page="${currentPageRef.current}"]`)
    node?.scrollIntoView({ block: pdfPageScrollIntoViewBlock('center'), behavior: 'auto' })
    // Book pane: go back to the exact spot inside the page, not its centre.
    const scroller = viewRef.current
    const spot = loadPdfReadingSpot(path)
    if (!scroller || !spot || spot.page !== currentPageRef.current) return undefined
    let stopped = false
    let frames = 4
    let frame = 0
    const apply = () => {
      const target = pagesRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${spot.page}"]`)
      if (!target) return
      const rect = target.getBoundingClientRect()
      const delta = pdfScrollDeltaForSpot(scroller.getBoundingClientRect().top, { top: rect.top, height: rect.height }, spot.frac)
      if (Math.abs(delta) >= 1) scroller.scrollTop += delta
    }
    const stop = () => { stopped = true }
    const tick = () => {
      frame = 0
      if (stopped) return
      apply()
      frames -= 1
      if (frames > 0) frame = window.requestAnimationFrame(tick)
    }
    apply()
    frame = window.requestAnimationFrame(tick)
    scroller.addEventListener('wheel', stop, { passive: true })
    scroller.addEventListener('pointerdown', stop, { passive: true })
    scroller.addEventListener('keydown', stop)
    return () => {
      stopped = true
      if (frame) window.cancelAnimationFrame(frame)
      scroller.removeEventListener('wheel', stop)
      scroller.removeEventListener('pointerdown', stop)
      scroller.removeEventListener('keydown', stop)
    }
    // The path only names the remembered place: a renamed note is where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyCameraZoom, measureFit, noteName, pdf, setCameraMode])

  // Book pane (no sheet camera): remember page + offset inside the page.
  useEffect(() => {
    if (cameraHosted || !pdf) return undefined
    const scroller = viewRef.current
    if (!scroller) return undefined
    let timer = 0
    const save = () => {
      timer = 0
      const pages = pagesRef.current
      if (!pages) return
      const boxes = Array.from(pages.querySelectorAll<HTMLElement>('[data-pdf-page]')).map((el) => {
        const rect = el.getBoundingClientRect()
        return { page: Number(el.dataset.pdfPage) || 1, top: rect.top, height: rect.height }
      })
      const spot = pdfSpotFromBoxes(scroller.getBoundingClientRect().top, boxes)
      if (spot) savePdfReadingSpot(path, spot)
    }
    const onScroll = () => {
      if (!timer) timer = window.setTimeout(save, 250)
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      if (timer) { window.clearTimeout(timer); save() }
    }
  }, [cameraHosted, pdf, path])

  // Fit factors follow the viewport and the page boxes (ratios arrive per page).
  useEffect(() => {
    if (!cameraHosted || !pdf) return
    const pages = pagesRef.current
    const scroller = resolvePaperZoomScroller(pages)
    if (!pages || !scroller) return
    let frame = 0
    const update = () => {
      frame = 0
      const measured = measureFit()
      if (!measured) return
      setFit((current) => (
        current.measured && Math.abs(current.width - measured.width) < 0.001 && Math.abs(current.page - measured.page) < 0.001
          ? current
          : measured
      ))
    }
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(scroller)
    observer.observe(pages)
    const firstPage = pages.querySelector<HTMLElement>('.pdf-note-page')
    if (firstPage) observer.observe(firstPage)
    schedule()
    return () => {
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [cameraHosted, measureFit, pdf, pageRatio])

  // The user zoomed the sheet themselves (wheel, pinch, HUD): the toolbar
  // shows that zoom and stops re-fitting on resize.
  const seenZoomRef = useRef(cameraZoom)
  useEffect(() => {
    const zoomed = seenZoomRef.current !== cameraZoom
    seenZoomRef.current = cameraZoom
    if (!cameraHosted || !fit.measured) return
    const expected = expectedZoomRef.current
    if (expected !== null && Math.abs(cameraZoom - expected) <= 0.006) return
    // Not the user's zoom: only the pane has another width now (the fit follows below), or this is still the picture from
    // before the fit, which the camera already has. Taken for the user's, the page kept the width of the pane before.
    if (cameraModeRef.current !== 'custom' && !zoomed) return
    if (expected !== null && Math.abs((cameraRef.current?.liveZoom() ?? cameraZoom) - expected) <= 0.006) return
    expectedZoomRef.current = null
    const derived = pdfZoomModeForZoom(cameraZoom, fit)
    // A remembered zoom that happens to match "Breite" or "Seite" must stay
    // the user's camera. Reclassifying it re-applies the fit and recentres.
    if (cameraRef.current?.recalled && cameraModeRef.current === 'custom') return
    if (derived !== cameraModeRef.current) setCameraMode(derived)
  }, [cameraHosted, cameraZoom, fit, setCameraMode])

  // The camera memory (PaperView) records whether this camera is a fit, so a reopen fits again instead of
  // restoring the fit's zoom of another layout.
  useEffect(() => {
    if (!cameraHosted || !pdf) return undefined
    const scroller = resolvePaperZoomScroller(pagesRef.current)
    if (!scroller) return undefined
    const fit = cameraMode === 'fit-width' ? 'width' : cameraMode === 'fit-page' ? 'page' : null
    if (fit) scroller.setAttribute(PAPER_VIEW_FIT_ATTR, fit)
    else scroller.removeAttribute(PAPER_VIEW_FIT_ATTR)
    return () => scroller.removeAttribute(PAPER_VIEW_FIT_ATTR)
  }, [cameraHosted, cameraMode, pdf])

  // Viewport or page boxes changed while a fit mode is active: keep the fit.
  useEffect(() => {
    if (!cameraHosted || !pdf || !fit.measured) return
    const mode = cameraModeRef.current
    // The line at the top stays there: around the middle, a narrower window would pull the page down.
    if (mode === 'fit-width') applyCameraZoom(fit.width, 'fit-width', { hold: 'top' })
    else if (mode === 'fit-page') applyCameraZoom(fit.page, 'fit-page', { hold: 'top' })
  }, [applyCameraZoom, cameraHosted, fit, pdf])

  const chosenPageRef = useRef<{ page: number; top: number | null } | null>(null)
  const chosenRestRef = useRef(0)
  const restAtChosenPage = useCallback((chosen: { page: number; top: number | null }) => {
    window.clearTimeout(chosenRestRef.current)
    chosenRestRef.current = window.setTimeout(() => {
      if (chosenPageRef.current === chosen) chosen.top = (resolvePaperZoomScroller(pagesRef.current) ?? viewRef.current)?.scrollTop ?? null
    }, 250)
  }, [])
  const choosePage = useCallback((page: number) => {
    chosenPageRef.current = { page, top: null }
    restAtChosenPage(chosenPageRef.current)
    setCurrentPage(page)
    setPageDraft(String(page))
  }, [restAtChosenPage])
  useEffect(() => () => window.clearTimeout(chosenRestRef.current), [])

  const scrollToPage = useCallback((page: number, options: { history?: boolean; jump?: boolean } = {}) => {
    const target = Math.max(1, Math.min(pageCount || 1, Math.round(page)))
    if (options.history !== false) jumpHistoryRef.current = recordPdfJump(jumpHistoryRef.current, currentPageRef.current, target)
    const node = pagesRef.current?.querySelector(`[data-pdf-page="${target}"]`)
    const show = (behavior: ScrollBehavior) => node?.scrollIntoView({ block: pdfPageScrollIntoViewBlock('center'), behavior })
    announcePaperCameraTravels(resolvePaperZoomScroller(pagesRef.current), () => show('instant'))
    show(options.jump ? 'instant' : 'smooth')
    choosePage(target)
  }, [choosePage, pageCount])
  scrollToPageRef.current = scrollToPage

  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const followPdfLink = useCallback((target: PdfLinkTarget) => {
    if (!('page' in target)) { onOpenUrlRef.current?.(target.url); return }
    // A page jump is recorded, so Alt+Left returns to the link. The view takes the keys:
    // the clicked link leaves the DOM once its page is far away.
    scrollToPageRef.current(target.page)
    viewRef.current?.focus({ preventScroll: true })
  }, [])

  // The page number names the page that fills most of the window. (The pages' own observers look 400 px beyond the window
  // and speak only at a few steps, so a page scrolled through could stay unmentioned and the number stood still.)
  // A page chosen by the app (page box, find, thumbnail) keeps its number until the user scrolls on from there.
  useEffect(() => {
    const scroller = resolvePaperZoomScroller(pagesRef.current) ?? viewRef.current
    if (!pdf || !scroller) return undefined
    let frame = 0
    const read = () => {
      frame = 0
      const pages = pagesRef.current?.querySelectorAll<HTMLElement>('.pdf-note-page')
      if (!pages?.length) return
      const chosen = chosenPageRef.current
      // Still on its way there, or arrived: the place counts once the scrolling has stopped.
      if (chosen && chosen.page === currentPageRef.current) {
        if (chosen.top === null) { restAtChosenPage(chosen); return }
        if (Math.abs(scroller.scrollTop - chosen.top) < 24) return
      }
      chosenPageRef.current = null
      const top = scroller.getBoundingClientRect().top
      const next = pdfPageInView(pages.length, (index) => pages[index].getBoundingClientRect(), top, top + scroller.clientHeight, currentPageRef.current)
      if (next === currentPageRef.current) return
      setCurrentPage(next)
      if (document.activeElement !== pageInputRef.current) setPageDraft(String(next))
    }
    const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(read) }
    const onWheel = (event: WheelEvent) => { if (!event.ctrlKey && !event.metaKey) chosenPageRef.current = null }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', onWheel)
      window.cancelAnimationFrame(frame)
    }
  }, [cameraHosted, pdf, restAtChosenPage])

  const handlePageRatio = useCallback((page: number, ratio: number) => {
    if (page === 1) setPageRatio(ratio)
  }, [])

  const changeScale = useCallback((next: number, mode: ZoomMode = 'custom') => {
    setZoomMode(mode)
    setScale(Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(next * 100) / 100)))
    notifyLayout()
  }, [notifyLayout])
  changeScaleRef.current = changeScale

  useEffect(() => {
    if (cameraHosted) return undefined
    const node = viewRef.current
    if (!node) return undefined
    const host = (node.closest('[data-hand-gesture-root]') as HTMLElement | null) ?? node
    let pageCarry = 0
    let lastWheelAt = 0
    // One scale change (a React render and a column re-layout) per frame, not
    // per wheel event: a trackpad pinch sends several events a frame.
    let wheelFrame = 0
    const applyWheelScale = () => {
      wheelFrame = 0
      changeScaleRef.current(scaleRef.current)
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      if (event.cancelable) event.preventDefault()
      event.stopPropagation()
      lastWheelAt = performance.now()
      const factor = isPinchZoomWheel(event) ? zoomFactorFromPinchWheel(event.deltaY) : pinchFactorFromWheel(event.deltaY)
      scaleRef.current = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scaleRef.current * factor))
      if (!wheelFrame) wheelFrame = window.requestAnimationFrame(applyWheelScale)
    }
    host.addEventListener('wheel', onWheel, { capture: true, passive: false })
    const unbind = bindHandGestures(host, {
      captureNavigation: true,
      onPan: (dx, dy) => {
        const top = node.scrollTop
        const left = node.scrollLeft
        node.scrollTop -= dy
        node.scrollLeft -= dx
        if (node.scrollTop !== top || node.scrollLeft !== left) {
          pageCarry = 0
          return
        }
        pageCarry += dy
        if (Math.abs(pageCarry) < 80) return
        const delta = pageCarry > 0 ? -1 : 1
        pageCarry = 0
        scrollToPageRef.current(currentPageRef.current + delta)
      },
      onPinch: (factor) => {
        const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scaleRef.current * factor))
        scaleRef.current = next
        changeScaleRef.current(next)
      },
    })
    const subscribe = window.fanotes?.onSheetZoom
    const unsubscribe = typeof subscribe === 'function'
      ? subscribe((direction) => {
        if (performance.now() - lastWheelAt < 80) return
        if (!shouldTakeSheetZoom(host, document.querySelectorAll('[data-hand-gesture-root]').length === 1)) return
        const delta = direction === 'in' ? SCALE_STEP : -SCALE_STEP
        const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scaleRef.current + delta))
        scaleRef.current = next
        changeScaleRef.current(next)
      })
      : undefined
    return () => {
      if (wheelFrame) window.cancelAnimationFrame(wheelFrame)
      host.removeEventListener('wheel', onWheel, { capture: true })
      unbind()
      unsubscribe?.()
    }
  }, [cameraHosted])

  const find = usePdfFind({
    path,
    pdf,
    viewRef,
    pagesRef,
    ocrPages,
    currentPage,
    rotation,
    fields: findFields,
    onReplaceField: onReplaceTextField,
    onPage: (page) => {
      jumpHistoryRef.current = recordPdfJump(jumpHistoryRef.current, currentPageRef.current, page)
      choosePage(page)
    },
  })

  useEffect(() => subscribePdfReveal(path, (request) => {
    revealRef.current = { page: request.page, query: request.query, onShown: request.onShown }
    setRevealToken(request.token)
  }), [path])

  useEffect(() => {
    const reveal = revealRef.current
    if (!reveal || !pdf || !revealToken) return
    const target = Math.min(Math.max(1, reveal.page), pdf.numPages)
    // The view restores its start page while it lays out; keep going until
    // the requested page is really on screen and stays there.
    let cancelled = false
    let stable = 0
    let tries = 0
    const settle = () => {
      if (cancelled) return
      const node = pagesRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${target}"]`)
      const box = node?.getBoundingClientRect()
      const onScreen = Boolean(box && box.height > 0 && box.top < window.innerHeight * 0.75 && box.bottom > window.innerHeight * 0.25)
      if (onScreen) stable += 1
      else {
        stable = 0
        if (node) {
          node.scrollIntoView({ block: 'center' })
          choosePage(target)
        }
      }
      tries += 1
      if (stable < 3 && tries < 60) window.setTimeout(settle, 150)
    }
    scrollToPage(target, { jump: Boolean(reveal.onShown) })
    reveal.onShown?.()
    window.setTimeout(settle, 150)
    if (reveal.query.trim()) {
      // The vault search found the words on this page: the find bar opens there with the query typed in.
      find.openBar(reveal.query.trim(), target)
      revealRef.current = null
    } else {
      revealRef.current = null
    }
    return () => { cancelled = true }
  }, [revealToken, pdf, scrollToPage]) // eslint-disable-line react-hooks/exhaustive-deps

  // Right after a PDF is opened from the file list the focus is still in the list: Ctrl+F means the PDF on screen there
  // too. A text field, a dialog or a second PDF beside this one keeps the key.
  // Page up / down and Strg+G (page number) the same; a list whose focus stands on another entry keeps its own paging.
  const openFindRef = useRef(find.openBar)
  openFindRef.current = find.openBar
  useEffect(() => {
    if (inputDisabled) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.altKey) return
      const mod = event.ctrlKey || event.metaKey
      const letter = mod ? keyOf(event).toLowerCase() : ''
      const paging = !mod && (event.key === 'PageDown' || event.key === 'PageUp')
      if (letter !== 'f' && letter !== 'g' && !paging) return
      const view = viewRef.current
      const target = event.target instanceof Element ? event.target : null
      if (!view?.getClientRects().length || (target && view.contains(target))) return
      if (target?.closest('input, textarea, select, [contenteditable="true"], .modal-backdrop, [role="dialog"], [role="menu"]') || document.querySelector('.modal-backdrop')) return
      if ([...document.querySelectorAll('.pdf-note-view')].filter((other) => other.getClientRects().length).length !== 1) return
      if (paging && target?.closest('.sidebar, .pdf-note-sidebar') && target.closest<HTMLElement>('[data-path]')?.dataset.path !== path) return
      event.preventDefault()
      if (letter === 'f') openFindRef.current()
      else if (letter === 'g') pageInputRef.current?.focus()
      else {
        scrollToPageRef.current(currentPageRef.current + (event.key === 'PageDown' ? 1 : -1))
        view.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inputDisabled, path])

  const handleChromeKey = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (inputDisabled) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea')) return
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'f') {
      event.preventDefault()
      find.openBar()
      return
    }
    if (event.key === 'F3' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      find.step(event.shiftKey ? -1 : 1)
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && keyOf(event).toLowerCase() === 'g') {
      event.preventDefault()
      pageInputRef.current?.focus()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'h') {
      event.preventDefault()
      find.openBar(undefined, undefined, true)
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'h') {
      event.preventDefault()
      markSelectionRef.current()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ['z', 'y'].includes(keyOf(event).toLowerCase())) {
      const direction = keyOf(event).toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo'
      if (markStepRef.current(direction)) event.preventDefault()
      return
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      // Back / forward through page jumps (outline, thumbnail, go to page, search result, link).
      // With no jump left, the key goes on to the note history.
      const step = event.key === 'ArrowLeft' ? stepPdfJumpBack : stepPdfJumpForward
      const moved = step(jumpHistoryRef.current, currentPageRef.current)
      if (moved) {
        event.preventDefault()
        jumpHistoryRef.current = moved.history
        scrollToPage(moved.page, { history: false })
      }
      return
    }
    if (!cameraHosted && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const zoomKey = event.key === '=' || event.key === '+' ? 'in' : event.key === '-' || event.key === '_' ? 'out' : event.key === '0' ? 'reset' : null
      if (zoomKey) {
        event.preventDefault()
        zoomKeyRef.current(zoomKey)
        return
      }
    }
    // The thumbnail and outline lists, selects and sliders keep their own arrow / Page / Home / End keys.
    if (target.closest('.pdf-note-sidebar, select, [role="listbox"], [role="slider"], [role="menu"]')) return
    // Space pages down, Shift+Space up, as in every PDF viewer. Buttons keep Space for their own click.
    const spacePage = event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !target.closest('button, a, summary, [role="button"]')
    if (spacePage) {
      event.preventDefault()
      scrollToPage(currentPage + (event.shiftKey ? -1 : 1))
    } else if (event.key === 'PageDown') {
      event.preventDefault()
      scrollToPage(currentPage + 1)
    } else if (event.key === 'PageUp') {
      event.preventDefault()
      scrollToPage(currentPage - 1)
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      // Up / Down read through a page line by line (a whole page per key skipped the middle of tall pages).
      const scroller = pdfScroller(pagesRef.current)
      if (!scroller) return
      event.preventDefault()
      const step = Math.max(40, Math.round(scroller.clientHeight * 0.08))
      announcePaperCameraTravels(scroller)
      scroller.scrollBy({ top: event.key === 'ArrowDown' ? step : -step, behavior: event.repeat ? 'auto' : 'smooth' })
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      // Left / Right turn the page, unless the zoomed page is wider than the view: then they pan sideways.
      const scroller = pdfScroller(pagesRef.current)
      if (scroller && scroller.scrollWidth > scroller.clientWidth + 2) return
      event.preventDefault()
      scrollToPage(currentPage + (event.key === 'ArrowRight' ? 1 : -1))
    } else if (event.key === 'Home') {
      event.preventDefault()
      scrollToPage(1)
    } else if (event.key === 'End') {
      event.preventDefault()
      scrollToPage(pageCount)
    }
  }, [cameraHosted, currentPage, find, inputDisabled, pageCount, scrollToPage])

  const renderOutline = (items: OutlineItem[], depth = 0) => items.map((item, index) => (
    <li key={`${depth}-${index}-${item.title}`}>
      <button
        type="button"
        disabled={!item.page}
        onClick={() => item.page && scrollToPage(item.page)}
      >
        <span data-i18n-ignore="">{item.title}</span>
        {item.page ? <small>{item.page}</small> : null}
      </button>
      {item.items.length > 0 && <ul>{renderOutline(item.items, depth + 1)}</ul>}
    </li>
  ))

  const shownMode: ZoomMode = cameraHosted ? cameraMode : zoomMode
  const zoomLabel = cameraHosted
    ? `${Math.round(cameraZoom * 100)} %`
    : zoomMode === 'fit-width' ? 'Breite' : zoomMode === 'fit-page' ? 'Seite' : `${Math.round(appliedScale * 100)} %`
  const zoomOutDisabled = cameraHosted ? cameraZoom <= VIEW_ZOOM_MIN + 1e-6 : appliedScale <= MIN_SCALE
  const zoomInDisabled = cameraHosted ? cameraZoom >= readSharedZoomMax() - 1e-6 : appliedScale >= MAX_SCALE
  const stepCameraZoom = (direction: 1 | -1) => {
    const cam = cameraRef.current
    const scroller = resolvePaperZoomScroller(pagesRef.current)
    if (!cam || !scroller) return
    setCameraMode('custom')
    const live = cam.liveZoom()
    const next = pdfZoomStep(live, direction, VIEW_ZOOM_MIN, readSharedZoomMax())
    if (Math.abs(next - live) < 0.0005) return
    expectedZoomRef.current = next
    const box = scroller.getBoundingClientRect()
    cam.zoomBy(next - live, {
      x: box.left + scroller.clientWidth / 2,
      y: box.top + scroller.clientHeight / 2,
    })
    if (pagesRef.current) closeGapAbovePages(scroller, pagesRef.current)
  }
  const zoomOut = () => {
    if (cameraHosted) stepCameraZoom(-1)
    else changeScale(appliedScale - SCALE_STEP)
  }
  const zoomIn = () => {
    if (cameraHosted) stepCameraZoom(1)
    else changeScale(appliedScale + SCALE_STEP)
  }
  const fitWidth = () => {
    if (cameraHosted) {
      const measured = measureFit()
      if (measured) setFit(measured)
      applyCameraZoom((measured ?? fit).width, 'fit-width')
      return
    }
    setZoomMode('fit-width')
    setScale(1)
    notifyLayout()
  }
  const fitPage = () => {
    if (cameraHosted) {
      const measured = measureFit()
      if (measured) setFit(measured)
      applyCameraZoom((measured ?? fit).page, 'fit-page', { pageTop: currentPage })
      return
    }
    setZoomMode('fit-page')
  }
  useEffect(() => {
    if (!zoomMenu) return undefined
    const close = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.pdf-zoom-menu, .pdf-zoom-button')) return
      setZoomMenu(null)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setZoomMenu(null) }
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [zoomMenu])
  const markTools = usePdfMarkTools({
    rootRef: viewRef,
    quotes,
    onEditMarks,
    enabled: !inputDisabled,
    onShowPage: (page) => { if (page !== currentPageRef.current) scrollToPage(page) },
  })
  const markSelection = () => markTools.markSelection()
  markSelectionRef.current = markSelection
  markStepRef.current = markTools.step
  zoomKeyRef.current = (action) => { if (action === 'in') zoomIn(); else if (action === 'out') zoomOut(); else fitWidth() }
  const zoomPresets = pdfZoomPresetsWithin(cameraHosted ? VIEW_ZOOM_MIN : MIN_SCALE, cameraHosted ? readSharedZoomMax() : MAX_SCALE)
  const currentZoomValue = cameraHosted ? cameraZoom : appliedScale
  const applyZoomPreset = (value: number) => {
    setZoomMenu(null)
    if (cameraHosted) {
      applyCameraZoom(value, 'custom')
      announcePaperCameraMoved(resolvePaperZoomScroller(pagesRef.current))
    }
    else changeScale(value)
  }
  // One list per marked page, rebuilt only when the marks themselves change, so
  // unmarked and unchanged pages are not re-rendered.
  const quotesKey = quotes.map((mark) => `${mark.page}\u0002${quoteRefKey(mark)}`).join('\u0001')
  const pageQuotes = useMemo(() => {
    const byPage = new Map<number, PdfQuoteRef[]>()
    for (const mark of quotes) {
      const list = byPage.get(mark.page) ?? []
      list.push({ id: mark.id, quote: mark.quote, nth: mark.nth, color: mark.color, pre: mark.pre, post: mark.post, kind: mark.kind })
      byPage.set(mark.page, list)
    }
    return byPage
  }, [quotesKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Every page's box in points, read once per document, so each page (and
  // each side page pair) has its exact height before the ink board, the text
  // boxes and the note links measure the sheet. Handwriting is stored as a
  // fraction of the whole sheet: with a page that only had the first page's
  // ratio until it scrolled near, the sheet's height depended on which pages
  // had been seen, and on a slow open the ink was laid out (and rescaled)
  // against a sheet that changed under it.
  const [sideSizes, setSideSizes] = useState<{ pdf: PDFDocumentProxy; legacyFrame: boolean; sizes: PdfSidePageSize[] | null } | null>(null)
  const sizesRead = Boolean(sideSizes && sideSizes.pdf === pdf && sideSizes.legacyFrame === legacyFrame)
  const pageSizes = sizesRead ? sideSizes?.sizes ?? null : null
  useEffect(() => {
    if (!pdf || sizesRead) return undefined
    let alive = true
    void (async () => {
      const sizes: PdfSidePageSize[] = new Array(pdf.numPages)
      // A few pages at a time: one worker round trip each, without queueing hundreds ahead of the visible page.
      const batch = 16
      for (let first = 1; first <= pdf.numPages; first += batch) {
        const numbers = Array.from({ length: Math.min(batch, pdf.numPages - first + 1) }, (_, index) => first + index)
        const pages = await Promise.all(numbers.map((number) => pdf.getPage(number)))
        if (!alive) return
        pages.forEach((page, index) => {
          const viewport = page.getViewport({ scale: 1, rotation: pdfViewRotation(page, 0, legacyFrame) })
          sizes[numbers[index] - 1] = { width: viewport.width, height: viewport.height }
        })
      }
      if (alive) setSideSizes({ pdf, legacyFrame, sizes })
    })().catch((reason: unknown) => {
      if (!alive) return
      console.error('Seitengrößen konnten nicht gelesen werden.', reason)
      // The pages then take their own ratio as they are painted, as before.
      setSideSizes({ pdf, legacyFrame, sizes: null })
    })
    return () => { alive = false }
  }, [legacyFrame, pdf, sizesRead])
  // A PDF with a page of its own /Rotate is where the two ink frames differ: the app is told the frame once and writes it with
  // the first stroke, so a note that is blank today is not read as an old one then. Looking at a PDF writes nothing.
  useEffect(() => {
    if (!pdf || !frame || !recordFrame || frameMode !== 'note' || inputDisabled || pdfFrameStored.has(path) || typeof window.fanotes?.resolvePdfFrame !== 'function') return undefined
    let alive = true
    void (async () => {
      const pages: Array<{ rotate: number }> = []
      for (let number = 1; number <= pdf.numPages; number += 1) {
        const page = await pdf.getPage(number)
        pages.push({ rotate: page.rotate })
        try { page.cleanup() } catch { /* ignore */ }
        if (!alive) return
        if (pdfHasOwnRotation(pages)) break
      }
      if (!alive || !pdfHasOwnRotation(pages)) return
      pdfFrameStored.add(path)
      await window.fanotes.resolvePdfFrame!(path, frame, true)
    })().catch(() => { pdfFrameStored.delete(path) })
    return () => { alive = false }
  }, [frame, frameMode, inputDisabled, path, pdf, recordFrame])
  const sideStep = sidePagePaperStepPercent(sidePaper, sidePaperMm)
  const sideActive = Boolean(sidePages && pdf && pageSizes && pageSizes.length === pdf.numPages)
  // Marks the sheet once every page has its final box (or the sizes could not be read): only then do the
  // ink board and the layers that place marks on the pages take its measurements.
  const pagesSized = Boolean(pdf && sizesRead)
  useLayoutEffect(() => {
    const paper = viewRef.current?.closest<HTMLElement>('.unified-paper')
    if (!pagesSized || !paper) return undefined
    // Held, not set once: the sheet's class attribute is also written by others, and without this mark the ink
    // board and the text boxes on the pages stay hidden.
    return holdPaperClass(paper, PDF_PAGES_SIZED_CLASS)
  }, [pagesSized])

  useLayoutEffect(() => {
    const paper = viewRef.current?.closest<HTMLElement>('.unified-paper')
    if (!sideActive || !paper) return undefined
    return holdPaperClass(paper, SIDE_PAGES_PAPER_CLASS)
  }, [sideActive])

  useLayoutEffect(() => {
    if (!onSideLayout) return undefined
    if (!sideActive || !pdf || !pageSizes) {
      onSideLayout(null)
      return undefined
    }
    const measure = (): PdfSideLayout | null => {
      const paper = viewRef.current?.closest<HTMLElement>('.unified-paper')
      const pages = pagesRef.current
      if (!paper || !pages || !(paper.offsetWidth > 0)) return null
      const paperRect = paper.getBoundingClientRect()
      if (!(paperRect.width > 0)) return null
      const scale = paper.offsetWidth / paperRect.width
      const firstPdf = pages.querySelector('[data-pdf-page]')
      const sideNodes = [...pages.querySelectorAll('[data-pdf-side-page]')]
      if (!firstPdf || sideNodes.length !== pageSizes.length) return null
      const column = paperBoxOf(firstPdf, paperRect, scale)
      return {
        paperWidth: paper.offsetWidth,
        paperHeight: paper.offsetHeight,
        scrollerWidth: resolvePaperZoomScroller(paper)?.clientWidth ?? paper.offsetWidth,
        pdfColumnLeft: column.left,
        pdfColumnWidth: column.width,
        rotation,
        pages: sideNodes.map((node) => paperBoxOf(node, paperRect, scale)),
        sizes: pageSizes,
      }
    }
    onSideLayout({ path, epoch: `${noteName}:${rotation}:${pageSizes.length}`, measure })
    return () => onSideLayout(null)
  }, [noteName, onSideLayout, pageSizes, path, pdf, rotation, sideActive])

  const [organizerOpen, setOrganizerOpen] = useState(false)
  const pathRef = useRef(path)
  pathRef.current = path
  const rotationRef = useRef(rotation)
  rotationRef.current = rotation
  // Clicks queue: each turn starts from the turn the one before it stored, not from the render it was clicked in.
  const turnChainRef = useRef<Promise<void>>(Promise.resolve())
  const rotatePages = () => {
    const run = async () => {
      const turnedPath = path
      const next = await rotatePdfTurn({
        path: turnedPath,
        rotation,
        currentRotation: () => rotationRef.current,
        beforeTurn: sideActive && beforeSideRelayout
          ? async () => {
            if (canSideRelayout && !(await canSideRelayout())) return false
            onSideLayout?.(null)
            return beforeSideRelayout()
          }
          : null,
        currentPath: () => pathRef.current,
      })
      if (next === null) return
      rotationRef.current = next
      setRotation(next)
      savePdfTurn(turnedPath, next)
    }
    const queued = turnChainRef.current.then(run, run)
    turnChainRef.current = queued.catch(() => undefined)
    return queued
  }

  // Every page has a thumbnail. Only the first 80 used to, so pages 81 and on
  // of a longer PDF could not be reached from the rail.
  const thumbs = useMemo(() => (pdf ? Array.from({ length: pdf.numPages }, (_, index) => index + 1) : []), [pdf])
  const [thumbRail, setThumbRail] = useState<HTMLElement | null>(null)
  const thumbWatch = useMemo(() => (thumbRail ? createPdfThumbWatch(thumbRail) : null), [thumbRail])
  useEffect(() => () => thumbWatch?.disconnect(), [thumbWatch])
  // The current page's thumbnail follows the reader. The rail is scrolled
  // itself: scrollIntoView would also move the page column around it.
  useLayoutEffect(() => {
    if (!thumbRail || sidebar !== 'thumbs') return
    const node = thumbRail.querySelector<HTMLElement>(`.pdf-note-thumb[data-pdf-thumb="${currentPage}"]`)
    if (!node) return
    const next = pdfThumbnailRailScrollTop(thumbRail.scrollTop, thumbRail.clientHeight, node.offsetTop, node.offsetHeight)
    if (next != null) thumbRail.scrollTop = next
  }, [currentPage, sidebar, thumbRail])

  // Inside the sheet camera the rail docks beside the scroller, not on the
  // paper: there it zoomed with the page (blurry, pushed out of the window),
  // took the white sheet's colours and narrowed the page column under the ink.
  const [railDock, setRailDock] = useState<{ host: HTMLElement; left: number; top: number; height: number } | null>(null)
  const railDocked = cameraHosted && sidebar !== 'none' && pdf !== null && !error
  useLayoutEffect(() => {
    if (!railDocked) return undefined
    const scroller = resolvePaperZoomScroller(viewRef.current)
    const host = scroller?.parentElement
    if (!scroller || !host) return undefined
    // CSS makes room for the rail by this attribute.
    scroller.dataset.pdfRail = sidebar
    const measure = () => {
      const left = scroller.offsetLeft - (parseFloat(window.getComputedStyle(scroller).marginLeft) || 0)
      const top = scroller.offsetTop
      const height = scroller.offsetHeight
      setRailDock((current) => (
        current && current.host === host && current.left === left && current.top === top && current.height === height
          ? current
          : { host, left, top, height }
      ))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    observer.observe(host)
    return () => {
      observer.disconnect()
      delete scroller.dataset.pdfRail
      setRailDock(null)
    }
  }, [railDocked, sidebar])
  const dockStyle = railDock ? { left: railDock.left, top: railDock.top, height: railDock.height } : undefined
  const dockClass = cameraHosted ? 'is-docked' : ''
  const rail = !pdf || sidebar === 'none' ? null : sidebar === 'thumbs' ? (
    <aside className={`pdf-note-sidebar ${dockClass}`} style={dockStyle} ref={setThumbRail} aria-label="Miniaturseiten">
      {thumbs.map((page) => (
        <Thumbnail
          key={page}
          pdf={pdf}
          number={page}
          rotation={rotation}
          active={page === currentPage}
          ratio={pageRatio}
          watch={thumbWatch?.watch ?? null}
          onOpen={scrollToPage}
        />
      ))}
    </aside>
  ) : (
    <aside className={`pdf-note-sidebar pdf-note-outline ${dockClass}`} style={dockStyle} aria-label="PDF-Gliederung">
      {outline.length ? <ul>{renderOutline(outline)}</ul> : <p>Keine Gliederung vorhanden.</p>}
    </aside>
  )

  // "Formularfelder": the detector lives as long as the toggle is on and this PDF is open.
  const formHost = usePdfFormFields({
    enabled: Boolean(formFields && onFormField),
    pdf,
    path,
    // The byte stamp samples about 4 KB, so a PDF edited in place (same size) could keep its old fields: the
    // file's modification time is part of the key. Without a way to read it the results stay in memory only.
    cacheKey: async () => {
      const identity = pdfIdentityRef.current
      if (!identity || identity.noteName !== noteName) return ''
      const stat = await window.fanotes.sync?.stat?.(path).catch(() => null)
      return stat ? `${identity.stamp}:${identity.size}:${Math.round(stat.mtimeMs)}` : ''
    },
    rotation,
    legacyFrame,
    password,
    currentPage: () => currentPageRef.current,
  })
  // Only the boxes fitted to a field, and only their places: typing in one does not re-render the pages.
  const textFieldsRef = useRef(textFields)
  textFieldsRef.current = textFields
  const formBoxKey = formHost ? (textFields ?? []).filter((box) => box.form).map((box) => `${box.id}:${box.page}:${box.form?.kind}:${box.form?.x}:${box.form?.y}:${box.form?.w}:${box.form?.baseline ?? ''}`).join('|') : ''
  const formBoxes = useMemo(
    () => (formBoxKey ? (textFieldsRef.current ?? []).filter((box) => box.form) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formBoxKey],
  )
  const onFormFieldRef = useRef(onFormField)
  onFormFieldRef.current = onFormField
  const formContext = useMemo<PdfFormContextValue | null>(() => (formHost ? {
    host: formHost,
    boxes: formBoxes,
    clickable: !inputDisabled && !formFieldPlacing,
    trackPointer: Boolean(inputDisabled || formFieldPlacing),
    onField: (hit) => onFormFieldRef.current?.(hit),
  } : null), [formBoxes, formFieldPlacing, formHost, inputDisabled])

  // The customizable bar items (lib/toolbar/registry.ts, surface `pdf`): the user's toolbar profile picks bar, menu or hidden.
  // Shortcuts (Strg+F, Strg+Umschalt+H, …) are handled by the view itself, so a hidden item keeps its key.
  const canOrganize = Boolean(onPagesOrganized && window.fanotes.createPdfNoteFromBytes)
  const pdfLayout = useToolbarSurface('pdf')
  type PdfTool = { icon: typeof Search; label: string; title: string; active?: boolean; pressed?: boolean; disabled?: boolean; onClick: () => void }
  const pdfTools: Record<string, PdfTool | null> = {
    markSelection: { icon: Highlighter, label: 'Auswahl markieren', title: 'Markiert die ausgewählte PDF-Textstelle und macht sie suchbar. Auf einer Markierung entfernt es sie wieder (Strg+Umschalt+H).', onClick: markSelection },
    fitWidth: { icon: MoveHorizontal, label: 'An Breite anpassen', title: 'An Breite anpassen', active: shownMode === 'fit-width', disabled: !pdf, onClick: fitWidth },
    fitPage: { icon: Maximize2, label: 'Ganze Seite', title: 'Ganze Seite', active: shownMode === 'fit-page', disabled: !pdf, onClick: fitPage },
    search: { icon: Search, label: 'Im PDF suchen', title: 'Im PDF suchen (Strg+F)', active: find.open, pressed: find.open, onClick: () => { if (find.open) find.close(); else find.openBar() } },
    thumbs: { icon: PanelLeft, label: 'Miniaturen', title: 'Miniaturen', active: sidebar === 'thumbs', onClick: () => setSidebar((value) => value === 'thumbs' ? 'none' : 'thumbs') },
    outline: { icon: ListTree, label: 'PDF-Gliederung', title: 'Gliederung', active: sidebar === 'outline', pressed: sidebar === 'outline', disabled: !outline.length, onClick: () => setSidebar((value) => value === 'outline' ? 'none' : 'outline') },
    rotate: { icon: RotateCw, label: 'Seite drehen', title: 'Drehen', onClick: () => { void rotatePages() } },
    copyLink: onCopyPageLink ? { icon: ClipboardCopy, label: 'Link zu dieser Seite kopieren', title: 'Link zu dieser Seite kopieren', disabled: !pdf, onClick: () => onCopyPageLink(currentPageRef.current) } : null,
    organize: canOrganize ? { icon: LayoutGrid, label: 'Seiten verwalten', title: 'Seiten verwalten (löschen, anordnen)', disabled: !pdf, onClick: () => setOrganizerOpen(true) } : null,
    sidePages: onToggleSidePages ? { icon: SquareSplitHorizontal, label: 'Leere Seiten daneben', title: 'Leere Seiten daneben', active: sidePages, pressed: sidePages, disabled: !pdf, onClick: onToggleSidePages } : null,
    formFields: onToggleFormFields ? { icon: RectangleEllipsis, label: 'Formularfelder', title: 'Formularfelder: Linien, Kästchen und Felder im PDF anklicken und passend hineinschreiben', active: Boolean(formFields), pressed: Boolean(formFields), disabled: !pdf, onClick: onToggleFormFields } : null,
  }
  const pdfBarIds = pdfLayout.bar.filter((id) => pdfTools[id])
  const pdfMoreIds = pdfLayout.more.filter((id) => pdfTools[id])

  const chrome = (
    <>
      <header className="pdf-note-toolbar">
        <span className="pdf-note-identity">
          <FileText size={16} />
          <strong data-i18n-ignore="">{title}</strong>
          <small>{pageCount ? `${pageCount} ${pageCount === 1 ? 'Seite' : 'Seiten'}` : '…'}</small>
          {ocrRunning ? <small>Text wird erkannt …</small> : null}
        </span>
        <span className="pdf-note-pager">
          <button type="button" aria-label="Vorherige Seite" title="Vorherige Seite (Bild auf)" disabled={!pdf || currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}><ChevronUp size={16} /></button>
          <form onSubmit={(event) => { event.preventDefault(); scrollToPage(Number(pageDraft) || 1); pageInputRef.current?.blur(); viewRef.current?.focus({ preventScroll: true }) }}>
            <input
              value={pageDraft}
              onChange={(event) => setPageDraft(event.target.value.replace(/[^\d]/gu, ''))}
              ref={pageInputRef}
              aria-label="Seitennummer"
              title="Gehe zu Seite (Strg+G). Alt+Pfeil links: zurück zur vorigen Stelle"
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => { if (!windowIsInactive()) window.setTimeout(() => setPageDraft(String(currentPageRef.current)), 0) }}
              onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.blur(); viewRef.current?.focus() } }}
              inputMode="numeric"
              disabled={!pdf}
            />
          </form>
          <span>/ {pageCount || (error ? 0 : '…')}</span>
          <button type="button" aria-label="Nächste Seite" title="Nächste Seite (Bild ab, Leertaste)" disabled={!pdf || currentPage >= pageCount} onClick={() => scrollToPage(currentPage + 1)}><ChevronDown size={16} /></button>
        </span>
        <span className="pdf-note-zoom">
          <button type="button" aria-label="Verkleinern" disabled={!pdf || zoomOutDisabled} onClick={zoomOut}><ZoomOut size={16} /></button>
          <button
            type="button"
            className={zoomMenu ? 'pdf-zoom-button is-active' : 'pdf-zoom-button'}
            title="Zoomstufe wählen (Strg+0: an Breite anpassen)"
            aria-haspopup="menu"
            aria-expanded={zoomMenu !== null}
            disabled={!pdf}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              setZoomMenu((open) => open ? null : { left: Math.max(4, Math.min(window.innerWidth - 100, box.left)), top: box.bottom + 4 })
            }}
          >{zoomLabel}</button>
          <button type="button" aria-label="Vergrößern" disabled={!pdf || zoomInDisabled} onClick={zoomIn}><ZoomIn size={16} /></button>
        </span>
        <span className="pdf-note-tools">
          {pdfBarIds.map((id) => {
            const tool = pdfTools[id]
            if (!tool) return null
            const Icon = tool.icon
            return <button key={id} type="button" className={tool.active ? 'is-active' : ''} aria-pressed={tool.pressed} title={tool.title} aria-label={tool.label} disabled={tool.disabled} onClick={tool.onClick}><Icon size={16} /></button>
          })}
          {/* Rarely used tools sit in this menu by default (the user's toolbar profile can move any of them to the bar). */}
          {pdfMoreIds.length > 0 || pdfLayout.customize ? (
            <ToolbarMenu className="ftb-more pdf-note-more" label="Weitere PDF-Aktionen" icon={<MoreHorizontal aria-hidden="true" size={16} strokeWidth={2} />}>
              {pdfMoreIds.map((id) => {
                const tool = pdfTools[id]
                if (!tool) return null
                const Icon = tool.icon
                const checkbox = tool.pressed !== undefined
                return (
                  <button key={id} type="button" role={checkbox ? 'menuitemcheckbox' : 'menuitem'} aria-checked={checkbox ? tool.pressed : undefined} className={`ftb-row${tool.active ? ' is-active' : ''}`} data-menu-close aria-label={tool.label} title={tool.title} disabled={tool.disabled} onClick={tool.onClick}>
                    <Icon aria-hidden="true" size={15} strokeWidth={2} />
                    <span>{tool.label}</span>
                  </button>
                )
              })}
              {pdfLayout.customize ? (
                <>
                  {pdfMoreIds.length > 0 ? <hr className="ftb-rule" /> : null}
                  <button type="button" role="menuitem" className="ftb-row" data-menu-close aria-label="Werkzeugleiste anpassen …" onClick={pdfLayout.customize}>
                    <SlidersHorizontal aria-hidden="true" size={15} strokeWidth={2} />
                    <span>Werkzeugleiste anpassen …</span>
                  </button>
                </>
              ) : null}
            </ToolbarMenu>
          ) : null}
        </span>
      </header>

      {zoomMenu ? createPortal(
        <div className="pdf-zoom-menu" role="menu" aria-label="Zoomstufe" style={{ left: zoomMenu.left, top: zoomMenu.top }} onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" role="menuitem" className={shownMode === 'fit-width' ? 'is-active' : ''} onClick={() => { setZoomMenu(null); fitWidth() }}>Breite</button>
          <button type="button" role="menuitem" className={shownMode === 'fit-page' ? 'is-active' : ''} onClick={() => { setZoomMenu(null); fitPage() }}>Seite</button>
          {zoomPresets.map((value) => (
            <button key={value} type="button" role="menuitem" className={shownMode === 'custom' && Math.abs(currentZoomValue - value) < 0.005 ? 'is-active' : ''} onClick={() => applyZoomPreset(value)}>{Math.round(value * 100)} %</button>
          ))}
        </div>,
        document.body,
      ) : null}

      {organizerOpen && pdf && onPagesOrganized ? (
        <PdfPageOrganizer pdf={pdf} path={path} title={title} currentPage={currentPage} onClose={() => setOrganizerOpen(false)} onCreated={(created) => { setOrganizerOpen(false); onPagesOrganized(created) }} />
      ) : null}

    </>
  )

  return (
    <PdfFrameContext.Provider value={legacyFrame}>
    <PdfFormContext.Provider value={formContext}>
    <PdfLinkContext.Provider value={onOpenUrl && !inputDisabled ? followPdfLink : null}>
    <section
      ref={viewRef}
      className={`pdf-note-view ${inputDisabled ? PDF_INKING_CLASS : ''} ${sidebar !== 'none' ? 'has-sidebar' : ''} ${sideActive ? 'has-side-pages' : ''}`}
      aria-label={`PDF ${title}`}
      tabIndex={inputDisabled ? -1 : 0}
      onKeyDown={handleChromeKey}
    >
      {toolbarHost && !inputDisabled ? createPortal(chrome, toolbarHost) : null}
      {markTools.palette}
      {/* Only until the document exists: kept in flow above the pages, the 220px
          placeholder shifts the column (and any camera measured against it)
          when `loading` clears a tick after `pdf` is set. */}
      {loading && !pdf && <div className="pdf-note-status"><LoaderCircle className="spin" size={20} /> PDF wird vorbereitet …</div>}
      {needsPassword && !pdf && (
        <form className="pdf-note-password" onSubmit={(event) => { event.preventDefault(); setPasswordEntry({ noteName, value: passwordDraft }) }}>
          <strong>Dieses PDF ist geschützt</strong>
          <input
            type="password"
            value={passwordDraft}
            onChange={(event) => setPasswordDraft(event.target.value)}
            placeholder="Passwort"
            aria-label="PDF-Passwort"
            aria-invalid={passwordWrong || undefined}
            autoFocus
          />
          {passwordWrong && <span className="pdf-note-password-error" role="alert">Falsches Passwort.</span>}
          <button type="submit" className="primary-button">Öffnen</button>
        </form>
      )}
      {error && <div className="pdf-note-error"><FileText size={22} /><strong>PDF nicht verfügbar</strong><span>{error}</span></div>}

      {!error && pdf && (
        <div className="pdf-note-body">
          {cameraHosted ? (railDock ? createPortal(rail, railDock.host) : null) : rail}
          <div
            className="pdf-note-pages"
            ref={pagesRef}
            style={{ width: cameraHosted ? '100%' : `${Math.round(appliedScale * 100)}%` }}
          >
            {Array.from({ length: pdf.numPages }, (_, index) => {
              const page = index + 1
              const size = pageSizes?.[index]
              const knownRatio = size ? pdfSidePageRatio(size, rotation) : undefined
              const pdfPage = (
                <PdfPage
                  key={`${page}-${rotation}`}
                  pdf={pdf}
                  number={page}
                  rotation={rotation}
                  textEnabled
                  onTextLayer={find.registerTextLayer}
                  quotes={pageQuotes.get(page) ?? NO_QUOTES}
                  defaultRatio={pageRatio}
                  knownRatio={knownRatio}
                  active={page === currentPage}
                  sourcePath={path}
                  password={password}
                  onRatio={handlePageRatio}
                  onReady={handlePageReady}
                />
              )
              if (!sideActive || !knownRatio) return pdfPage
              // A blank page with the PDF page's box; the ink board paints on it.
              return (
                <div className="pdf-note-pair" key={`pair-${page}-${rotation}`}>
                  {pdfPage}
                  <div
                    className={`pdf-side-page paper-${sidePaper}`}
                    data-pdf-side-page={page}
                    role="img"
                    aria-label="Leere Seite"
                    style={{
                      aspectRatio: `1 / ${knownRatio}`,
                      ...(sideStep === null ? {} : { '--side-step': `${sideStep}cqw` }),
                    } as CSSProperties}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
    </PdfLinkContext.Provider>
    </PdfFormContext.Provider>
    </PdfFrameContext.Provider>
  )
}

export default PdfNoteView
