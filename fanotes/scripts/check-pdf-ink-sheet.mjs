// PDF ink stays on its page when the sheet around the pages changes (src/lib/pdfInkSheet.ts): a wider window
// re-centres the page column, the content-width setting resizes it, the side-page board moves it. Logic only; the
// browser check is check-pdf-ink-width.mjs. Synthetic numbers throughout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const {
    guessPdfSheetColumn,
    pdfSheetLayoutOf,
    pdfSheetLayoutRecord,
    pdfSheetMap,
    pdfSheetScale,
    samePdfSheetFrame,
    savedPdfSheetFrame,
  } = await server.ssrLoadModule('/src/lib/pdfInkSheet.ts')
  const { mergePdfSideInk, splitPdfSideInk } = await server.ssrLoadModule('/src/lib/pdfSidePages.ts')

  const near = (actual, expected, message, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} != ${expected}`)
  const A4 = 842 / 595
  const ratios = [A4, A4, A4]
  // The desktop sheet: column centred, 18 px padding on top, 16 px gaps, 1 px page border.
  const desktop = (sheetWidth, column, extra = {}) => ({ left: (sheetWidth - column) / 2, column, top: 18, gap: 16, border: 1, sideLeft: null, ...extra })
  const pageTop = (frame, page) => frame.top + page * (frame.column * A4 + frame.gap)
  // A point at fractions (fx, fy) of page `page` inside its border (the page spot every client reads).
  const onPage = (frame, page, fx, fy) => {
    const inner = frame.column - 2 * frame.border
    const innerHeight = frame.column * A4 - 2 * frame.border
    return [frame.left + frame.border + fx * inner, pageTop(frame, page) + frame.border + fy * innerHeight]
  }

  // 1. A wider window: the column re-centres, the ink moves with it and keeps its size.
  {
    const written = desktop(900, 820)
    const shown = desktop(1614, 820)
    const map = pdfSheetMap(written, shown, ratios)
    for (const [page, fx, fy] of [[0, 0.3, 0.2], [1, 0.9, 0.05], [2, 0.01, 1.2]]) {
      const [x, y] = map(...onPage(written, page, fx, fy))
      const [ex, ey] = onPage(shown, page, fx, fy)
      near(x, ex, `page ${page + 1} x`)
      near(y, ey, `page ${page + 1} y`)
    }
    near(pdfSheetScale(written, shown), 1, 'same column: same size')
    // Ink in the margin beside the page moves by the same shift.
    const [mx] = map(10, 400)
    near(mx, 10 + 357, 'margin ink shifts with the column')
    assert.equal(samePdfSheetFrame(written, shown), false)
    assert.equal(samePdfSheetFrame(shown, { ...shown, left: shown.left + 0.1 }), true, 'sub-pixel noise is the same frame')
  }

  // 2. Another content width: the page and the ink on it scale together, page by page (the gaps do not scale).
  {
    const written = desktop(900, 820)
    const shown = desktop(1114, 560)
    const map = pdfSheetMap(written, shown, ratios)
    for (const [page, fx, fy] of [[0, 0.3, 0.2], [1, 0.5, 0.5], [2, 0.75, 1.3]]) {
      const [x, y] = map(...onPage(written, page, fx, fy))
      const [ex, ey] = onPage(shown, page, fx, fy)
      near(x, ex, `scaled page ${page + 1} x`, 1e-9)
      near(y, ey, `scaled page ${page + 1} y`, 1e-9)
    }
    near(pdfSheetScale(written, shown), 558 / 818, 'scale of the page inside its border')
    // Back again: the round trip lands where it started.
    const back = pdfSheetMap(shown, written, ratios)
    const start = onPage(written, 1, 0.42, 0.61)
    const [bx, by] = back(...map(...start))
    near(bx, start[0], 'round trip x', 1e-9)
    near(by, start[1], 'round trip y', 1e-9)
  }

  // 3. A page shown with a stand-in ratio (not rendered yet) moves the rows below it in both frames alike.
  {
    const written = desktop(900, 820)
    const shown = desktop(900, 900)
    const real = [A4, 0.7, A4]
    const standIn = [A4, A4, A4]
    // Written against the real rows, mapped with stand-in rows: still on its spot of the real page 3.
    const point = [written.left + 1 + 0.5 * 818, written.top + 820 * A4 + 16 + 820 * 0.7 + 16 + 1 + 0.3 * (820 * A4 - 2)]
    const [, y] = pdfSheetMap(written, shown, standIn)(...point)
    const expected = shown.top + 900 * A4 + 16 + 900 * 0.7 + 16 + 1 + 0.3 * (900 * A4 - 2)
    // A point counted to the wrong row costs that row's gap and border share of the scale: under 2 px here.
    assert.ok(Math.abs(y - expected) < 2, `stand-in ratios stay close: ${y} vs ${expected}`)
    near(pdfSheetMap(written, shown, real)(...point)[1], expected, 'real ratios: exact', 1e-9)
  }

  // 4. Side pages: ink on the side page follows the side column, ink on the PDF page the PDF column.
  {
    const written = desktop(2000, 820, { left: 100, sideLeft: 936 })
    const shown = desktop(2400, 820, { left: 300, sideLeft: 1136 })
    const map = pdfSheetMap(written, shown, ratios)
    near(map(500, 300)[0], 700, 'PDF page')
    near(map(1200, 300)[0], 1400, 'side page')
  }

  // 5. The saved frame: recorded `pdfLayout`, else the column from the sheet height, else the column shown now.
  {
    const current = desktop(1614, 820)
    const pinned = savedPdfSheetFrame({ sourceWidth: 900, sourceHeight: 4000, ink: { pdfLayout: { column: 700, top: 20, gap: 12, border: 2 } }, current, ratios })
    assert.deepEqual(pinned, { left: 100, column: 700, top: 20, gap: 12, border: 2, sideLeft: null })
    // A sheet exactly as tall as three 820 px A4 pages plus padding.
    const exact = 18 + 36 + 2 * 16 + 3 * 820 * A4
    assert.equal(guessPdfSheetColumn(900, exact, ratios, 640), 820)
    assert.equal(guessPdfSheetColumn(900, exact + 300, ratios, 640), 640, 'write room below the pages: no guess')
    assert.equal(guessPdfSheetColumn(700, exact, ratios, 640), 640, 'never wider than the sheet')
    const guessed = savedPdfSheetFrame({ sourceWidth: 900, sourceHeight: exact, ink: { strokes: [] }, current: desktop(1114, 560), ratios })
    assert.equal(guessed.column, 820)
    assert.equal(guessed.left, 40)
    // An out-of-range pdfLayout counts as none.
    assert.equal(savedPdfSheetFrame({ sourceWidth: 900, sourceHeight: 5000, ink: { pdfLayout: { column: 50 } }, current, ratios }).column, 820)
  }

  // 6. What a save writes: the four numbers, `left` only for a column that is not centred.
  {
    assert.deepEqual(pdfSheetLayoutRecord(desktop(1614, 820), 1614), { column: 820, top: 18, gap: 16, border: 1 })
    assert.deepEqual(pdfSheetLayoutRecord(desktop(1615, 820), 1614), { column: 820, top: 18, gap: 16, border: 1 }, 'half a pixel is still centred')
    assert.deepEqual(pdfSheetLayoutRecord({ ...desktop(2000, 820), left: 100 }, 2000), { column: 820, top: 18, gap: 16, border: 1, left: 100 })
    assert.deepEqual(pdfSheetLayoutOf({ pdfLayout: { column: 820 } }), { column: 820, top: 18, gap: 16, border: 1 })
    assert.equal(pdfSheetLayoutOf({}), null)
  }

  // 7. The side-page board: PDF ink saved at another column lands on its spot of the page laid out now, and the split
  //    writes it back centred in the plain sheet with the column shown.
  {
    const column = 560
    const pageHeight = column * A4
    const layout = {
      paperWidth: 2 * column + 16 + 400,
      paperHeight: 18 + 36 + 2 * 16 + 3 * pageHeight,
      scrollerWidth: 1500,
      pdfColumnLeft: 200,
      pdfColumnWidth: column,
      rotation: 0,
      pages: [0, 1, 2].map((page) => ({ left: 200 + column + 16, top: 18 + page * (pageHeight + 16), width: column, height: pageHeight })),
      sizes: [0, 1, 2].map(() => ({ width: 595, height: 842 })),
    }
    // Saved by the plain board at 820 in a 1114 px sheet: a point at 30 %/20 % of page 2.
    const savedFrame = desktop(1114, 820)
    const [px, py] = onPage(savedFrame, 1, 0.3, 0.2)
    const pdfDrawing = { sourceWidth: 1114, sourceHeight: 3000, pdfLayout: { column: 820, top: 18, gap: 16, border: 1 }, strokes: [{ baseWidth: 3, points: [{ x: px / 1114, y: py / 3000 }] }] }
    const merged = mergePdfSideInk(pdfDrawing, null, layout, { title: 'T', now: '2026-01-01T00:00:00.000Z' })
    const point = merged.drawing.strokes[0].points[0]
    const [ex, ey] = onPage({ left: 200, column, top: 18, gap: 16, border: 1 }, 1, 0.3, 0.2)
    near(point.x * merged.drawing.sourceWidth, ex, 'merged x on the page as shown', 1e-6)
    near(point.y * merged.drawing.sourceHeight, ey, 'merged y on the page as shown', 1e-6)
    near(merged.drawing.strokes[0].baseWidth, 3 * 558 / 818, 'the pen width follows the page', 1e-9)
    assert.deepEqual(merged.drawing.pdfLayout, { column, top: 18, gap: 16, border: 1, left: 200 })
    const split = splitPdfSideInk(merged.drawing, layout, merged, 'T.pdf', '2026-01-01T00:00:00.000Z')
    assert.deepEqual(split.pdfDrawing.pdfLayout, { column, top: 18, gap: 16, border: 1 }, 'files never carry left')
    const plain = split.pdfDrawing.sourceWidth
    const back = split.pdfDrawing.strokes[0].points[0]
    near(back.x * plain, (plain - column) / 2 + 1 + 0.3 * 558, 'written back centred in the plain sheet', 1e-6)
  }

  // 8. A share carries the layout with the sheet geometry, so a joiner's board places the owner's ink.
  {
    const { sheetOf } = await server.ssrLoadModule('/src/lib/sync/shareFiles.ts')
    assert.deepEqual(sheetOf({ sourceWidth: 1114, sourceHeight: 3000, pdfLayout: { column: 820, left: 3 }, strokes: [] }), { sourceWidth: 1114, sourceHeight: 3000, pdfLayout: { column: 820, top: 18, gap: 16, border: 1 } })
    assert.deepEqual(sheetOf({ sourceWidth: 1114, pdfLayout: { column: 'x' } }), { sourceWidth: 1114 })
  }

  // 9. The shared fixture (also read by Android core and the web): what this board writes is what they read.
  {
    const fixture = JSON.parse(readFileSync(join(root, '../android/core/src/test/resources/ink-frames/golden.json'), 'utf8'))
    const entry = fixture.cases.find((item) => item.id === 'pdf-desktop-written-560-wide')
    assert.ok(entry, 'the fixture has the desktop-written case')
    const { sourceWidth, sourceHeight, pdfLayout } = entry.ink
    const written = desktop(sourceWidth, pdfLayout.column)
    assert.deepEqual(pdfSheetLayoutRecord(written, sourceWidth), pdfLayout, 'the board writes exactly the fixture pin')
    const pageRatios = entry.pages.map(([w, h]) => h / w)
    // Read back on a sheet laid out otherwise (820 column, narrower sheet): the frame is the fixture's.
    const saved = savedPdfSheetFrame({ sourceWidth, sourceHeight, ink: entry.ink, current: desktop(900, 820), ratios: pageRatios })
    assert.deepEqual(saved, { ...written })
    let top = saved.top
    entry.expect.boxes.forEach((box, index) => {
      const height = saved.column * pageRatios[index]
      near(box.left, saved.left + saved.border, `${entry.id} page ${index + 1} left`)
      near(box.top, top + saved.border, `${entry.id} page ${index + 1} top`)
      near(box.width, saved.column - 2 * saved.border, `${entry.id} page ${index + 1} width`)
      near(box.height, height - 2 * saved.border, `${entry.id} page ${index + 1} height`)
      top += height + saved.gap
    })
    // And every fixture point lands on its page spot of the sheet shown now.
    const shown = desktop(900, 820)
    const map = pdfSheetMap(saved, shown, pageRatios)
    for (const point of entry.expect.points) {
      const [x, y] = map(point.x * sourceWidth, point.y * sourceHeight)
      const inner = shown.column - 2 * shown.border
      const pageTop = shown.top + entry.pages.slice(0, point.page).reduce((sum, [w, h]) => sum + shown.column * h / w + shown.gap, 0) + shown.border
      const innerHeight = shown.column * pageRatios[point.page] - 2 * shown.border
      near(x, shown.left + shown.border + point.u * inner, `${entry.id} point x`, 1e-6)
      near(y, pageTop + point.v * innerHeight, `${entry.id} point y`, 1e-6)
    }
  }

  // 10. The board: it maps on load and on every layout change, writes the layout, and keeps page boxes off the grow.
  {
    const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
    assert.match(board, /catchUpPaintedLayoutRef\.current\(\)\s*\n\s*\/\/[^\n]*\n\s*reanchorPdfInkRef\.current\(\)/, 'redraw moves PDF ink right after it caught up with the sheet')
    assert.match(board, /pdfSavedInkRef\.current = \{ sourceWidth: sourceWidthRef\.current, sourceHeight: sourceHeightRef\.current, ink: raw \}/, 'a loaded page keeps the frame it was saved in')
    assert.match(board, /\.\.\.\(pdfLayout \? \{ pdfLayout \} : \{\}\)/, 'a save records the layout')
    assert.match(board, /const placedFollowInk = !paper\?\.classList\.contains\('is-pdf-note'\)/, 'text boxes and links on PDF pages are page fractions')
    assert.match(board, /movePdfInkIntoFrameRef\.current\(initialDrawingJson, normalized\)/, 'a sync pull is moved into this board\'s layout')
  }
} finally {
  await server.close()
}

console.log('pdf-ink-sheet: ok')
