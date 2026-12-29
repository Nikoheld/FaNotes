/**
 * The parts of a page that are not running text: drawn boxes, figures with straight sides, and columns.
 *
 * The line grouper joins what stands at one height. On a school page that ties a box to the lines inside and beside it, a
 * triangle to the formulas at its height, and a question at the left to the answer at the right. So the strokes are sorted
 * first: `drawnShapes` finds boxes (their ink is no writing, what stands inside is a block of its own) and figures (with the
 * names at their sides), `pageColumns` two columns side by side.
 * Only clear cases count. Everything else stays with the text, as before. No stroke is changed, added or dropped.
 */
import { strokeUnit, type InkBox } from './inkLineRepair'

type Point = { x: number; y: number }
export type InkPath = ReadonlyArray<Point>

const height = (box: InkBox) => box.bottom - box.top
const width = (box: InkBox) => box.right - box.left
const centerX = (box: InkBox) => (box.left + box.right) / 2
const centerY = (box: InkBox) => (box.top + box.bottom) / 2
const median = (values: number[]) => (values.length ? [...values].sort((first, second) => first - second)[Math.floor(values.length / 2)] : 0)

export const boxAround = (boxes: readonly InkBox[]): InkBox => boxes.reduce((all, box) => ({
  left: Math.min(all.left, box.left), top: Math.min(all.top, box.top), right: Math.max(all.right, box.right), bottom: Math.max(all.bottom, box.bottom),
}), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity })

/** Distance of `point` from the piece of a line between `from` and `to`. */
const distanceToPiece = (point: Point, from: Point, to: Point) => {
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const length = dx * dx + dy * dy
  const share = length > 0 ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0
  return Math.hypot(point.x - from.x - share * dx, point.y - from.y - share * dy)
}

/** The corners of a path (Ramer-Douglas-Peucker): what lies between them is straight up to `tolerance`. */
const corners = (path: InkPath, tolerance: number): Point[] => {
  const keep = new Set([0, path.length - 1])
  const open: Array<[number, number]> = [[0, path.length - 1]]
  while (open.length) {
    const [from, to] = open.pop() as [number, number]
    let worst = tolerance
    let at = -1
    for (let index = from + 1; index < to; index += 1) {
      const distance = distanceToPiece(path[index], path[from], path[to])
      if (distance > worst) { worst = distance; at = index }
    }
    if (at < 0) continue
    keep.add(at)
    open.push([from, at], [at, to])
  }
  return [...keep].sort((first, second) => first - second).map((index) => path[index])
}

// ---- Boxes and figures ----------------------------------------------------------------------------

type Side = { stroke: number; from: Point; to: Point }
/** `box` is the drawn outline, `strokes` everything that belongs to it. */
export type DrawnShape = { strokes: number[]; box: InkBox }

/** A side of a box or a figure is at least this many lines long. */
const SIDE = 1
/** Ends of two sides this close (in lines, and as a share of the shorter side) are one corner. */
const CORNER = 0.6
const CORNER_SHARE = 0.3
/** More straight lines than this are a grid or a hatching: not looked into. */
const MOST_SIDES = 60

const straightSides = (paths: readonly InkPath[], boxes: readonly InkBox[], lineHeight: number) => {
  const sides: Side[] = []
  paths.forEach((path, stroke) => {
    if (path.length < 2 || Math.max(width(boxes[stroke]), height(boxes[stroke])) < lineHeight * SIDE) return
    const points = corners(path, lineHeight * 0.16)
    // Writing has many corners and none of its pieces is long.
    if (points.length > 12) return
    for (let at = 1; at < points.length; at += 1) {
      const [from, to] = [points[at - 1], points[at]]
      if (Math.hypot(to.x - from.x, to.y - from.y) >= lineHeight * SIDE) sides.push({ stroke, from, to })
    }
  })
  return sides
}

