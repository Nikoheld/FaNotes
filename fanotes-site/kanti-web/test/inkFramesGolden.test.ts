import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isLegacyTabletPdfInk, pdfFrameViewRotation, pdfNoteInkLayout, readPdfInkLayoutPin, renderedAspect, resolvePdfInkFrame, type PdfInkPage } from '../src/lib/pdfInk'

// The shared ink frame fixture: the Kotlin tests (core, tablet layout) load the same file.
const fixturePath = fileURLToPath(new URL('../../../android/core/src/test/resources/ink-frames/golden.json', import.meta.url))
type Box = { left: number; top: number; width: number; height: number }
type Spot = { x: number; y: number; page: number; u: number; v: number }
type PdfCase = {
  id: string
  kind: 'pdf'
  pages: [number, number, number][]
  pdfFrame: 1 | 2 | null
  holdsContent: boolean
  ink: { sourceWidth: number; sourceHeight: number; pdfLayout?: Record<string, number> }
  expect: { frame: 'legacy' | 'page'; layout: 'desktop' | 'legacy-tablet'; column: number; boxes: Box[]; points: Spot[] }
}
type TextBoxCase = { id: string; kind: 'textbox' }
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as { cases: Array<PdfCase | TextBoxCase> }
const pdfCases = fixture.cases.filter((entry): entry is PdfCase => entry.kind === 'pdf')

const payloadOf = (entry: PdfCase) => {
  // A note that holds content carries the fixture points as one stroke; a blank one has none.
  const strokes = entry.holdsContent ? [{ points: entry.expect.points.map(({ x, y }) => ({ x, y })) }] : []
  return { ...(entry.pdfFrame ? { pdfFrame: entry.pdfFrame } : {}), ink: { ...entry.ink, strokes } }
}
const geometryOf = (entry: PdfCase) => entry.pages.map(([width, height, rotate]) => ({ width, height, rotate }))
const pageOf = (boxes: PdfInkPage[], py: number) => {
  let found = 0
  boxes.forEach((box, index) => { if (box.top <= py + 1e-9) found = index })
  return found
}

describe('shared ink frame fixture', () => {
  it('has PDF cases for one, three and sixty pages, turned pages and the old tablet frame', () => {
    expect(pdfCases.length).toBeGreaterThanOrEqual(10)
    expect(pdfCases.some((entry) => entry.pages.length === 60)).toBe(true)
    expect(pdfCases.some((entry) => entry.pages.some(([, , turn]) => turn !== 0))).toBe(true)
    expect(pdfCases.some((entry) => entry.expect.layout === 'legacy-tablet')).toBe(true)
  })

  for (const entry of pdfCases) {
    it(`${entry.id}: frame, column, page boxes and every point`, () => {
      const payload = payloadOf(entry)
      const geometry = geometryOf(entry)
      expect(resolvePdfInkFrame(payload)).toBe(entry.expect.frame)
      const layout = pdfNoteInkLayout(payload, geometry)
      expect(layout.frame).toBe(entry.expect.frame)
      expect(layout.layout).toBe(entry.expect.layout)
      expect(layout.column).toBeCloseTo(entry.expect.column, 6)
      expect(layout.boxes.length).toBe(entry.expect.boxes.length)
      entry.expect.boxes.forEach((box, index) => {
        const got = layout.boxes[index]
        expect(Math.abs(got.left - box.left)).toBeLessThan(1e-6)
        expect(Math.abs(got.top - box.top)).toBeLessThan(1e-6)
        expect(Math.abs(got.width - box.width)).toBeLessThan(1e-6)
        expect(Math.abs(got.height - box.height)).toBeLessThan(1e-6)
      })
      for (const point of entry.expect.points) {
        const px = point.x * entry.ink.sourceWidth
        const py = point.y * entry.ink.sourceHeight
        const index = pageOf(layout.boxes, py)
        const box = layout.boxes[index]
        expect(index).toBe(point.page)
        expect(Math.abs((px - box.left) / box.width - point.u)).toBeLessThan(1e-9)
        expect(Math.abs((py - box.top) / box.height - point.v)).toBeLessThan(1e-9)
      }
    })
  }

  it('draws a turned page without its /Rotate only in the legacy frame', () => {
    expect(pdfFrameViewRotation({ rotate: 90 }, 'legacy')).toBe(0)
    expect(pdfFrameViewRotation({ rotate: 90 }, 'page')).toBe(90)
    expect(pdfFrameViewRotation({ rotate: -90 }, 'page')).toBe(270)
    expect(renderedAspect({ width: 595, height: 842, rotate: 90 })).toBeCloseTo(595 / 842, 12)
  })

  it('never reads a desktop sheet or a moved note as the old tablet frame', () => {
    const tablet = pdfCases.find((entry) => entry.expect.layout === 'legacy-tablet') as PdfCase
    const aspects = geometryOf(tablet).map(renderedAspect)
    const strokes = [{ points: [{ x: 0.5, y: 0.5 }] }]
    expect(isLegacyTabletPdfInk({ ...tablet.ink, strokes }, aspects)).toBe(true)
    expect(isLegacyTabletPdfInk({ ...tablet.ink, strokes: [] }, aspects)).toBe(false)
    expect(isLegacyTabletPdfInk({ ...tablet.ink, strokes, androidPdfFrameMove: { from: 'tablet-stack-900' } }, aspects)).toBe(false)
    expect(isLegacyTabletPdfInk({ ...tablet.ink, sourceHeight: tablet.ink.sourceHeight + 54, strokes }, aspects)).toBe(false)
    // Write room the tablet added above the pages: whole 144 px steps.
    expect(isLegacyTabletPdfInk({ ...tablet.ink, sourceHeight: tablet.ink.sourceHeight + 288, strokes }, aspects)).toBe(true)
  })

  it('reads ink.pdfLayout only when every part is in range', () => {
    expect(readPdfInkLayoutPin({ column: 700 })).toEqual({ column: 700, top: 18, gap: 16, border: 1 })
    expect(readPdfInkLayoutPin({ column: 50 })).toBeNull()
    expect(readPdfInkLayoutPin({ column: 700, gap: -1 })).toBeNull()
    expect(readPdfInkLayoutPin({ column: 700, top: 'x' })).toBeNull()
    expect(readPdfInkLayoutPin(null)).toBeNull()
  })

  // The textbox cases are checked by the Kotlin tests: the web shows no text boxes on notes or PDFs.
})
