/**
 * Repairs the text lines `fanotes-recog` groups from the strokes of a page.
 *
 * The grouper measures everything with one text size per call. That is right for an even page and wrong in four cases that
 * caused most of the reading errors:
 *  - a drawing beside the writing swallows the lines at its height (`figureStrokes`, before the grouping),
 *  - two tightly written lines joined by a descender are read as one (`splitStacked`),
 *  - a line whose level wanders, or a heading far larger than the rest, falls apart into neighbours (`joinPieces`),
 *  - single pen pieces inside a line stay behind as a "line" of their own (`joinPieces`).
 * Two more keep text out of the reading or in its order: crossed-out words (`crossedOutWords`) and columns
 * (`inReadingOrder`).
 * Every rule compares a line with the ink right beside it, never with the page. A line none of them applies to is returned
 * as it came. Only indexes are regrouped: no stroke is changed, added or dropped.
 * When in doubt, ink is text: a word too many in the result is seen at once, a missing one is not. What the rules leave out
 * is reported with the result, and can be read after all.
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

export const enclosing = (boxes: readonly InkBox[], strokes: readonly number[]): LineGroup => {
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
export const typicalLineHeight = (boxes: readonly InkBox[], lines: readonly LineGroup[]) => {
  // Counted by the length of the ink: neither a scrap of a few strokes nor hundreds of dots set the scale of the page. The
  // few longest strokes count no more than the others, or a drawing would set it.
  const length = (box: InkBox) => Math.max(width(box), height(box))
  const cap = quantile(boxes.map(length), 0.9)
  const weight = (line: LineGroup) => line.strokes.reduce((sum, index) => sum + Math.min(cap, length(boxes[index])), 0)
  const sorted = lines.map((line) => ({ tall: line.maxY - line.minY, ink: weight(line) })).sort((first, second) => first.tall - second.tall)
  const half = sorted.reduce((sum, line) => sum + line.ink, 0) * 0.4
  let seen = 0
  for (const line of sorted) {
    seen += line.ink
    if (seen >= half) return line.tall
  }
  return 0
}

/**
 * Strokes four times as tall as nearly all others, when `lineHeight` is so large that they may have set it. Empty when
 * there are many: then they are the writing.
 */
export const farTallerStrokes = (boxes: readonly InkBox[], lineHeight: number) => {
  const limit = Math.max(4, quantile(boxes.map(height), 0.9) * 4)
  if (lineHeight < limit) return []
  const tall = boxes.flatMap((box, index) => (height(box) > limit ? [index] : []))
  return tall.length * 10 <= boxes.length ? tall : []
}

// ---- Drawings ------------------------------------------------------------------------------------

/** A curve or frame this many lines wide and high, or an axis this many lines tall, is not a letter of the text. */
const FIGURE_SIZE = 2.6
const AXIS_HEIGHT = 3.2
/** A stroke this many lines long that touches a figure (its other axis, a frame) belongs to it. */
const FIGURE_PART = 1.6
/** A connected figure is at least this many lines wide or high. Smaller ones may be a large letter of a heading. */
const FIGURE_EXTENT = 7
/** A pen path that turns up and down more often than this is joined writing, however large it is. */
const FIGURE_TURNS = 4
/**
 * No writing is flatter than this many page pixels, on a page of any size. A page of ruled lines has "text lines" of height 0
 * (or 0.01): they say nothing about the writing, and a search grid of that size would have endless or millions of cells.
 */
const LEAST_LINE = 2
/** Most steps one piece of a pen path is cut into. */
const MOST_STEPS = 4_000

/** How often a path changes between going up and going down, counting only moves of at least `amplitude`. */
const verticalTurns = (path: Path, amplitude: number) => {
  let turns = 0
  let direction = 0
  let extreme = path[0]?.y ?? 0
  for (const { y } of path) {
    if (direction >= 0 && y > extreme) { extreme = y; if (!direction) direction = 1 }
    else if (direction <= 0 && y < extreme) { extreme = y; if (!direction) direction = -1 }
    else if (Math.abs(y - extreme) >= amplitude) { direction = -direction; extreme = y; turns += 1 }
  }
  return turns
}