/** Closed outlines of three to six sides, each as indexes into `sides`. Every end of a side meets the nearest end of another one. */
const outlines = (sides: readonly Side[], lineHeight: number): number[][] => {
  const ends = sides.flatMap((side, at) => {
    const reach = Math.min(lineHeight * CORNER, Math.hypot(side.to.x - side.from.x, side.to.y - side.from.y) * CORNER_SHARE)
    return [{ side: at, point: side.from, reach }, { side: at, point: side.to, reach }]
  })
  const pairs: Array<{ first: number; second: number; distance: number }> = []
  ends.forEach((end, first) => ends.forEach((other, second) => {
    if (second <= first || other.side === end.side) return
    const distance = Math.hypot(end.point.x - other.point.x, end.point.y - other.point.y)
    if (distance <= Math.min(end.reach, other.reach)) pairs.push({ first, second, distance })
  }))
  const meets = new Map<number, number>()
  for (const { first, second } of pairs.sort((one, other) => one.distance - other.distance)) {
    if (!meets.has(first) && !meets.has(second)) meets.set(first, second).set(second, first)
  }
  const seen = new Set<number>()
  const found: number[][] = []
  sides.forEach((_, start) => {
    if (seen.has(start)) return
    const walked: number[] = []
    let end = start * 2 + 1
    for (;;) {
      const at = end >> 1
      if (walked.includes(at)) { if (at === start && walked.length >= 3 && walked.length <= 6) found.push(walked); break }
      walked.push(at)
      const next = meets.get(end)
      if (next === undefined) break
      end = next ^ 1
    }
    walked.forEach((at) => seen.add(at))
  })
  return found
}

/** How much of its box an outline encloses, 0 to 1. The strokes of a large letter run back along themselves: next to nothing. */
const enclosed = (pieces: readonly Side[], box: InkBox) => {
  // The middles of the sides, joined in turn, cut off the same share of every shape and need no order of the ends.
  const middles = pieces.map(({ from, to }) => ({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }))
  const area = middles.reduce((sum, point, at) => { const next = middles[(at + 1) % middles.length]; return sum + point.x * next.y - next.x * point.y }, 0) / 2
  return Math.abs(area) / Math.max(1, width(box) * height(box))
}

/** Strokes standing close together: groups of `members` whose boxes are at most `reach` apart. */
const clusters = (boxes: readonly InkBox[], members: readonly number[], reach: number): number[][] => {
  const open = new Set(members)
  const groups: number[][] = []
  for (const first of members) {
    if (!open.delete(first)) continue
    const group = [first]
    for (const index of group) {
      for (const other of open) {
        if (boxes[other].left > boxes[index].right + reach || boxes[index].left > boxes[other].right + reach
          || boxes[other].top > boxes[index].bottom + reach || boxes[index].top > boxes[other].bottom + reach) continue
        open.delete(other)
        group.push(other)
      }
    }
    groups.push(group)
  }
  return groups
}

/**
 * The boxes drawn around writing and the figures with straight sides (a triangle, a rectangle with its measures).
 * A table is neither: its lines reach from one side of the outline to the other, and it is read row by row as before.
 */
