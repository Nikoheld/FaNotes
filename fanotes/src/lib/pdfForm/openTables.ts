/**
 * Tables that are not fully enclosed: only horizontal rules (a Vokabeltabelle), no frame (a Wertetabelle), borders
 * only in the body, rules broken at the columns by white space, a table cut by a page break. detect.ts finds the
 * closed rectangles; this pass rebuilds the grid of the rest from what is there:
 *
 *   rows     the rules that run across most of the table, closed at the top and bottom by the ends of its
 *            vertical lines (open sides)
 *   columns  the vertical lines, the gaps where the rules break, or (rules only) the white gutters of the header and
 *            the aligned text, a little left of the text that starts each column
 *
 * Only empty cells of a grid that also holds print (a header, labels) are offered, so ruled paper, separators and
 * charts stay out. Pure and cheap: a few passes over the strokes of one page.
 */
import { OCCUPANCY_CELL, type HSegment, type Occupancy, type VSegment } from './geometry'
import type { PdfFormSource, RawFormField } from './types'

type Rect = { x0: number; y0: number; x1: number; y1: number }
/** Rules on one line that only white space keeps apart (a rule under every cell). */
type Row = { x0: number; x1: number; y: number; parts: HSegment[]; breaks: number[] }

export type OpenTableInput = {
  rules: readonly HSegment[]
  verticals: readonly VSegment[]
  /** Closed rectangles already found (cells of fully ruled tables, boxes): not offered twice. */
  closed: readonly Rect[]
  ink: Occupancy
  textHeight: number
  /** How far apart strokes may be and still meet. */
  snap: number
  width: number
  height: number
  source: Extract<PdfFormSource, 'vector' | 'raster'>
}

/** Text starts this far inside its column (Word and LibreOffice use about 5.4 pt). */
const CELL_PADDING = 5.5
const MIN_BAND = 5

const covered = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))

