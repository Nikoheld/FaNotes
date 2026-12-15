/**
 * Compass needle and pencil: what they snap to, whole-step radii and a typed radius.
 *
 * Pure and Node-checkable. Positions are 0-1 of the sheet; `sheet` is the sheet's size in layer pixels, so every
 * distance here is in pixels of the sheet as drawn and the caller decides how far a pen may be from a point
 * (screen pixels times layer pixels per screen pixel).
 *
 * Targets, nearest first (an intersection or a centre wins over a plain point only slightly):
 *  - cross: where two ink strokes cross (compass circles and arcs included),
 *  - centre: the centre of a circle or a long arc,
 *  - point: the end of a stroke or a sharp corner,
 *  - grid: a crossing of the paper grid (only when nothing else is in reach).
 */
import { strokeSnapTargets } from './inkMidpoint'

export type CompassSnapKind = 'cross' | 'centre' | 'point' | 'grid'
export type CompassSnap = { x: number; y: number; kind: CompassSnapKind }
export type SnapSheet = { width: number; height: number }

export type SnapStroke = {
  brush?: string
  construction?: boolean
  points: ReadonlyArray<{ x: number; y: number }>
}

export type CompassSnapOptions = {
  /** Reach of the needle in layer pixels. */
  reachPx: number
  /** Grid pitch in layer pixels, origin at the sheet's top-left corner. */
  gridPx?: number | null
  /** Construction strokes that are hidden are not targets. */
  hideConstruction?: boolean
}

type Vec = { x: number; y: number }
type Circle = { cx: number; cy: number; r: number }

/** What is known about a stroke without looking at its points again: its box (normalised), kept until the stroke changes. */
type StrokeInfo = {
  count: number
  lastX: number
  lastY: number
  x0: number
  y0: number
  x1: number
  y1: number
  /** Worked out only when the pointer comes near (and again when the sheet changes size). */
  heavy: { width: number; height: number; targets: Vec[] | null; circle: Circle | null | undefined; rough: Circle | null } | null
}

const infoCache = new WeakMap<object, StrokeInfo>()
/** A circle fit may be off by this much (px plus a share of the radius) and still count as an exact compass arc. */
const EXACT_ARC_PX = 0.12
const EXACT_ARC_SHARE = 0.001
const FREEHAND_CIRCLE_SHARE = 0.04
const MIN_ARC_SWEEP = 100 * Math.PI / 180
const MAX_SEGMENTS = 160
const SCORE = { cross: 0.8, centre: 0.9, point: 1, grid: 1.6 } as const

/** Kåsa circle fit in pixel space with its sweep; null when the points are not a circle. */
export const fitCircle = (points: ReadonlyArray<Vec>, width: number, height: number): Circle | null => {
  const n = points.length
  if (n < 8) return null
  let mx = 0
  let my = 0
  for (const point of points) {
    mx += point.x * width
    my += point.y * height
  }
  mx /= n
  my /= n
  let suu = 0
  let suv = 0
  let svv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0
  for (const point of points) {
    const u = point.x * width - mx
    const v = point.y * height - my
    suu += u * u
    suv += u * v
    svv += v * v
    suuu += u * u * u
    svvv += v * v * v
    suvv += u * v * v
    svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null
  const a = (suuu + suvv) / 2
  const b = (svvv + svuu) / 2
  const uc = (a * svv - b * suv) / det
  const vc = (b * suu - a * suv) / det
  const cx = uc + mx
  const cy = vc + my
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  if (!Number.isFinite(r) || r < 4 || r > 6000) return null
  let sq = 0
  let sweep = 0
  let last = Math.atan2(points[0].y * height - cy, points[0].x * width - cx)
  for (const point of points) {
    const dx = point.x * width - cx
    const dy = point.y * height - cy
    const off = Math.hypot(dx, dy) - r
    sq += off * off
    const angle = Math.atan2(dy, dx)
    let delta = angle - last
    while (delta > Math.PI) delta -= Math.PI * 2
    while (delta < -Math.PI) delta += Math.PI * 2
    sweep += delta
    last = angle
  }
  const rms = Math.sqrt(sq / n)
  const exact = rms <= EXACT_ARC_PX + EXACT_ARC_SHARE * r
  const turns = Math.abs(sweep)
  if (exact && turns >= MIN_ARC_SWEEP) return { cx, cy, r }
  const first = points[0]
  const end = points[n - 1]
  const gap = Math.hypot((first.x - end.x) * width, (first.y - end.y) * height)
  if (rms <= FREEHAND_CIRCLE_SHARE * r && turns >= Math.PI * 1.8 && gap <= 0.5 * r) return { cx, cy, r }
  return null
}

const infoOf = (stroke: SnapStroke): StrokeInfo | null => {
  const count = stroke.points.length
  if (count < 1) return null
  const last = stroke.points[count - 1]
  const cached = infoCache.get(stroke)
  if (cached && cached.count === count && cached.lastX === last.x && cached.lastY === last.y) return cached
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const point of stroke.points) {
    if (point.x < x0) x0 = point.x
    if (point.x > x1) x1 = point.x
    if (point.y < y0) y0 = point.y
    if (point.y > y1) y1 = point.y
  }
  const info: StrokeInfo = { count, lastX: last.x, lastY: last.y, x0, y0, x1, y1, heavy: null }
  infoCache.set(stroke, info)
  return info
}

