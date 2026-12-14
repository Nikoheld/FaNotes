import type { StrokePoint } from '../../../src/types'
import type { PaperStyle } from '../types'
import { fairStroke } from './inkFair'
import { groupTouching } from './inkContacts'
import { guardStrong } from './inkStrongGuard'

/**
 * Optional handwriting beautifier. Pure geometry, no DOM.
 *
 * Two gentle passes over freshly written text:
 *  1. shape-preserving smoothing of every stroke (corners, ends and dots stay),
 *  2. per-line normalisation: baseline slant, baseline-to-paper-line snap and
 *     a small nudge of letter height towards the line's median.
 * The strong level adds a third pass per line (steadier baseline and x-height,
 * one slant, even spacing within a word) and smooths and evens the widths more.
 * Everything is bounded, and anything that does not look like plain handwriting
 * (drawings, shapes, highlighter, math stamps, long lines) is left alone.
 */

export type BeautifyStrength = 'subtle' | 'medium' | 'strong'

export type BeautifyStroke = {
  points: StrokePoint[]
  pressureEnabled?: boolean
  purpose?: string
  brush?: string
  colorEffect?: string
  opacity?: number
  figureId?: unknown
  symbolId?: unknown
  graphExpression?: unknown
  figurePaths?: unknown
  graphPaths?: unknown
  synthesis?: unknown
}

export type BeautifyOptions = {
  /** Page size in page units; point coordinates are 0..1 of these. */
  pageWidth: number
  pageHeight: number
  strength: BeautifyStrength
  /** Paper line spacing in page units, or null when the paper has no rows to snap to. */
  paperStep: number | null
}

const A4_WIDTH_MM = 210
/** Smoothing never moves ink further than this (at medium strength). */
export const BEAUTIFY_MAX_SMOOTH_MM = 0.6
/** How far the strong level may move a sample when it fairs a stroke. */
export const BEAUTIFY_STRONG_FAIR_MM = 1.1
const CORNER_RAD = (50 * Math.PI) / 180

/** An unknown value (a newer or older settings file) is the gentlest level. */
export const normalizeBeautifyStrength = (value: unknown): BeautifyStrength => (value === 'medium' || value === 'strong' ? value : 'subtle')

const factor = (strength: BeautifyStrength) => (strength === 'strong' ? 1.8 : strength === 'medium' ? 1 : 0.5)

/** Row spacing of the paper styles that have text rows, in page units. */
export const beautifyPaperStep = (style: PaperStyle, squareMm: number, pageWidth: number): number | null => {
  let mm: number
  if (style === 'lines' || style === 'dots') mm = 7.5
  else if (style === 'squares') mm = squareMm > 0 ? squareMm : 5
  else if (style === 'grid') mm = squareMm > 0 ? squareMm : 7.5
  else return null
  return Math.max(2, Math.round((pageWidth * mm) / A4_WIDTH_MM))
}

export const isBeautifyCandidate = (stroke: BeautifyStroke) => (
  stroke.purpose !== 'art'
  && (stroke.brush === undefined || stroke.brush === 'fineliner')
  && (stroke.colorEffect === undefined || stroke.colorEffect === 'solid')
  && (stroke.opacity === undefined || stroke.opacity >= 0.99)
  && stroke.figureId === undefined
  && stroke.symbolId === undefined
  && stroke.graphExpression === undefined
  && stroke.figurePaths === undefined
  && stroke.graphPaths === undefined
  && stroke.synthesis === undefined
  && stroke.points.length > 0
)

type Box = { x0: number; y0: number; x1: number; y1: number }

const boxOf = (points: readonly StrokePoint[], w: number, h: number): Box => {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of points) {
    const x = p.x * w
    const y = p.y * h
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  return { x0, y0, x1, y1 }
}

const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value))

/**
 * Curvature-aware smoothing. Corners (turn > 50 degrees), the first and last
 * samples and tiny strokes (dots, ticks) are kept; the smoothing fades in away
 * from them. The result never strays further than `maxMm * strength` from the
 * original, and pressure is smoothed with the same fade.
 */
