/**
 * Repairs the text lines `fanotes-recog` groups from the strokes of a page.
 *
 * The grouper measures everything with one text size per call. That is right for an even page and wrong in four cases that
 * caused most of the reading errors:
 *  - a drawing beside the writing swallows the lines at its height (`splitFigures`, before the grouping),
 *  - two tightly written lines joined by a descender are read as one (`splitStackedLines`),
 *  - a line whose level wanders, or a heading far larger than the rest, falls apart into neighbours (`joinPieces`),
 *  - single pen pieces inside a line stay behind as a "line" of their own (`joinPieces`).
 * Two more keep text out of the reading or in its order: crossed-out words (`crossedOutStrokes`) and columns
 * (`inReadingOrder`).
 * Every rule compares a line with the ink right beside it, never with the page. A line none of them applies to is returned
 * as it came. Only indexes are regrouped: no stroke is changed, added or dropped.
 */

export type InkBox = { left: number; top: number; right: number; bottom: number }
export type LineGroup = { strokes: number[]; minX: number; minY: number; maxX: number; maxY: number; bodyHeight: number }
type Path = ReadonlyArray<{ x: number; y: number }>

const height = (box: InkBox) => box.bottom - box.top
const width = (box: InkBox) => box.right - box.left
const centerY = (box: InkBox) => (box.top + box.bottom) / 2
const centerX = (box: InkBox) => (box.left + box.right) / 2

const quantile = (values: number[], part: number) => {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]
}

/** Typical height of a written stroke: the median of the strokes that are not dots, dashes or commas. */
export const strokeUnit = (boxes: readonly InkBox[]) => {
  const heights = boxes.map(height)
  const tall = quantile(heights, 0.75)
  return Math.max(2, quantile(heights.filter((value) => value >= tall * 0.4), 0.5))
}

const enclosing = (boxes: readonly InkBox[], strokes: readonly number[]): LineGroup => {
  const group = { strokes: [...strokes].sort((first, second) => first - second), minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, bodyHeight: 0 }
  for (const index of strokes) {
    group.minX = Math.min(group.minX, boxes[index].left)
    group.minY = Math.min(group.minY, boxes[index].top)
    group.maxX = Math.max(group.maxX, boxes[index].right)
    group.maxY = Math.max(group.maxY, boxes[index].bottom)
  }
  group.bodyHeight = quantile(strokes.map((index) => height(boxes[index])), 0.5)
  return group
}

/**
 * Height of a typical text line of the page. Not the height of a stroke: many writers lift the pen inside a letter, and
 * their strokes say little about the size of the writing.
 */
export const typicalLineHeight = (lines: readonly LineGroup[]) => {
  // Counted by strokes: a scrap of a few strokes must not set the scale of the page.
  const sorted = [...lines].sort((first, second) => (first.maxY - first.minY) - (second.maxY - second.minY))
  const half = sorted.reduce((sum, line) => sum + line.strokes.length, 0) * 0.4
  let seen = 0
  for (const line of sorted) {
    seen += line.strokes.length
    if (seen >= half) return line.maxY - line.minY
  }
  return 0
}

// ---- Drawings ------------------------------------------------------------------------------------

/** A curve or frame this many lines wide and high, or an axis this many lines tall, is not a letter. */
const FIGURE_SIZE = 2.6
const AXIS_HEIGHT = 3.2
/** A stroke this many lines long that touches a figure (its other axis, a frame) belongs to it. */
const FIGURE_PART = 1.6

const touches = (first: Path, second: Path, reach: number) => {
  const step = Math.max(1, Math.floor(first.length / 48))
  for (let at = 0; at < first.length; at += step) {
    const point = first[at]
    for (let index = 0; index < second.length; index += 1) {
      const from = second[Math.max(0, index - 1)]
      const to = second[index]
      const [dx, dy] = [to.x - from.x, to.y - from.y]
      const length = dx * dx + dy * dy
      const along = length > 0 ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0
      if (Math.hypot(point.x - from.x - along * dx, point.y - from.y - along * dy) <= reach) return true
    }
  }
  return false
}