/** Circle through three points of the stroke (pixel space): a cheap guess of where a circle's centre is. */
const roughCircle = (points: ReadonlyArray<Vec>, width: number, height: number): Circle | null => {
  const n = points.length
  if (n < 8) return null
  const a = points[0]
  const b = points[Math.floor(n / 3)]
  const c = points[Math.floor((2 * n) / 3)]
  const ax = a.x * width
  const ay = a.y * height
  const bx = b.x * width - ax
  const by = b.y * height - ay
  const cx = c.x * width - ax
  const cy = c.y * height - ay
  const d = 2 * (bx * cy - by * cx)
  if (Math.abs(d) < 1e-9) return null
  const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d
  const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d
  const r = Math.hypot(ux, uy)
  return Number.isFinite(r) && r >= 4 && r <= 6000 ? { cx: ax + ux, cy: ay + uy, r } : null
}

/** The expensive parts of a stroke, worked out on demand and cached per sheet size. */
const heavyOf = (stroke: SnapStroke, info: StrokeInfo, sheet: SnapSheet) => {
  let heavy = info.heavy
  if (!heavy || heavy.width !== sheet.width || heavy.height !== sheet.height) {
    heavy = { width: sheet.width, height: sheet.height, targets: null, circle: undefined, rough: roughCircle(stroke.points, sheet.width, sheet.height) }
    info.heavy = heavy
  }
  return heavy
}

type Segment = { owner: number; ax: number; ay: number; bx: number; by: number }

/** Crossing of two segments (pixel space) or null; parallel and touching-only-by-extension pairs give null. */
export const segmentCrossing = (p: Segment, q: Segment): Vec | null => {
  const rx = p.bx - p.ax
  const ry = p.by - p.ay
  const sx = q.bx - q.ax
  const sy = q.by - q.ay
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < 1e-12) return null
  const qx = q.ax - p.ax
  const qy = q.ay - p.ay
  const t = (qx * sy - qy * sx) / denominator
  const u = (qx * ry - qy * rx) / denominator
  const slack = 1e-9
  if (t < -slack || t > 1 + slack || u < -slack || u > 1 + slack) return null
  return { x: p.ax + t * rx, y: p.ay + t * ry }
}

/**
 * The target nearest to (x, y), or null when none is within `reachPx`. Cheap enough for every pointer move:
 * only strokes whose box reaches the pointer are looked at, and the per-stroke work is cached.
 */