/** Points of `paths` at most `reach` apart, in square cells of that size: finds ink near a point without comparing pairs. */
const inkGrid = (paths: readonly Path[], members: readonly number[], reach: number) => {
  const cells = new Map<string, Array<{ x: number; y: number; owner: number }>>()
  const cell = (value: number) => Math.floor(value / reach)
  for (const owner of members) {
    const path = paths[owner]
    for (let index = 0; index < path.length; index += 1) {
      const from = path[Math.max(0, index - 1)]
      const to = path[index]
      const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / reach)))
      for (let step = 1; step <= steps; step += 1) {
        const point = { x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps, owner }
        const key = `${cell(point.x)},${cell(point.y)}`
        const list = cells.get(key)
        // One point of a stroke per cell is enough to find it there.
        if (!list) cells.set(key, [point])
        else if (!list.some((other) => other.owner === owner)) list.push(point)
      }
    }
  }
  /** The members with ink about `reach` from `path`. */
  return (path: Path) => {
    const found = new Set<number>()
    let last = ''
    for (const point of path) {
      const [column, row] = [cell(point.x), cell(point.y)]
      const key = `${column},${row}`
      if (key === last) continue
      last = key
      // Counted by the neighbour, not by the cell: adding 1 to an endless or a huge cell number changes nothing.
      for (let right = -1; right <= 1; right += 1) {
        for (let down = -1; down <= 1; down += 1) {
          for (const other of cells.get(`${column + right},${row + down}`) ?? []) if (Math.hypot(other.x - point.x, other.y - point.y) <= reach * 1.5) found.add(other.owner)
        }
      }
    }
    return found
  }
}

/**
 * The strokes of drawn figures (graphs, frames, long arrows) beside the writing of a page whose lines are `lineHeight` tall,
 * so the writing can be grouped without them. `paths` are page pixels. Only what is clearly no letter: connected, far larger
 * than the lines, and with at least two lines of writing at its height. Empty when the figures would be a good part of the
 * page: then it is large writing.
 */
export const figureStrokes = (paths: readonly Path[], boxes: readonly InkBox[], lineHeight: number): number[] => {
  if (!(lineHeight >= LEAST_LINE)) return []
  const drawn = (index: number) => verticalTurns(paths[index], lineHeight * 0.3) <= FIGURE_TURNS
  const seeds = boxes.flatMap((box, index) => (
    ((height(box) > lineHeight * FIGURE_SIZE && width(box) > lineHeight * FIGURE_SIZE)
    || (height(box) > lineHeight * AXIS_HEIGHT && width(box) < lineHeight * 0.5)) && drawn(index)
      ? [index] : []))
  if (!seeds.length || seeds.length * 4 > boxes.length) return []
  const near = inkGrid(paths, seeds, lineHeight * 0.25)
  // Which seed every stroke of a figure hangs on; the seeds themselves are joined where they touch.
  const parent = new Map(seeds.map((index) => [index, index]))
  const root = (index: number): number => { let at = index; while (parent.get(at) !== at) at = parent.get(at) as number; return at }
  for (const seed of seeds) for (const other of near(paths[seed])) parent.set(root(other), root(seed))
  const figures = new Map<number, number[]>()
  const put = (figure: number, index: number) => { const list = figures.get(figure); if (list) list.push(index); else figures.set(figure, [index]) }
  for (const seed of seeds) put(root(seed), seed)
  const isSeed = new Set(seeds)
  boxes.forEach((box, index) => {
    // Its other axis or a side of a frame. Anything shorter, or written with many turns, may be a letter that touches a curve.
    if (isSeed.has(index) || Math.max(width(box), height(box)) < lineHeight * FIGURE_PART || !drawn(index)) return
    const [touched] = near(paths[index])
    if (touched !== undefined) put(root(touched), index)
  })
  const kept: number[] = []
  for (const members of figures.values()) {
    const box = enclosing(boxes, members)
    if (Math.max(box.maxX - box.minX, box.maxY - box.minY) < lineHeight * FIGURE_EXTENT) continue
    const inFigure = new Set(members)
    const beside = boxes.map((other, index) => ({ other, index }))
      .filter(({ other, index }) => !inFigure.has(index) && !isSeed.has(index) && centerY(other) > box.minY && centerY(other) < box.maxY && height(other) > lineHeight * 0.15)
    if (rowsOf(beside.map(({ other }) => centerY(other)), lineHeight) >= 2) kept.push(...members)
  }
  // Small strokes right on the figure and away from all writing: an arrow head, a tick of an axis.
  if (!kept.length) return []
  const figure = new Set(kept)
  const small = (box: InkBox) => width(box) < lineHeight * 0.6 && height(box) < lineHeight * 0.6
  const onFigure = inkGrid(paths, kept, lineHeight * 0.05)
  const ticks = boxes.flatMap((box, index) => (!figure.has(index) && small(box) && onFigure(paths[index]).size ? [index] : []))
  for (const tick of ticks) {
    const reach = lineHeight * 0.5
    const alone = boxes.every((other, index) => index === tick || figure.has(index)
      || other.left > boxes[tick].right + reach || other.right < boxes[tick].left - reach
      || other.top > boxes[tick].bottom + reach || other.bottom < boxes[tick].top - reach)
    if (alone) kept.push(tick)
  }
  return kept.sort((first, second) => first - second)
}