/** Strokes far too large for the writing of a page whose lines are `lineHeight` tall. Usually none. */
export const figureStrokes = (boxes: readonly InkBox[], lineHeight: number) => boxes.flatMap((box, index) => (
  (height(box) > lineHeight * FIGURE_SIZE && width(box) > lineHeight * FIGURE_SIZE)
  || (height(box) > lineHeight * AXIS_HEIGHT && width(box) < lineHeight * 0.5)
    ? [index] : []))

/**
 * The strokes of the drawn figures (graphs, frames, long arrows) around `seeds`, so the writing can be grouped without
 * them. `paths` are page pixels. Empty when they would be a good part of the page: then it is large writing.
 */
export const wholeFigures = (paths: readonly Path[], boxes: readonly InkBox[], seeds: readonly number[], lineHeight: number) => {
  if (!seeds.length || seeds.length * 4 > boxes.length) return []
  const figures = new Set(seeds)
  boxes.forEach((box, index) => {
    if (figures.has(index)) return
    const long = Math.max(width(box), height(box)) >= lineHeight * FIGURE_PART
    // A joined word is long as well, but lies beside a figure, not on its line. A tick or an arrow head sits on it.
    const tick = width(box) < lineHeight * 0.6 && height(box) < lineHeight * 0.6
    if ((long || tick) && seeds.some((figure) => touches(paths[index], paths[figure], lineHeight * (long ? 0.25 : 0.06)))) figures.add(index)
  })
  return [...figures].sort((first, second) => first - second)
}

// ---- Two lines read as one -----------------------------------------------------------------------

/** Centres of two stacked lines are at least this many letter heights apart. */
const STACK_DISTANCE = 1.45
/** Only a line this much taller than the typical line of the page can be two. */
const STACK_HEIGHT = 1.25

const splitStacked = (boxes: readonly InkBox[], line: LineGroup, lineHeight: number): LineGroup[] => {
  if (line.maxY - line.minY < lineHeight * STACK_HEIGHT) return [line]
  const unit = strokeUnit(line.strokes.map((index) => boxes[index]))
  const bodies = line.strokes.filter((index) => height(boxes[index]) >= unit * 0.4)
  if (bodies.length < 8) return [line]
  const letter = quantile(bodies.map((index) => height(boxes[index])), 0.4)
  // Level the line first: the slope that keeps the centres closest together.
  const middle = (line.minX + line.maxX) / 2
  let best = { spread: Infinity, levels: [] as number[] }
  for (let slope = -0.2; slope <= 0.2001; slope += 0.02) {
    const levels = bodies.map((index) => centerY(boxes[index]) - slope * (centerX(boxes[index]) - middle))
    const mean = levels.reduce((sum, value) => sum + value, 0) / levels.length
    const spread = levels.reduce((sum, value) => sum + (value - mean) ** 2, 0)
    if (spread < best.spread) best = { spread, levels }
  }
  const order = bodies.map((index, at) => ({ index, level: best.levels[at] })).sort((first, second) => first.level - second.level)
  let cut = 0
  let within = Infinity
  const total = (list: typeof order) => {
    const mean = list.reduce((sum, entry) => sum + entry.level, 0) / list.length
    return list.reduce((sum, entry) => sum + (entry.level - mean) ** 2, 0)
  }
  for (let at = Math.ceil(order.length / 6); at <= order.length - Math.ceil(order.length / 6); at += 1) {
    const value = total(order.slice(0, at)) + total(order.slice(at))
    if (value < within) { within = value; cut = at }
  }
  const [upper, lower] = [order.slice(0, cut), order.slice(cut)]
  const [high, low] = [quantile(upper.map((entry) => entry.level), 0.5), quantile(lower.map((entry) => entry.level), 0.5)]
  const distance = low - high
  if (distance < letter * STACK_DISTANCE) return [line]
  const between = order.filter((entry) => entry.level > high + distance * 0.35 && entry.level < low - distance * 0.35).length
  if (between > order.length * 0.12) return [line]
  const reach = (list: typeof order) => [Math.min(...list.map((entry) => boxes[entry.index].left)), Math.max(...list.map((entry) => boxes[entry.index].right))]
  const [a, b] = [reach(upper), reach(lower)]
  if (Math.min(a[1], b[1]) - Math.max(a[0], b[0]) < Math.min(a[1] - a[0], b[1] - b[0]) * 0.5) return [line]
  const sides: [number[], number[]] = [upper.map((entry) => entry.index), lower.map((entry) => entry.index)]
  const letters = [[...sides[0]], [...sides[1]]]
  for (const index of line.strokes) {
    if (!bodies.includes(index)) sides[markCost(boxes, index, letters[0]) <= markCost(boxes, index, letters[1]) ? 0 : 1].push(index)
  }
  return sides.flatMap((side) => splitStacked(boxes, enclosing(boxes, side), lineHeight))
}

