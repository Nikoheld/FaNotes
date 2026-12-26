import type { StrokePoint } from '../../../src/types'

export type SnappableStroke = {
  points: StrokePoint[]
  baseWidth: number
  pressureEnabled: boolean
  color: string
  purpose?: 'handwriting' | 'art'
  brush?: string
  colorEffect?: string
  opacity?: number
  textureSeed?: number
  symbolId?: string
  symbolRotation?: number
}

export type ShapeSnapKind = 'line' | 'circle' | 'ellipse' | 'triangle' | 'square' | 'rectangle'

export type ShapeSnapResult = {
  kind: ShapeSnapKind
  stroke: SnappableStroke
  confidence: number
}

export const SHAPE_SNAP_LABEL: Record<ShapeSnapKind, string> = {
  line: 'Linie',
  circle: 'Kreis',
  ellipse: 'Ellipse',
  triangle: 'Dreieck',
  square: 'Quadrat',
  rectangle: 'Rechteck',
}

/**
 * Handwriting, the marker and the highlighter get shape correction. Other art
 * brushes (pencil, paintbrush, …) are drawings and must not be replaced by a
 * snapped figure when the user pauses while turning.
 */
export const inkStrokeAllowsShapeSnap = <T extends { purpose?: string; symbolId?: string; brush?: string }>(
  stroke: T | null | undefined,
): stroke is T => stroke != null && !stroke.symbolId
  && (stroke.purpose !== 'art' || stroke.brush === 'marker' || stroke.brush === 'highlighter')

/**
 * After a hold replaces the live stroke with a clean figure, the pen is still
 * down. Further samples — a wobble, a new direction, or the small move on
 * lift — must not extend that figure or resume freehand. The next pen-down
 * starts a new stroke.
 */
export const shapeSnapAllowsLiveSample = (snapped: boolean): boolean => !snapped

export const SHAPE_SNAP_SENSITIVITY_DEFAULT = 50

export const clampShapeSnapSensitivity = (value: number) => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return SHAPE_SNAP_SENSITIVITY_DEFAULT
  return Math.min(100, Math.max(0, Math.round(numeric)))
}

const lerp = (from: number, to: number, amount: number) => from + (to - from) * amount

/** Two straight pieces through the slider's ends and its middle (50). */
const curve = (low: number, mid: number, high: number, t: number) => (
  t <= 0.5 ? lerp(low, mid, t * 2) : lerp(mid, high, (t - 0.5) * 2)
)

/**
 * Tilt below which a straightened line becomes exactly horizontal or vertical,
 * at the top of the slider. A quick hand line aimed at an axis misses it by a
 * few degrees (more when it is short), and about one in ten of them missed the
 * old 4 degrees (modelled in scripts/check-axis-snap.mjs), while a line meant
 * to be slanted is 12 degrees or more. A slant below
 * the limit stays possible: draw it without the hold, or after the hold drag
 * the end out of the axis and back to the angle wanted (the line follows the
 * pen, see lineFollow.ts).
 */
export const AXIS_SNAP_MAX_DEG = 9
/** The same limit at the low and middle slider position. */
export const AXIS_SNAP_MIN_DEG = 5
export const AXIS_SNAP_MID_DEG = 8

/**
 * 0 = nur sehr klare Figuren, 50 = bisheriges Verhalten, 100 = auch grob
 * gezeichnete Figuren. Above 50 the tolerances widen much more than before:
 * at max a quickly drawn, wobbly figure is enough.
 */
export const shapeSnapProfile = (sensitivity = SHAPE_SNAP_SENSITIVITY_DEFAULT) => {
  const t = clampShapeSnapSensitivity(sensitivity) / 100
  return {
    minConfidence: curve(0.88, 0.72, 0.4, t),
    dwellMs: Math.round(lerp(1_100, 300, t)),
    hintMs: Math.round(lerp(400, 120, t)),
    axisSnapRad: curve(AXIS_SNAP_MIN_DEG, AXIS_SNAP_MID_DEG, AXIS_SNAP_MAX_DEG, t) * Math.PI / 180,
    loosen: curve(0.76, 1, 1.75, t),
    // Two samples are a segment. A higher minimum dropped short lines.
    minPoints: 2,
    ambiguity: curve(0.08, 0.05, 0.02, t),
  }
}

