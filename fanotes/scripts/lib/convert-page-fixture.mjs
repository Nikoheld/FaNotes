// Synthetic handwriting pages of a chosen stroke count for the "convert whole page" checks.
// Two families, both built from the committed recognition fixtures (real traced / recorded pen ink, no personal data):
//   traced: the 17 ink-recognition cases (about 300 tiny strokes per line, so a page has few, dense lines)
//   dense:  the IAM-OnDB line (20 strokes per line, like real handwriting), repeated, so a page has many lines
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtures = path.join(here, '..', 'fixtures')
const PAGE_WIDTH = 900
const MARGIN = 24

const toPoints = (pairs, place) => pairs.map(([x, y], index) => ({ ...place(x, y), t: index * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }))

const casesTraced = () => JSON.parse(fs.readFileSync(path.join(fixtures, 'ink-recognition-cases.json'), 'utf8')).map((entry) => ({
  truth: entry.truth,
  width: entry.sourceWidth,
  height: entry.sourceHeight,
  strokes: entry.strokes,
}))

const casesDense = () => {
  const entry = JSON.parse(fs.readFileSync(path.join(fixtures, 'iam-online-a01-001z-01.json'), 'utf8'))
  const ys = entry.strokes.flat().map((point) => point[1] * entry.sourceHeight)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  // Crop to the ink so the pitch is the real line height.
  const strokes = entry.strokes.map((stroke) => stroke.map(([x, y, t]) => [x, (y * entry.sourceHeight - top) / (bottom - top), t]))
  return [{ truth: entry.truth, width: entry.sourceWidth * 0.3, height: Math.max(20, (bottom - top) * 0.3), strokes }]
}

/** `{ strokes, sourceWidth, sourceHeight, lines, truths }` with about `target` strokes (whole lines, at least one). */
export const buildConvertPage = (target, family = 'traced') => {
  const cases = family === 'dense' ? casesDense() : casesTraced()
  const placed = []
  let cursor = 40
  let count = 0
  let index = 0
  const truths = []
  while (count < target || !placed.length) {
    const entry = cases[index % cases.length]
    index += 1
    placed.push({ entry, top: cursor })
    truths.push(entry.truth)
    cursor += entry.height + (family === "dense" ? 8 : 26)
    count += entry.strokes.length
  }
  const sourceHeight = Math.max(1273, cursor + 40)
  const strokes = []
  for (const { entry, top } of placed) {
    const scaleX = Math.min(1, (PAGE_WIDTH - 2 * MARGIN) / entry.width)
    for (const stroke of entry.strokes) {
      strokes.push({
        color: '#1d3557', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
        points: toPoints(stroke, (x, y) => ({ x: (MARGIN + x * entry.width * scaleX) / PAGE_WIDTH, y: (top + y * entry.height) / sourceHeight })),
      })
    }
  }
  return { strokes, sourceWidth: PAGE_WIDTH, sourceHeight, lines: placed.length, truths }
}