export const drawnShapes = (paths: readonly InkPath[], boxes: readonly InkBox[], lineHeight: number): { frames: DrawnShape[]; figures: DrawnShape[] } => {
  const none = { frames: [], figures: [] }
  if (!(lineHeight >= 2)) return none
  const sides = straightSides(paths, boxes, lineHeight)
  if (sides.length < 3 || sides.length > MOST_SIDES) return none
  const shapes = outlines(sides, lineHeight).map((outline) => {
    const pieces = outline.map((at) => sides[at])
    const strokes = [...new Set(pieces.map((side) => side.stroke))]
    const box = boxAround(pieces.map((side) => ({
      left: Math.min(side.from.x, side.to.x), right: Math.max(side.from.x, side.to.x), top: Math.min(side.from.y, side.to.y), bottom: Math.max(side.from.y, side.to.y),
    })))
    const level = pieces.filter((side) => Math.abs(side.to.y - side.from.y) <= Math.abs(side.to.x - side.from.x) * 0.15)
    const upright = pieces.filter((side) => Math.abs(side.to.x - side.from.x) <= Math.abs(side.to.y - side.from.y) * 0.15)
    return { strokes, box, pieces, rectangle: level.length + upright.length === pieces.length && level.length >= 2 && upright.length >= 2 }
  }).sort((first, second) => width(second.box) * height(second.box) - width(first.box) * height(first.box))
  const frames: DrawnShape[] = []
  const figures: Array<DrawnShape & { pieces: Side[] }> = []
  const taken = new Set<number>()
  for (const { strokes, box, pieces, rectangle } of shapes) {
    if (strokes.some((index) => taken.has(index))) continue
    if (height(box) < lineHeight * 1.1 || width(box) < lineHeight * 1.5) continue
    if (enclosed(pieces, box) < 0.07) continue
    const inside = boxes.flatMap((other, index) => (!strokes.includes(index)
      && centerX(other) > box.left && centerX(other) < box.right && centerY(other) > box.top && centerY(other) < box.bottom ? [index] : []))
    if (rectangle) {
      const reach = lineHeight * 0.4
      const table = inside.some((index) => (
        (height(boxes[index]) < width(boxes[index]) * 0.15 && boxes[index].left < box.left + reach && boxes[index].right > box.right - reach)
        || (width(boxes[index]) < height(boxes[index]) * 0.15 && boxes[index].top < box.top + reach && boxes[index].bottom > box.bottom - reach)))
      if (table) { strokes.forEach((index) => taken.add(index)); continue }
      if (inside.length >= 3) {
        strokes.forEach((index) => taken.add(index))
        frames.push({ strokes, box })
        continue
      }
    }
    if (height(box) < lineHeight * 1.6 || width(box) < lineHeight * 1.6) continue
    strokes.forEach((index) => taken.add(index))
    figures.push({ strokes: [...strokes], box, pieces })
  }
  // What hangs on a figure: the square of a right angle, and the names at its sides, each away from all writing.
  const inFrame = (index: number) => frames.some(({ box }) => centerX(boxes[index]) > box.left && centerX(boxes[index]) < box.right && centerY(boxes[index]) > box.top && centerY(boxes[index]) < box.bottom)
  for (const figure of figures) {
    const outline = (box: InkBox) => {
      const spots = [0, 0.5, 1].flatMap((x) => [0, 0.5, 1].map((y) => ({ x: box.left + width(box) * x, y: box.top + height(box) * y })))
      return Math.min(...spots.flatMap((spot) => figure.pieces.map((side) => distanceToPiece(spot, side.from, side.to))))
    }
    const rest = boxes.map((_, index) => index).filter((index) => !taken.has(index) && !inFrame(index))
    for (const name of clusters(boxes, rest, lineHeight * 0.45)) {
      const box = boxAround(name.map((index) => boxes[index]))
      if (name.length > 8 || width(box) > lineHeight * 2.6 || height(box) > lineHeight * 1.4 || outline(box) > lineHeight) continue
      const alone = rest.every((index) => name.includes(index)
        || boxes[index].left > box.right + lineHeight * 1.2 || boxes[index].right < box.left - lineHeight * 1.2
        || centerY(boxes[index]) > box.bottom + lineHeight * 0.4 || centerY(boxes[index]) < box.top - lineHeight * 0.4)
      if (!alone) continue
      name.forEach((index) => taken.add(index))
      figure.strokes.push(...name)
    }
  }
  return { frames, figures: figures.map(({ strokes, box }) => ({ strokes, box })) }
}

// ---- Columns --------------------------------------------------------------------------------------

/** One row of the page: what stands at one height, as boxes of its strokes. */
type Row = { top: number; bottom: number; parts: Array<[left: number, right: number]>; members: number[] }