/** Default confidence at sensitivity 50 — letters and scribbles stay freehand. */
export const SHAPE_SNAP_MIN_CONFIDENCE = shapeSnapProfile(SHAPE_SNAP_SENSITIVITY_DEFAULT).minConfidence

type Phys = {
  x: number
  y: number
  t: number
  pressure: number
  tiltX: number
  tiltY: number
  pointerType: string
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
const hypot = Math.hypot

const physical = (points: StrokePoint[], sourceWidth: number, sourceHeight: number): Phys[] => (
  points.map((point) => ({
    x: point.x * sourceWidth,
    y: point.y * sourceHeight,
    t: point.t,
    pressure: point.pressure,
    tiltX: point.tiltX,
    tiltY: point.tiltY,
    pointerType: point.pointerType,
  }))
)

const pathLength = (pts: Array<{ x: number; y: number }>) => {
  let length = 0
  for (let index = 1; index < pts.length; index += 1) {
    length += hypot(pts[index].x - pts[index - 1].x, pts[index].y - pts[index - 1].y)
  }
  return length
}

const bboxOf = (pts: Array<{ x: number; y: number }>) => {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const point of pts) {
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }
  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY }
}

const centroidOf = (pts: Array<{ x: number; y: number }>) => {
  let x = 0
  let y = 0
  for (const point of pts) {
    x += point.x
    y += point.y
  }
  const count = Math.max(1, pts.length)
  return { x: x / count, y: y / count }
}

const distToSegment = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax
  const dy = by - ay
  const length2 = dx * dx + dy * dy
  if (length2 < 1e-8) return hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2))
  return hypot(px - (ax + t * dx), py - (ay + t * dy))
}

const rdp = (pts: Phys[], epsilon: number): Phys[] => {
  if (pts.length < 3) return pts.slice()
  let maxDist = 0
  let maxIndex = 0
  const first = pts[0]
  const last = pts[pts.length - 1]
  for (let index = 1; index < pts.length - 1; index += 1) {
    const dist = distToSegment(pts[index].x, pts[index].y, first.x, first.y, last.x, last.y)
    if (dist > maxDist) {
      maxDist = dist
      maxIndex = index
    }
  }
  if (maxDist <= epsilon) return [first, last]
  const left = rdp(pts.slice(0, maxIndex + 1), epsilon)
  const right = rdp(pts.slice(maxIndex), epsilon)
  return [...left.slice(0, -1), ...right]
}

const meanResidualToPolygon = (pts: Array<{ x: number; y: number }>, vertices: Array<{ x: number; y: number }>, closed: boolean) => {
  if (vertices.length < 2 || !pts.length) return Infinity
  let sum = 0
  for (const point of pts) {
    let best = Infinity
    const last = closed ? vertices.length : vertices.length - 1
    for (let index = 0; index < last; index += 1) {
      const a = vertices[index]
      const b = vertices[(index + 1) % vertices.length]
      best = Math.min(best, distToSegment(point.x, point.y, a.x, a.y, b.x, b.y))
    }
    sum += best
  }
  return sum / pts.length
}

const interiorAngles = (vertices: Array<{ x: number; y: number }>) => {
  const count = vertices.length
  const angles: number[] = []
  for (let index = 0; index < count; index += 1) {
    const prev = vertices[(index - 1 + count) % count]
    const curr = vertices[index]
    const next = vertices[(index + 1) % count]
    const ax = prev.x - curr.x
    const ay = prev.y - curr.y
    const bx = next.x - curr.x
    const by = next.y - curr.y
    const denom = hypot(ax, ay) * hypot(bx, by)
    if (denom < 1e-6) {
      angles.push(180)
      continue
    }
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / denom))
    angles.push((Math.acos(cos) * 180) / Math.PI)
  }
  return angles
}

const sideLengths = (vertices: Array<{ x: number; y: number }>, closed: boolean) => {
  const lengths: number[] = []
  const last = closed ? vertices.length : vertices.length - 1
  for (let index = 0; index < last; index += 1) {
    const a = vertices[index]
    const b = vertices[(index + 1) % vertices.length]
    lengths.push(hypot(b.x - a.x, b.y - a.y))
  }
  return lengths
}

