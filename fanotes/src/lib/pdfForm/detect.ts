/**
 * Finds the places to write in from a page's geometry (see geometry.ts), the same way for vector pages and scans.
 *
 * Precision comes first: a false box in the middle of printed text is worse than a missed blank. So every rule
 * asks for free paper where the writing would go, and anything that looks like page furniture is left out: frames
 * around text, header and footer rules, underlined headings, separators between paragraphs, chart axes, the
 * dot leaders of a contents list.
 *
 *   closed rectangles  -> empty table cells, single boxes, rows of small equal boxes (comb), small squares (check box)
 *   free rules         -> one answer line, or a stack of evenly spaced ones (a lined answer area)
 *   underscores, dots  -> answer lines too (they arrive as text segments)
 */
import type { HSegment, PageGeometry, VSegment } from './geometry'
import { openTableFields } from './openTables'
import type { PdfFormSource, RawFormField } from './types'

type Cell = { x0: number; y0: number; x1: number; y1: number; text: boolean; art: boolean; strokes: boolean; group: number }

const MAX_CELLS = 4000

/** Joins strokes that lie on one line and touch or overlap (shared borders drawn twice, dashes, dotted rules). */
const mergeHorizontal = (segments: readonly HSegment[], tolerance: number): HSegment[] => {
  const sorted = [...segments].sort((a, b) => a.y - b.y || a.x0 - b.x0)
  const merged: HSegment[] = []
  let start = 0
  while (start < sorted.length) {
    let end = start + 1
    while (end < sorted.length && sorted[end].y - sorted[start].y <= tolerance * 0.45) end += 1
    const row = sorted.slice(start, end).sort((a, b) => a.x0 - b.x0)
    let weight = 0
    for (const segment of row) {
      const length = segment.x1 - segment.x0
      const current = weight > 0 ? merged[merged.length - 1] : null
      if (current) {
        const gap = segment.x0 - current.x1
        const shortPieces = length <= 9 && (current.x1 - current.x0 <= 9 || weight > 1)
        // Dashes and dots are short pieces with short gaps; whole strokes only join when they touch.
        const reach = Boolean(current.text) !== Boolean(segment.text) ? -1 : current.text ? 4.5 : shortPieces ? Math.max(4.5, tolerance * 2) : tolerance * 0.8
        if (gap <= reach) {
          const total = current.x1 - current.x0 + length
          if (total > 0) current.y = (current.y * (current.x1 - current.x0) + segment.y * length) / total
          current.x1 = Math.max(current.x1, segment.x1)
          current.t = Math.max(current.t, segment.t)
          current.size = Math.max(current.size ?? 0, segment.size ?? 0) || undefined
          weight += 1
          continue
        }
      }
      merged.push({ ...segment })
      weight = 1
    }
    start = end
  }
  return merged
}

const mergeVertical = (segments: readonly VSegment[], tolerance: number): VSegment[] => {
  const sorted = [...segments].sort((a, b) => a.x - b.x || a.y0 - b.y0)
  const merged: VSegment[] = []
  let start = 0
  while (start < sorted.length) {
    let end = start + 1
    while (end < sorted.length && sorted[end].x - sorted[start].x <= tolerance * 0.45) end += 1
    const column = sorted.slice(start, end).sort((a, b) => a.y0 - b.y0)
    let weight = 0
    for (const segment of column) {
      const current = weight > 0 ? merged[merged.length - 1] : null
      const length = segment.y1 - segment.y0
      // Dashes drawn one by one join like the dashes of a horizontal rule.
      const shortPieces = current !== null && length <= 9 && (current.y1 - current.y0 <= 9 || weight > 1)
      if (current && segment.y0 - current.y1 <= (shortPieces ? Math.max(4.5, tolerance * 2) : tolerance * 0.8)) {
        current.y1 = Math.max(current.y1, segment.y1)
        current.t = Math.max(current.t, segment.t)
        weight += 1
        continue
      }
      merged.push({ ...segment })
      weight = 1
    }
    start = end
  }
  return merged
}