export const smoothStrokePoints = (
  points: readonly StrokePoint[],
  pageWidth: number,
  pageHeight: number,
  strength: BeautifyStrength,
  pressure = true,
  /** Height of the letters of this line in page pixels (the strong level fairs in steps of a twelfth of it). */
  letterPx = 3.5 * (pageWidth / A4_WIDTH_MM),
): StrokePoint[] => {
  const n = points.length
  if (n < 6) return points.slice()
  const mm = pageWidth / A4_WIDTH_MM
  // Strong smooths like medium; what it adds is the evening of baseline, slant and spacing (measured: more smoothing cost recognition).
  const s = strength === 'strong' ? 1 : factor(strength)
  const xs = points.map((p) => p.x * pageWidth)
  const ys = points.map((p) => p.y * pageHeight)
  let length = 0
  for (let i = 1; i < n; i += 1) length += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  if (length < 1.5 * mm) return points.slice()

  // Corner detection with an arm of at least ~0.4 mm so jitter does not count.
  const minArm = 0.4 * mm
  const corner = new Array<boolean>(n).fill(false)
  for (let i = 1; i < n - 1; i += 1) {
    let a = i - 1
    while (a > 0 && Math.hypot(xs[i] - xs[a], ys[i] - ys[a]) < minArm) a -= 1
    let b = i + 1
    while (b < n - 1 && Math.hypot(xs[b] - xs[i], ys[b] - ys[i]) < minArm) b += 1
    const ux = xs[i] - xs[a]
    const uy = ys[i] - ys[a]
    const vx = xs[b] - xs[i]
    const vy = ys[b] - ys[i]
    if (!(ux || uy) || !(vx || vy)) continue
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy))
    if (turn > CORNER_RAD) corner[i] = true
  }
  // Fade factor: 0 at a corner or an end, 1 three samples away.
  const fade = new Array<number>(n).fill(1)
  let last = -100
  for (let i = 0; i < n; i += 1) {
    if (corner[i] || i === 0) last = i
    fade[i] = Math.min(fade[i], Math.min(1, (i - last) / 3))
  }
  last = 1000 + n
  for (let i = n - 1; i >= 0; i -= 1) {
    if (corner[i] || i === n - 1) last = i
    fade[i] = Math.min(fade[i], Math.min(1, (last - i) / 3))
  }

  const alpha = Math.min(0.9, 0.35 + 0.35 * s)
  // The strong level fairs the stroke between its real corners (lib/inkFair.ts); the others smooth as before.
  const fair = strength === 'strong' ? fairStroke(xs, ys, mm, letterPx) : null
  let cx = fair ? fair.x : xs
  let cy = fair ? fair.y : ys
  for (let pass = 0; pass < (fair ? 0 : strength === 'strong' ? 3 : 2); pass += 1) {
    const nx = cx.slice()
    const ny = cy.slice()
    for (let i = 1; i < n - 1; i += 1) {
      const wgt = fade[i] * alpha
      if (wgt <= 0) continue
      const lo = Math.max(0, i - 2)
      const hi = Math.min(n - 1, i + 2)
      let sx = 0
      let sy = 0
      let sw = 0
      for (let j = lo; j <= hi; j += 1) {
        const k = j === i ? 2 : 1
        sx += cx[j] * k
        sy += cy[j] * k
        sw += k
      }
      nx[i] = cx[i] + wgt * (sx / sw - cx[i])
      ny[i] = cy[i] + wgt * (sy / sw - cy[i])
    }
    cx = nx
    cy = ny
  }
  const bound = fair ? BEAUTIFY_STRONG_FAIR_MM * mm : BEAUTIFY_MAX_SMOOTH_MM * mm * s
  // Smoothing pulls a round letter in. The strong level gives the smoothed stroke its written size back.
  if (strength === 'strong' && !fair) {
    const extent = (a: number[]) => ({ lo: Math.min(...a), hi: Math.max(...a) })
    const grow = (src: number[], dst: number[]) => {
      const o = extent(src)
      const q = extent(dst)
      const k = q.hi - q.lo > 1e-6 ? Math.min(1.15, Math.max(1, (o.hi - o.lo) / (q.hi - q.lo))) : 1
      const mid = (q.hi + q.lo) / 2
      for (let i = 0; i < dst.length; i += 1) dst[i] = mid + (dst[i] - mid) * k
    }
    grow(xs, cx)
    grow(ys, cy)
  }
  const pr = points.map((p) => p.pressure)
  const smoothPressure = pressure && points.some((p) => p.pointerType === 'pen')
  return points.map((p, i) => {
    let dx = cx[i] - xs[i]
    let dy = cy[i] - ys[i]
    const d = Math.hypot(dx, dy)
    if (d > bound) {
      dx *= bound / d
      dy *= bound / d
    }
    let pressureOut = p.pressure
    if (smoothPressure && fade[i] > 0 && i > 0 && i < n - 1) {
      const avg = (pr[Math.max(0, i - 2)] + pr[i - 1] + 2 * pr[i] + pr[i + 1] + pr[Math.min(n - 1, i + 2)]) / 6
      pressureOut = clamp(pr[i] + Math.min(0.95, 0.6 * s) * (avg - pr[i]), 0, 1)
      // Strong evens the width more (the width follows the pressure).
      const swing = strength === 'strong' ? 0.2 : 0.08
      pressureOut = clamp(pressureOut, pr[i] - swing, pr[i] + swing)
    }
    return { ...p, x: (xs[i] + dx) / pageWidth, y: (ys[i] + dy) / pageHeight, pressure: pressureOut }
  })
}