const toStrokePoints = (
  pts: Array<{ x: number; y: number }>,
  template: Phys,
  sourceWidth: number,
  sourceHeight: number,
): StrokePoint[] => pts.map((point, index) => ({
  x: clamp01(point.x / sourceWidth),
  y: clamp01(point.y / sourceHeight),
  t: template.t + index,
  pressure: template.pressure,
  tiltX: template.tiltX,
  tiltY: template.tiltY,
  pointerType: template.pointerType || 'pen',
}))

const samplePolyline = (
  vertices: Array<{ x: number; y: number }>,
  closed: boolean,
  template: Phys,
  sourceWidth: number,
  sourceHeight: number,
): StrokePoint[] => {
  const ring = closed ? [...vertices, vertices[0]] : vertices
  const points: Array<{ x: number; y: number }> = []
  for (let index = 1; index < ring.length; index += 1) {
    const a = ring[index - 1]
    const b = ring[index]
    const length = hypot(b.x - a.x, b.y - a.y)
    const steps = Math.max(2, Math.round(length / 10))
    const start = index === 1 ? 0 : 1
    for (let step = start; step <= steps; step += 1) {
      const t = step / steps
      points.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    }
  }
  return toStrokePoints(points, template, sourceWidth, sourceHeight)
}

/**
 * Points of a clean circle: at 500 % zoom its chords stay about a third of a screen pixel off the curve, so a large one does
 * not look like a polygon. More than 160 would turn less per point than the painter takes for a straight edge.
 */
const ellipseSamples = (radius: number) => Math.round(Math.max(56, Math.min(160, 9.3 * Math.sqrt(radius))))

const sampleEllipse = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation: number,
  template: Phys,
  sourceWidth: number,
  sourceHeight: number,
  samples = ellipseSamples(Math.max(rx, ry)),
): StrokePoint[] => {
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const points: Array<{ x: number; y: number }> = []
  for (let index = 0; index <= samples; index += 1) {
    const angle = (index / samples) * Math.PI * 2
    const lx = Math.cos(angle) * rx
    const ly = Math.sin(angle) * ry
    points.push({
      x: cx + lx * cos - ly * sin,
      y: cy + lx * sin + ly * cos,
    })
  }
  return toStrokePoints(points, template, sourceWidth, sourceHeight)
}

/**
 * Index where a line really starts. A pen that lands with a small hook (the
 * first samples run off the line before it heads along it) would make a clean
 * line look bent; the fit then starts after the hook. Only the first few
 * samples near the touch-down point can be a hook, and only when dropping them
 * clearly straightens the stroke.
 */
const leadingHookEnd = (pts: Phys[], length: number): number => {
  const n = pts.length
  if (n < 8) return 0
  const reach = Math.max(22, length * 0.12)
  const end = pts[n - 1]
  const maxDevFrom = (from: number) => {
    const a = pts[from]
    let worst = 0
    for (let index = from; index < n; index += 1) worst = Math.max(worst, distToSegment(pts[index].x, pts[index].y, a.x, a.y, end.x, end.y))
    return worst
  }
  const base = maxDevFrom(0)
  let best = 0
  let bestDev = base
  for (let from = 1; from <= Math.min(6, n - 4); from += 1) {
    if (hypot(pts[from].x - pts[0].x, pts[from].y - pts[0].y) > reach) break
    const dev = maxDevFrom(from)
    if (dev < bestDev) { best = from; bestDev = dev }
  }
  return bestDev < base * 0.6 ? best : 0
}

/** Mean radial error allowed for a ring that was drawn past its start. */
const OVERLAP_MAX_RESIDUAL = 0.07

/**
 * Points spaced evenly along the path. A pen slows down at the start and before
 * the hold, so the raw samples bunch up there; a fit that counts samples would
 * pull the figure toward that spot.
 */
