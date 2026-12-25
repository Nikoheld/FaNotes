import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask } from 'pdfjs-dist'

export const MAX_PDF_NOTE_PAGES = 2_000

/** Page to open after a document identity change. Same path returns null — do not reload from lastPage. */
export const pdfStartPageForLoad = (path: unknown, previousPath: unknown, requestedPage: unknown) => {
  const next = typeof path === 'string' ? path : ''
  const previous = typeof previousPath === 'string' ? previousPath : ''
  if (!next || next === previous) return null
  const page = Math.round(Number(requestedPage) || 1)
  return Number.isSafeInteger(page) && page >= 1 ? page : 1
}
export const DEFAULT_PDF_PAGE_RATIO = 297 / 210
/** HiDPI tablets (Hyprland 2× / 3×) must keep glyphs at device pixels. */
export const MAX_PDF_DPR = 3
export const MAX_PDF_EDGE = 16_384
export const MAX_PDF_PIXELS = 48_000_000
/**
 * A full-page bitmap above this is painted as the visible window instead.
 * An A4 sheet at 2× still fits; a long or zoomed page does not allocate the
 * whole sheet on every scroll.
 */
export const PDF_FULL_PAGE_PIXEL_BUDGET = 8_000_000
/**
 * A zoomed (detail) bitmap above this covers only the window around the
 * viewport. Every mounted page has its own, so full pages at high zoom held
 * hundreds of megabytes of pixels and made zooming and scrolling stall.
 */
export const PDF_FULL_DETAIL_PIXEL_BUDGET = 16_000_000
/**
 * A zoomed page whose full bitmap would be above this is painted as the visible window only. A zoomed A4 page
 * at a 2x screen is ~15 MP while the viewport shows a fraction of it: the window is ~4x fewer pixels to paint,
 * upload and keep.
 */
export const PDF_WINDOW_DETAIL_FROM_PIXELS = 6_000_000
/** Match sheet zoom through 1600% so 500% is not a 3× bitmap stretched by CSS. */
export const MAX_PDF_VIEW_QUALITY_ZOOM = 16

export type PdfPaintOptions = {
  dpr?: number
  viewZoom?: number
  visibleLeft?: number
  visibleTop?: number
  visibleCssWidth?: number
  visibleCssHeight?: number
  /**
   * Paint the visible rect even when the whole page would fit the pixel cap.
   * A long page at screen density still fits 48 megapixels and used to allocate
   * that bitmap on every camera move.
   */
  confineToVisible?: boolean
}

export type PdfPaintBox = {
  pixelWidth: number
  pixelHeight: number
  cssLeft: number
  cssTop: number
  cssWidth: number
  cssHeight: number
}

/** Backing-store scale: screen DPR times a bounded sheet-zoom boost. */
export const pdfPaintDeviceScale = (dpr: number, viewZoom = 1) => {
  const screen = Math.min(Math.max(Number(dpr) || 1, 1), MAX_PDF_DPR)
  const zoomBoost = Math.max(1, Math.min(MAX_PDF_VIEW_QUALITY_ZOOM, viewZoom > 1.02 ? viewZoom : 1))
  return screen * zoomBoost
}

const clampPageCss = (value: number, max: number) => Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0))

/** Visible page rectangle in unzoomed CSS pixels (scroll is visual, like layoutInkWindow). */
export const visiblePageCssWindow = (input: {
  pageWidth: number
  pageHeight: number
  viewWidth: number
  viewHeight: number
  viewZoom: number
  scrollLeft?: number
  scrollTop?: number
  pageOffsetLeft?: number
  pageOffsetTop?: number
  padRatio?: number
}) => {
  const pageWidth = Math.max(1, Number(input.pageWidth) || 1)
  const pageHeight = Math.max(1, Number(input.pageHeight) || 1)
  const zoom = Math.max(0.01, Number(input.viewZoom) || 1)
  const viewWidth = Math.max(1, Number(input.viewWidth) || 1)
  const viewHeight = Math.max(1, Number(input.viewHeight) || 1)
  const padRatio = Number.isFinite(input.padRatio) ? Math.max(0, Number(input.padRatio)) : 0.35
  const visualLeft = (Number(input.pageOffsetLeft) || 0) * zoom
  const visualTop = (Number(input.pageOffsetTop) || 0) * zoom
  const layoutLeft = ((Number(input.scrollLeft) || 0) - visualLeft) / zoom
  const layoutTop = ((Number(input.scrollTop) || 0) - visualTop) / zoom
  const visW = viewWidth / zoom
  const visH = viewHeight / zoom
  const padX = visW * padRatio
  const padY = visH * padRatio
  const left = clampPageCss(layoutLeft - padX, pageWidth)
  const top = clampPageCss(layoutTop - padY, pageHeight)
  const right = clampPageCss(layoutLeft + visW + padX, pageWidth)
  const bottom = clampPageCss(layoutTop + visH + padY, pageHeight)
  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  }
}