type LineEntry = { index: number; box: Box }

/** Rows of strokes: a stroke joins the row whose vertical extent it overlaps most. */
const groupRows = (entries: LineEntry[]): LineEntry[][] => {
  const rows: { items: LineEntry[]; y0: number; y1: number }[] = []
  for (const entry of [...entries].sort((a, b) => (a.box.y0 + a.box.y1) - (b.box.y0 + b.box.y1))) {
    const h = Math.max(1e-6, entry.box.y1 - entry.box.y0)
    let best: (typeof rows)[number] | null = null
    let bestOverlap = 0
    for (const row of rows) {
      const overlap = Math.min(row.y1, entry.box.y1) - Math.max(row.y0, entry.box.y0)
      const ratio = overlap / Math.min(h, row.y1 - row.y0 || h)
      if (ratio > 0.5 && overlap > bestOverlap) {
        best = row
        bestOverlap = overlap
      }
    }
    if (best) {
      best.items.push(entry)
      best.y0 = Math.min(best.y0, entry.box.y0)
      best.y1 = Math.max(best.y1, entry.box.y1)
    } else rows.push({ items: [entry], y0: entry.box.y0, y1: entry.box.y1 })
  }
  return rows.map((row) => row.items)
}

const theilSenSlope = (xs: number[], ys: number[]) => {
  const slopes: number[] = []
  for (let i = 0; i < xs.length; i += 1) {
    for (let j = i + 1; j < xs.length; j += 1) {
      const dx = xs[j] - xs[i]
      if (Math.abs(dx) > 1e-6) slopes.push((ys[j] - ys[i]) / dx)
    }
  }
  return median(slopes)
}


const weightedMedian = (items: { v: number; w: number }[]) => {
  const sorted = [...items].sort((a, b) => a.v - b.v)
  const total = sorted.reduce((sum, item) => sum + item.w, 0)
  let acc = 0
  for (const item of sorted) {
    acc += item.w
    if (acc >= total / 2) return item.v
  }
  return 0
}

/** Slant of a letter as dx per unit of height (positive leans right), from its steep parts; null without a stem. */
const strokeSlant = (strokesPts: readonly (readonly StrokePoint[])[], W: number, H: number, medH: number): number | null => {
  const items: { v: number; w: number }[] = []
  let weight = 0
  for (const pts of strokesPts) {
    for (let i = 1; i < pts.length; i += 1) {
      const dx = (pts[i].x - pts[i - 1].x) * W
      const dy = (pts[i].y - pts[i - 1].y) * H
      if (Math.abs(dy) < 0.02 * medH || Math.abs(dy) < Math.abs(dx)) continue
      items.push({ v: -dx / dy, w: Math.abs(dy) })
      weight += Math.abs(dy)
    }
  }
  return weight >= 0.5 * medH ? weightedMedian(items) : null
}

/**
 * Third pass of the strong level, on one row of plain writing: a steadier
 * baseline and x-height (each letter is pulled to the row's baseline), one
 * slant for all letters, and even gaps between the letters of a word. Letters
 * are only nudged, never redrawn, and nothing moves further than `maxMove`
 * from where it was written.
 */