const resampleByLength = (pts: Array<{ x: number; y: number }>, length: number, count = 96) => {
  const step = length / (count - 1)
  const out = [{ x: pts[0].x, y: pts[0].y }]
  let walked = 0
  for (let index = 1; index < pts.length; index += 1) {
    const a = pts[index - 1]
    const b = pts[index]
    const segment = hypot(b.x - a.x, b.y - a.y)
    while (out.length < count - 1 && segment > 0 && walked + segment >= out.length * step) {
      const t = (out.length * step - walked) / segment
      out.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) })
    }
    walked += segment
  }
  out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y })
  return out
}

/** Gaussian elimination with partial pivoting. Null when the system is singular. */
const solveLinear = (matrix: number[][], values: number[]) => {
  const size = values.length
  const rows = matrix.map((row, index) => [...row, values[index]])
  for (let column = 0; column < size; column += 1) {
    let pivot = column
    for (let row = column + 1; row < size; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row
    }
    if (Math.abs(rows[pivot][column]) < 1e-9) return null
    ;[rows[column], rows[pivot]] = [rows[pivot], rows[column]]
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue
      const factor = rows[row][column] / rows[column][column]
      for (let index = column; index <= size; index += 1) rows[row][index] -= factor * rows[column][index]
    }
  }
  return rows.map((row, index) => row[size] / row[index])
}

/**
 * Least-squares ellipse through the points, as the conic
 * a·x² + b·xy + (1−a)·y² + d·x + e·y + f = 0. Points that lie on the same curve
 * agree on it however often the pen passed there, so a gap or an overshoot does
 * not shift the figure. rx is the major axis. Null when no ellipse fits.
 */
const fitEllipse = (pts: Array<{ x: number; y: number }>) => {
  const origin = centroidOf(pts)
  const box = bboxOf(pts)
  const scale = Math.max(box.width, box.height) / 2
  if (!(scale > 0)) return null
  const normal = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0])
  const right = [0, 0, 0, 0, 0]
  for (const point of pts) {
    const x = (point.x - origin.x) / scale
    const y = (point.y - origin.y) / scale
    const row = [x * x - y * y, x * y, x, y, 1]
    for (let i = 0; i < 5; i += 1) {
      for (let j = 0; j < 5; j += 1) normal[i][j] += row[i] * row[j]
      right[i] -= row[i] * y * y
    }
  }
  const solution = solveLinear(normal, right)
  if (!solution) return null
  const [a, b, d, e, f] = solution
  const c = 1 - a
  const det = 4 * a * c - b * b
  if (!(det > 1e-9)) return null
  const x0 = (b * e - 2 * c * d) / det
  const y0 = (b * d - 2 * a * e) / det
  const atCenter = f + (d * x0 + e * y0) / 2
  const spread = hypot(a - c, b)
  const small = (1 - spread) / 2
  const large = (1 + spread) / 2
  if (!(atCenter < 0) || !(small > 0)) return null
  const cx = origin.x + x0 * scale
  const cy = origin.y + y0 * scale
  const rx = Math.sqrt(-atCenter / small) * scale
  const ry = Math.sqrt(-atCenter / large) * scale
  // atan2 points along the steeper axis; the major axis is square to it.
  const rotation = spread < 1e-8 ? 0 : Math.atan2(b, a - c) / 2 + Math.PI / 2
  let residual = 0
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  for (const point of pts) {
    const dx = point.x - cx
    const dy = point.y - cy
    const lx = dx * cos + dy * sin
    const ly = -dx * sin + dy * cos
    residual += Math.abs(hypot(lx / rx, ly / ry) - 1)
  }
  residual /= pts.length
  return { cx, cy, rx, ry, rotation, residual }
}

/** How far the path turns around a center, in full turns. */
const turnsAround = (pts: Array<{ x: number; y: number }>, cx: number, cy: number) => {
  let sum = 0
  for (let index = 1; index < pts.length; index += 1) {
    const delta = Math.atan2(pts[index].y - cy, pts[index].x - cx)
      - Math.atan2(pts[index - 1].y - cy, pts[index - 1].x - cx)
    sum += Math.atan2(Math.sin(delta), Math.cos(delta))
  }
  return Math.abs(sum) / (Math.PI * 2)
}