export const snapCompassPoint = (
  x: number,
  y: number,
  strokes: ReadonlyArray<SnapStroke>,
  sheet: SnapSheet,
  options: CompassSnapOptions,
): CompassSnap | null => {
  const { reachPx } = options
  if (!(reachPx > 0) || !(sheet.width > 0) || !(sheet.height > 0)) return null
  const px = x * sheet.width
  const py = y * sheet.height
  const rx = reachPx / sheet.width
  const ry = reachPx / sheet.height
  let best: CompassSnap | null = null
  let bestScore = Infinity
  const consider = (cx: number, cy: number, kind: CompassSnapKind, distance: number) => {
    const score = distance * SCORE[kind]
    if (distance <= reachPx && score < bestScore) {
      bestScore = score
      best = { x: cx, y: cy, kind }
    }
  }
  const segments: Segment[] = []
  const window = reachPx * 1.5
  for (let index = 0; index < strokes.length && segments.length < MAX_SEGMENTS * 4; index += 1) {
    const stroke = strokes[index]
    if (stroke.brush === 'fill' || (options.hideConstruction && stroke.construction === true)) continue
    const info = infoOf(stroke)
    if (!info) continue
    const heavy = heavyOf(stroke, info, sheet)
    const inBox = !(x < info.x0 - rx * 1.5 || x > info.x1 + rx * 1.5 || y < info.y0 - ry * 1.5 || y > info.y1 + ry * 1.5)
    // An arc's centre lies outside its box: look at the circle only when the cheap guess of its centre is near the pointer.
    const centreNear = heavy.rough !== null && Math.hypot(heavy.rough.cx - px, heavy.rough.cy - py) <= reachPx + 0.3 * heavy.rough.r
    if (!inBox && !centreNear) continue
    if (centreNear) {
      if (heavy.circle === undefined) heavy.circle = fitCircle(stroke.points, sheet.width, sheet.height)
      if (heavy.circle) consider(heavy.circle.cx / sheet.width, heavy.circle.cy / sheet.height, 'centre', Math.hypot(heavy.circle.cx - px, heavy.circle.cy - py))
    }
    if (!inBox) continue
    if (!heavy.targets) heavy.targets = strokeSnapTargets(stroke, sheet.width, sheet.height).map((target) => ({ x: target.x, y: target.y }))
    for (const target of heavy.targets) consider(target.x, target.y, 'point', Math.hypot(target.x * sheet.width - px, target.y * sheet.height - py))
    const points = stroke.points
    for (let k = 1; k < points.length; k += 1) {
      const ax = points[k - 1].x * sheet.width
      const ay = points[k - 1].y * sheet.height
      const bx = points[k].x * sheet.width
      const by = points[k].y * sheet.height
      if (Math.max(ax, bx) < px - window || Math.min(ax, bx) > px + window || Math.max(ay, by) < py - window || Math.min(ay, by) > py + window) continue
      if (ax === bx && ay === by) continue
      segments.push({ owner: index, ax, ay, bx, by })
    }
  }
  if (segments.length > 1) {
    const limited = segments.length > MAX_SEGMENTS
      ? segments
        .map((segment) => ({ segment, d: Math.hypot((segment.ax + segment.bx) / 2 - px, (segment.ay + segment.by) / 2 - py) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX_SEGMENTS)
        .map((entry) => entry.segment)
      : segments
    for (let i = 0; i < limited.length; i += 1) {
      for (let j = i + 1; j < limited.length; j += 1) {
        if (limited[i].owner === limited[j].owner) continue
        const crossing = segmentCrossing(limited[i], limited[j])
        if (crossing) consider(crossing.x / sheet.width, crossing.y / sheet.height, 'cross', Math.hypot(crossing.x - px, crossing.y - py))
      }
    }
  }
  const pitch = options.gridPx ?? 0
  if (pitch >= 3) {
    const gx = Math.round(px / pitch) * pitch
    const gy = Math.round(py / pitch) * pitch
    consider(gx / sheet.width, gy / sheet.height, 'grid', Math.hypot(gx - px, gy - py))
  }
  return best
}

/**
 * Radii snap to whole millimetres (1/16 inch in inches) unless `free`. Given the page scale (`pxPerMm`) the round
 * values pull harder where a pen cannot hit a single millimetre: a whole centimetre within 4 screen px, a half
 * centimetre within 3 (a whole inch, a quarter inch likewise), at most 1.6 mm away. Zoomed in they never get wider
 * than the millimetre step itself.
 */
export const detentRadiusMm = (mm: number, unit: 'cm' | 'in', free = false, pxPerMm = 0) => {
  if (free || !Number.isFinite(mm)) return mm
  const whole = unit === 'in' ? 25.4 : 10
  const half = unit === 'in' ? 6.35 : 5
  const step = unit === 'in' ? 25.4 / 16 : 1
  if (pxPerMm > 0) {
    const reach = (screenPx: number) => Math.min(1.6, screenPx / pxPerMm)
    const nearest = (grid: number) => Math.round(mm / grid) * grid
    if (Math.abs(mm - nearest(whole)) <= reach(4) && nearest(whole) > 0) return nearest(whole)
    if (Math.abs(mm - nearest(half)) <= reach(3) && nearest(half) > 0) return nearest(half)
  }
  return Math.round(mm / step) * step
}

/**
 * A typed radius in millimetres: "4", "4 cm", "40mm", "1,5 in", `1.5"`. A bare number is in the tool's unit.
 * null for anything else (the caller keeps the old radius).
 */
export const parseRadiusInput = (text: string, unit: 'cm' | 'in'): number | null => {
  const match = /^\s*([0-9]+(?:[.,][0-9]+)?)\s*(mm|cm|in|inch|zoll|["″”])?\s*$/iu.exec(text)
  if (!match) return null
  const value = Number(match[1].replace(',', '.'))
  if (!Number.isFinite(value)) return null
  const suffix = (match[2] ?? '').toLowerCase()
  if (suffix === 'mm') return value
  if (suffix === 'cm') return value * 10
  if (suffix) return value * 25.4
  return unit === 'in' ? value * 25.4 : value * 10
}

/** Radius as the chip shows it: whole millimetres as before, a hundredth of a centimetre when it is free. */
export const formatCompassRadius = (mm: number, unit: 'cm' | 'in') => {
  if (unit === 'in') return `${(mm / 25.4).toFixed(2).replace('.', ',')}″`
  if (Math.abs(mm - Math.round(mm)) < 0.005) {
    if (Math.abs(mm) >= 10) {
      const cm = Math.round(mm) / 10
      return `${(Number.isInteger(cm) ? cm.toFixed(0) : cm.toFixed(1)).replace('.', ',')} cm`
    }
    return `${Math.round(mm)} mm`
  }
  return `${(mm / 10).toFixed(2).replace('.', ',')} cm`
}
