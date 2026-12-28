/**
 * The blank pages beside a PDF (src/lib/pdfSidePages.ts), put together from two sides. A board writes all of them at once, and the
 * file can hold strokes that board never saw: a page whose save failed is saved late, when another board has long written, or
 * another device's strokes have arrived. `known` is what the board started from, so what it added and what it erased is told
 * apart from what is only new to it.
 *
 *  - a stroke that is only in the file stays, one the board added joins it;
 *  - a stroke that was erased on one side goes, unless the other side changed it: in doubt a stroke stays.
 *
 * The strokes are fractions of their PDF page, so every layout of the window means the same place.
 */
import { pairStrokes, signature } from './inkStrokeMatch.mjs'

const usable = (stroke) => Boolean(stroke) && typeof stroke === 'object' && Array.isArray(stroke.points) && stroke.points.every((point) => point && typeof point === 'object')
const strokesOf = (entry) => (Array.isArray(entry?.ink?.strokes) ? entry.ink.strokes.filter(usable) : [])
const WIDTHS = ['baseWidth', 'figureLineWidth']

/** The strokes of a page as it would be `width` wide: line widths are px of the layout they were written in. */
const inWidth = (entry, width) => {
  const factor = width / entry.ink.sourceWidth
  if (!(factor > 0) || !Number.isFinite(factor) || Math.abs(factor - 1) < 1e-9) return strokesOf(entry)
  return strokesOf(entry).map((stroke) => ({ ...stroke, ...Object.fromEntries(WIDTHS.filter((key) => typeof stroke[key] === 'number').map((key) => [key, stroke[key] * factor])) }))
}

/** `known`, `stored`, `ours`: the entries of the companion. `changed`: the file has to be written; `arrived`: the board lacks something. */
export const uniteSidePages = (known, stored, ours) => {
  const by = (entries) => new Map((entries ?? []).filter((entry) => entry && strokesOf(entry).length).map((entry) => [entry.page, entry]))
  const [base, there, mine] = [by(known), by(stored), by(ours)]
  const entries = []
  let changed = false
  let arrived = false
  for (const page of [...new Set([...there.keys(), ...mine.keys()])].sort((left, right) => left - right)) {
    const host = mine.get(page) ?? there.get(page)
    const frame = { w: host.width, h: host.height, ox: 0, oy: 0 }
    const pair = (left, right) => pairStrokes(left, frame, left.map((stroke) => signature(stroke)), right, frame, right.map((stroke) => signature(stroke))).pairs
    const listOf = (pages) => (pages.has(page) ? inWidth(pages.get(page), host.ink.sourceWidth) : [])
    const [from, file, board] = [listOf(base), listOf(there), listOf(mine)]
    const inFile = pair(from, file)
    const onBoard = pair(from, board)
    // Gone from the file since, and untouched on the board.
    const gone = new Set(onBoard.filter((index, at) => index >= 0 && inFile[at] < 0))
    const left = board.filter((_stroke, index) => !gone.has(index))
    const known = new Set(inFile)
    const added = file.filter((_stroke, index) => !known.has(index))
    // Already on the board all the same: a save that got through although its answer did not.
    const own = new Set(onBoard)
    const drawn = board.filter((_stroke, index) => !own.has(index))
    const fresh = added.length ? pair(added, drawn).flatMap((index, at) => (index < 0 ? [added[at]] : [])) : []
    const strokes = [...left, ...fresh]
    if (gone.size || fresh.length) arrived = true
    if (strokes.length !== file.length || pair(strokes, file).some((index) => index < 0)) changed = true
    if (strokes.length) entries.push({ ...host, ink: { ...host.ink, strokes } })
  }
  return { entries, changed, arrived }
}
