/**
 * Whether two strokes are the same one, and where a stroke lies on another page. One rule for the two places that put strokes
 * together: an ink save that meets another device's page (ink-arrival.cjs) and a note that is written live by several people
 * (src/lib/collab/liveInk.ts).
 *
 * A position is a fraction of the page it was written on, and a page that grew has moved every fraction. So positions are
 * compared on the page box, in pixels.
 */

/**
 * The page a stroke of a live note is a fraction of, inside the stroke's JSON (the server of a link share takes nothing beside
 * it): `[width, height, originX, originY, x and y of the first point, x and y of the last]`, for a PDF note with
 * `[column, top, gap, border]` after them. An older app keeps fields it does not know while it moves the points, so the box
 * only counts when both points are still the ones it was written with. Never part of a file.
 */
export const LIVE_SHEET = 'liveSheet'

const POINT_KEYS = ['pressure', 't', 'tiltX', 'tiltY']
/** A file keeps a position as one of so many steps of the page: more than 2 px each on a page of 145,200 px. */
const STEPS = 65535
/** Saving rounds the page box to whole pixels. The steps of both pages come on top (`reachOf`). */
export const SAME_PX = 0.75
/** For a stroke that came here on two ways (a note shared live and its file): the numbers can have been rounded twice. */
export const NEAR_PX = 1.5
const CELL_PX = 4
const scratch = new Float64Array(1)
const words = new Uint32Array(scratch.buffer)