const evenOutRow = (
  row: LineEntry[],
  core: LineEntry[],
  current: Map<number, StrokePoint[]>,
  strokes: readonly BeautifyStroke[],
  W: number,
  H: number,
  mm: number,
  medH: number,
  maxMove: number,
) => {
  type Unit = { indexes: number[]; box: Box; followers: number[]; box0: Box; descender: boolean }
  const boxOfIndexes = (indexes: number[]): Box => boxOf(indexes.flatMap((index) => current.get(index)!), W, H)
  const editAll = (unit: Unit, fn: (x: number, y: number) => { x: number; y: number }) => editUnit([...unit.indexes, ...unit.followers], fn)
  const editUnit = (indexes: number[], fn: (x: number, y: number) => { x: number; y: number }) => {
    for (const index of indexes) {
      current.set(index, current.get(index)!.map((p) => {
        const q = fn(p.x * W, p.y * H)
        return { ...p, x: q.x / W, y: q.y / H }
      }))
    }
  }

  // Strokes that touch or cross belong together (the bar of an H, the stem and bar of a t, the pieces of a joined word): one unit,
  // moved as one piece in every step, so no touch is opened and none is made.
  const reach = 0.15 * medH
  const coreIndexes = new Set(core.map((e) => e.index))
  const pagePoints = (index: number) => current.get(index)!.map((p) => ({ x: p.x * W, y: p.y * H }))
  const groups = groupTouching(row.map((e) => pagePoints(e.index)), reach)
  const units: Unit[] = []
  const loose: number[] = []
  for (const group of groups) {
    const indexes = group.map((g) => row[g].index)
    if (indexes.some((index) => coreIndexes.has(index))) {
      const box = boxOfIndexes(indexes)
      units.push({ indexes, box, followers: [], box0: box, descender: false })
    } else loose.push(...indexes)
  }
  // A small stroke that touches nothing (dot, accent, a bar with a gap) goes with the unit it sits on; one that spans two units
  // (the bar of an H whose stems are separate strokes) joins them.
  const grow = 0.3 * medH
  const near = (unit: Unit, b: Box) => unit.box.x0 - grow <= b.x1 && b.x0 <= unit.box.x1 + grow && unit.box.y0 - grow <= b.y1 && b.y0 <= unit.box.y1 + grow
  const center = (box: Box) => (box.x0 + box.x1) / 2
  for (const index of loose) {
    const b = boxOfIndexes([index])
    const hit = units.filter((unit) => near(unit, b))
    if (hit.length >= 2) {
      const first = hit[0]
      for (const other of hit.slice(1)) {
        first.indexes.push(...other.indexes)
        first.followers.push(...other.followers)
        units.splice(units.indexOf(other), 1)
      }
      first.indexes.push(index)
      first.box = boxOfIndexes(first.indexes)
      first.box0 = first.box
      continue
    }
    let best: Unit | null = hit[0] ?? null
    if (!best) {
      let bestDist = Infinity
      for (const unit of units) {
        const d = Math.abs(center(unit.box) - center(b))
        if (d < bestDist) { best = unit; bestDist = d }
      }
      if (bestDist > 1.2 * medH) best = null
    }
    if (best) best.followers.push(index)
  }
  // A unit as wide as a whole word (joined writing) is moved as one piece and not evened out inside.
  const refresh = () => units.forEach((unit) => { unit.box = boxOfIndexes(unit.indexes) })
  const centerOf = (unit: Unit) => (unit.box.x0 + unit.box.x1) / 2

  // 1. Baseline: a unit that sits on the line comes to the line's fitted baseline.
  if (units.length >= 3) {
    const centers = units.map(centerOf)
    const bottoms = units.map((unit) => unit.box.y1)
    const slope = theilSenSlope(centers, bottoms)
    const intercept = median(bottoms.map((b, i) => b - slope * centers[i]))
    units.forEach((unit, i) => {
      const off = intercept + slope * centers[i] - unit.box.y1
      // A descender (bottom well under the baseline) is left alone, and so is a letter far off the line.
      if (-off > 0.3 * medH) { unit.descender = true; return }
      if (Math.abs(off) > 0.5 * medH) return
      const dy = clamp(off * 0.85, -0.16 * medH, 0.16 * medH)
      if (Math.abs(dy) > 1e-6) editAll(unit, (x, y) => ({ x, y: y + dy }))
    })
    refresh()
  }

  // 1b. Heights: the small letters come to the row's x-height, the tall ones (ascenders, capitals) to the row's ascender height.
  const unitHeight = (unit: Unit) => unit.box.y1 - unit.box.y0
  const sized = units.filter((unit) => !unit.descender && unit.box.x1 - unit.box.x0 <= 1.5 * medH)
  if (sized.length >= 4) {
    const heights = sized.map(unitHeight).sort((a, b) => a - b)
    const lower = heights.slice(0, Math.max(2, Math.ceil(heights.length * 0.6)))
    const xHeight = median(lower)
    const tall = heights.filter((h) => h > 1.45 * xHeight)
    const tallHeight = tall.length >= 2 ? median(tall) : 0
    for (const unit of sized) {
      const h = unitHeight(unit)
      const target = h > 1.45 * xHeight ? tallHeight : xHeight
      if (!target || h < 0.45 * xHeight) continue
      const k = 1 + clamp(target / h - 1, -0.12, 0.12) * 0.9
      if (Math.abs(k - 1) < 1e-3) continue
      const before = unit.box
      const cx = (before.x0 + before.x1) / 2
      // The height changes fully, the width only a little (a taller letter does not grow into its neighbours).
      editAll(unit, (x, y) => ({ x: cx + (x - cx) * (1 + (k - 1) * 0.35), y: before.y1 + (y - before.y1) * k }))
    }
    refresh()
  }

  // 2. Slant: every unit with a stem leans like the row's typical letter.
  const slants = units.map((unit) => strokeSlant(unit.indexes.map((index) => current.get(index)!), W, H, medH))
  const known = slants.filter((v): v is number => v !== null)
  if (known.length >= 3) {
    const target = median(known)
    units.forEach((unit, i) => {
      const own = slants[i]
      if (own === null || unit.box.x1 - unit.box.x0 > 3.2 * medH) return
      const k = clamp((target - own) * 0.9, -0.3, 0.3)
      if (Math.abs(k) < 1e-4) return
      const before = unit.box
      editAll(unit, (x, y) => ({ x: x + k * (before.y1 - y), y }))
      // Keep the unit's centre where it was.
      const after = boxOfIndexes(unit.indexes)
      const shiftX = (before.x0 + before.x1) / 2 - (after.x0 + after.x1) / 2
      if (Math.abs(shiftX) > 1e-6) editAll(unit, (x, y) => ({ x: x + shiftX, y }))
    })
    refresh()
  }

  // 3. Spacing: within a word the gaps between the units approach their median.
  const order = [...units].sort((a, b) => a.box.x0 - b.box.x0)
  const shiftOf = new Map<Unit, number>()
  let word: Unit[] = []
  const closeWord = () => {
    if (word.length >= 3 && word.every((unit) => unit.box.x1 - unit.box.x0 <= 2.2 * medH)) {
      const gaps = word.slice(1).map((unit, i) => unit.box.x0 - word[i].box.x1)
      // Letters that touch are not pulled apart or together.
      if (gaps.some((g) => g < 0.03 * medH)) { word = []; return }
      const target = median(gaps)
      let acc = 0
      const shifts = [0]
      gaps.forEach((g) => {
        acc += clamp((target - g) * 0.8, -0.25 * medH, 0.25 * medH)
        shifts.push(acc)
      })
      const mean = shifts.reduce((a, b) => a + b, 0) / shifts.length
      word.forEach((unit, i) => shiftOf.set(unit, shifts[i] - mean))
    }
    word = []
  }
  for (const unit of order) {
    const prev = word[word.length - 1]
    // A gap this wide may be a word space: never touched.
    if (prev && unit.box.x0 - prev.box.x1 > 0.3 * medH) closeWord()
    word.push(unit)
  }
  closeWord()
  if (shiftOf.size) {
    for (const [unit, dx] of shiftOf) {
      if (Math.abs(dx) > 1e-6) editAll(unit, (x, y) => ({ x: x + dx, y }))
    }
  }

  // 3b. Straight parts: a stem leans like the row's letters, a bar lies level (a whole stroke that is nearly straight is turned about
  // the point where it meets another stroke, or about its middle).
  {
    const targetLean = known.length >= 3 ? Math.atan(median(known)) : 0
    const maxTurn = (14 * Math.PI) / 180
    for (const e of row) {
      const pts = current.get(e.index)!
      if (pts.length < 4) continue
      const a = pts[0]
      const b = pts[pts.length - 1]
      const chord = Math.hypot((b.x - a.x) * W, (b.y - a.y) * H)
      if (chord < 0.9 * medH) continue
      const ux = ((b.x - a.x) * W) / chord
      const uy = ((b.y - a.y) * H) / chord
      let dev = 0
      for (const p of pts) dev = Math.max(dev, Math.abs((p.x - a.x) * W * uy - (p.y - a.y) * H * ux))
      if (dev > 0.04 * chord) continue
      const vert = uy < 0 ? { x: ux, y: uy } : { x: -ux, y: -uy }
      const fromVertical = Math.atan2(vert.x, -vert.y)
      const bar = ux >= 0 ? { x: ux, y: uy } : { x: -ux, y: -uy }
      const fromHorizontal = Math.atan2(bar.y, bar.x)
      let turn = 0
      const stem = Math.abs(fromVertical) <= (30 * Math.PI) / 180
      if (stem) turn = targetLean - fromVertical
      else if (Math.abs(fromHorizontal) <= (20 * Math.PI) / 180) turn = -fromHorizontal
      else continue
      turn = clamp(turn * 0.9, -maxTurn, maxTurn)
      if (Math.abs(turn) < 0.003) continue
      // Where this stroke meets the others.
      const contacts: { x: number; y: number }[] = []
      const near = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot((p.x - q.x) * W, (p.y - q.y) * H) <= reach
      for (const other of row) {
        if (other.index === e.index) continue
        const op = current.get(other.index)!
        for (const end of [a, b]) if (op.some((q) => near(end, q))) contacts.push(end)
        for (const end of [op[0], op[op.length - 1]]) { const hit = pts.find((q) => near(end, q)); if (hit) contacts.push(hit) }
      }
      const lowerEnd = a.y > b.y ? a : b
      const pivot = contacts.length ? contacts[0] : stem ? lowerEnd : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      if (contacts.some((c) => !near(c, pivot))) continue
      const cos = Math.cos(turn)
      const sin = Math.sin(turn)
      current.set(e.index, pts.map((p) => {
        const dx = (p.x - pivot.x) * W
        const dy = (p.y - pivot.y) * H
        return { ...p, x: pivot.x + (dx * cos - dy * sin) / W, y: pivot.y + (dx * sin + dy * cos) / H }
      }))
    }
    refresh()
  }

  // Nothing may run into a neighbour: two letters side by side never overlap more than they did when written (or than a hair's width).
  {
    const sorted = [...units].sort((a, b) => a.box0.x0 - b.box0.x0)
    for (let j = 1; j < sorted.length; j += 1) {
      refresh()
      const unit = sorted[j]
      let push = 0
      for (let i = Math.max(0, j - 3); i < j; i += 1) {
        const prev = sorted[i]
        const side = Math.min(unit.box.y1, prev.box.y1) - Math.max(unit.box.y0, prev.box.y0) > 0.2 * medH
        if (!side) continue
        const oldGap = unit.box0.x0 - prev.box0.x1
        const gap = unit.box.x0 - prev.box.x1
        const need = Math.min(oldGap, 0.1 * medH)
        if (gap < need) push = Math.max(push, need - gap)
      }
      if (push > 1e-6) editAll(unit, (x, y) => ({ x: x + Math.min(push, 0.5 * medH), y }))
    }
  }

  // 4. Nothing strays further than maxMove (plus the smoothing) from what was written.
  const bound = maxMove + BEAUTIFY_MAX_SMOOTH_MM * mm * 1.8
  for (const e of row) {
    const now = current.get(e.index)!
    const old = strokes[e.index].points
    let worst = 0
    now.forEach((p, i) => { worst = Math.max(worst, Math.hypot((p.x - old[i].x) * W, (p.y - old[i].y) * H)) })
    if (worst > bound) {
      const k = bound / worst
      current.set(e.index, now.map((p, i) => ({ ...p, x: old[i].x + (p.x - old[i].x) * k, y: old[i].y + (p.y - old[i].y) * k })))
    }
  }
}