const fitPaintBitmap = (width: number, height: number) => {
  let pixelWidth = Math.max(1, Math.round(width))
  let pixelHeight = Math.max(1, Math.round(height))
  const edge = Math.max(pixelWidth, pixelHeight)
  if (edge > MAX_PDF_EDGE) {
    const factor = MAX_PDF_EDGE / edge
    pixelWidth = Math.max(1, Math.round(pixelWidth * factor))
    pixelHeight = Math.max(1, Math.round(pixelHeight * factor))
  }
  const pixels = pixelWidth * pixelHeight
  if (pixels > MAX_PDF_PIXELS) {
    const factor = Math.sqrt(MAX_PDF_PIXELS / pixels)
    pixelWidth = Math.max(1, Math.round(pixelWidth * factor))
    pixelHeight = Math.max(1, Math.round(pixelHeight * factor))
  }
  return { pixelWidth, pixelHeight }
}

const asUint8Array = (value: ArrayBuffer | Uint8Array | ArrayBufferView): Uint8Array => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

const yieldToUi = () => new Promise<void>((resolve) => {
  window.setTimeout(resolve, 0)
})

const decodeBase64ToBytes = async (body: string): Promise<Uint8Array> => {
  const chunkChars = 256 * 1024
  const bytes = new Uint8Array(Math.floor(body.length * 0.75) + 4)
  let offset = 0
  for (let index = 0; index < body.length; index += chunkChars) {
    const binary = atob(body.slice(index, chunkChars + index))
    for (let char = 0; char < binary.length; char += 1) bytes[offset++] = binary.charCodeAt(char)
    if (index + chunkChars < body.length) await yieldToUi()
  }
  return bytes.subarray(0, offset)
}

