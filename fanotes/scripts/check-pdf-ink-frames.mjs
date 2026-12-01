// PDF ink frames on the desktop: the sheet sync rescales ink before it adopts a taller painted sheet (the same
// rescale `catchUpPaintedLayout` does), hidden section ink follows a left pad, and `ink.pdfLayout` is read like on
// Android and the web. Also checks the shared fixture's desktop sheet rules against this sheet's CSS numbers.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { pdfOverlayInkNeedsCatchUp, pdfOverlaySourceHeight, shouldSyncPdfOverlaySource } = await server.ssrLoadModule('/src/lib/pdfInkHit.ts')
const { resolvePaintedLayoutGrow } = await server.ssrLoadModule('/src/lib/paperGrow.ts')
const { keepHiddenSectionInkOnPage, expandSection } = await server.ssrLoadModule('/src/lib/inkSections.ts')
const { readPdfInkLayout, desktopPdfInkLayout, DESKTOP_PDF_INK_LAYOUT_DEFAULTS } = await server.ssrLoadModule('/src/lib/pdfInkLayout.ts')

// ── 1. A sheet saved 1214 px tall opened where the painted sheet is 1300 px (min-height follows the window) ─────────
{
  const saved = 1214
  const painted = 1300
  const width = 1114
  const strokeY = 0.5 // 607 px from the top of the saved sheet, on the page
  // The old order: the sync raised sourceHeight to the painted height first, so the rescale saw nothing to do.
  const overlay = pdfOverlaySourceHeight(width, width, painted)
  assert.equal(shouldSyncPdfOverlaySource(saved, overlay), true)
  const late = resolvePaintedLayoutGrow({ pending: null, prevLayoutW: width, prevLayoutH: saved, nextLayoutW: width, nextLayoutH: painted, sourceW: width, sourceH: overlay })
  assert.equal(late.scaleY, 1, 'raising the source first hid the grow: the ink would be drawn at 0.5 × 1300')
  // The fixed order: the painted box grew under the placed ink, so it is rescaled first and keeps its pixel.
  assert.equal(pdfOverlayInkNeedsCatchUp(saved, painted), true)
  const first = resolvePaintedLayoutGrow({ pending: null, prevLayoutW: width, prevLayoutH: saved, nextLayoutW: width, nextLayoutH: painted, sourceW: width, sourceH: saved })
  assert.ok(Math.abs(strokeY * first.scaleY * painted - strokeY * saved) < 1e-9, 'the stroke stays 607 px from the top')
  // Nothing to catch up when the sheet is as tall as the placed ink, shorter, or not measured yet.
  assert.equal(pdfOverlayInkNeedsCatchUp(painted, painted), false)
  assert.equal(pdfOverlayInkNeedsCatchUp(painted, painted + 1), false)
  assert.equal(pdfOverlayInkNeedsCatchUp(1300, 1200), false)
  assert.equal(pdfOverlayInkNeedsCatchUp(0, 1200), false)
  assert.equal(pdfOverlayInkNeedsCatchUp(Number.NaN, 1200), false)
}

// ── 2. Hidden section ink follows paper inserted on the left while the section is folded ───────────────────────
{
  const sheet = { width: 900, height: 2000 }
  const point = (xPx, y) => ({ x: xPx / sheet.width, y, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
  const section = {
    id: 's1', parentId: null, left: 0, width: 1, title: '', collapsed: true,
    top: { x: 0, y: 0.1 }, bodyTop: { x: 0, y: 0.14 },
    hidden: { widthPx: 900, heightPx: 200, strokes: [{ points: [point(300, 0.5)] }], sections: [] },
  }
  assert.equal(keepHiddenSectionInkOnPage([section], 108), true)
  assert.equal(section.hidden.widthPx, 1008)
  // The sheet is 1008 wide after the pad; the expand puts the stroke at 300 + 108 px.
  const grown = { width: 1008, height: 2200 }
  const restored = expandSection([], [section], section, grown, () => {}, (stroke, points) => ({ ...stroke, points }))
  assert.ok(Math.abs(restored[0].points[0].x * grown.width - 408) < 1e-9, 'hidden ink keeps its paper pixel after a left pad')
  assert.equal(keepHiddenSectionInkOnPage([], 108), false)
  assert.equal(keepHiddenSectionInkOnPage([section], 0), false)
}

// ── 3. ink.pdfLayout, read like on Android and the web ───────────────────────────────────────────────────────────
{
  assert.deepEqual(readPdfInkLayout({ pdfLayout: { column: 700 } }), { column: 700, top: 18, gap: 16, border: 1 })
  assert.deepEqual(readPdfInkLayout({ pdfLayout: desktopPdfInkLayout(820) }), { column: 820, top: 18, gap: 16, border: 1 })
  assert.equal(readPdfInkLayout({ pdfLayout: { column: 50 } }), null)
  assert.equal(readPdfInkLayout({ pdfLayout: { column: 700, gap: -1 } }), null)
  assert.equal(readPdfInkLayout({ pdfLayout: { column: 700, border: 400 } }), null)
  assert.equal(readPdfInkLayout({}), null)
  assert.equal(readPdfInkLayout(null), null)
}

// ── 4. The shared fixture's desktop rules are this sheet's CSS numbers ───────────────────────────────────────────
{
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.unified-paper\.is-pdf-note \{[^}]*padding: 18px 0 36px;/u, 'sheet padding 18 px above, 36 px below')
  const fixture = JSON.parse(readFileSync(new URL('../../android/core/src/test/resources/ink-frames/golden.json', import.meta.url), 'utf8'))
  for (const entry of fixture.cases.filter((item) => item.kind === 'pdf' && item.expect.layout === 'desktop')) {
    const boxes = entry.expect.boxes
    const pin = readPdfInkLayout(entry.ink)
    const column = entry.expect.column
    const border = (pin ?? DESKTOP_PDF_INK_LAYOUT_DEFAULTS).border
    const gap = (pin ?? DESKTOP_PDF_INK_LAYOUT_DEFAULTS).gap
    assert.ok(Math.abs(boxes[0].top - DESKTOP_PDF_INK_LAYOUT_DEFAULTS.top - border) < 1e-9, `${entry.id}: first page 18 px + border below the top`)
    assert.ok(Math.abs(boxes[0].left - ((entry.ink.sourceWidth - column) / 2 + border)) < 1e-9, `${entry.id}: centred column`)
    for (let index = 1; index < boxes.length; index += 1) {
      const gapPx = boxes[index].top - (boxes[index - 1].top + boxes[index - 1].height) - 2 * border
      assert.ok(Math.abs(gapPx - gap) < 1e-6, `${entry.id}: ${gap} px between pages`)
    }
  }
}

await server.close()
console.log('pdf ink frames ok')