/** Number of text rows with at least four strokes among the stroke centres `levels`. */
const rowsOf = (levels: number[], lineHeight: number) => {
  const sorted = [...levels].sort((first, second) => first - second)
  let rows = 0
  for (let at = 0; at + 3 < sorted.length;) {
    if (sorted[at + 3] - sorted[at] > lineHeight * 0.6) { at += 1; continue }
    rows += 1
    const end = sorted[at] + lineHeight
    do at += 1
    while (at < sorted.length && sorted[at] < end)
  }
  return rows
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

/** When a stroke was written: its first and its last moment. */
export type PenTime = readonly [from: number, to: number]
/** Ink must reach this far above and below a strike, in letter heights. An underline or a ruled line has ink on one side. */
const STRIKE_INSIDE = 0.25
/** Measured: strikes lie at 0.40 to 0.54 of the letter height (19 of 20 above 0.67), underlines drawn too high at 0.71 and below. */
const STRIKE_DEPTH = [0.22, 0.62] as const
/** A strike runs through at least this many letter parts next to each other (the bar of `tt` through two). */
const STRIKE_PARTS = 4
/** This share of a strike runs through letters that reach to both sides of it on their own. */
const STRIKE_ACROSS = 0.6
/** A strike lies this far above the feet of the letters, in heights of the small ones. Lower it is an underline. */
const STRIKE_ABOVE_FEET = 0.46
/** The gap beside a crossed-out word is this much wider than those inside it, in letter heights. */
const STRIKE_ROOM = 0.3

/**
 * The crossed-out words of `line`, each with the bars through it: a long flat stroke drawn after the letters, with ink above
 * and below it along its whole way. A line drawn before the letters is a ruled line. So is every line when the times of the
 * strokes do not say which came first: copied, imported or older ink keeps all its words.
 */
export const crossedOutWords = (paths: readonly Path[], boxes: readonly InkBox[], times: readonly PenTime[], line: LineGroup): number[][] => {
  const unit = strokeUnit(line.strokes.map((index) => boxes[index]))
  const flat = (box: InkBox) => width(box) >= unit * 1.5 && height(box) <= width(box) * 0.35 && height(box) <= unit
  const covered = (letter: InkBox, box: InkBox) => Math.min(letter.right, box.right) - Math.max(letter.left, box.left) >= Math.max(0.1, width(letter) * 0.6)
  const before = (letter: number, bar: number) => letter < bar && times[letter][1] < times[bar][0]
  const bars = line.strokes.filter((index) => flat(boxes[index]) && verticalTurns(paths[index], unit * 0.4) <= 2)
  const words: number[][] = []
  for (const bar of bars) {
    if (words.some((word) => word.includes(bar))) continue
    const box = boxes[bar]
    const level = centerY(box)
    const near = line.strokes.filter((index) => index !== bar && !bars.includes(index) && before(index, bar) && covered(boxes[index], box))
    // The letters the bar runs through, and their dots. A correction written above them is neither.
    const letters = near.filter((index) => boxes[index].top < level && boxes[index].bottom > level)
    if (!letters.length) continue
    // So do the cross strokes of t and f: flat, on a letter, and inside its height.
    const word = [...letters, ...near.filter((index) => !letters.includes(index) && letters.some((letter) => {
      const [part, whole] = [boxes[index], boxes[letter]]
      const dot = Math.max(height(part), width(part)) < unit * 0.35
      const cross = height(part) < unit * 0.35 && part.left < whole.right && part.right > whole.left
      if (cross && !dot) return centerY(part) > whole.top && centerY(part) < whole.bottom
      return dot && part.right > whole.left - unit * 0.1 && part.left < whole.right + unit * 0.1 && part.bottom > whole.top - unit * 0.5 && part.top < whole.bottom
    }))]
    // Letters that stand right on the bar or hang right under it speak against a strike.
    const beside = near.filter((index) => !letters.includes(index) && height(boxes[index]) >= unit * 0.2
      && boxes[index].bottom > level - unit * 0.6 && boxes[index].top < level + unit * 0.6)
    // Columns as wide as half a letter: how far the ink reaches above and below the bar in each.
    const size = unit * 0.5
    const columns = new Map<number, { top: number; bottom: number }>()
    for (const index of [...letters, ...beside]) {
      const path = paths[index]
      path.forEach((point, at) => {
        const from = path[Math.max(0, at - 1)]
        const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil(Math.abs(point.x - from.x) / size)))
        for (let step = 1; step <= steps; step += 1) {
          const x = from.x + ((point.x - from.x) * step) / steps
          const y = from.y + ((point.y - from.y) * step) / steps
          if (x < box.left || x > box.right) continue
          const key = Math.floor((x - box.left) / size)
          const column = columns.get(key)
          if (!column) columns.set(key, { top: y, bottom: y })
          else { column.top = Math.min(column.top, y); column.bottom = Math.max(column.bottom, y) }
        }
      })
    }
    const inked = [...columns].map(([key, column]) => ({ ...column, level: levelAt(paths[bar], box.left + (key + 0.5) * size) }))
    const body = quantile(inked.map((column) => column.bottom - column.top), 0.5)
    const through = inked.filter((column) => column.level - column.top >= body * STRIKE_INSIDE && column.bottom - column.level >= body * STRIKE_INSIDE)
    if (through.length < STRIKE_PARTS || through.length < inked.length * 0.6) continue
    const depth = quantile(inked.map((column) => (column.level - column.top) / Math.max(1, column.bottom - column.top)), 0.5)
    if (depth < STRIKE_DEPTH[0] || depth > STRIKE_DEPTH[1]) continue
    // Two rows of a table reach towards the line between them: together their ink has two sides, no letter alone does.
    const across = letters.filter((index) => level - boxes[index].top >= body * STRIKE_INSIDE && boxes[index].bottom - level >= body * STRIKE_INSIDE)
    const crossed = [...columns.keys()].filter((key) => across.some((index) => boxes[index].left <= box.left + (key + 1) * size && boxes[index].right >= box.left + key * size))
    if (crossed.length < columns.size * STRIKE_ACROSS) continue
    // The second bar of a word that was crossed out twice lies higher or lower.
    const others = bars.filter((index) => index !== bar && before(word[0], index) && covered(boxes[index], box) && Math.abs(centerY(boxes[index]) - level) < unit * 0.6
      && word.every((letter) => before(letter, index)))
    const small = quantile(line.strokes.filter((index) => !bars.includes(index) && height(boxes[index]) >= unit * 0.4).map((index) => height(boxes[index])), 0.25)
    if (quantile(across.map((index) => boxes[index].bottom), 0.5) - Math.min(level, ...others.map((index) => centerY(boxes[index]))) < small * STRIKE_ABOVE_FEET) continue
    if (roomAround(boxes, line, word, bars, level, unit) < unit * STRIKE_ROOM) continue
    const known = words.find((entry) => entry.some((index) => word.includes(index)))
    const found = [bar, ...others, ...word]
    if (known) known.push(...found.filter((index) => !known.includes(index)))
    else words.push(found)
  }
  return words
}