/**
 * Dotted vertical lines: every dot arrives as a tiny horizontal piece. Dots stacked at one x, close together, are
 * one vertical line; the rest stay horizontal (the dots of a dotted rule join in mergeHorizontal).
 */
const dotColumns = (segments: readonly HSegment[]): { h: HSegment[]; v: VSegment[] } => {
  const dots = segments.filter((segment) => !segment.text && segment.x1 - segment.x0 <= 3.5)
  if (dots.length < 4) return { h: [...segments], v: [] }
  const sorted = [...dots].sort((a, b) => (a.x0 + a.x1) - (b.x0 + b.x1) || a.y - b.y)
  const taken = new Set<HSegment>()
  const v: VSegment[] = []
  let start = 0
  while (start < sorted.length) {
    const x = (sorted[start].x0 + sorted[start].x1) / 2
    let end = start + 1
    while (end < sorted.length && (sorted[end].x0 + sorted[end].x1) / 2 - x <= 0.6) end += 1
    const column = sorted.slice(start, end).sort((a, b) => a.y - b.y)
    let first = 0
    for (let index = 1; index <= column.length; index += 1) {
      if (index < column.length && column[index].y - column[index - 1].y <= 6 && column[index].y - column[index - 1].y > 0.5) continue
      if (index - first >= 4) {
        const run = column.slice(first, index)
        for (const dot of run) taken.add(dot)
        v.push({ x, y0: run[0].y, y1: run[run.length - 1].y, t: run[0].t })
      }
      first = index
    }
    start = end
  }
  return { h: segments.filter((segment) => !taken.has(segment)), v }
}

const lowerBound = (list: readonly HSegment[], y: number) => {
  let low = 0
  let high = list.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (list[middle].y < y) low = middle + 1
    else high = middle
  }
  return low
}