const loadPdfBytes = async (source: string): Promise<Uint8Array> => {
  if (!source) throw new Error('Die PDF-Datei ist leer oder fehlt im Vault.')
  if (source.startsWith('data:')) {
    const comma = source.indexOf(',')
    if (comma < 0) throw new Error('Ungültige PDF-Daten (Data-URL).')
    const header = source.slice(0, comma)
    const body = source.slice(comma + 1)
    if (/;base64/iu.test(header)) return decodeBase64ToBytes(body)
    return new TextEncoder().encode(decodeURIComponent(body))
  }
  const response = await fetch(source)
  if (!response.ok) throw new Error(`PDF konnte nicht geladen werden (HTTP ${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

export const loadVaultPdfBytes = async (relativePath: string): Promise<Uint8Array> => {
  const api = window.fanotes
  if (typeof api.readAssetBytes === 'function') {
    const bytes = asUint8Array(await api.readAssetBytes(relativePath))
    if (!bytes.byteLength) throw new Error('Die PDF-Datei ist leer oder fehlt im Vault.')
    return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes
      : bytes.slice()
  }
  return loadPdfBytes(await api.readAssetDataUrl(relativePath))
}

/**
 * `page` is a sheet the reader is looking at. `thumbnail` waits until no page
 * is queued: opening the rail queued every thumbnail ahead of the next page,
 * so a jump right after it waited 2–3 s for 40–80 thumbnails first.
 */
export type PdfRenderLane = 'page' | 'thumbnail'

const pdfRenderLanes: Record<PdfRenderLane, Array<() => Promise<void>>> = { page: [], thumbnail: [] }
let pdfRenderDraining = false

const drainPdfRenders = async () => {
  if (pdfRenderDraining) return
  pdfRenderDraining = true
  try {
    for (;;) {
      const next = pdfRenderLanes.page.shift() ?? pdfRenderLanes.thumbnail.shift()
      if (!next) return
      await next()
    }
  } finally {
    pdfRenderDraining = false
  }
}

/** A running job keeps the queue for itself this long; then the next one starts beside it. */
export const PDF_RENDER_SLOT_MS = 20_000
/** A job without an answer after this long is reported as failed to its caller. */
export const PDF_RENDER_GIVE_UP_MS = 120_000

/** Same name as pdf.js uses: callers already treat it as "no longer wanted", not as an error to report. */
const pdfRenderCancelled = (why: string) => Object.assign(new Error(why), { name: 'RenderingCancelledException' })

/** Runs `then` after `ms` in which the window was visible at the end: pdf.js paints in animation frames, which a hidden window does not get. */
const afterVisible = (ms: number, then: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout>
  const arm = () => {
    timer = setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') arm()
      else then()
    }, ms)
  }
  arm()
  return () => clearTimeout(timer)
}

export type PdfRenderQueueOptions = {
  /** Aborted when the PDF of this job closes: a waiting job never runs, a running one gives the queue back at once. */
  signal?: AbortSignal
  slotMs?: number
  giveUpMs?: number
}

/**
 * One render at a time; a queued page runs before any queued thumbnail.
 *
 * The queue is shared by every PDF of the window, so one job that never settles left all of them white until a
 * restart. It is therefore never held for good: closing the PDF (`signal`) or the time limit lets the next job
 * start. A job that is merely slow goes on beside it and its result still counts.
 */
export const enqueuePdfRender = <T,>(job: () => Promise<T>, lane: PdfRenderLane = 'page', options: PdfRenderQueueOptions = {}): Promise<T> => (
  new Promise<T>((resolve, reject) => {
    const { signal, slotMs = PDF_RENDER_SLOT_MS, giveUpMs = PDF_RENDER_GIVE_UP_MS } = options
    const cancelled = () => reject(pdfRenderCancelled('PDF closed'))
    pdfRenderLanes[lane].push(() => new Promise<void>((release) => {
      if (signal?.aborted) {
        cancelled()
        release()
        return
      }
      const stopSlot = afterVisible(slotMs, release)
      const stopWaiting = afterVisible(giveUpMs, () => finish(() => reject(new Error('PDF render timed out'))))
      const finish = (settle: () => void) => {
        stopSlot()
        stopWaiting()
        signal?.removeEventListener('abort', onAbort)
        settle()
        release()
      }
      const onAbort = () => finish(cancelled)
      signal?.addEventListener('abort', onAbort)
      // `async` turns a job that throws before its first await into a rejection.
      void (async () => job())().then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error)),
      )
    }))
    // Start after this call returns, like the promise chain it replaces, so a
    // job never runs inside the statement that queued it.
    void Promise.resolve().then(drainPdfRenders)
  })
)

/**
 * `page.render` for the shared queue. pdf.js accepts a render on a page whose document is already destroyed and then
 * never settles it (seen with 6.1), so that is refused here; an abort cancels a render in progress.
 */
export const renderLivePdfPage = (
  page: PDFPageProxy,
  parameters: Parameters<PDFPageProxy['render']>[0],
  signal?: AbortSignal,
): RenderTask => {
  if (page.destroyed || signal?.aborted) throw pdfRenderCancelled('PDF closed')
  const task = page.render(parameters)
  if (signal) {
    const cancel = () => task.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    const done = () => signal.removeEventListener('abort', cancel)
    task.promise.then(done, done)
  }
  return task
}

/** CSS width of a sidebar thumbnail canvas. */
export const PDF_THUMBNAIL_CSS_WIDTH = 112

/**
 * Bitmap pixels per CSS pixel of a thumbnail. Never below 2: a page scaled to
 * 112 px at 1x is blocky. Capped at 3 to bound the memory of the rail.
 */
export const pdfThumbnailRenderScale = (devicePixelRatio: number) => (
  Math.min(3, Math.max(2, Number(devicePixelRatio) || 1))
)

/**
 * A thumbnail paints once it is this close to the rail's view and lets its
 * bitmap go once it is farther. Every page has a thumbnail; at 2x one is
 * about 280 kB, so 2,000 painted at once would hold about 570 MB.
 */
export const PDF_THUMBNAIL_ROOT_MARGIN = '480px 0px'

/**
 * Rail scroll that shows the whole thumbnail of the current page, moving as
 * little as possible. Null when it is already in view. The rail is set
 * directly: `scrollIntoView` would also scroll the page column around it.
 */
export const pdfThumbnailRailScrollTop = (
  railScrollTop: number,
  railHeight: number,
  thumbTop: number,
  thumbHeight: number,
): number | null => {
  const scroll = Number(railScrollTop) || 0
  const height = Number(railHeight)
  const top = Number(thumbTop)
  const size = Math.max(0, Number(thumbHeight) || 0)
  if (!(height > 0) || !Number.isFinite(top)) return null
  if (top >= scroll && top + size <= scroll + height) return null
  // Taller than the rail, or above it: its top edge goes to the top.
  if (top < scroll || size >= height) return Math.max(0, Math.round(top))
  return Math.max(0, Math.round(top + size - height))
}

/** CSS max width of a PDF page column — the write-column, not the grown plane. */
export const PDF_PAGE_COLUMN_MAX = 900

/**
 * Painted CSS width of the PDF page stack. Ink-extent / one-canvas can make
 * the paper wider than A4; glyphs must still use this column so they do not
 * rescale when the overlay source grows.
 */
export const pdfPageColumnCssWidth = (paperClientWidth: number, columnMax = PDF_PAGE_COLUMN_MAX) => {
  const paper = Number.isFinite(paperClientWidth) && paperClientWidth > 0 ? paperClientWidth : columnMax
  const max = Number.isFinite(columnMax) && columnMax > 0 ? columnMax : PDF_PAGE_COLUMN_MAX
  return Math.min(paper, max)
}

/**
 * Overlay scale pdf.js TextLayer expects: CSS-pixel page width / unscaled
 * page width. Canvas bitmap may be DPR-capped; the selectable layer must
 * still match the painted CSS box, not the backing-store size.
 */
export const pdfTextOverlayScale = (cssWidth: number, pageWidth: number) => {
  if (!(cssWidth > 0) || !(pageWidth > 0)) return 1
  return cssWidth / pageWidth
}

/** Overlay scale from the paper’s client box, always via the stable page column. */
export const pdfTextOverlayScaleForPaper = (
  paperClientWidth: number,
  pageWidth: number,
  columnMax = PDF_PAGE_COLUMN_MAX,
) => pdfTextOverlayScale(pdfPageColumnCssWidth(paperClientWidth, columnMax), pageWidth)

export const PDF_TEXT_OVERLAY_USER_UNIT = 1

/** CSS variables pdf.js TextLayer reads when it sizes spans and the layer box. */
export const pdfTextOverlayCssVars = (scale: number) => {
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1
  return {
    '--scale-factor': String(safe),
    '--user-unit': String(PDF_TEXT_OVERLAY_USER_UNIT),
    '--total-scale-factor': String(safe * PDF_TEXT_OVERLAY_USER_UNIT),
    '--scale-round-x': '1px',
    '--scale-round-y': '1px',
  } as const
}

export const applyPdfTextOverlayScale = (
  layer: { style: { setProperty: (name: string, value: string) => void } },
  cssWidth: number,
  pageWidth: number,
) => {
  const scale = pdfTextOverlayScale(cssWidth, pageWidth)
  for (const [name, value] of Object.entries(pdfTextOverlayCssVars(scale))) {
    layer.style.setProperty(name, value)
  }
  return scale
}

/**
 * PDF backing box. A full A4 at 5× DPR 2 does not fit the pixel budget — then
 * the bitmap covers only the visible CSS window at device-pixel density.
 */
export const paintBoxForPage = (cssWidth: number, cssHeight: number, options: PdfPaintOptions = {}): PdfPaintBox => {
  const dpr = options.dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1)
  const viewZoom = options.viewZoom ?? 1
  const scale = pdfPaintDeviceScale(dpr, viewZoom)
  const pageWidth = Math.max(1, cssWidth)
  const pageHeight = Math.max(1, cssHeight)
  const desiredWidth = pageWidth * scale
  const desiredHeight = pageHeight * scale
  const full = fitPaintBitmap(desiredWidth, desiredHeight)
  const fullKeepsDensity = full.pixelWidth >= desiredWidth * 0.92 && full.pixelHeight >= desiredHeight * 0.92
  const visW = Number(options.visibleCssWidth)
  const visH = Number(options.visibleCssHeight)
  const hasVisible = Number.isFinite(visW) && visW > 0 && Number.isFinite(visH) && visH > 0
  const confine = options.confineToVisible === true && hasVisible
  if ((fullKeepsDensity && !confine) || !hasVisible) {
    return {
      ...full,
      cssLeft: 0,
      cssTop: 0,
      cssWidth: pageWidth,
      cssHeight: pageHeight,
    }
  }
  const left = clampPageCss(Number(options.visibleLeft) || 0, pageWidth)
  const top = clampPageCss(Number(options.visibleTop) || 0, pageHeight)
  const width = Math.max(1, Math.min(pageWidth - left, visW))
  const height = Math.max(1, Math.min(pageHeight - top, visH))
  const windowed = fitPaintBitmap(width * scale, height * scale)
  return {
    ...windowed,
    cssLeft: left,
    cssTop: top,
    cssWidth: width,
    cssHeight: height,
  }
}

export const paintSizeForPage = (cssWidth: number, cssHeight: number, options: PdfPaintOptions = {}) => {
  const box = paintBoxForPage(cssWidth, cssHeight, options)
  return { pixelWidth: box.pixelWidth, pixelHeight: box.pixelHeight }
}

export type CssRect = { left: number; top: number; width: number; height: number }

export type PdfPaintJob = { key: string; box: PdfPaintBox }

/**
 * Two bitmaps per page. The *base* is the whole page at screen density and
 * depends only on the page box — scrolling and camera zoom never touch it,
 * so it is what stays on screen while anything else re-renders. A page whose
 * full bitmap is above `PDF_FULL_PAGE_PIXEL_BUDGET` uses a window instead,
 * and that window stays until the viewport leaves it. The *detail* exists
 * only when the camera zoom asks for more than screen density; at a zoom
 * where the full page no longer fits the pixel budget it covers just the
 * padded visible window.
 */
const normalizePdfRotation = (rotation: number) => (((Math.round(Number(rotation) || 0) % 360) + 360) % 360)

const pdfScreenScale = (dpr: number) => Math.min(Math.max(Number(dpr) || 1, 1), MAX_PDF_DPR)

export const pdfBasePaintKey = (cssWidth: number, cssHeight: number, rotation: number, dpr: number) => (
  `${Math.round(cssWidth)}x${Math.round(cssHeight)}:${normalizePdfRotation(rotation)}@${pdfScreenScale(dpr).toFixed(2)}`
)

export const pdfDetailScaleKey = (cssWidth: number, cssHeight: number, rotation: number, dpr: number, viewZoom: number) => (
  `${pdfBasePaintKey(cssWidth, cssHeight, rotation, dpr)}@${(Math.round((Number(viewZoom) || 1) * 100) / 100).toFixed(2)}`
)

/** Detail only once the camera zoom would leave the base bitmap stretched. */
export const pdfDetailNeeded = (dpr: number, viewZoom: number) => (
  pdfPaintDeviceScale(dpr, viewZoom) > pdfPaintDeviceScale(dpr, 1) * 1.01
)

export const pdfPaintBoxIsFullPage = (box: PdfPaintBox, cssWidth: number, cssHeight: number) => (
  box.cssLeft <= 0.5
  && box.cssTop <= 0.5
  && box.cssWidth >= cssWidth - 0.5
  && box.cssHeight >= cssHeight - 0.5
)

/**
 * A painted window still serves the camera while the *unpadded* visible page
 * rect lies inside it. Re-rendering on every scroll step (the padded window
 * moves with each step) is what used to clear the page to white mid-scroll.
 */
export const pdfPaintBoxCovers = (
  box: PdfPaintBox | null,
  visible: CssRect,
  page: { cssWidth: number; cssHeight: number },
  slack = 0.5,
) => {
  if (!box) return false
  if (pdfPaintBoxIsFullPage(box, page.cssWidth, page.cssHeight)) return true
  return visible.left >= box.cssLeft - slack
    && visible.top >= box.cssTop - slack
    && visible.left + visible.width <= box.cssLeft + box.cssWidth + slack
    && visible.top + visible.height <= box.cssTop + box.cssHeight + slack
}

export type PdfPaintPlanInput = {
  cssWidth: number
  cssHeight: number
  rotation: number
  dpr: number
  viewZoom: number
  /** Scroller geometry in layout px; omitted when the page is not in a camera scroller. */
  view?: {
    viewWidth: number
    viewHeight: number
    scrollLeft: number
    scrollTop: number
    pageOffsetLeft: number
    pageOffsetTop: number
  } | null
}

export type PdfPaintState = {
  baseKey: string
  /** The bitmap currently on screen, so a windowed base can stay while it still covers the viewport. */
  baseBox?: PdfPaintBox | null
  detail: PdfPaintJob | null
}

export type PdfPaintPlan = {
  /** Null when the current base bitmap already matches the page box. */
  base: PdfPaintJob | null
  /** `keep` — the current detail still covers the viewport; `drop` — screen density is enough. */
  detail: PdfPaintJob | 'keep' | 'drop'
}

export const planPdfPagePaint = (input: PdfPaintPlanInput, current: PdfPaintState): PdfPaintPlan => {
  const cssWidth = Math.max(1, Math.round(input.cssWidth))
  const cssHeight = Math.max(1, Math.round(input.cssHeight))
  const dpr = pdfScreenScale(input.dpr)
  const viewZoom = Math.max(0.01, Number(input.viewZoom) || 1)
  const baseKey = pdfBasePaintKey(cssWidth, cssHeight, input.rotation, dpr)
  const fullBase = paintBoxForPage(cssWidth, cssHeight, { dpr, viewZoom: 1 })
  const windowInput = input.view
    ? {
      pageWidth: cssWidth,
      pageHeight: cssHeight,
      viewWidth: input.view.viewWidth,
      viewHeight: input.view.viewHeight,
      viewZoom,
      scrollLeft: input.view.scrollLeft,
      scrollTop: input.view.scrollTop,
      pageOffsetLeft: input.view.pageOffsetLeft,
      pageOffsetTop: input.view.pageOffsetTop,
    }
    : null
  const hugePage = fullBase.pixelWidth * fullBase.pixelHeight > PDF_FULL_PAGE_PIXEL_BUDGET
  let base: PdfPaintJob | null
  if (hugePage && windowInput) {
    const unpadded = visiblePageCssWindow({ ...windowInput, padRatio: 0 })
    const windowKey = `${baseKey}|window`
    if (
      current.baseKey === windowKey
      && pdfPaintBoxCovers(current.baseBox ?? null, unpadded, { cssWidth, cssHeight })
    ) {
      base = null
    } else {
      const padded = visiblePageCssWindow(windowInput)
      base = {
        key: windowKey,
        box: paintBoxForPage(cssWidth, cssHeight, {
          dpr,
          viewZoom: 1,
          visibleLeft: padded.left,
          visibleTop: padded.top,
          visibleCssWidth: padded.width,
          visibleCssHeight: padded.height,
          confineToVisible: true,
        }),
      }
    }
  } else {
    base = baseKey === current.baseKey ? null : { key: baseKey, box: fullBase }
  }
  if (!pdfDetailNeeded(dpr, viewZoom)) return { base, detail: 'drop' }
  const scaleKey = pdfDetailScaleKey(cssWidth, cssHeight, input.rotation, dpr, viewZoom)
  const unpadded = windowInput ? visiblePageCssWindow({ ...windowInput, padRatio: 0 }) : null
  if (
    current.detail
    && current.detail.key.startsWith(`${scaleKey}|`)
    && (!unpadded || pdfPaintBoxCovers(current.detail.box, unpadded, { cssWidth, cssHeight }))
  ) {
    return { base, detail: 'keep' }
  }
  const padded = windowInput ? visiblePageCssWindow(windowInput) : null
  const zoomScale = pdfPaintDeviceScale(dpr, viewZoom)
  const box = paintBoxForPage(cssWidth, cssHeight, {
    confineToVisible: cssWidth * zoomScale * cssHeight * zoomScale > PDF_WINDOW_DETAIL_FROM_PIXELS,
    dpr,
    viewZoom,
    visibleLeft: padded?.left,
    visibleTop: padded?.top,
    visibleCssWidth: padded?.width,
    visibleCssHeight: padded?.height,
  })
  const key = `${scaleKey}|${box.cssLeft.toFixed(1)},${box.cssTop.toFixed(1)},${box.cssWidth.toFixed(1)}x${box.cssHeight.toFixed(1)}`
  return { base, detail: { key, box } }
}

export type PdfJsSupportUrls = {
  cMapUrl: string
  standardFontDataUrl: string
  wasmUrl: string
  iccUrl: string
}

const pdfJsDirectoryUrl = (root: URL, directory: string) => {
  const href = new URL(`${directory}/`, root).href
  if (!href.endsWith('/')) throw new Error(`pdf.js ${directory} must end with /`)
  return href
}

/** Directory URLs pdf.js fetches. Each one ends with a slash. */
export const pdfJsSupportUrls = (baseUri: string): PdfJsSupportUrls => {
  const root = new URL('pdfjs/', baseUri)
  return {
    cMapUrl: pdfJsDirectoryUrl(root, 'cmaps'),
    standardFontDataUrl: pdfJsDirectoryUrl(root, 'standard_fonts'),
    wasmUrl: pdfJsDirectoryUrl(root, 'wasm'),
    iccUrl: pdfJsDirectoryUrl(root, 'iccs'),
  }
}

export const pdfJsDocumentOptions = (baseUri?: string) => {
  const base = baseUri || (typeof document !== 'undefined' ? document.baseURI : '')
  if (!base) throw new Error('pdf.js asset base is missing')
  return {
    ...pdfJsSupportUrls(base),
    cMapPacked: true as const,
    useWasm: true as const,
    useSystemFonts: true as const,
  }
}

let viewerWorker: PDFWorker | null = null

/**
 * Without a `worker`, every getDocument boots its own pdf.js worker (about
 * 250 ms) and its task's destroy() ends it again, so each PDF open showed the
 * loading state that long. The viewer keeps one worker for all of its documents.
 * Background readers (search index, study) keep their own: a long extraction
 * must not queue in front of the page the user just opened.
 */
const sharedViewerWorker = (PdfWorker: typeof PDFWorker) => {
  if (!viewerWorker || viewerWorker.destroyed) viewerWorker = new PdfWorker()
  return viewerWorker
}

/**
 * The document of a loading task. A task that fails (damaged file, wrong password) or is refused for
 * its page count is destroyed here: nobody else holds it, and its private pdf.js worker thread
 * otherwise lives on for every failed open.
 */
export const settlePdfLoadingTask = async (
  task: Pick<PDFDocumentLoadingTask, 'promise' | 'destroy'>,
): Promise<PDFDocumentProxy> => {
  let loaded: PDFDocumentProxy
  try {
    loaded = await task.promise
  } catch (error: unknown) {
    await task.destroy().catch(() => undefined)
    throw error
  }
  if (loaded.numPages > MAX_PDF_NOTE_PAGES) {
    await task.destroy().catch(() => undefined)
    throw new Error(`PDFs mit mehr als ${MAX_PDF_NOTE_PAGES} Seiten werden nicht geöffnet.`)
  }
  return loaded
}

export const openPdfDocument = async (
  bytes: Uint8Array,
  password?: string,
  options: { viewer?: boolean } = {},
): Promise<{ pdf: PDFDocumentProxy; task: PDFDocumentLoadingTask }> => {
  // Both loads are dynamic: a static `?url` import of the worker would pull the whole pdf.js
  // chunk into every module that merely imports this file (document search, startup).
  const [{ getDocument, GlobalWorkerOptions, PDFWorker: PdfWorker }, { default: pdfWorkerUrl }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  const copy = bytes.buffer.byteLength === bytes.byteLength ? bytes : bytes.slice()
  const task = getDocument({
    data: copy,
    ...(options.viewer ? { worker: sharedViewerWorker(PdfWorker) } : {}),
    password: password || undefined,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    ...pdfJsDocumentOptions(),
  })
  return { pdf: await settlePdfLoadingTask(task), task }
}
