// Ink the tablet app wrote on a PDF, with the page layout it records (`ink.pdfLayout`), read as this app reads it: the famd
// reader, then the place of every point on its page (src/lib/pdfInkSheet.ts), shown in another window. The files are written by
// PdfLayoutRecordTest.kt, which also checks that they are what the tablet writes today. Made-up notes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { parseFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { cases } = JSON.parse(readFileSync(join(root, 'scripts/fixtures/tablet-pdf-layout.json'), 'utf8'))
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })

// A stored position is one of 65535 steps of the sheet. PdfRenderer tells whole points, pdf.js the exact size of a page: each page
// above adds the difference (595 x 842 for A4 is 0.7 px in this column).
const STEP = 1 / 65_535
let compared = 0
let worst = 0
try {
  const { readPdfInkLayout } = await server.ssrLoadModule('/src/lib/pdfInkLayout.ts')
  const { pdfSheetLayoutOf, pdfSheetMap, savedPdfSheetFrame } = await server.ssrLoadModule('/src/lib/pdfInkSheet.ts')
  const inkOf = (famd) => parseFamd(famd).payload
  for (const entry of cases) {
    const payload = inkOf(entry.famd)
    const ink = payload.ink
    const layout = readPdfInkLayout(ink)
    assert.deepEqual(layout, entry.column === null ? null : { column: entry.column, top: 18, gap: 16, border: 1 }, `${entry.id}: the layout`)
    // What this app writes back for it is the same record.
    if (layout) assert.deepEqual(pdfSheetLayoutOf(ink), ink.pdfLayout, `${entry.id}: the record as this app writes it`)
    const before = entry.before === null ? null : inkOf(entry.before).ink
    // The frame of the note says whether a page is shown with its own turn (lib/pdfFrame.ts).
    const legacy = payload.pdfFrame === 1
    const ratios = entry.pages.map(([width, height, turn]) => (turn % 180 !== 0 && !legacy ? width / height : height / width))
    // Shown in a window 1614 px wide with the widest column, as unlike the tablet's sheet as it gets.
    const current = { left: 357, column: 900, top: 18, gap: 16, border: 1, sideLeft: null }
    const frameOf = (page) => savedPdfSheetFrame({ sourceWidth: page.sourceWidth, sourceHeight: page.sourceHeight, ink: page, current, ratios })
    const spots = (page, frame) => {
      const map = pdfSheetMap(frame, current, ratios)
      return page.strokes.map((stroke) => stroke.points.map((point) => map(point.x * page.sourceWidth, point.y * page.sourceHeight)))
    }
    const frame = frameOf(ink)
    const { pdfLayout: _, ...unrecorded } = ink
    if (layout) {
      // The record says what the height said before: with and without it, every point is on the same place.
      assert.deepEqual(frame, frameOf(unrecorded), `${entry.id}: the record moves nothing`)
      assert.equal(frame.column, entry.column)
    }
    const now = spots(ink, frame)
    if (before) {
      const old = spots(before, frameOf(before))
      old.forEach((stroke, index) => stroke.forEach(([x, y], at) => {
        const [nx, ny] = now[index][at]
        assert.ok(Math.abs(nx - x) <= 2 * STEP * current.column * 2 && Math.abs(ny - y) <= 2 * STEP * ink.sourceHeight * 2, `${entry.id}: an older point moved from ${x}, ${y} to ${nx}, ${ny}`)
        compared += 1
      }))
    }
    if (!layout) continue
    // The strokes the tablet drew last: one on each page, at the places PdfLayoutRecordTest drew them.
    const tops = ratios.map((_, page) => current.top + ratios.slice(0, page).reduce((sum, ratio) => sum + current.column * ratio + current.gap, 0))
    now.slice(-entry.pages.length).forEach((stroke, page) => stroke.forEach(([x, y], at) => {
      const [u, v] = [[0.1, 0.2], [0.5, 0.5], [0.9, 0.55]][at]
      const wantX = current.left + 1 + u * (current.column - 2)
      const wantY = tops[page] + 1 + v * (current.column * ratios[page] - 2)
      const off = Math.max(Math.abs(x - wantX), Math.abs(y - wantY))
      worst = Math.max(worst, off)
      assert.ok(off <= 0.25 + 0.8 * (page + 1), `${entry.id}: page ${page + 1}, point ${at + 1} is ${off.toFixed(2)} px beside its place`)
      compared += 1
    }))
  }
} finally {
  await server.close()
}
assert.ok(cases.length >= 6 && compared >= 60, `only ${cases.length} files and ${compared} points`)
console.log(`tablet-pdf-layout: ok, ${cases.length} files, ${compared} points, at most ${worst.toFixed(2)} px beside the place on the page`)