export const detectFields = (geo: PageGeometry, source: Extract<PdfFormSource, 'vector' | 'raster'> = 'vector'): RawFormField[] => {
  const { ink, width, height, tolerance } = geo
  const th = geo.textHeight
  const fields: RawFormField[] = []
  const trust = source === 'raster' ? 0.9 : 1
  // Strokes this close still meet: lines that stop a few points short of each other (a little more on big pages).
  const snap = Math.max(tolerance, Math.min(4.5, Math.min(width, height) * 0.0065))
  const dotted = dotColumns(geo.h)
  const hAll = mergeHorizontal(dotted.h, tolerance)
  const vAll = mergeVertical([...geo.v, ...dotted.v], tolerance).filter((segment) => segment.y1 - segment.y0 >= 3)
  const rules = hAll.filter((segment) => !segment.text).sort((a, b) => a.y - b.y)
  const usedRule = new Set<HSegment>()

  // ---- closed rectangles ----------------------------------------------------
  const cells: Cell[] = []
  if (rules.length && vAll.length && rules.length * vAll.length <= 6_000_000) {
    const seen = new Set<string>()
    for (const top of rules) {
      if (top.x1 - top.x0 < 5 || cells.length >= MAX_CELLS) continue
      const crossing = vAll
        .filter((segment) => segment.x >= top.x0 - snap && segment.x <= top.x1 + snap && segment.y0 <= top.y + snap && segment.y1 >= top.y + 5)
        .sort((a, b) => a.x - b.x)
      for (let index = 0; index + 1 < crossing.length; index += 1) {
        const left = crossing[index]
        const right = crossing[index + 1]
        if (right.x - left.x < 5) continue
        const reach = Math.min(left.y1, right.y1) + snap
        let bottom: HSegment | null = null
        for (let at = lowerBound(rules, top.y + 5); at < rules.length && rules[at].y <= reach; at += 1) {
          const candidate = rules[at]
          if (candidate.x0 <= left.x + snap && candidate.x1 >= right.x - snap) { bottom = candidate; break }
        }
        if (!bottom) continue
        const key = `${Math.round(left.x)}:${Math.round(top.y)}:${Math.round(right.x)}:${Math.round(bottom.y)}`
        if (seen.has(key)) continue
        seen.add(key)
        usedRule.add(top)
        usedRule.add(bottom)
        cells.push({ x0: left.x, y0: top.y, x1: right.x, y1: bottom.y, text: false, art: false, strokes: false, group: cells.length })
      }
    }
  }

  for (const cell of cells) {
    const w = cell.x1 - cell.x0
    const h = cell.y1 - cell.y0
    const inset = Math.max(1.2, Math.min(2.6, Math.min(w, h) * 0.2)) + (source === 'raster' ? 1 : 0)
    const x0 = cell.x0 + inset; const x1 = cell.x1 - inset; const y0 = cell.y0 + inset; const y1 = cell.y1 - inset
    cell.text = ink.textIn(x0, y0, x1, y1) > 0
    cell.art = ink.artIn(x0, y0, x1, y1) > 0
    // Strokes inside the rectangle: an answer line in a frame, a tick, an underline. The frame is then not the blank.
    cell.strokes = hAll.some((segment) => segment.y > y0 && segment.y < y1 && Math.min(segment.x1, x1) - Math.max(segment.x0, x0) > 2)
      || vAll.some((segment) => segment.x > x0 && segment.x < x1 && Math.min(segment.y1, y1) - Math.max(segment.y0, y0) > 2)
  }

  // Rectangles that share an edge form one table.
  const find = (index: number): number => {
    let root = index
    while (cells[root].group !== root) root = cells[root].group
    while (cells[index].group !== root) { const next = cells[index].group; cells[index].group = root; index = next }
    return root
  }
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0)
  for (let a = 0; a < cells.length; a += 1) {
    for (let b = a + 1; b < cells.length; b += 1) {
      const one = cells[a]; const two = cells[b]
      const sideBySide = (Math.abs(one.x1 - two.x0) <= snap || Math.abs(two.x1 - one.x0) <= snap)
        && overlap(one.y0, one.y1, two.y0, two.y1) >= 0.6 * Math.min(one.y1 - one.y0, two.y1 - two.y0)
      const stacked = (Math.abs(one.y1 - two.y0) <= snap || Math.abs(two.y1 - one.y0) <= snap)
        && overlap(one.x0, one.x1, two.x0, two.x1) >= 0.6 * Math.min(one.x1 - one.x0, two.x1 - two.x0)
      if (sideBySide || stacked) cells[find(a)].group = find(b)
    }
  }
  const groups = new Map<number, Cell[]>()
  cells.forEach((cell, index) => {
    const root = find(index)
    const list = groups.get(root)
    if (list) list.push(cell)
    else groups.set(root, [cell])
  })

  const empty = (cell: Cell) => !cell.text && !cell.art && !cell.strokes
  const pageFrame = (cell: Cell) => cell.x1 - cell.x0 > width * 0.82 && cell.y1 - cell.y0 > height * 0.6
  const labelBeside = (cell: Cell) => {
    const size = Math.max(cell.x1 - cell.x0, cell.y1 - cell.y0)
    const reach = Math.max(40, size * 4)
    return ink.textIn(cell.x1 + 1, cell.y0 - 2, cell.x1 + reach, cell.y1 + 2) > 0
      || ink.textIn(cell.x0 - reach, cell.y0 - 2, cell.x0 - 1, cell.y1 + 2) > 0
  }
  const squarish = (cell: Cell) => {
    const w = cell.x1 - cell.x0
    const h = cell.y1 - cell.y0
    // On a scan the loops of large letters close into squares of a few points.
    const least = source === 'raster' ? 8 : 5.5
    return w >= least && h >= least && w <= 24 && h <= 24 && w / h >= 0.7 && w / h <= 1.43
  }
  const loneSquares: Cell[] = []

  for (const group of groups.values()) {
    // A figure: shapes without text fill a good part of its rectangles (the bands of a chart with its bars).
    const artOnly = group.filter((cell) => cell.art && !cell.text).length
    if (artOnly > 0 && artOnly >= group.length * 0.3) continue
    if (group.length === 1) {
      const cell = group[0]
      if (!empty(cell) || pageFrame(cell)) continue
      const w = cell.x1 - cell.x0
      const h = cell.y1 - cell.y0
      if (squarish(cell)) {
        if (labelBeside(cell)) fields.push({ kind: 'checkbox', x: cell.x0, y: cell.y0, w, h, source, confidence: 0.85 * trust })
        else loneSquares.push(cell)
        continue
      }
      if (w >= 26 && h >= 11 && w * h <= width * height * 0.6) fields.push({ kind: 'box', x: cell.x0, y: cell.y0, w, h, source, confidence: 0.82 * trust })
      continue
    }
    const tops = [...new Set(group.map((cell) => Math.round(cell.y0 / Math.max(1, tolerance))))]
    const oneRow = tops.length === 1 || group.every((cell) => Math.abs(cell.y0 - group[0].y0) <= tolerance && Math.abs(cell.y1 - group[0].y1) <= tolerance)
    if (oneRow) {
      // One row of boxes: runs of small, equal, empty ones are character boxes.
      const row = [...group].sort((a, b) => a.x0 - b.x0)
      let at = 0
      while (at < row.length) {
        const first = row[at]
        const w = first.x1 - first.x0
        const h = first.y1 - first.y0
        const combSized = w <= 36 && h <= 42 && w / h >= 0.4 && w / h <= 1.7 && w >= 6 && h >= 8
        let end = at + 1
        if (empty(first) && combSized) {
          while (end < row.length && empty(row[end]) && Math.abs((row[end].x1 - row[end].x0) - w) <= Math.max(1, w * 0.1) && Math.abs(row[end].x0 - row[end - 1].x1) <= tolerance) end += 1
        }
        if (end - at >= 2) {
          const last = row[end - 1]
          fields.push({ kind: 'comb', x: first.x0, y: first.y0, w: last.x1 - first.x0, h, cells: end - at, source, confidence: 0.9 * trust })
        } else if (empty(first) && w >= 12 && h >= 8) {
          fields.push({ kind: 'cell', x: first.x0, y: first.y0, w, h, source, confidence: 0.85 * trust })
          end = at + 1
        } else {
          end = at + 1
        }
        at = end
      }
      continue
    }
    for (const cell of group) {
      const w = cell.x1 - cell.x0
      const h = cell.y1 - cell.y0
      if (!empty(cell) || pageFrame(cell) || w < 12 || h < 8) continue
      fields.push({ kind: 'cell', x: cell.x0, y: cell.y0, w, h, source, confidence: 0.85 * trust })
    }
  }
  // Squares without a label of their own still count when three or more of one size stand in a row or column.
  for (const cell of loneSquares) {
    const w = cell.x1 - cell.x0
    const mates = loneSquares.filter((other) => other !== cell && Math.abs((other.x1 - other.x0) - w) <= 1.5
      && (Math.abs(other.y0 - cell.y0) <= tolerance || Math.abs(other.x0 - cell.x0) <= tolerance))
    if (mates.length >= 2) fields.push({ kind: 'checkbox', x: cell.x0, y: cell.y0, w, h: cell.y1 - cell.y0, source, confidence: 0.7 * trust })
  }

  // ---- tables that are not closed all round ------------------------------------
  const open = openTableFields({ rules, verticals: vAll, closed: cells, ink, textHeight: th, snap, width, height, source })
  fields.push(...open.fields)
  for (const rule of open.used) usedRule.add(rule)

  // ---- check boxes printed as characters (☐) -----------------------------------------
  for (const box of geo.boxes ?? []) fields.push({ kind: 'checkbox', x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0, source: 'text', confidence: 0.85 })

  // ---- rules to write on ------------------------------------------------------
  // Grid lines of a chart: three or more rules of one length at one pitch with a drawing between them.
  const chartRule = new Set<HSegment>()
  {
    const sorted = [...rules].filter((rule) => rule.x1 - rule.x0 >= 40).sort((a, b) => a.x0 - b.x0 || a.y - b.y)
    const stacks: HSegment[][] = []
    for (const rule of sorted) {
      const stack = stacks.find((list) => Math.abs(list[0].x0 - rule.x0) <= 2.5 && Math.abs(list[0].x1 - rule.x1) <= 2.5)
      if (stack) stack.push(rule)
      else stacks.push([rule])
    }
    for (const stack of stacks) {
      if (stack.length < 3) continue
      stack.sort((a, b) => a.y - b.y)
      let drawn = 0
      for (let index = 1; index < stack.length; index += 1) {
        if (ink.artIn(stack[index].x0 + 2, stack[index - 1].y + 1.5, stack[index].x1 - 2, stack[index].y - 1.5) > 0) drawn += 1
      }
      if (drawn * 2 >= stack.length - 1) for (const rule of stack) chartRule.add(rule)
    }
  }
  const need = Math.max(7.5, Math.min(13, th * 0.85))
  const candidates: HSegment[] = []
  for (const rule of hAll) {
    const length = rule.x1 - rule.x0
    if (length < (rule.text ? 18 : 22) || rule.t > 3.2) continue
    if (!rule.text) {
      if (usedRule.has(rule) || chartRule.has(rule)) continue
      // Running head and foot rules.
      if ((rule.y < height * 0.085 || rule.y > height * 0.925) && length > width * 0.45) continue
      // A rule that meets a vertical stroke belongs to a frame, a table or an axis.
      if (vAll.some((segment) => segment.x >= rule.x0 - tolerance && segment.x <= rule.x1 + tolerance && segment.y0 - tolerance <= rule.y && segment.y1 + tolerance >= rule.y)) continue
      // The second line of a double rule.
      if (rules.some((other) => other !== rule && Math.abs(other.y - rule.y) < 6 && Math.abs(other.y - rule.y) > 0.01 && overlap(other.x0, other.x1, rule.x0, rule.x1) > length * 0.5)) continue
    }
    // A stroke that runs into a curve or a slanted line is part of a drawing (a brace, an arrow, a diagram).
    if (!rule.text && (ink.artIn(rule.x0 - 3.5, rule.y - 3.5, rule.x0 + 1, rule.y + 3.5) > 0 || ink.artIn(rule.x1 - 1, rule.y - 3.5, rule.x1 + 3.5, rule.y + 3.5) > 0)) continue
    const gapTop = rule.y - Math.max(1.2, rule.t / 2 + 0.8)
    if (ink.any(rule.x0 + 1, rule.y - need, rule.x1 - 1, gapTop) > 0) continue
    candidates.push(rule)
  }

  const labelledLeft = (rule: HSegment) => ink.textIn(rule.x0 - 36, rule.y - th * 0.75 - 1, rule.x0 - 0.3, rule.y + 1.5) > 0
  // Stacks: rules of one length, one under the other at one distance, with nothing printed between them.
  const stacked = new Set<HSegment>()
  const slack = source === 'raster' ? 6 : 2.5
  const byColumn = [...candidates].sort((a, b) => a.x0 - b.x0 || a.y - b.y)
  const columns: HSegment[][] = []
  for (const rule of byColumn) {
    const column = columns.find((list) => Math.abs(list[0].x0 - rule.x0) <= slack && Math.abs(list[0].x1 - rule.x1) <= slack)
    if (column) column.push(rule)
    else columns.push([rule])
  }
  for (const column of columns) {
    column.sort((a, b) => a.y - b.y)
    let start = 0
    while (start < column.length - 1) {
      const gap = column[start + 1].y - column[start].y
      let end = start + 1
      const fits = (index: number) => {
        const step = column[index].y - column[index - 1].y
        const rule = column[index]
        return Math.abs(step - gap) <= Math.max(1.2, gap * 0.07)
          && ink.any(rule.x0 + 1, column[index - 1].y + 1.6, rule.x1 - 1, rule.y - 1.2) === 0
      }
      // Rules far apart for their length are separate blanks (the bars of fractions to fill in), not ruled paper.
      // So are rules that each have their own label in front ("12 + 19 = ____" over "144 : 12 = ____").
      if (labelledLeft(column[start]) && labelledLeft(column[start + 1])) { start += 1; continue }
      if (gap >= 9 && gap <= 64 && column[start].x1 - column[start].x0 >= gap * 2.5) while (end < column.length && fits(end)) end += 1
      // Two rules alone are an answer area only when they are close; further apart they frame something.
      if (end - start === 2 && gap > 36) end = start + 1
      let members = column.slice(start, end)
      const next = end > start + 1 ? end : start + 1
      if (members.length >= 2) {
        // A first rule with print right above it is not a line to write on; the next one is.
        const firstRoom = ink.roomAbove(members[0].x0 + 1, members[0].x1 - 1, members[0].y - 1.2, gap)
        let top = members[0].y - Math.min(gap, Math.max(firstRoom, gap * 0.6)) * 0.86
        if (firstRoom < Math.max(7.5, gap * 0.5)) {
          top = members[0].y + 1
          stacked.add(members[0])
          members = members.slice(1)
        }
        const x0 = Math.min(...members.map((rule) => rule.x0))
        const x1 = Math.max(...members.map((rule) => rule.x1))
        const last = members[members.length - 1]
        const textual = members.every((rule) => rule.text)
        for (const rule of members) stacked.add(rule)
        fields.push({
          kind: members.length > 1 ? 'lines' : 'line',
          x: x0, y: top, w: x1 - x0, h: last.y - top,
          baseline: members[0].y,
          ...(members.length > 1 ? { lineCount: members.length, lineGap: gap } : { room: gap }),
          source: textual ? 'text' : source,
          confidence: (members.length >= 3 ? 0.9 : 0.8) * trust,
        })
      }
      start = next
    }
  }

  // Single rules. A rule alone is far more often page furniture (a separator, the rule over a table, the rule
  // above footnotes) than a blank, so it needs a reason: a label before or after it on its baseline, or being
  // typed underscores, or a short label right under it (a signature line).
  for (const rule of candidates) {
    if (stacked.has(rule)) continue
    const length = rule.x1 - rule.x0
    const bandTop = rule.y - th * 0.75 - 1
    const labelLeft = ink.textIn(rule.x0 - 36, bandTop, rule.x0 - 0.3, rule.y + 1.5) > 0
    const labelRight = ink.textIn(rule.x1 + 0.3, bandTop, rule.x1 + 36, rule.y + 1.5) > 0
    const room = ink.roomAbove(rule.x0 + 1, rule.x1 - 1, rule.y - 1.2, 40)
    const belowBottom = rule.y + th * 1.8
    const signature = !labelLeft && !rule.text && !labelRight
      && length <= width * 0.5
      && room >= Math.max(16, th * 1.45)
      && ink.textIn(rule.x0, rule.y + 1.5, rule.x1, belowBottom) > 0
      // The label stays under the rule: footnotes and table heads run past its ends.
      && ink.textIn(rule.x1 + 3, rule.y + 1.5, rule.x1 + 40, belowBottom) === 0
      && ink.textIn(rule.x0 - 40, rule.y + 1.5, rule.x0 - 3, belowBottom) === 0
      // No second rule under it (the rule under a table head).
      && !rules.some((other) => other !== rule && other.y > rule.y + 1 && other.y < rule.y + th * 3 && overlap(other.x0, other.x1, rule.x0, rule.x1) > length * 0.5)
    let confidence = 0
    if (labelLeft) confidence = 0.9
    else if (rule.text) confidence = 0.8
    else if (labelRight) confidence = 0.8
    else if (signature) confidence = 0.75
    if (!confidence) continue
    const tall = Math.max(9, Math.min(26, room))
    fields.push({ kind: 'line', x: rule.x0, y: rule.y - tall, w: length, h: tall, baseline: rule.y, room, source: rule.text ? 'text' : source, confidence: confidence * trust })
  }

  return fields
}