const angularCoverage = (pts: Array<{ x: number; y: number }>, cx: number, cy: number) => {
  if (pts.length < 4) return 0
  const angles = pts.map((point) => Math.atan2(point.y - cy, point.x - cx)).sort((a, b) => a - b)
  let maxGap = 0
  for (let index = 1; index < angles.length; index += 1) {
    maxGap = Math.max(maxGap, angles[index] - angles[index - 1])
  }
  maxGap = Math.max(maxGap, angles[0] + Math.PI * 2 - angles[angles.length - 1])
  return Math.max(0, 1 - maxGap / (Math.PI * 2))
}

const templateFrom = (pts: Phys[]): Phys => {
  const start = pts[0]
  const end = pts[pts.length - 1]
  return {
    x: start.x,
    y: start.y,
    t: start.t,
    pressure: pts.reduce((sum, point) => sum + point.pressure, 0) / pts.length,
    tiltX: start.tiltX,
    tiltY: start.tiltY,
    pointerType: end.pointerType || start.pointerType || 'pen',
  }
}

const pickBest = (
  candidates: Array<ShapeSnapResult | null>,
  minConfidence: number,
  ambiguity: number,
): ShapeSnapResult | null => {
  const valid = candidates.filter((candidate): candidate is ShapeSnapResult => (
    Boolean(candidate && candidate.confidence >= minConfidence)
  ))
  if (!valid.length) return null
  valid.sort((a, b) => b.confidence - a.confidence)
  const best = valid[0]
  const second = valid[1]
  // Ambiguous geometry (letter-like) stays freehand.
  if (second && best.confidence - second.confidence < ambiguity && second.kind !== best.kind) return null
  return best
}

/**
 * Detects a clear geometric figure and returns a cleaned replacement.
 * Returns null unless the stroke is confidently a line, circle, ellipse,
 * triangle, square or rectangle — not handwriting.
 */