/**
 * How much wider the gap beside `word` is than the gaps between its own letters. A strike ends where the word ends. One cross
 * stroke over `tt`, `ttl` or `fff` ends inside it, with the next letter right beside.
 */
const roomAround = (boxes: readonly InkBox[], line: LineGroup, word: readonly number[], bars: readonly number[], level: number, unit: number) => {
  const parts = word.map((index) => boxes[index]).sort((first, second) => first.left - second.left)
  let [end, inside] = [parts[0].right, 0]
  for (const part of parts) { inside = Math.max(inside, part.left - end); end = Math.max(end, part.right) }
  const start = parts[0].left
  const taken = new Set([...word, ...bars])
  let beside = Infinity
  for (const index of line.strokes) {
    const box = boxes[index]
    if (taken.has(index) || height(box) < unit * 0.2 || box.top > level + unit || box.bottom < level - unit) continue
    if (centerX(box) < start) beside = Math.min(beside, start - box.right)
    else if (centerX(box) > end) beside = Math.min(beside, box.left - end)
  }
  return beside - inside
}

/** Height of a flat path at `x`. */
const levelAt = (path: Path, x: number) => {
  let best = path[0]
  for (const point of path) if (Math.abs(point.x - x) < Math.abs(best.x - x)) best = point
  return best.y
}

