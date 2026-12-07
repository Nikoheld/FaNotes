import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  INK_MAX_VIEW_QUALITY_ZOOM,
  inkOverlayPixelSize,
  inkViewQualityZoom,
} = await server.ssrLoadModule('/src/lib/paperGrow.ts')
const {
  FULL_INK_WINDOW,
  inkWindowSpan,
  isFullInkWindow,
  layoutInkWindow,
  resolveInkOverlayWindow,
  visibleFitsInkWindow,
} = await server.ssrLoadModule('/src/lib/pdfInkHit.ts')
const {
  MAX_PDF_VIEW_QUALITY_ZOOM,
  paintBoxForPage,
  pdfPaintDeviceScale,
  visiblePageCssWindow,
} = await server.ssrLoadModule('/src/lib/pdfDocument.ts')
const {
  measureVisibleInkBox,
  measureVisibleInkLayout,
  planInkWindow,
  planLiveInkWindow,
  placeInkWindow,
} = await server.ssrLoadModule('/src/lib/inkWindowPlan.ts')
const { viewportRasterEnabled } = await server.ssrLoadModule('/src/lib/viewportRasterFlag.ts')
const viewportRaster = viewportRasterEnabled() ? await server.ssrLoadModule('/src/lib/viewportRaster.ts') : null
const { placeViewportRaster } = await server.ssrLoadModule('/src/lib/viewportRasterPlan.ts')

/** Opaque rows of a horizontal 3.5 px pen across the middle of a viewport bitmap. */
const viewportLineRows = (zoom) => {
  const raster = viewportRaster.createViewportRaster()
  try {
    raster.setScene(900, 1273, 0, [{
      points: [{ x: 0.1, y: 0.5, pressure: 0.5 }, { x: 0.9, y: 0.5, pressure: 0.5 }],
      baseWidth: 3.5,
      pressureEnabled: false,
      color: '#202333',
      purpose: 'handwriting',
    }])
    const scale = zoom * 2
    const width = 1200
    const height = 400
    const view = { scale, dpr: 2, originX: Math.round(0.4 * 900 * scale), originY: Math.round(0.5 * 1273 * scale) - height / 2, width, height }
    const image = raster.paint(view, { x: 0, y: 0, width, height })
    let rows = 0
    for (let y = 0; y < image.height; y += 1) {
      if (image.data[(y * image.width + width / 2) * 4 + 3] >= 24) rows += 1
    }
    return { rows, bucket: raster.lastBucket(), tiles: raster.tileCount(), bytes: image.data.length }
  } finally {
    raster.dispose()
  }
}

const A4 = { width: 900, height: 1273 }
const VIEW = { width: 1200, height: 800 }
const ZOOM_500 = 5
const ZOOM_300 = 3
const DPR = 2

const pixelsPerVisualCss = (bitmapWidth, layoutWidth, viewZoom) => (
  bitmapWidth / Math.max(1, layoutWidth * viewZoom)
)