export const snapStrokeToShape = (
  stroke: SnappableStroke,
  sourceWidth: number,
  sourceHeight: number,
  sensitivity = SHAPE_SNAP_SENSITIVITY_DEFAULT,
  /** Where the pen touched down, 0..1 of the page. Defaults to the first sample. */
  penDown?: { x: number; y: number } | null,
): ShapeSnapResult | null => {
  const profile = shapeSnapProfile(sensitivity)
  const loose = profile.loosen
  if (stroke.symbolId) return null
  if (stroke.points.length < profile.minPoints) return null
  const pts = physical(stroke.points, sourceWidth, sourceHeight)
  const length = pathLength(pts)
  if (!(length > 0)) return null
  const box = bboxOf(pts)
  const diagonal = hypot(box.width, box.height)

  const start = pts[0]
  const end = pts[pts.length - 1]
  // The axis lock keeps the pen-down coordinate exactly, whatever the first samples did.
  const anchor = penDown ? { x: penDown.x * sourceWidth, y: penDown.y * sourceHeight } : { x: start.x, y: start.y }
  const chord = hypot(end.x - start.x, end.y - start.y)
  // Ends meet relative to the figure. The old absolute gap (18px) was longer
  // than a short line, so that line was treated as closed and never snapped.
  const closed = diagonal > 0
    && chord <= Math.max(18 * loose, diagonal * 0.2 * loose)
    && chord <= diagonal * 0.72
  const template = templateFrom(pts)

  // --- Line (open, almost straight). No minimum length: a short hold still snaps. ---
  let lineScore = 0
  const lineEnd: { x: number; y: number } = end
  if (!closed && chord > 0) {
    let maxDev = 0
    let sumDev = 0
    // A pen that lands with a small hook (the first samples run off the line)
    // still draws a line: the fit starts after the hook, the anchor stays the pen-down point.
    const lineFrom = leadingHookEnd(pts, length)
    const fitStart = pts[lineFrom]
    const fitChord = hypot(end.x - fitStart.x, end.y - fitStart.y)
    const nx = (end.x - fitStart.x) / Math.max(1e-6, fitChord)
    const ny = (end.y - fitStart.y) / Math.max(1e-6, fitChord)
    for (const point of pts) {
      const along = (point.x - fitStart.x) * nx + (point.y - fitStart.y) * ny
      const px = fitStart.x + nx * along
      const py = fitStart.y + ny * along
      const dev = hypot(point.x - px, point.y - py)
      maxDev = Math.max(maxDev, dev)
      sumDev += dev
    }
    const meanDev = sumDev / pts.length
    const straight = fitChord / Math.max(1, lineFrom > 0 ? pathLength(pts.slice(lineFrom)) : length)
    const minStraight = 0.9 - (loose - 1) * 0.11
    if (straight >= minStraight && maxDev <= Math.max(6 * loose, chord * 0.055 * loose) && meanDev <= Math.max(3.5 * loose, chord * 0.03 * loose)) {
      lineScore = clamp01((straight - (minStraight - 0.02)) / (0.12 * Math.min(1, loose))) * clamp01(1 - meanDev / Math.max(4 * loose, chord * 0.045 * loose))
    }
  }

  // --- Circle / ellipse ---
  const even = resampleByLength(pts, length)
  const ellipse = fitEllipse(even)
  let circleScore = 0
  let ellipseScore = 0
  if (ellipse) {
    const coverage = angularCoverage(even, ellipse.cx, ellipse.cy)
    const radiusMean = (ellipse.rx + ellipse.ry) / 2
    const aspect = ellipse.rx / Math.max(1, ellipse.ry)
    const circular = aspect < 1.22
    const elliptical = aspect <= 2.65
    // A ring drawn past its start ends far from it, yet went all the way round.
    // Ink that overlaps like that has to be clearly round: a square running past
    // its corner, or a "6", also turns that far.
    const turns = turnsAround(even, ellipse.cx, ellipse.cy)
    const overlapping = !closed || turns > 1.02
    if (
      (closed || turns >= 1)
      && (!overlapping || ellipse.residual <= OVERLAP_MAX_RESIDUAL)
      && coverage >= Math.max(0.6, 0.68 / loose)
      && radiusMean >= 18 / loose
      && length >= radiusMean * Math.PI * Math.max(0.85, 1.05 / loose)
      && length <= radiusMean * Math.PI * 3.6 * loose
    ) {
      if (circular && ellipse.residual <= 0.18 * loose) {
        circleScore = clamp01(1 - ellipse.residual / (0.18 * loose)) * clamp01(0.55 + coverage * 0.45)
      } else if (elliptical && ellipse.residual <= 0.2 * loose && aspect >= 1.16) {
        ellipseScore = clamp01(1 - ellipse.residual / (0.2 * loose)) * clamp01(0.5 + coverage * 0.5)
      }
    }
  }

  // --- Polygons via corner simplification ---
  // A rough hand wobbles more: above 50 small bends are not corners.
  const rough = Math.max(1, loose)
  const epsilon = Math.max(5, diagonal * 0.055 * rough)
  let corners = rdp(pts, epsilon)
  if (closed && corners.length >= 3) {
    const first = corners[0]
    const last = corners[corners.length - 1]
    if (hypot(last.x - first.x, last.y - first.y) <= Math.max(12, diagonal * 0.1)) {
      corners = corners.slice(0, -1)
    }
  }
  // Collapse near-duplicate corners.
  const unique: Phys[] = []
  for (const corner of corners) {
    const previous = unique[unique.length - 1]
    if (!previous || hypot(corner.x - previous.x, corner.y - previous.y) > Math.max(10, diagonal * 0.06 * rough)) {
      unique.push(corner)
    }
  }
  if (unique.length >= 3 && hypot(unique[0].x - unique[unique.length - 1].x, unique[0].y - unique[unique.length - 1].y) <= Math.max(10, diagonal * 0.06 * rough)) {
    unique.pop()
  }

  let triangleScore = 0
  let squareScore = 0
  let rectangleScore = 0
  let triangleVertices: Array<{ x: number; y: number }> | null = null
  let quadVertices: Array<{ x: number; y: number }> | null = null

  if (closed && unique.length === 3) {
    const sides = sideLengths(unique, true)
    const angles = interiorAngles(unique)
    const residual = meanResidualToPolygon(pts, unique, true)
    const minSide = Math.min(...sides)
    const sharp = angles.every((angle) => angle > 28 && angle < 142)
    if (minSide >= 22 / loose && sharp && residual <= Math.max(5 * loose, diagonal * 0.055 * loose)) {
      triangleScore = clamp01(1 - residual / (Math.max(6, diagonal * 0.07) * rough))
      triangleVertices = unique
      const similar = Math.max(...sides) / Math.max(1, Math.min(...sides))
      if (similar < 1.22 && angles.every((angle) => Math.abs(angle - 60) < 18)) {
        triangleScore = Math.min(1, triangleScore + 0.06)
      }
    }
  }

  if (closed && unique.length === 4) {
    const sides = sideLengths(unique, true)
    const angles = interiorAngles(unique)
    const residual = meanResidualToPolygon(pts, unique, true)
    const minSide = Math.min(...sides)
    const angleSlack = 18 * rough
    const sideSlack = 0.22 * rough
    const right = angles.every((angle) => Math.abs(angle - 90) <= angleSlack)
    const oppositeSimilar = (
      Math.abs(sides[0] - sides[2]) / Math.max(1, (sides[0] + sides[2]) / 2) <= sideSlack
      && Math.abs(sides[1] - sides[3]) / Math.max(1, (sides[1] + sides[3]) / 2) <= sideSlack
    )
    if (minSide >= 20 / loose && right && oppositeSimilar && residual <= Math.max(5.5 * loose, diagonal * 0.055 * loose)) {
      const sideRatio = Math.max(sides[0], sides[1]) / Math.max(1, Math.min(sides[0], sides[1]))
      const score = clamp01(1 - residual / (Math.max(6, diagonal * 0.07) * rough))
        * clamp01(1 - Math.max(...angles.map((angle) => Math.abs(angle - 90))) / (22 * rough))
      quadVertices = unique
      if (sideRatio <= 1.12 + 0.08 * rough) squareScore = Math.min(1, score + 0.04)
      else rectangleScore = score
    }
  }

  // Too many corners = handwriting / scribble, never force a shape.
  if (!closed && unique.length >= 5) lineScore = 0
  if (closed && unique.length >= 6 && circleScore < 0.86 && ellipseScore < 0.86) {
    triangleScore = 0
    squareScore = 0
    rectangleScore = 0
  }

  const minConfidence = profile.minConfidence
  const lineVertices = lineScore >= minConfidence ? snapLineToAxis(anchor, lineEnd, profile.axisSnapRad) : null
  const line = lineVertices
    ? {
        kind: 'line' as const,
        confidence: lineScore,
        stroke: {
          ...stroke,
          points: pinToAxis(
            samplePolyline(lineVertices, false, template, sourceWidth, sourceHeight),
            penDown ?? { x: stroke.points[0].x, y: stroke.points[0].y },
            lineVertices[0].y === lineVertices[1].y,
            lineVertices[0].x === lineVertices[1].x,
          ),
        },
      }
    : null

  const circle = circleScore >= minConfidence && ellipse
    ? {
        kind: 'circle' as const,
        confidence: circleScore,
        stroke: {
          ...stroke,
          points: sampleEllipse(ellipse.cx, ellipse.cy, (ellipse.rx + ellipse.ry) / 2, (ellipse.rx + ellipse.ry) / 2, 0, template, sourceWidth, sourceHeight),
        },
      }
    : null

  const oval = ellipseScore >= minConfidence && ellipse
    ? {
        kind: 'ellipse' as const,
        confidence: ellipseScore,
        stroke: {
          ...stroke,
          points: sampleEllipse(ellipse.cx, ellipse.cy, ellipse.rx, ellipse.ry, ellipse.rotation, template, sourceWidth, sourceHeight),
        },
      }
    : null

  const triangle = triangleScore >= minConfidence && triangleVertices
    ? {
        kind: 'triangle' as const,
        confidence: triangleScore,
        stroke: {
          ...stroke,
          points: samplePolyline(triangleVertices, true, template, sourceWidth, sourceHeight),
        },
      }
    : null

  const square = squareScore >= minConfidence && quadVertices
    ? {
        kind: 'square' as const,
        confidence: squareScore,
        stroke: {
          ...stroke,
          points: samplePolyline(regularizeRectangle(quadVertices, true, profile.axisSnapRad), true, template, sourceWidth, sourceHeight),
        },
      }
    : null

  const rectangle = rectangleScore >= minConfidence && quadVertices
    ? {
        kind: 'rectangle' as const,
        confidence: rectangleScore,
        stroke: {
          ...stroke,
          points: samplePolyline(regularizeRectangle(quadVertices, false, profile.axisSnapRad), true, template, sourceWidth, sourceHeight),
        },
      }
    : null

  return pickBest([line, circle, oval, triangle, square, rectangle], minConfidence, profile.ambiguity)
}