/** How far a dot, comma or bar is from the letters of a line. Above a letter counts half: that is where dots belong. */
const markCost = (boxes: readonly InkBox[], mark: number, letters: readonly number[]) => {
  const box = boxes[mark]
  let cost = Infinity
  for (const index of letters) {
    const letter = boxes[index]
    const aside = Math.max(0, letter.left - box.right, box.left - letter.right)
    const apart = centerY(box) < letter.top ? (letter.top - centerY(box)) * 0.5 : Math.max(0, centerY(box) - letter.bottom)
    cost = Math.min(cost, apart + aside * 0.6)
  }
  return cost
}

/**
 * Dots between two lines whose ink overlaps go to the line whose letters they belong to. A dot inside the descender of the
 * line above is as close to that line as to its own; then the pen decides: what was written between two letters of a line
 * belongs to that line.
 */
const settleMarks = (boxes: readonly InkBox[], lines: LineGroup[]): LineGroup[] => {
  const units = lines.map((line) => strokeUnit(line.strokes.map((index) => boxes[index])))
  const letters = lines.map((line, at) => line.strokes.filter((index) => height(boxes[index]) >= units[at] * 0.4))
  const owner = new Map(letters.flatMap((list, at) => list.map((index) => [index, at] as const)))
  const writtenWith = (mark: number, at: number) => [-1, 1].every((step) => {
    let index = mark + step
    for (let skipped = 0; skipped < 2 && !owner.has(index); skipped += 1) index += step
    return owner.get(index) === at
  })
  const moved = lines.map((line) => [...line.strokes])
  const changed = new Set<number>()
  lines.forEach((line, from) => {
    if (letters[from].length < 5) return
    const rivals = lines.flatMap((other, to) => (to !== from && letters[to].length >= 5 && other.minY < line.maxY && line.minY < other.maxY && other.minX < line.maxX && line.minX < other.maxX ? [to] : []))
    if (!rivals.length) return
    for (const index of line.strokes) {
      if (height(boxes[index]) >= units[from] * 0.4 || width(boxes[index]) > units[from] * 0.8) continue
      let best = { line: from, cost: markCost(boxes, index, letters[from]) * 0.8 }
      for (const to of rivals) {
        const cost = markCost(boxes, index, letters[to]) - (writtenWith(index, to) ? units[to] * 0.4 : 0)
        if (cost < best.cost) best = { line: to, cost }
      }
      if (best.line === from) continue
      moved[from].splice(moved[from].indexOf(index), 1)
      moved[best.line].push(index)
      changed.add(from).add(best.line)
    }
  })
  return lines.map((line, at) => (changed.has(at) ? enclosing(boxes, moved[at]) : line))
}

// ---- One line read as several --------------------------------------------------------------------

/** From this fit on, a piece joins a line. */
const FITS = 0.4

/** Vertical range of the ink of `line` within `reach` of `[left, right]`, or of its closest strokes when there is none. */
const levelNear = (boxes: readonly InkBox[], line: LineGroup, left: number, right: number, reach: number) => {
  const distance = (index: number) => Math.max(0, left - boxes[index].right, boxes[index].left - right)
  let near = line.strokes.filter((index) => distance(index) <= reach)
  if (near.length < 3) near = [...line.strokes].sort((first, second) => distance(first) - distance(second)).slice(0, 5)
  return { top: Math.min(...near.map((index) => boxes[index].top)), bottom: Math.max(...near.map((index) => boxes[index].bottom)) }
}