export type BeautifyResult = {
  /** Same length as the input: new points for a changed stroke, null when untouched. */
  points: (StrokePoint[] | null)[]
  changed: number
}

/**
 * Beautify `strokes` (the freshly written ones). Pure: returns new point
 * arrays and never mutates the input.
 */
export const beautifyInk = (strokes: readonly BeautifyStroke[], options: BeautifyOptions): BeautifyResult => {
  const { pageWidth: W, pageHeight: H, strength } = options
  const s = factor(strength)
  const mm = W / A4_WIDTH_MM
  const out: (StrokePoint[] | null)[] = strokes.map(() => null)
  let medium: BeautifyResult | undefined
  const candidates: LineEntry[] = []
  strokes.forEach((stroke, index) => {
    if (!isBeautifyCandidate(stroke)) return
    const box = boxOf(stroke.points, W, H)
    // A long or tall single stroke is a drawing, a frame or an underline, not a letter.
    if (box.y1 - box.y0 > 16 * mm || box.x1 - box.x0 > 40 * mm) return
    candidates.push({ index, box })
  })

  for (const row of groupRows(candidates)) {
    const box: Box = {
      x0: Math.min(...row.map((e) => e.box.x0)),
      y0: Math.min(...row.map((e) => e.box.y0)),
      x1: Math.max(...row.map((e) => e.box.x1)),
      y1: Math.max(...row.map((e) => e.box.y1)),
    }
    const rowHeight = box.y1 - box.y0
    const heights = row.map((e) => e.box.y1 - e.box.y0)
    const medH = median(heights)
    // Plain writing: modest height, visible letters. Anything else is ambiguous.
    if (rowHeight > 16 * mm || medH < 1.2 * mm || medH > 9 * mm) continue
    const smoothed = new Map<number, StrokePoint[]>()
    for (const e of row) {
      const stroke = strokes[e.index]
      smoothed.set(e.index, smoothStrokePoints(stroke.points, W, H, strength, stroke.pressureEnabled !== false, medH))
    }
    const current = new Map(smoothed)

    // Normalisation needs enough letters to know where the baseline is.
    const core = row.filter((e) => (e.box.y1 - e.box.y0) >= 0.45 * medH && (e.box.x1 - e.box.x0) < 30 * mm)
    if (core.length >= 3 && box.x1 - box.x0 >= 8 * mm) {
      const lineHeight = options.paperStep ?? medH * 1.6
      const maxMove = (strength === 'strong' ? 0.4 : 0.25) * lineHeight
      const centers = core.map((e) => (e.box.x0 + e.box.x1) / 2)
      const bottoms = core.map((e) => e.box.y1)
      const spanX = Math.max(...centers) - Math.min(...centers)
      let angle = 0
      let pivotX = (box.x0 + box.x1) / 2
      let baselineAtPivot = median(bottoms)
      if (spanX >= 12 * mm) {
        const slope = theilSenSlope(centers, bottoms)
        const intercept = median(bottoms.map((b, i) => b - slope * centers[i]))
        const residual = median(bottoms.map((b, i) => Math.abs(b - (intercept + slope * centers[i]))))
        // A scattered baseline (descenders everywhere, a curve) is ambiguous.
        if (residual <= 0.25 * medH) {
          const maxAngle = (3 * Math.PI / 180) * s
          const raw = Math.atan(slope)
          if (Math.abs(raw) >= (0.4 * Math.PI) / 180) angle = clamp(raw, -maxAngle, maxAngle)
          pivotX = (box.x0 + box.x1) / 2
          baselineAtPivot = intercept + slope * pivotX
        }
      }
      const cos = Math.cos(-angle)
      const sin = Math.sin(-angle)
      // Baseline after the rotation (rotation about (pivotX, baselineAtPivot) keeps it there).
      let shift = 0
      if (options.paperStep) {
        const step = options.paperStep
        const target = Math.round(baselineAtPivot / step) * step
        const distance = target - baselineAtPivot
        if (target > 0 && Math.abs(distance) <= 0.25 * step * (0.6 + 0.4 * s)) shift = distance
      }
      const scaleLimit = 0.04 * s
      const coreSet = new Set(core.map((e) => e.index))
      for (const e of row) {
        const pts = current.get(e.index)!
        const h = e.box.y1 - e.box.y0
        const ratio = h / medH
        let scale = 1
        if (strength !== 'strong' && coreSet.has(e.index) && ratio >= 0.7 && ratio <= 1.4) scale = 1 + clamp((1 / ratio - 1) * 0.4, -scaleLimit, scaleLimit)
        const anchorX = (e.box.x0 + e.box.x1) / 2
        const anchorY = e.box.y1
        // Anchor after rotation.
        const ax = pivotX + (anchorX - pivotX) * cos - (anchorY - baselineAtPivot) * sin
        const ay = baselineAtPivot + (anchorX - pivotX) * sin + (anchorY - baselineAtPivot) * cos
        let transformed = pts.map((p) => {
          const x = p.x * W
          const y = p.y * H
          const rx = pivotX + (x - pivotX) * cos - (y - baselineAtPivot) * sin
          const ry = baselineAtPivot + (x - pivotX) * sin + (y - baselineAtPivot) * cos
          return { x: ax + (rx - ax) * scale, y: ay + (ry - ay) * scale + shift }
        })
        // Bound the line-level movement (relative to the unsmoothed original).
        let worst = 0
        transformed.forEach((q, i) => {
          const o = strokes[e.index].points[i]
          worst = Math.max(worst, Math.hypot(q.x - o.x * W, q.y - o.y * H))
        })
        if (worst > maxMove + BEAUTIFY_MAX_SMOOTH_MM * mm) {
          const k = (maxMove + BEAUTIFY_MAX_SMOOTH_MM * mm) / worst
          transformed = transformed.map((q, i) => {
            const o = strokes[e.index].points[i]
            return { x: o.x * W + (q.x - o.x * W) * k, y: o.y * H + (q.y - o.y * H) * k }
          })
        }
        current.set(e.index, pts.map((p, i) => ({ ...p, x: transformed[i].x / W, y: transformed[i].y / H })))
      }
      if (strength === 'strong') {
        evenOutRow(row, core, current, strokes, W, H, mm, medH, maxMove)
        // The safety net: a unit that got worse falls back to the medium result (or the written one).
        medium ??= beautifyInk(strokes, { ...options, strength: 'medium' })
        const px = (pts: readonly StrokePoint[]) => pts.map((p) => ({ x: p.x * W, y: p.y * H }))
        const rawPx = row.map((e) => px(strokes[e.index].points))
        const strongPx = row.map((e) => px(current.get(e.index)!))
        const mediumPx = row.map((e) => px(medium!.points[e.index] ?? strokes[e.index].points))
        const guarded = guardStrong(rawPx, strongPx, mediumPx, medH, mm)
        row.forEach((e, i) => {
          if (guarded.level[i] === 'strong') return
          const source = guarded.level[i] === 'medium' ? (medium!.points[e.index] ?? strokes[e.index].points) : strokes[e.index].points
          current.set(e.index, source.map((p) => ({ ...p })))
        })
      }
    }
    current.forEach((pts, index) => {
      const old = strokes[index].points
      let moved = false
      for (let i = 0; i < pts.length; i += 1) {
        if (Math.abs(pts[i].x - old[i].x) > 1e-9 || Math.abs(pts[i].y - old[i].y) > 1e-9 || pts[i].pressure !== old[i].pressure) { moved = true; break }
      }
      if (moved) out[index] = pts
    })
  }
  return { points: out, changed: out.filter(Boolean).length }
}

/** Linear blend of two point lists of equal length, for the short settle animation. */
export const blendStrokePoints = (from: readonly StrokePoint[], to: readonly StrokePoint[], t: number): StrokePoint[] => (
  to.map((p, i) => {
    const a = from[i] ?? p
    return { ...p, x: a.x + (p.x - a.x) * t, y: a.y + (p.y - a.y) * t, pressure: a.pressure + (p.pressure - a.pressure) * t }
  })
)