export const stable = (value) => {
  if (Array.isArray(value)) return `[${value.map((item) => stable(item === undefined ? null : item)).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * What a stroke is without its place: number of points, pressure, time and tilt of each, and its other fields. On the board
 * (`drawn`) a stroke has more fields than in the file (defaults filled in): there only the look counts.
 */
export const signature = (stroke, drawn = false) => {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (const point of stroke.points) {
    for (const key of POINT_KEYS) {
      const value = point[key]
      const absent = typeof value !== 'number' || !Number.isFinite(value)
      scratch[0] = absent ? 0 : value
      a = Math.imul(a ^ words[0], 0x01000193)
      a = Math.imul(a ^ words[1], 0x01000193)
      if (absent) a = Math.imul(a ^ 0x9e3779b1, 0x01000193)
      b = Math.imul((b + words[0]) ^ (a >>> 7), 0x85ebca6b)
      b = Math.imul((b + words[1]) ^ (a >>> 11), 0xc2b2ae35)
    }
  }
  const { points: _points, id: _id, [LIVE_SHEET]: _sheet, ...fields } = stroke
  const rest = drawn ? { color: stroke.color, brush: stroke.brush, width: stroke.baseWidth ?? stroke.width } : fields
  return `${stroke.points.length}:${a >>> 0}:${b >>> 0}:${stable(rest)}`
}

export const finite = (value) => typeof value === 'number' && Number.isFinite(value)
/** The page box, or null when the page does not say it. */
export const frameOf = (ink) => {
  if (!finite(ink?.sourceWidth) || !finite(ink?.sourceHeight) || !(ink.sourceWidth > 0) || !(ink.sourceHeight > 0)) return null
  return { w: ink.sourceWidth, h: ink.sourceHeight, ox: finite(ink.sourceOriginX) ? ink.sourceOriginX : 0, oy: finite(ink.sourceOriginY) ? ink.sourceOriginY : 0 }
}
export const sameFrame = (left, right) => left.w === right.w && left.h === right.h && left.ox === right.ox && left.oy === right.oy

/** How far apart one position can be on two pages, px: `tolerance`, and what a file rounds on each. */
export const reachOf = (left, right, tolerance) => ({ x: tolerance + (left.w + right.w) / STEPS, y: tolerance + (left.h + right.h) / STEPS })

/**
 * Whether the pen's own times say that these are two strokes, wherever they lie: on a very tall page two of them a few px apart
 * would count as one. Only where both have times; one stroke keeps them in every file.
 */
export const drawnApart = (left, right) => {
  const [a, b] = [left.points, right.points]
  const [a0, b0, a1, b1] = [a[0]?.t, b[0]?.t, a[a.length - 1]?.t, b[b.length - 1]?.t]
  return [a0, b0, a1, b1].every((time) => finite(time) && time >= 1) && Math.abs(a0 - b0) > 2 && Math.abs(a1 - b1) > 2
}

/** Whether two strokes with the same number of points lie on the same place of the paper. */
export const samePlace = (left, leftFrame, right, rightFrame, tolerance) => {
  if (left.points.length !== right.points.length || drawnApart(left, right)) return false
  const reach = reachOf(leftFrame, rightFrame, tolerance)
  for (let index = 0; index < left.points.length; index += 1) {
    const a = left.points[index]
    const b = right.points[index]
    if (!(Math.abs((a.x * leftFrame.w - leftFrame.ox) - (b.x * rightFrame.w - rightFrame.ox)) <= reach.x)) return false
    if (!(Math.abs((a.y * leftFrame.h - leftFrame.oy) - (b.y * rightFrame.h - rightFrame.oy)) <= reach.y)) return false
  }
  return true
}

/** Numbers a file or a board has rounded. */
const closeNumber = (a, b) => Math.abs(a - b) <= 2e-3 + 1e-4 * Math.max(Math.abs(a), Math.abs(b))
const closeValue = (a, b) => (typeof a === 'number' && typeof b === 'number' ? closeNumber(a, b) : stable(a) === stable(b))
/**
 * The same stroke written by two apps: each rounds, and fills in fields the other leaves out. What both say has to be equal, so a
 * new colour or width is another stroke.
 */
export const sameWriting = (left, right) => {
  for (const key of Object.keys(left)) {
    if (key === 'points' || key === 'id' || key === LIVE_SHEET || left[key] == null || right[key] == null) continue
    if (!closeValue(left[key], right[key])) return false
  }
  return left.points.every((point, index) => POINT_KEYS.every((key) => !finite(point[key]) || !finite(right.points[index][key]) || closeNumber(point[key], right.points[index][key])))
}

export const idOf = (stroke) => (typeof stroke.id === 'string' ? stroke.id : null)

/**
 * Pairs the strokes that are the same on both pages: `[index in left] = index in right`, or -1. `moved` counts strokes that
 * are the same but for their place: many of them mean that the page boxes do not say how the pages lie on each other.
 */
export const pairStrokes = (left, leftFrame, leftSignatures, right, rightFrame, rightSignatures) => {
  const waiting = new Map()
  rightSignatures.forEach((key, index) => { const list = waiting.get(key); if (list) list.push(index); else waiting.set(key, [index]) })
  const pairs = new Array(left.length).fill(-1)
  const open = []
  let moved = 0
  let same = 0
  left.forEach((stroke, index) => {
    const list = waiting.get(leftSignatures[index])
    const at = list ? list.findIndex((candidate) => samePlace(stroke, leftFrame, right[candidate], rightFrame, SAME_PX)) : -1
    if (at < 0) { open.push(index); return }
    pairs[index] = list[at]
    list.splice(at, 1)
    same += 1
  })
  if (!open.length) return { pairs, moved, same }
  // The others by where they begin: one app writes a stroke with other digits and fields than the next.
  const reach = reachOf(leftFrame, rightFrame, SAME_PX)
  const size = { x: Math.max(CELL_PX, reach.x), y: Math.max(CELL_PX, reach.y) }
  const cell = (stroke, frame) => (stroke.points.length ? [Math.floor((stroke.points[0].x * frame.w - frame.ox) / size.x), Math.floor((stroke.points[0].y * frame.h - frame.oy) / size.y)] : [0, 0])
  const byStart = new Map()
  for (const list of waiting.values()) for (const index of list) {
    const key = `${right[index].points.length}:${cell(right[index], rightFrame)}`
    const there = byStart.get(key)
    if (there) there.push(index)
    else byStart.set(key, [index])
  }
  for (const index of open) {
    const stroke = left[index]
    const [x, y] = cell(stroke, leftFrame)
    let found = false
    for (let near = 0; near < 9 && !found; near += 1) {
      const there = byStart.get(`${stroke.points.length}:${[x + (near % 3) - 1, y + Math.floor(near / 3) - 1]}`)
      const at = there ? there.findIndex((candidate) => samePlace(stroke, leftFrame, right[candidate], rightFrame, SAME_PX) && sameWriting(stroke, right[candidate])) : -1
      if (at < 0) continue
      pairs[index] = there[at]
      there.splice(at, 1)
      same += 1
      found = true
    }
    if (!found && waiting.get(leftSignatures[index])?.length) moved += 1
  }
  return { pairs, moved, same }
}

// ── Pages ───────────────────────────────────────────────────────────────────────────────────────────────

const PDF_KEYS = ['column', 'top', 'gap', 'border']

/** The page box of a PDF note counts from its page column, which is centred on the sheet. Null when the layout is unusable. */
export const pdfFrame = (frame, layout) => {
  if (!frame || !layout || typeof layout !== 'object' || layout.left !== undefined || !PDF_KEYS.every((key) => finite(layout[key])) || !(layout.column > 0)) return null
  const pdf = PDF_KEYS.map((key) => layout[key])
  return { w: frame.w, h: frame.h, ox: (frame.w - pdf[0]) / 2, oy: 0, pdf }
}

/** Whether a stroke of one page can be put on the other by its box alone: not when PDF pages have another size there. */
export const framesFit = (left, right) => Boolean(left && right) && (left.pdf
  ? Boolean(right.pdf) && left.pdf.every((value, index) => Math.abs(value - right.pdf[index]) < 0.25)
  : !right.pdf)

/** The stroke of page `from` on page `to`: the same place of the paper. */
export const placeStroke = (stroke, from, to) => (sameFrame(from, to) ? stroke : {
  ...stroke,
  points: stroke.points.map((point) => ({
    ...point,
    x: (point.x * from.w - from.ox + to.ox) / to.w,
    y: (point.y * from.h - from.oy + to.oy) / to.h,
  })),
})

export const offPage = (stroke) => stroke.points.some((point) => point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)

/** The smallest page that holds both. */
export const coveringFrame = (here, there) => {
  if (here.pdf) {
    const w = Math.max(here.w, there.w)
    return { w, h: Math.max(here.h, there.h), ox: (w - here.pdf[0]) / 2, oy: 0, pdf: here.pdf }
  }
  const ox = Math.max(here.ox, there.ox)
  const oy = Math.max(here.oy, there.oy)
  return { ox, oy, w: ox + Math.max(here.w - here.ox, there.w - there.ox), h: oy + Math.max(here.h - here.oy, there.h - there.oy) }
}

const short = (value) => Math.round(value * 1000) / 1000

export const sheetTag = (stroke, frame) => {
  const first = stroke.points[0]
  const last = stroke.points[stroke.points.length - 1]
  if (!frame || !first) return undefined
  return [short(frame.w), short(frame.h), frame.pdf ? 0 : short(frame.ox), frame.pdf ? 0 : short(frame.oy), first.x, first.y, last.x, last.y, ...(frame.pdf ?? [])]
}

/** The page a stroke of a live note was written on, or null: from an app that does not say it, or moved by one since. */
export const readSheetTag = (stroke) => {
  const tag = stroke?.[LIVE_SHEET]
  if (!Array.isArray(tag) || (tag.length !== 8 && tag.length !== 12) || !tag.every(finite)) return null
  const [w, h, ox, oy, x0, y0, x1, y1, ...pdf] = tag
  const first = stroke.points?.[0]
  const last = stroke.points?.[stroke.points.length - 1]
  if (!(w > 0) || !(h > 0) || !first || first.x !== x0 || first.y !== y0 || last.x !== x1 || last.y !== y1) return null
  const frame = { w, h, ox, oy }
  return pdf.length ? pdfFrame(frame, Object.fromEntries(PDF_KEYS.map((key, index) => [key, pdf[index]]))) : frame
}

// ── The same stroke on a page whose box nobody wrote down ───────────────────────────────────────────────

const lookOf = (stroke) => `${stroke.points.length}|${String(stroke.color ?? '').toLowerCase()}`
const sameBrush = (left, right) => left.brush == null || right.brush == null || left.brush === right.brush

/** A page grows, it does not become five times as tall. */
const MAX_STRETCH = 5
/** How well the shape of a stretched stroke has to fit, beside the rounding of the file. */
const SHAPE_PX = 0.3
/** How far the beautifier may have moved a point of a stroke. */
const NEATER_PX = 6
/** Below this a stroke is too small to tell how far it was stretched. */
const MIN_SPAN_PX = 2
const SAME_SCALE = 1e-3

const measure = (stroke, frame) => {
  const xs = stroke.points.map((point) => point.x * frame.w)
  const ys = stroke.points.map((point) => point.y * frame.h)
  const axis = (values, step) => {
    let low = 0
    let high = 0
    let sum = 0
    for (let index = 0; index < values.length; index += 1) {
      if (values[index] < values[low]) low = index
      if (values[index] > values[high]) high = index
      sum += values[index]
    }
    return { values, low, high, step, span: values[high] - values[low], mean: sum / values.length }
  }
  const first = stroke.points[0]?.t
  const last = stroke.points[stroke.points.length - 1]?.t
  // A pen's times count from the start of the app; made strokes (figures, imports) have none or start at 0.
  const timed = finite(first) && finite(last) && first >= 1 && last > first
  const measured = { stroke, x: axis(xs, frame.w / STEPS), y: axis(ys, frame.h / STEPS), shaped: false, timed, start: timed ? first : 0, end: timed ? last : 0 }
  measured.shaped = hasShape(measured)
  return measured
}

/** Whether the shape of a stroke is one that another stroke does not have by chance: not a dot, not a straight line. */
const hasShape = ({ x, y }) => {
  const count = x.values.length
  const bend = 3 + 2 * Math.max(x.step, y.step)
  if (count < 5 || Math.max(x.span, y.span) < 8) return false
  const dx = x.values[count - 1] - x.values[0]
  const dy = y.values[count - 1] - y.values[0]
  const length = Math.hypot(dx, dy)
  return x.values.some((value, index) => (length < 1
    ? Math.hypot(value - x.values[0], y.values[index] - y.values[0])
    : Math.abs((value - x.values[0]) * dy - (y.values[index] - y.values[0]) * dx) / length) >= bend)
}

/** `right` stretched and shifted along one axis gives `left`. Each point is rounded on both, and so are the two that tell the stretch. */
const fitsAxis = (left, right, tolerance = SHAPE_PX) => {
  const limit = tolerance + 1.5 * (left.step + right.step)
  const scale = right.span >= Math.max(MIN_SPAN_PX, 4 * right.step) ? (left.values[right.high] - left.values[right.low]) / right.span : 1
  if (!(scale > 1 / MAX_STRETCH) || !(scale < MAX_STRETCH)) return false
  const shift = left.mean - right.mean * scale
  return left.values.every((value, index) => Math.abs(right.values[index] * scale + shift - value) <= limit)
}

/** One stroke on two pages: the same look, and drawn at the same moment, or of the same shape but for a stretch of the page. */
const sameDrawing = (left, right) => {
  if (!sameBrush(left.stroke, right.stroke)) return false
  if (left.timed && right.timed) {
    if (Math.abs(left.start - right.start) > 0.5 || Math.abs(left.end - right.end) > 0.5) return false
    // Every point of the same moment: also when the handwriting was made neater on one side.
    if (left.stroke.points.every((point, index) => Math.abs(point.t - right.stroke.points[index].t) <= 0.5)) return fitsAxis(left.x, right.x, NEATER_PX) && fitsAxis(left.y, right.y, NEATER_PX)
  } else if (!left.shaped || !right.shaped) return false
  return fitsAxis(left.x, right.x) && fitsAxis(left.y, right.y)
}

/** Where the middle of a stroke lies between its ends, across: a page that is stretched leaves it alone. */
const balanceOf = ({ x }) => (x.span > 0 ? (x.mean - x.values[x.low]) / x.span : 0)

/** Finds the few strokes that can be `entry` on another page, so a page of thousands is not compared stroke by stroke. */
const drawingIndex = (rights, byLook) => {
  const sorted = new Map()
  const listOf = (kind, look) => {
    const key = `${kind}${look}`
    const known = sorted.get(key)
    if (known) return known
    const value = kind === 't' ? (entry) => entry.start : balanceOf
    const list = (byLook.get(look) ?? []).filter((index) => kind !== 't' || rights[index].timed).map((index) => ({ index, at: value(rights[index]) })).sort((a, b) => a.at - b.at)
    sorted.set(key, list)
    return list
  }
  const between = (list, from, to) => {
    let [low, high] = [0, list.length]
    while (low < high) { const middle = (low + high) >> 1; if (list[middle].at < from) low = middle + 1; else high = middle }
    const found = []
    for (; low < list.length && list[low].at <= to; low += 1) found.push(list[low].index)
    return found
  }
  return (entry) => {
    const look = lookOf(entry.stroke)
    const at = balanceOf(entry)
    const reach = entry.x.span > MIN_SPAN_PX * 2 ? 3 * (SHAPE_PX + 2 * entry.x.step) / entry.x.span : 1
    const shaped = () => between(listOf('b', look), at - reach, at + reach)
    if (!entry.timed) return shaped()
    const then = between(listOf('t', look), entry.start - 0.5, entry.start + 0.5)
    return then.length ? then : shaped().filter((index) => !rights[index].timed)
  }
}

/** Where a page grown to the right and downwards puts things: a stretch from its top left corner. */
const stretchOf = (left, right) => ({ x: right.x.mean > 1 ? left.x.mean / right.x.mean : 1, y: right.y.mean > 1 ? left.y.mean / right.y.mean : 1, bx: 0, by: 0 })

/** The stretch and shift of a page that also grew at the top or at the side, from strokes far apart. Null when they disagree. */
const pageMapOf = (matches) => {
  const line = (axis) => {
    let low = matches[0]
    let high = matches[0]
    for (const match of matches) {
      if (match.right[axis].mean < low.right[axis].mean) low = match
      if (match.right[axis].mean > high.right[axis].mean) high = match
    }
    const span = high.right[axis].mean - low.right[axis].mean
    if (span < 100) return null
    const scale = (high.left[axis].mean - low.left[axis].mean) / span
    const shift = low.left[axis].mean - low.right[axis].mean * scale
    return matches.every((match) => Math.abs(match.right[axis].mean * scale + shift - match.left[axis].mean) <= NEAR_PX + match.left[axis].step + match.right[axis].step) ? { scale, shift } : null
  }
  if (matches.length < 3) return null
  const x = line('x')
  const y = line('y')
  return x && y ? { x: x.scale, y: y.scale, bx: x.shift, by: y.shift } : null
}

/** How far `right`, put on the page of `left` by `map`, misses it: 1 is `tolerance` and the rounding of both, on either axis. */
const missBy = (left, right, map, tolerance) => {
  const reach = { x: tolerance + left.x.step + right.x.step, y: tolerance + left.y.step + right.y.step }
  let worst = 0
  for (let index = 0; index < left.x.values.length; index += 1) {
    worst = Math.max(worst, Math.abs(right.x.values[index] * map.x + map.bx - left.x.values[index]) / reach.x, Math.abs(right.y.values[index] * map.y + map.by - left.y.values[index]) / reach.y)
  }
  return worst
}

/**
 * Pairs strokes that are the same although the page of `right` is not known (an app that does not write it down, a note saved
 * squeezed or with another height). Each stroke has one partner at most, so what was drawn twice stays twice; of copies at
 * several places the nearest is taken. What has no shape of its own (a dot, a ruler line) is only paired where the page
 * put it, going by the strokes around it. `hints`: boxes the page of `right` may have had. Returns `[index in left] = index in right`, or -1.
 */
export const pairDrawings = (left, right, frame, hints = []) => {
  const pairs = new Array(left.length).fill(-1)
  if (!left.length || !right.length) return pairs
  const lefts = left.map((stroke) => measure(stroke, frame))
  const rights = right.map((stroke) => measure(stroke, frame))
  const used = new Set()
  const take = (index, candidate) => {
    if (pairs[index] >= 0 || used.has(candidate)) return
    pairs[index] = candidate
    used.add(candidate)
  }
  const near = reachOf(frame, frame, NEAR_PX)
  const size = { x: Math.max(CELL_PX, 2 * near.x), y: Math.max(CELL_PX, 2 * near.y) }
  const cellOf = (entry, x, y) => `${lookOf(entry.stroke)}|${Math.floor(x / size.x)}|${Math.floor(y / size.y)}`
  /** The strokes that lie where `map` puts them, the best first. */
  const placed = (map) => {
    const grid = new Map()
    rights.forEach((entry, index) => {
      if (used.has(index)) return
      const key = cellOf(entry, entry.x.values[0] * map.x + map.bx, entry.y.values[0] * map.y + map.by)
      const list = grid.get(key)
      if (list) list.push(index)
      else grid.set(key, [index])
    })
    const found = []
    lefts.forEach((entry, index) => {
      if (pairs[index] >= 0) return
      const cells = new Set([-near.x, near.x].flatMap((dx) => [-near.y, near.y].map((dy) => cellOf(entry, entry.x.values[0] + dx, entry.y.values[0] + dy))))
      for (const cell of cells) for (const candidate of grid.get(cell) ?? []) {
        if (!sameBrush(entry.stroke, rights[candidate].stroke)) continue
        if (entry.timed && rights[candidate].timed && Math.abs(entry.start - rights[candidate].start) > 0.5) continue
        const miss = missBy(entry, rights[candidate], map, NEAR_PX)
        if (miss <= 1) found.push([index, candidate, miss])
      }
    })
    return found.sort((one, other) => one[2] - other[2])
  }
  const covers = (found) => Math.min(new Set(found.map(([index]) => index)).size, new Set(found.map(([, candidate]) => candidate)).size)
  const inPlace = placed({ x: 1, y: 1, bx: 0, by: 0 })
  if (covers(inPlace) === Math.min(left.length, right.length)) {
    for (const [index, candidate] of inPlace) take(index, candidate)
    if (pairs.filter((at) => at >= 0).length === Math.min(left.length, right.length)) return pairs
    pairs.fill(-1)
    used.clear()
  }

  const byLook = new Map()
  rights.forEach((entry, index) => { const key = lookOf(entry.stroke); const list = byLook.get(key); if (list) list.push(index); else byLook.set(key, [index]) })
  const candidates = drawingIndex(rights, byLook)
  const edges = []
  const reach = new Array(right.length).fill(0)
  lefts.forEach((entry, index) => {
    const found = candidates(entry).filter((candidate) => sameDrawing(entry, rights[candidate]))
    for (const candidate of found) { edges.push([index, candidate, found.length]); reach[candidate] += 1 }
  })
  // How the pages lie on each other, from strokes that have one candidate; those far from the corner tell it best.
  const alone = edges.filter(([, candidate, count]) => count === 1 && reach[candidate] === 1)
  let open = alone.filter((_edge, at) => at % Math.ceil(alone.length / 400) === 0).map(([index, candidate]) => ({ left: lefts[index], right: rights[candidate] }))
    .sort((one, other) => other.right.x.mean + other.right.y.mean - one.right.x.mean - one.right.y.mean)
  const maps = hints.filter((hint) => hint && hint.w > 0 && hint.h > 0).map((hint) => ({ x: hint.w / frame.w, y: hint.h / frame.h, bx: 0, by: 0 }))
  const page = pageMapOf(open)
  if (page) maps.push(page)
  // One shape again and again: every way a few of them can lie on each other, first those in the order they were drawn, and
  // the counting below decides.
  if (!open.length) for (const [index, candidate] of [...edges].sort((one, other) => one[2] - other[2] || Math.abs(one[0] - one[1]) - Math.abs(other[0] - other[1])).slice(0, 2000)) {
    if (maps.length >= 24) break
    const map = stretchOf(lefts[index], rights[candidate])
    if (!maps.some((known) => Math.abs(known.x - map.x) < 1e-4 && Math.abs(known.y - map.y) < 1e-4 && !known.bx && !known.by)) maps.push(map)
  }
  const single = []
  while (open.length && maps.length + single.length < 40) {
    const map = stretchOf(open[0].left, open[0].right)
    const before = open.length
    open = open.slice(1).filter((match) => missBy(match.left, match.right, map, SHAPE_PX) > 1)
    ;(before - open.length > 1 ? maps : single).push(map)
  }
  // Two letters can look alike, and ruler lines lie at equal distances: the page that explains most strokes comes first.
  // Of two copies the one from before the page grew: a page never gets smaller.
  const known = [{ found: inPlace, shrunk: 0 }, ...maps.map((map) => ({ found: placed(map), shrunk: Math.max(map.x, map.y) > 1 + SAME_SCALE ? 1 : 0 }))]
    .map((item) => ({ ...item, count: covers(item.found) })).sort((one, other) => other.count - one.count || one.shrunk - other.shrunk)
  for (const { found } of known) for (const [index, candidate] of found) take(index, candidate)
  // Then what was moved since, and what only one stroke speaks for.
  const every = [{ x: 1, y: 1, bx: 0, by: 0 }, ...maps, ...single]
  edges.filter(([index, candidate]) => pairs[index] < 0 && !used.has(candidate))
    .map(([index, candidate]) => [index, candidate, every.reduce((least, map) => Math.min(least, missBy(lefts[index], rights[candidate], map, NEAR_PX)), Infinity)])
    .sort((one, other) => one[2] - other[2])
    .forEach(([index, candidate]) => take(index, candidate))
  for (const map of single) {
    if (used.size === right.length || !pairs.includes(-1)) break
    for (const [index, candidate] of placed(map)) take(index, candidate)
  }
  return pairs
}

/** From here on, points were put apart by a stretch and not moved together. */
const STRETCHED_PX = 1.5

/**
 * Which pairs differ only because the page of `left` has grown since `right` was written: every point lies exactly where that
 * puts it, from the top left corner of the paper, and no move explains it. Never the same scale both ways: that is what
 * resizing a selection does. Whatever is not certain is left out: somebody may have moved it. Returns the indices in `matches`.
 */
export const grownPairs = (matches, frame) => {
  const found = new Set()
  const spread = (group, axis) => {
    let [low, high] = [Infinity, -Infinity]
    for (const { left, right } of group) left[axis].values.forEach((value, index) => { const by = value - right[axis].values[index]; low = Math.min(low, by); high = Math.max(high, by) })
    return high - low
  }
  // The room on the left and above can be older than the stroke, or have come since.
  for (const from of [{ ...frame, ox: 0, oy: 0 }, ...(frame.ox || frame.oy ? [frame] : [])]) {
    let open = matches.flatMap(([left, right], index) => (found.has(index) ? [] : [{ index, left: measure(placeStroke(left, from, { ...from, ox: 0, oy: 0 }), frame), right: measure(right, frame) }]))
      // The page can have grown several times. The strokes farthest from the corner tell best how much.
      .sort((one, other) => other.right.y.mean + other.right.x.mean - one.right.y.mean - one.right.x.mean)
    while (open.length) {
      const map = stretchOf(open[0].left, open[0].right)
      const group = open.filter((match, index) => !index || missBy(match.left, match.right, map, SHAPE_PX) <= 1)
      open = open.filter((match) => !group.includes(match))
      const grown = [map.x, map.y].every((scale) => scale > 1 / MAX_STRETCH && scale < 1 + SAME_SCALE) && Math.abs(map.x - map.y) > SAME_SCALE
      if (grown && missBy(group[0].left, group[0].right, map, SHAPE_PX) <= 1 && ['x', 'y'].some((axis) => spread(group, axis) > STRETCHED_PX + 2 * group[0].left[axis].step)) for (const match of group) found.add(match.index)
    }
  }
  return found
}

/** The page grown just enough to hold the strokes. */
export const pageAround = (frame, strokes) => {
  let [left, top, right, bottom] = [0, 0, frame.w, frame.h]
  for (const stroke of strokes) for (const point of stroke.points) {
    left = Math.min(left, point.x * frame.w)
    top = Math.min(top, point.y * frame.h)
    right = Math.max(right, point.x * frame.w)
    bottom = Math.max(bottom, point.y * frame.h)
  }
  if (!left && !top && right === frame.w && bottom === frame.h) return frame
  if (frame.pdf) {
    // The page column stays in the middle, and there is no paper above the first page.
    const w = Math.ceil(frame.w + 2 * Math.max(-left, right - frame.w))
    return { w, h: Math.ceil(bottom), ox: (w - frame.pdf[0]) / 2, oy: 0, pdf: frame.pdf }
  }
  const [padX, padY] = [Math.ceil(-left), Math.ceil(-top)]
  return { w: Math.ceil(right) + padX, h: Math.ceil(bottom) + padY, ox: frame.ox + padX, oy: frame.oy + padY }
}

/** The page box of a saved ink page; for a PDF note with the place of its page column. Null when the page does not say it. */
export const pageFrameOf = (ink) => {
  const frame = frameOf(ink)
  return frame && ink.pdfLayout ? pdfFrame(frame, ink.pdfLayout) : frame
}