const runOnce = () => {
  assert.ok(INK_MAX_VIEW_QUALITY_ZOOM >= 5, `ink quality zoom must cover 500%, got ${INK_MAX_VIEW_QUALITY_ZOOM}`)
  assert.ok(MAX_PDF_VIEW_QUALITY_ZOOM >= 5, `PDF quality zoom must cover 500%, got ${MAX_PDF_VIEW_QUALITY_ZOOM}`)
  assert.equal(inkViewQualityZoom(ZOOM_500), ZOOM_500)
  assert.equal(inkViewQualityZoom(1), 1)
  assert.equal(pdfPaintDeviceScale(DPR, ZOOM_500), DPR * ZOOM_500)

  const at100 = layoutInkWindow({
    paperHeight: A4.height,
    viewHeight: VIEW.height,
    scrollTop: 0,
    viewZoom: 1,
  })
  assert.deepEqual(at100, FULL_INK_WINDOW)

  const visible500 = layoutInkWindow({
    paperHeight: A4.height,
    viewHeight: VIEW.height,
    scrollTop: 0,
    viewZoom: ZOOM_500,
    padRatio: 0,
  })
  const next500 = layoutInkWindow({
    paperHeight: A4.height,
    viewHeight: VIEW.height,
    scrollTop: 0,
    viewZoom: ZOOM_500,
  })
  assert.ok(!isFullInkWindow(visible500), `500% visible slice must not be full, got ${JSON.stringify(visible500)}`)
  assert.equal(
    visibleFitsInkWindow(FULL_INK_WINDOW, visible500),
    false,
    'a full overlay must not keep covering a 500% visible slice',
  )
  const fromFull = resolveInkOverlayWindow(FULL_INK_WINDOW, visible500, next500, false)
  const fromFullForced = resolveInkOverlayWindow(FULL_INK_WINDOW, visible500, next500, true)
  assert.equal(fromFull, next500)
  assert.equal(fromFullForced, next500)
  assert.ok(!isFullInkWindow(fromFull), `100%→500% keep-vs-window must leave the full overlay, got ${JSON.stringify(fromFull)}`)
  const kept = resolveInkOverlayWindow(next500, visible500, next500, false)
  assert.equal(kept, next500)

  const inkWindow = fromFull
  assert.ok(inkWindow.y1 - inkWindow.y0 < 0.94, `500% A4 must window the visible slice, got ${JSON.stringify(inkWindow)}`)
  const windowHeight = A4.height * inkWindowSpan(inkWindow)
  const ink500 = inkOverlayPixelSize(A4.width, windowHeight, ZOOM_500, true, DPR)
  const fullAt500 = inkOverlayPixelSize(A4.width, A4.height, ZOOM_500, true, DPR)
  const fullPerVisual = pixelsPerVisualCss(fullAt500.width, A4.width, ZOOM_500)
  assert.ok(
    fullPerVisual < DPR * 0.85,
    `a kept full A4 at 5× must still be the budget-capped miss this check exists to catch, got ${fullPerVisual.toFixed(3)}`,
  )
  const inkPerVisual = pixelsPerVisualCss(ink500.width, A4.width, ZOOM_500)
  assert.ok(
    inkPerVisual >= DPR * 0.85,
    `visible ink at 500% must stay near DPR, got ${inkPerVisual.toFixed(3)} px/css (bitmap ${ink500.width} for ${A4.width} CSS at ${ZOOM_500}×)`,
  )
  const naive3x = inkOverlayPixelSize(A4.width, A4.height, 3, true, DPR)
  const stretched3x = pixelsPerVisualCss(naive3x.width, A4.width, ZOOM_500)
  assert.ok(
    inkPerVisual > stretched3x * 1.15,
    `500% must not be a 3× bitmap stretched to 5× (${inkPerVisual.toFixed(3)} vs stretched ${stretched3x.toFixed(3)})`,
  )

  // The board plans the slice in layout px: at 500 % an A4 sheet is sliced to
  // three (layout) viewports, the slice bitmap stays near DPR, and at 100 %
  // the same planner keeps one full bitmap.
  const measured500 = measureVisibleInkLayout({
    scrollerTop: 0,
    scrollerHeight: VIEW.height,
    paperTop: 0,
    paperVisualHeight: A4.height * ZOOM_500,
    paperLayoutHeight: A4.height,
  })
  assert.ok(measured500)
  assert.ok(Math.abs(measured500.viewportHeight - VIEW.height / ZOOM_500) < 1e-9)
  const planned500 = planInkWindow({
    paperHeight: A4.height,
    viewportHeight: measured500.viewportHeight,
    visible: measured500.visible,
    current: null,
  })
  assert.ok(planned500.window, '500% A4 must be sliced by the layout planner')
  assert.ok(Math.abs(planned500.window.height - 3 * VIEW.height / ZOOM_500) < 1e-6)
  const slicePixels = inkOverlayPixelSize(A4.width, planned500.window.height, ZOOM_500, true, DPR)
  assert.ok(
    pixelsPerVisualCss(slicePixels.width, A4.width, ZOOM_500) >= DPR * 0.85,
    `planned 500% slice must stay near DPR, got ${pixelsPerVisualCss(slicePixels.width, A4.width, ZOOM_500).toFixed(3)}`,
  )
  const placed500 = placeInkWindow(planned500.window, A4.height, slicePixels.height)
  assert.ok(!isFullInkWindow(placed500.window))
  assert.ok(Math.abs(placed500.window.y0 * placed500.virtualHeight - placed500.topPx) < 1e-6)
  const planned100 = planInkWindow({
    paperHeight: A4.height,
    viewportHeight: VIEW.height,
    visible: { top: 0, bottom: VIEW.height },
    current: null,
  })
  assert.equal(planned100.window, null, '100% A4 stays one full bitmap')

  const ink300 = inkOverlayPixelSize(A4.width, A4.height * inkWindowSpan(layoutInkWindow({
    paperHeight: A4.height,
    viewHeight: VIEW.height,
    scrollTop: 0,
    viewZoom: ZOOM_300,
  })), ZOOM_300, true, DPR)
  const ink300PerVisual = pixelsPerVisualCss(ink300.width, A4.width, ZOOM_300)
  assert.ok(ink300PerVisual >= DPR * 0.85, `3× control must stay HiDPI, got ${ink300PerVisual.toFixed(3)}`)

  const pdfVisible500 = visiblePageCssWindow({
    pageWidth: A4.width,
    pageHeight: A4.height,
    viewWidth: VIEW.width,
    viewHeight: VIEW.height,
    viewZoom: ZOOM_500,
    scrollTop: 0,
    pageOffsetTop: 0,
  })
  assert.ok(pdfVisible500.height < A4.height * 0.8, `500% PDF window must be the viewport, got ${pdfVisible500.height}`)
  const pdf500 = paintBoxForPage(A4.width, A4.height, {
    dpr: DPR,
    viewZoom: ZOOM_500,
    visibleLeft: pdfVisible500.left,
    visibleTop: pdfVisible500.top,
    visibleCssWidth: pdfVisible500.width,
    visibleCssHeight: pdfVisible500.height,
  })
  const pdfPerVisual = pixelsPerVisualCss(pdf500.pixelWidth, pdf500.cssWidth, ZOOM_500)
  assert.ok(
    pdfPerVisual >= DPR * 0.85,
    `visible PDF at 500% must stay near DPR, got ${pdfPerVisual.toFixed(3)} (bitmap ${pdf500.pixelWidth} for ${pdf500.cssWidth} CSS)`,
  )
  assert.ok(pdf500.cssHeight <= pdfVisible500.height + 1, 'windowed PDF bitmap must not cover the full sheet when the budget cannot')

  const pdf300Visible = visiblePageCssWindow({
    pageWidth: A4.width,
    pageHeight: A4.height,
    viewWidth: VIEW.width,
    viewHeight: VIEW.height,
    viewZoom: ZOOM_300,
  })
  const pdf300 = paintBoxForPage(A4.width, A4.height, {
    dpr: DPR,
    viewZoom: ZOOM_300,
    visibleLeft: pdf300Visible.left,
    visibleTop: pdf300Visible.top,
    visibleCssWidth: pdf300Visible.width,
    visibleCssHeight: pdf300Visible.height,
  })
  const pdf300PerVisual = pixelsPerVisualCss(pdf300.pixelWidth, pdf300.cssWidth, ZOOM_300)
  assert.ok(pdf300PerVisual >= DPR * 0.85, `3× PDF control must stay HiDPI, got ${pdf300PerVisual.toFixed(3)}`)

  const board = readFileSync(join(root, 'src', 'components', 'DrawingBoard.tsx'), 'utf8')
  const pdf = readFileSync(join(root, 'src', 'components', 'PdfNoteView.tsx'), 'utf8')
  const worksheet = readFileSync(join(root, 'src', 'components', 'WorksheetLayer.tsx'), 'utf8')
  const inkHit = readFileSync(join(root, 'src', 'lib', 'pdfInkHit.ts'), 'utf8')
  const paperGrow = readFileSync(join(root, 'src', 'lib', 'paperGrow.ts'), 'utf8')
  const pdfDoc = readFileSync(join(root, 'src', 'lib', 'pdfDocument.ts'), 'utf8')
  const painter = readFileSync(join(root, 'src', 'lib', 'pdfPagePainter.ts'), 'utf8')
  assert.match(board, /inkOverlayPixelSize\(/)
  // The slice is planned in layout px and painted in the same pass; the zoom
  // settle re-plans it around the visible sheet before the sharp repaint.
  assert.match(board, /planInkWindow\(/)
  assert.match(board, /placeInkWindow\(/)
  assert.match(board, /const settleZoomedInk = useCallback\(\(repaint = false\) => \{\n[\s\S]{0,200}previewRasterZoomRef\.current = null\n    if \(activeStrokeRef\.current\) return\n[\s\S]{0,1800}keptRasterZoomRef\.current = null\n    planInkWindowNow\(true\)\n    canvasQualityKeyRef\.current = ''\n[\s\S]{0,260}if \(repaint\) committedCanvasDirtyRef\.current = true\n    redraw\(true\)/)
  // A pinch that rested keeps the sharp page it painted when the camera commits (check:ink-double-raster measures it).
  assert.match(board, /keptRasterZoomRef\.current = previewZoom\n\s+return/)
  // The committed canvas takes the box of a slice only together with that
  // slice's bitmap (fanotes/scripts/check-zoom-ink-registration.mjs drives it):
  // the slice planner never moves the canvas, the paint does.
  assert.match(board, /committedPlanRef\.current = \{\n\s+window: placed\.window,/)
  assert.doesNotMatch(board, /const placeCanvases = \(\) => \{(?:(?!\n    \}\n)[\s\S])*applyInkWindowToCanvases\(\[committedCanvas\]/, 'placing the slice must not move the committed canvas before its bitmap is painted')
  assert.match(board, /swap: \(running\) => \{\n\s+if \(!swapInkBuffer\(committedCanvas, running\.buffer\)\) return false\n\s+showCommittedPlan\(jobPlan\)/, 'a heavy page swaps bitmap and box in one task')
  assert.match(board, /viewZoomRef\.current/)
  // A wheel zoom is a burst of steps. The board follows the camera through a
  // subscription and refs (no React render per step) and re-slices/re-rasterises
  // the ink once the burst settled, never per step from the anchor scrolls.
  assert.match(board, /const paperView = usePaperViewController\(\)/)
  assert.doesNotMatch(board, /usePaperView\(\)/)
  assert.match(board, /paperView\.subscribe\(\(view\) => \{/)
  assert.match(board, /if \(zoomed\) \{\n\s+zoomInFlightUntilRef\.current = performance\.now\(\) \+ ZOOM_SETTLE_MS/)
  assert.match(board, /plane\?\.classList\.contains\('is-zoom-gesture'\)/, 'the compositor zoom preview must not re-slice ink')
  // A programmatic burst is folded for ZOOM_SETTLE_MS; a finished wheel or
  // pinch gesture has nothing left to fold and starts the sharp page at once.
  assert.match(board, /zoomSettleTimerRef\.current = window\.setTimeout\(settle, ms\)/)
  assert.match(board, /settleIn\(ZOOM_SETTLE_MS\)/)
  assert.match(board, /if \(!preview\) \{[\s\S]{0,260}settleIn\(0\)/)
  assert.equal((board.match(/if \(zoomInFlight\(\)\) return/g) ?? []).length, 2, 'idle timer and scrollend skip the re-slice while the zoom is moving')
  assert.match(board, /if \(zoomInFlight\(\)\) \{[\s\S]{0,260}coverZoomPreviewRef\.current\(/, 'a scroll frame inside a zoom only keeps the visible sheet painted')
  const paperViewSource = readFileSync(join(root, 'src', 'components', 'PaperView.tsx'), 'utf8')
  assert.match(paperViewSource, /export const usePaperViewController = \(\) => useContext\(PaperViewControllerContext\)/)
  assert.match(paperViewSource, /const controller = useMemo<PaperViewController>\(\(\) => \(\{[\s\S]*?\}\), \[liveZoom, resetView, rotateBy, setView, store, zoomBy, zoomTo\]\)/, 'the controller identity must not depend on the view snapshot')
  assert.match(inkHit, /export const resolveInkOverlayWindow/)
  assert.match(inkHit, /isFullInkWindow\(window\)\) return false/)
  // Both PDF hosts paint through the shared painter: the plan windows the
  // visible sheet at camera density and pdf.js paints that window offset.
  assert.match(pdf, /createPdfPagePainter\(/)
  assert.match(worksheet, /createPdfPagePainter\(/)
  assert.match(painter, /planPdfPagePaint\(/)
  assert.match(painter, /viewZoom: readUsedSheetZoom\(host\)/)
  assert.match(painter, /transform: \[1, 0, 0, 1, -box\.cssLeft/)
  assert.match(pdfDoc, /export const planPdfPagePaint/)
  assert.match(pdfDoc, /visiblePageCssWindow\(\{ \.\.\.windowInput, padRatio: 0 \}\)/)
  assert.match(pdfDoc, /paintBoxForPage\(cssWidth, cssHeight, \{/)
  assert.match(inkHit, /paperHeight < 1_600 && zoom <= 1\.4/)
  assert.match(paperGrow, /INK_MAX_VIEW_QUALITY_ZOOM = 6/)
  assert.match(pdfDoc, /MAX_PDF_VIEW_QUALITY_ZOOM = 16/)
  assert.doesNotMatch(paperGrow, /INK_MAX_VIEW_QUALITY_ZOOM = 3/)
  assert.doesNotMatch(pdfDoc, /MAX_PDF_VIEW_QUALITY_ZOOM = 3/)
  assert.match(paperGrow, /Math\.max\(baseBoost, zoomBoost\)/)

  let raster = null
  if (viewportRaster) {
    // Flag on: one box (visible sheet + live guard) at the camera's device scale.
    const measured = measureVisibleInkBox({
      scrollerLeft: 0,
      scrollerTop: 0,
      scrollerWidth: VIEW.width,
      scrollerHeight: VIEW.height,
      paperLeft: 0,
      paperTop: 0,
      paperVisualWidth: A4.width * ZOOM_500,
      paperVisualHeight: A4.height * ZOOM_500,
      paperLayoutWidth: A4.width,
      paperLayoutHeight: A4.height,
    })
    assert.ok(measured)
    const box = planLiveInkWindow({ paper: A4, viewport: measured.viewport, visible: measured.visible, current: null }).window
    assert.ok(box, '500% A4 must not paint the whole sheet')
    const placed = placeViewportRaster(box, A4, ZOOM_500, DPR)
    const rasterPerVisual = pixelsPerVisualCss(placed.slice.width, placed.box.width, ZOOM_500)
    assert.ok(Math.abs(rasterPerVisual - DPR) < 1e-9, `viewport raster at 500% must be exactly DPR, got ${rasterPerVisual}`)
    assert.ok(rasterPerVisual >= DPR * 0.85)
    const viewportDevicePixels = VIEW.width * VIEW.height * DPR * DPR
    const rasterPixels = placed.slice.width * placed.slice.height
    assert.ok(rasterPixels <= viewportDevicePixels * 1.3 * 1.3 * 1.01, `the 500% bitmap is the viewport plus its guard, got ${rasterPixels} px`)
    assert.ok(rasterPixels < fullAt500.width * fullAt500.height, 'never a page-sized bitmap')
    const placed100 = placeViewportRaster(null, A4, 1, DPR)
    assert.equal(pixelsPerVisualCss(placed100.slice.width, A4.width, 1), DPR, 'at 100% the whole A4 is one DPR bitmap')
    assert.equal(viewportRaster.viewportRasterTilePx(), 512)
    assert.equal(viewportRaster.viewportRasterBucket(1), 1)
    assert.equal(viewportRaster.viewportRasterBucket(2), 2)
    assert.equal(viewportRaster.viewportRasterBucket(ZOOM_300), 4)
    assert.equal(viewportRaster.viewportRasterBucket(ZOOM_500), null, '500% is above the 4× bucket: painted at the exact device scale')
    const at500 = viewportLineRows(ZOOM_500)
    assert.equal(at500.bucket, null)
    assert.equal(at500.tiles, 0, '500% paints the viewport directly, no tile allocation')
    assert.equal(at500.bytes, 1200 * 400 * 4, 'the paint returns only the requested viewport')
    assert.ok(Math.abs(at500.rows - 3.5 * ZOOM_500 * DPR) <= 2, `3.5 px pen at 500% DPR 2 must be 35 device px, got ${at500.rows}`)
    const at300 = viewportLineRows(ZOOM_300)
    assert.equal(at300.bucket, 4, '300% resamples the 4× bucket tiles')
    assert.ok(at300.tiles > 0)
    assert.ok(Math.abs(at300.rows - 3.5 * ZOOM_300 * DPR) <= 2, `3.5 px pen at 300% DPR 2 must be 21 device px, got ${at300.rows}`)
    raster = { perVisual: rasterPerVisual, pixels: rasterPixels, rows500: at500.rows, rows300: at300.rows }
  }

  return {
    ...(raster ? { raster } : {}),
    inkPerVisual: Number(inkPerVisual.toFixed(4)),
    pdfPerVisual: Number(pdfPerVisual.toFixed(4)),
    ink300PerVisual: Number(ink300PerVisual.toFixed(4)),
    pdf300PerVisual: Number(pdf300PerVisual.toFixed(4)),
    inkWindowSpan: Number(inkWindowSpan(inkWindow).toFixed(4)),
    pdfCssHeight: Math.round(pdf500.cssHeight),
    stretched3x: Number(stretched3x.toFixed(4)),
    fullPerVisual: Number(fullPerVisual.toFixed(4)),
    fromFullSpan: Number(inkWindowSpan(fromFull).toFixed(4)),
  }
}

try {
  const first = runOnce()
  const second = runOnce()
  assert.deepEqual(first, second)
  console.log(JSON.stringify(first))
  console.log('zoom-500-sharp ok')
} finally {
  await server.close()
}