export const openTableFields = (input: OpenTableInput): { fields: RawFormField[]; used: Set<HSegment> } => {
  const { ink, snap, width, height, source } = input
  const th = input.textHeight
  const fields: RawFormField[] = []
  const used = new Set<HSegment>()

  // ---- rows of rules: pieces on one line, joined across white gaps --------------------------------------------
  const longEnough = input.rules.filter((rule) => !rule.text && rule.x1 - rule.x0 >= 12)
    .sort((a, b) => a.y - b.y || a.x0 - b.x0)
  const maxBreak = Math.max(14, th * 1.6)
  const rows: Row[] = []
  for (const rule of longEnough) {
    // Rules come sorted by y: only the last few rows can lie on this line.
    let row: Row | undefined
    for (let index = rows.length - 1; index >= 0 && rule.y - rows[index].y <= 1.2; index -= 1) {
      const candidate = rows[index]
      if (rule.x0 - candidate.x1 >= -1 && rule.x0 - candidate.x1 <= maxBreak
        // Nothing printed in the gap: "Name ____ Klasse ____" are two answer lines, not one row.
        && ink.textIn(candidate.x1, rule.y - th, rule.x0, rule.y + 1) === 0) { row = candidate; break }
    }
    if (row) {
      if (rule.x0 - row.x1 > 2) row.breaks.push((row.x1 + rule.x0) / 2)
      row.x1 = Math.max(row.x1, rule.x1)
      row.parts.push(rule)
    } else {
      rows.push({ x0: rule.x0, x1: rule.x1, y: rule.y, parts: [rule], breaks: [] })
    }
  }
  const verticals = input.verticals.filter((segment) => segment.y1 - segment.y0 >= 6)
  if (!rows.length || rows.length * (rows.length + verticals.length) > 400_000) return { fields, used }

  // ---- tables: rows and verticals that touch, rows stacked under rows of the same width ------------------------
  const count = rows.length + verticals.length
  const parent = Array.from({ length: count }, (_value, index) => index)
  const find = (index: number): number => {
    while (parent[index] !== index) { parent[index] = parent[parent[index]]; index = parent[index] }
    return index
  }
  const join = (a: number, b: number) => { parent[find(a)] = find(b) }
  const maxPitch = Math.max(30, Math.min(60, th * 4))
  for (let a = 0; a < rows.length; a += 1) {
    const one = rows[a]
    const length = one.x1 - one.x0
    for (let b = a + 1; b < rows.length && rows[b].y - one.y <= maxPitch; b += 1) {
      const two = rows[b]
      const slack = Math.max(snap * 2, length * 0.04)
      if (two.y - one.y >= MIN_BAND && Math.abs(two.x0 - one.x0) <= slack && Math.abs(two.x1 - one.x1) <= slack) join(a, b)
    }
    verticals.forEach((segment, index) => {
      if (segment.x >= one.x0 - snap && segment.x <= one.x1 + snap && one.y >= segment.y0 - snap && one.y <= segment.y1 + snap) join(a, rows.length + index)
    })
  }
  const groups = new Map<number, { rows: Row[]; verticals: VSegment[] }>()
  for (let index = 0; index < count; index += 1) {
    const root = find(index)
    let group = groups.get(root)
    if (!group) { group = { rows: [], verticals: [] }; groups.set(root, group) }
    if (index < rows.length) group.rows.push(rows[index])
    else group.verticals.push(verticals[index - rows.length])
  }

  const cluster = (values: number[], reach: number): number[] => {
    const sorted = [...values].sort((a, b) => a - b)
    const out: number[][] = []
    for (const value of sorted) {
      const last = out[out.length - 1]
      if (last && value - last[last.length - 1] <= reach) last.push(value)
      else out.push([value])
    }
    return out.map((list) => list.reduce((sum, value) => sum + value, 0) / list.length)
  }

  for (const group of groups.values()) {
    if (!group.rows.length) continue
    const X0 = Math.min(...group.rows.map((row) => row.x0), ...group.verticals.map((segment) => segment.x))
    const X1 = Math.max(...group.rows.map((row) => row.x1), ...group.verticals.map((segment) => segment.x))
    const tableWidth = X1 - X0
    if (tableWidth < 60 || tableWidth > width * 0.98) continue
    // Rows: rules across at least half the table.
    const across = group.rows.filter((row) => row.x1 - row.x0 >= tableWidth * 0.5)
    if (!across.length) continue
    const ruleYs = [...new Set(across.map((row) => row.y))].sort((a, b) => a - b)
    const ys = [...ruleYs]
    // Open top and bottom: the vertical lines show how far the table goes.
    if (group.verticals.length) {
      const top = Math.min(...group.verticals.map((segment) => segment.y0))
      const bottom = Math.max(...group.verticals.map((segment) => segment.y1))
      if (top < ys[0] - MIN_BAND - snap) ys.unshift(top)
      if (bottom > ys[ys.length - 1] + MIN_BAND + snap) ys.push(bottom)
    }
    const Y0 = ys[0]
    const Y1 = ys[ys.length - 1]
    if (Y1 - Y0 < 16 || (tableWidth > width * 0.82 && Y1 - Y0 > height * 0.6)) continue
    // Bands between the row lines; a band thinner than MIN_BAND is the gap of a double rule.
    const bands: Array<[number, number]> = []
    for (let index = 0; index + 1 < ys.length; index += 1) if (ys[index + 1] - ys[index] >= MIN_BAND) bands.push([ys[index], ys[index + 1]])
    if (!bands.length) continue

    // Columns from the vertical lines (each one counts in the bands it crosses) ...
    const inner = (x: number) => x > X0 + snap * 2 && x < X1 - snap * 2
    const vxs = cluster(group.verticals.map((segment) => segment.x).filter(inner), snap)
    // ... from the white gaps in the rules (they must recur: in at least half of the rows, at least twice) ...
    const breakXs = cluster(across.flatMap((row) => row.breaks).filter(inner), snap * 2)
      .filter((x) => across.filter((row) => row.breaks.some((at) => Math.abs(at - x) <= snap * 2)).length >= Math.max(2, across.length * 0.5))
    // ... or, with neither, from the gutters of the text: x ranges that stay blank across the whole table.
    const gutterXs: number[] = []
    if (!vxs.length && !breakXs.length && bands.length >= 2) {
      const step = OCCUPANCY_CELL
      const least = Math.max(8, th * 0.9)
      let start = -1
      for (let x = X0; x <= X1; x += step) {
        const blank = x < X1 && ink.textIn(x, Y0 + 1, x + step, Y1 - 1) === 0
        if (blank && start < 0) start = x
        if (!blank && start >= 0) {
          // A gutter between two columns of print, not the margin at either end of the table.
          if (start > X0 + step && x - start >= least) gutterXs.push(Math.max((start + x) / 2, x - CELL_PADDING))
          start = -1
        }
      }
    }
    if (!vxs.length && !breakXs.length && !gutterXs.length) continue
    if (!group.verticals.length && bands.length < 2) continue

    // Cells, band by band. A vertical line that does not cross a band leaves its cells joined there (a merged cell).
    const candidates: Rect[] = []
    for (const [y0, y1] of bands) {
      const bandHeight = y1 - y0
      const edges = [X0]
      const allXs = [
        ...vxs.filter((x) => group.verticals.some((segment) => Math.abs(segment.x - x) <= snap && covered(segment.y0, segment.y1, y0, y1) >= bandHeight * 0.5)),
        ...breakXs,
        ...gutterXs,
      ].sort((a, b) => a - b)
      for (const x of allXs) if (x - edges[edges.length - 1] >= 8) edges.push(x)
      if (X1 - edges[edges.length - 1] < 8) edges.pop()
      edges.push(X1)
      for (let index = 0; index + 1 < edges.length; index += 1) candidates.push({ x0: edges[index], y0, x1: edges[index + 1], y1 })
    }
    if (candidates.length < 3) continue

    const inside = (cell: Rect) => {
      const w = cell.x1 - cell.x0
      const h = cell.y1 - cell.y0
      const inset = Math.max(1.2, Math.min(2.6, Math.min(w, h) * 0.2)) + (source === 'raster' ? 1 : 0)
      return { x0: cell.x0 + inset, y0: cell.y0 + inset, x1: cell.x1 - inset, y1: cell.y1 - inset }
    }
    let printed = 0
    let artwork = 0
    const blanks: Rect[] = []
    for (const cell of candidates) {
      const box = inside(cell)
      const text = ink.textIn(box.x0, box.y0, box.x1, box.y1) > 0
      const art = ink.artIn(box.x0, box.y0, box.x1, box.y1) > 0
      // A rule inside the cell (an answer line, a tick) or a vertical line through it: not a blank cell.
      const strokes = input.rules.some((rule) => rule.y > box.y0 && rule.y < box.y1 && covered(rule.x0, rule.x1, box.x0, box.x1) > 2)
        || verticals.some((segment) => segment.x > box.x0 && segment.x < box.x1 && covered(segment.y0, segment.y1, box.y0, box.y1) > 2)
      if (text) printed += 1
      if (art && !text) artwork += 1
      if (!text && !art && !strokes) blanks.push(cell)
    }
    // A table holds print (a header, labels) and is not a chart (shapes in its bands).
    if (!printed || !blanks.length || artwork >= candidates.length * 0.3) continue
    const maxCell = Math.max(60, th * 6)
    let offered = 0
    for (const cell of blanks) {
      const w = cell.x1 - cell.x0
      const h = cell.y1 - cell.y0
      if (w < 12 || h < 8 || h > maxCell) continue
      const area = w * h
      if (input.closed.some((other) => covered(other.x0, other.x1, cell.x0, cell.x1) * covered(other.y0, other.y1, cell.y0, cell.y1) >= Math.min(area, (other.x1 - other.x0) * (other.y1 - other.y0)) * 0.5)) continue
      fields.push({ kind: 'cell', x: cell.x0, y: cell.y0, w, h, source, confidence: (source === 'raster' ? 0.9 : 1) * 0.8 })
      offered += 1
    }
    if (offered) for (const row of group.rows) for (const part of row.parts) used.add(part)
    else if (candidates.length) for (const row of across) for (const part of row.parts) used.add(part)
  }
  return { fields, used }
}