// ---- Reading order -------------------------------------------------------------------------------

/** How much of the lower of two lines is at the height of the other: 0 to 1. */
const sharedHeight = (first: LineGroup, second: LineGroup) => (
  Math.min(first.maxY, second.maxY) - Math.max(first.minY, second.minY)) / Math.max(1, Math.min(first.maxY - first.minY, second.maxY - second.minY))

/**
 * Top to bottom, parts of one row left to right. Parts are in one row when they stand side by side and share half of their
 * height; their centres say little, a single descender moves them.
 */
export const byRows = (lines: LineGroup[]) => {
  const rows: LineGroup[][] = []
  for (const line of [...lines].sort((first, second) => first.minY + first.maxY - second.minY - second.maxY)) {
    const row = rows.at(-1)
    const beside = row?.every((other) => {
      return (line.minX > other.maxX || other.minX > line.maxX) && sharedHeight(line, other) >= 0.5
    })
    if (row && beside) row.push(line)
    else rows.push([line])
  }
  return rows.flatMap((row) => row.sort((first, second) => first.minX - second.minX))
}

/**
 * Two columns are read one after the other, a table row by row. Both look the same on the page; the pen knows: whoever
 * writes columns finishes one before the other. Columns need two lines each and a gap nothing reaches across. A word list
 * may be filled in column by column too, and is still read by rows: inside a drawn grid, or when it is single words that
 * stand level. Running text stands level on lined paper as well, and stays in columns.
 * `rules` are the long flat strokes of the page, such as the lines of a grid.
 */
export const inReadingOrder = (boxes: readonly InkBox[], lines: LineGroup[], rules: readonly InkBox[] = []): LineGroup[] => {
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
      const top = Math.max(Math.min(...left.map((line) => line.minY)), Math.min(...rest.map((line) => line.minY)))
      const bottom = Math.min(Math.max(...left.map((line) => line.maxY)), Math.max(...rest.map((line) => line.maxY)))
      const ruled = rules.some((rule) => rule.left < right && rule.right > next.minX && rule.bottom > top && rule.top < bottom)
      if (apart && bottom > top && !ruled && !isWordList(boxes, left, rest)) return [...inReadingOrder(boxes, left, rules), ...inReadingOrder(boxes, rest, rules)]
    }
    right = Math.max(right, next.maxX)
  }
  return byRows(lines)
}

/** Number of words in a line: its parts with a gap of more than half a letter height between them. */
const wordCount = (boxes: readonly InkBox[], line: LineGroup) => {
  const gap = strokeUnit(line.strokes.map((index) => boxes[index])) * 0.6
  let words = 0
  let right = -Infinity
  for (const index of [...line.strokes].sort((first, second) => boxes[first].left - boxes[second].left)) {
    if (boxes[index].left > right + gap) words += 1
    right = Math.max(right, boxes[index].right)
  }
  return words
}

/** At least three common rows, entries of at most two words, and single words in one column: `der Hund | dog`. */
export const isWordList = (boxes: readonly InkBox[], left: readonly LineGroup[], right: readonly LineGroup[]) => {
  const [few, many] = left.length <= right.length ? [left, right] : [right, left]
  const level = few.filter((line) => many.some((other) => sharedHeight(line, other) >= 0.5)).length
  if (level < 3 || level * 3 < few.length * 2) return false
  const most = (side: readonly LineGroup[], words: number) => side.filter((line) => wordCount(boxes, line) <= words).length * 3 >= side.length * 2
  return most(left, 2) && most(right, 2) && (most(left, 1) || most(right, 1))
}

/** `drawn`: the strokes of the page that are no writing; the lines of a grid among them tell a table. */
export const repairInkLines = (boxes: readonly InkBox[], lines: LineGroup[], drawn: readonly InkBox[] = []): LineGroup[] => {
  const lineHeight = typicalLineHeight(boxes, lines)
  const split = lines.flatMap((line) => splitStacked(boxes, line, lineHeight))
  const rules = [...boxes, ...drawn].filter((box) => width(box) >= lineHeight * 4 && height(box) <= width(box) * 0.08)
  return inReadingOrder(boxes, settleMarks(boxes, joinPieces(boxes, split)), rules)
}