/** Axis-locked points reuse the pen-down number itself, so no division rounding can move the line. */
export const pinToAxis = (
  points: StrokePoint[],
  anchorNorm: { x: number; y: number },
  horizontal: boolean,
  vertical: boolean,
): StrokePoint[] => {
  if (horizontal === vertical) return points
  return points.map((point) => (horizontal ? { ...point, y: anchorNorm.y } : { ...point, x: anchorNorm.x }))
}

/**
 * If a straightened stroke is nearly axis-aligned, lock it to horizontal or
 * vertical. The line keeps the coordinate of the point where the pen touched
 * down: a horizontal line has exactly the y of `start`, a vertical one exactly
 * its x. (The mean of all samples, used before, moved the line off the pen.)
 */
export const snapLineToAxis = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  axisSnapRad: number,
) => {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const tilt = Math.atan2(Math.abs(dy), Math.abs(dx))
  if (tilt <= axisSnapRad) return [{ x: start.x, y: start.y }, { x: end.x, y: start.y }]
  if (tilt >= Math.PI / 2 - axisSnapRad) return [{ x: start.x, y: start.y }, { x: start.x, y: end.y }]
  return [start, end]
}

const regularizeRectangle = (vertices: Array<{ x: number; y: number }>, forceSquare: boolean, axisSnapRad: number) => {
  const center = centroidOf(vertices)
  const edge = {
    x: vertices[1].x - vertices[0].x,
    y: vertices[1].y - vertices[0].y,
  }
  let rotation = Math.atan2(edge.y, edge.x)
  const snapped = Math.round(rotation / (Math.PI / 2)) * (Math.PI / 2)
  if (Math.abs(rotation - snapped) < axisSnapRad) rotation = snapped
  const cos = Math.cos(-rotation)
  const sin = Math.sin(-rotation)
  let maxX = 0
  let maxY = 0
  for (const vertex of vertices) {
    const dx = vertex.x - center.x
    const dy = vertex.y - center.y
    maxX = Math.max(maxX, Math.abs(dx * cos - dy * sin))
    maxY = Math.max(maxY, Math.abs(dx * sin + dy * cos))
  }
  if (forceSquare) {
    const size = (maxX + maxY) / 2
    maxX = size
    maxY = size
  }
  const local = [
    { x: -maxX, y: -maxY },
    { x: maxX, y: -maxY },
    { x: maxX, y: maxY },
    { x: -maxX, y: maxY },
  ]
  const rc = Math.cos(rotation)
  const rs = Math.sin(rotation)
  return local.map((point) => ({
    x: center.x + point.x * rc - point.y * rs,
    y: center.y + point.x * rs + point.y * rc,
  }))
}

/** True when the tip has barely moved recently (start of a deliberate hold). */
export const isStrokeDwelling = (
  stroke: SnappableStroke,
  sourceWidth: number,
  sourceHeight: number,
  windowMs = 480,
  maxMovePx = 6,
): boolean => {
  const points = stroke.points
  if (points.length < 6) return false
  const last = points[points.length - 1]
  const cutoff = last.t - windowMs
  let minX = last.x
  let maxX = last.x
  let minY = last.y
  let maxY = last.y
  let found = 0
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const point = points[index]
    if (point.t < cutoff) break
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
    found += 1
  }
  if (found < 3) return false
  return hypot((maxX - minX) * sourceWidth, (maxY - minY) * sourceHeight) <= maxMovePx
}

/** Peek whether a stroke is already a recognizable figure (no rewrite). */
export const strokeLooksLikeShape = (
  stroke: SnappableStroke,
  sourceWidth: number,
  sourceHeight: number,
  sensitivity = SHAPE_SNAP_SENSITIVITY_DEFAULT,
) => {
  const result = snapStrokeToShape(stroke, sourceWidth, sourceHeight, sensitivity)
  return result !== null && result.confidence >= shapeSnapProfile(sensitivity).minConfidence
}