/** How well `piece` sits on the level of `line` beside it: 0 (not at all) to 1. */
const belongs = (boxes: readonly InkBox[], piece: LineGroup, line: LineGroup) => {
  const size = Math.max(piece.maxY - piece.minY, line.maxY - line.minY)
  const gap = Math.max(0, line.minX - piece.maxX, piece.minX - line.maxX)
  const beside = levelNear(boxes, line, piece.minX, piece.maxX, size)
  const besideSize = Math.max(1, beside.bottom - beside.top)
  // A few strokes left over inside or right beside a much longer line.
  if (piece.strokes.length * 5 <= line.strokes.length) {
    const own = Math.max(1, piece.maxY - piece.minY)
    if (gap > besideSize || own > besideSize * 1.3) return 0
    // A dot floats above its letter, the end of a descender hangs below it.
    const slack = besideSize * (own < besideSize * 0.5 ? 0.35 : 0.15)
    const shared = (Math.min(piece.maxY, beside.bottom + slack) - Math.max(piece.minY, beside.top - slack)) / own
    // Its ink runs into a letter of the line: the rest of a letter that was written in several pieces.
    const joins = shared > 0.2 && piece.strokes.some((index) => line.strokes.some((other) => (
      boxes[index].left <= boxes[other].right && boxes[other].left <= boxes[index].right
      && boxes[index].top <= boxes[other].bottom && boxes[other].top <= boxes[index].bottom)))
    return Math.min(1, Math.max(shared, joins ? FITS : 0))
  }
  // Two parts of one line: side by side, of one size and on one level where they meet.
  const overlap = Math.min(piece.maxX, line.maxX) - Math.max(piece.minX, line.minX)
  if (overlap > size * 0.6 || gap > size * 1.6) return 0
  // Looks further along the line than the gap is wide, so a thin last letter does not stand for the whole line.
  const along = levelNear(boxes, line, piece.minX, piece.maxX, size * 2)
  const own = levelNear(boxes, piece, line.minX, line.maxX, size * 2)
  const ownSize = Math.max(1, own.bottom - own.top)
  const alongSize = Math.max(1, along.bottom - along.top)
  if (Math.max(ownSize, alongSize) > Math.min(ownSize, alongSize) * 2.4) return 0
  return ((Math.min(own.bottom, along.bottom) - Math.max(own.top, along.top)) * 2) / (ownSize + alongSize)
}

const joinPieces = (boxes: readonly InkBox[], lines: LineGroup[]): LineGroup[] => {
  const open = [...lines]
  for (;;) {
    let best: { from: number; to: number; fit: number } | null = null
    for (let from = 0; from < open.length; from += 1) {
      for (let to = 0; to < open.length; to += 1) {
        if (from === to || open[from].strokes.length > open[to].strokes.length) continue
        // Far apart vertically: nothing to compare.
        const slack = (open[to].maxY - open[to].minY) * 0.35
        if (open[from].minY > open[to].maxY + slack || open[to].minY > open[from].maxY + slack) continue
        const fit = belongs(boxes, open[from], open[to])
        if (fit >= FITS && (!best || fit > best.fit)) best = { from, to, fit }
      }
    }
    if (!best) return open
    open[best.to] = enclosing(boxes, [...open[best.to].strokes, ...open[best.from].strokes])
    open.splice(best.from, 1)
  }
}

// ---- Crossed-out words ---------------------------------------------------------------------------

/** A line through a word crosses its letters at least this often (the bar of `tt` crosses twice). */
const STRIKE_CROSSINGS = 4

const crossings = (bar: Path, other: Path) => {
  let found = 0
  const side = (a: Path[number], b: Path[number], c: Path[number]) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  for (let at = 1; at < other.length; at += 1) {
    const [from, to] = [other[at - 1], other[at]]
    for (let index = 1; index < bar.length; index += 1) {
      const [left, right] = [bar[index - 1], bar[index]]
      if (Math.max(from.x, to.x) < Math.min(left.x, right.x) || Math.min(from.x, to.x) > Math.max(left.x, right.x)) continue
      if (side(left, right, from) * side(left, right, to) < 0 && side(from, to, left) * side(from, to, right) <= 0) { found += 1; break }
    }
  }
  return found
}

/**
 * The strokes of crossed-out words in `line`, with the bars through them: a long flat stroke that crosses several letters
 * at half their height. An underline crosses at most descenders, a hyphen or a fraction bar crosses nothing.
 */