const rowsOf = (boxes: readonly InkBox[], lines: ReadonlyArray<{ strokes: number[]; minY: number; maxY: number }>, lineHeight: number): Row[] => {
  const rows: Row[] = []
  for (const line of [...lines].sort((first, second) => first.minY + first.maxY - second.minY - second.maxY)) {
    const last = rows.at(-1)
    const shared = last ? Math.min(last.bottom, line.maxY) - Math.max(last.top, line.minY) : 0
    if (last && shared >= Math.min(last.bottom - last.top, line.maxY - line.minY) * 0.5) {
      last.members.push(...line.strokes)
      last.top = Math.min(last.top, line.minY)
      last.bottom = Math.max(last.bottom, line.maxY)
    } else rows.push({ top: line.minY, bottom: line.maxY, parts: [], members: [...line.strokes] })
  }
  for (const row of rows) {
    // Letters of one word are one part.
    for (const index of [...row.members].sort((first, second) => boxes[first].left - boxes[second].left)) {
      const part = row.parts.at(-1)
      if (part && boxes[index].left <= part[1] + lineHeight * 0.22) part[1] = Math.max(part[1], boxes[index].right)
      else row.parts.push([boxes[index].left, boxes[index].right])
    }
  }
  return rows
}

export type Columns = { left: number[]; right: number[]; above: number[]; below: number[]; from: number; to: number }

/**
 * Two columns of writing side by side somewhere on the page, or null. The strip between them is empty over at least three
 * rows with ink on both sides, clearly wider than the gaps between the words, and the right side starts at one place.
 * `blocks` are strokes standing for a whole box or figure, which count at every height they reach over.
 */