export const crossedOutStrokes = (paths: readonly Path[], boxes: readonly InkBox[], line: LineGroup): number[] => {
  const unit = strokeUnit(line.strokes.map((index) => boxes[index]))
  const struck = new Set<number>()
  for (const bar of line.strokes) {
    const box = boxes[bar]
    if (width(box) < unit * 1.5 || height(box) > width(box) * 0.35 || height(box) > unit) continue
    const word = line.strokes.filter((index) => {
      const letter = boxes[index]
      const inside = Math.min(letter.right, box.right) - Math.max(letter.left, box.left)
      return index !== bar && inside >= Math.max(0.1, width(letter) * 0.6)
    })
    const letters = word.filter((index) => height(boxes[index]) >= unit * 0.5 && height(boxes[index]) > width(boxes[index]) * 0.25)
    const crossed = letters.map((index) => ({ index, times: crossings(paths[bar], paths[index]) })).filter((entry) => entry.times > 0)
    if (crossed.reduce((sum, entry) => sum + entry.times, 0) < STRIKE_CROSSINGS || crossed.length * 2 < letters.length) continue
    // Half their height: the bar runs through the middle of the crossed letters, not along their top or foot.
    const depth = quantile(crossed.map((entry) => (centerY(box) - boxes[entry.index].top) / Math.max(1, height(boxes[entry.index]))), 0.5)
    if (depth < 0.2 || depth > 0.85) continue
    struck.add(bar)
    for (const index of word) struck.add(index)
  }
  return [...struck]
}

// ---- Reading order -------------------------------------------------------------------------------

/**
 * Top to bottom, parts of one row left to right. Parts are in one row when they stand side by side and share half of their
 * height; their centres say little, a single descender moves them.
 */
const byRows = (lines: LineGroup[]) => {
  const rows: LineGroup[][] = []
  for (const line of [...lines].sort((first, second) => first.minY + first.maxY - second.minY - second.maxY)) {
    const row = rows.at(-1)
    const beside = row?.every((other) => {
      const shared = Math.min(line.maxY, other.maxY) - Math.max(line.minY, other.minY)
      return (line.minX > other.maxX || other.minX > line.maxX) && shared >= Math.min(line.maxY - line.minY, other.maxY - other.minY) * 0.5
    })
    if (row && beside) row.push(line)
    else rows.push([line])
  }
  return rows.flatMap((row) => row.sort((first, second) => first.minX - second.minX))
}

/**
 * Two columns are read one after the other, a table row by row. Both look the same on the page; the pen knows: whoever
 * writes columns finishes one before the other. Columns need two lines each and a gap no line reaches across.
 */
export const inReadingOrder = (lines: LineGroup[]): LineGroup[] => {
  if (lines.length < 4) return byRows(lines)
  const byLeft = [...lines].sort((first, second) => first.minX - second.minX)
  let right = byLeft[0].maxX
  for (let at = 1; at < byLeft.length; at += 1) {
    const next = byLeft[at]
    const [left, rest] = [byLeft.slice(0, at), byLeft.slice(at)]
    if (next.minX > right && left.length >= 2 && rest.length >= 2) {
      const written = (side: LineGroup[]) => side.map((line) => quantile(line.strokes, 0.5))
      const apart = Math.max(...written(left)) < Math.min(...written(rest)) || Math.max(...written(rest)) < Math.min(...written(left))
      // Side by side, not a paragraph at the left and another one further down at the right.
      const overlap = Math.min(Math.max(...left.map((line) => line.maxY)), Math.max(...rest.map((line) => line.maxY)))
        - Math.max(Math.min(...left.map((line) => line.minY)), Math.min(...rest.map((line) => line.minY)))
      if (apart && overlap > 0) return [...inReadingOrder(left), ...inReadingOrder(rest)]
    }
    right = Math.max(right, next.maxX)
  }
  return byRows(lines)
}

export const repairInkLines = (boxes: readonly InkBox[], lines: LineGroup[]): LineGroup[] => {
  const lineHeight = typicalLineHeight(lines)
  const split = lines.flatMap((line) => splitStacked(boxes, line, lineHeight))
  return inReadingOrder(settleMarks(boxes, joinPieces(boxes, split)))
}