export const pageColumns = (
  boxes: readonly InkBox[],
  lines: ReadonlyArray<{ strokes: number[]; minY: number; maxY: number }>,
  blocks: ReadonlySet<number>,
  lineHeight: number,
): Columns | null => {
  const rows = rowsOf(boxes, lines.map((line) => ({ ...line, strokes: line.strokes.filter((index) => !blocks.has(index)) })).filter((line) => line.strokes.length), lineHeight)
  for (const row of rows) {
    for (const index of blocks) if (Math.min(boxes[index].bottom, row.bottom) - Math.max(boxes[index].top, row.top) > (row.bottom - row.top) * 0.3) row.parts.push([boxes[index].left, boxes[index].right])
    row.parts.sort((first, second) => first[0] - second[0])
  }
  let best: { from: number; to: number; gutter: [number, number]; score: number } | null = null
  const least = lineHeight * 0.5
  for (let start = 0; start < rows.length; start += 1) {
    // Every gap of the first row, narrowed by the rows below it.
    const gaps = rows[start].parts.slice(1).map((part, at) => [Math.max(...rows[start].parts.slice(0, at + 1).map((before) => before[1])), part[0]] as [number, number]).filter(([from, to]) => to - from >= least)
    for (const first of gaps) {
      let gutter = first
      const wide: number[] = []
      const starts: number[] = []
      const shown: Row[] = []
      const sides: Array<[number, number]> = []
      for (let at = start; at < rows.length; at += 1) {
        const parts = rows[at].parts
        const middle = (gutter[0] + gutter[1]) / 2
        // A part that covers the middle of the strip ends the columns.
        const left = parts.filter((part) => (part[0] + part[1]) / 2 < middle)
        const right = parts.filter((part) => (part[0] + part[1]) / 2 >= middle)
        const next: [number, number] = [Math.max(gutter[0], ...left.map((part) => part[1])), Math.min(gutter[1], ...right.map((part) => part[0]))]
        if (next[1] - next[0] < least) break
        gutter = next
        if (!left.length || !right.length) continue
        const [end, begin] = [Math.max(...left.map((part) => part[1])), Math.min(...right.map((part) => part[0]))]
        wide.push(begin - end)
        starts.push(begin)
        shown.push(rows[at])
        sides.push([end - Math.min(...left.map((part) => part[0])), Math.max(...right.map((part) => part[1])) - begin])
        if (wide.length < 3) continue
        const words = rows.slice(start, at + 1).flatMap((row) => row.parts.slice(1).map((part, index) => part[0] - row.parts[index][1])).filter((gap) => gap > 0)
        const typical = Math.max(lineHeight * 0.2, median(words))
        const home = median(starts)
        if (median(wide) < typical * 1.8 || Math.max(...wide) < typical * 2.5) continue
        if (starts.filter((value) => Math.abs(value - home) <= lineHeight * 1.2).length * 3 < starts.length * 2) continue
        // A narrow side is a list of numbers, marks or signs that belongs to the lines beside it.
        if (median(sides.map((side) => side[0])) < lineHeight * 2.5 || median(sides.map((side) => side[1])) < lineHeight * 2.5) continue
        // Full lines above and below may have a gap between two words in the same place: the first and the last row of the
        // columns show the strip as clearly as the others.
        // Its own words count too: some lines are written with much wider gaps than the rest of the page.
        const clear = (index: number) => {
          const begins = starts[index]
          const own = shown[index].parts.slice(1).map((part, before) => part[0] - shown[index].parts[before][1]).filter((gap) => gap > least * 0.5)
          const usual = own.length > 3 ? Math.max(typical, median(own)) : typical
          return wide[index] >= usual * 1.6 && Math.abs(begins - home) <= lineHeight * 1.2
        }
        if (!clear(0) || !clear(wide.length - 1)) continue
        const score = wide.length * 10 + (gutter[1] - gutter[0]) / lineHeight
        if (!best || score > best.score) best = { from: start, to: at, gutter, score }
      }
    }
  }
  if (!best) return null
  const { from, to, gutter } = best
  const middle = (gutter[0] + gutter[1]) / 2
  // Equations written under each other with their signs in one place, or with the next step behind a bar, are one column.
  const signs = rows.slice(from, to + 1).filter((row) => {
    const right = row.members.filter((index) => centerX(boxes[index]) >= middle).sort((first, second) => boxes[first].left - boxes[second].left)
    if (!right.length) return false
    const flat = (box: InkBox) => height(box) < width(box) * 0.35
    const first = boxes[right[0]]
    const bar = width(first) < height(first) * 0.15 && height(first) > lineHeight * 0.5
    return bar || (right.length > 1 && flat(first) && flat(boxes[right[1]]) && Math.abs(centerX(first) - centerX(boxes[right[1]])) < width(first) * 0.5)
  }).length
  if (signs * 2 >= to - from + 1) return null
  const out: Columns = { left: [], right: [], above: [], below: [], from: rows[from].top, to: rows[to].bottom }
  const placed = new Set<number>()
  rows.forEach((row, at) => row.members.forEach((index) => {
    placed.add(index)
    ;(at < from ? out.above : at > to ? out.below : centerX(boxes[index]) < middle ? out.left : out.right).push(index)
  }))
  for (const index of blocks) {
    if (placed.has(index)) continue
    const level = centerY(boxes[index])
    ;(level < rows[from].top ? out.above : level > rows[to].bottom && boxes[index].top > rows[to].top ? out.below : centerX(boxes[index]) < middle ? out.left : out.right).push(index)
  }
  return out
}

/** True when the writer finished one side before the other. */
export const writtenApart = (left: readonly number[], right: readonly number[]) => {
  if (!left.length || !right.length) return false
  const share = (first: readonly number[], second: readonly number[]) => {
    const start = Math.min(...second)
    return first.filter((index) => index < start).length / first.length
  }
  // A dot or a word added later does not count.
  const [l, r] = [[...left].sort((a, b) => a - b), [...right].sort((a, b) => a - b)]
  const trim = (list: number[]) => list.slice(Math.floor(list.length * 0.08), Math.max(1, Math.ceil(list.length * 0.92)))
  return share(trim(l), trim(r)) === 1 || share(trim(r), trim(l)) === 1
}

/** Line height for the search of shapes: a box around writing makes the lines of the grouper far too tall. */
export const shapeLineHeight = (boxes: readonly InkBox[], lineHeight: number) => {
  const letters = strokeUnit(boxes) * 2.4
  return lineHeight > 0 ? Math.min(lineHeight, letters) : letters
}
