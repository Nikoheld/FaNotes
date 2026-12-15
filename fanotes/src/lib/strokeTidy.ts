import type { StrokePoint } from '../../../src/types'
import {
  AXIS_SNAP_MID_DEG, SHAPE_SNAP_SENSITIVITY_DEFAULT, shapeSnapProfile, snapStrokeToShape,
  type ShapeSnapKind, type SnappableStroke,
} from './shapeSnap'

/**
 * Tidies ANY stroke that the pen held still at the end of, when no known
 * figure (line, circle, triangle, ...) was certain. The stroke is split at its
 * real corners; each part becomes a straight line, an arc or a smooth curve;
 * a nearly closed outline is closed; parts that are nearly axis-aligned,
 * parallel or perpendicular become exactly so; a regular polygon or star is
 * made regular. Size, place and proportions stay: when the result would stray
 * from the raw stroke, nothing is returned.
 *
 * Pure geometry. It only runs after the hold, never while writing.
 */

type P = { x: number; y: number }

export type TidyResult = {
  kind: 'figure'
  stroke: SnappableStroke
  confidence: number
  /** Real corners found, and whether the outline is closed and made of straight parts only. */
  corners: number
  closed: boolean
  polygon: boolean
}

const hypot = Math.hypot
const A4_WIDTH_MM = 210
const deg = (rad: number) => (rad * 180) / Math.PI
const rad = (degrees: number) => (degrees * Math.PI) / 180

/** A turn at least this sharp (over the arm of the corner test) is a corner. */
const CORNER_DEG = 30
/** ... and by this much more than the bend of the path around it. */
const PROMINENCE_DEG = 22
/** Directions within this many degrees of each other are made parallel / perpendicular. */
const RELATE_DEG = 6
/** The result may stray from the raw stroke by this share of the figure's size. */
const MAX_STRAY = 0.085

const pathLen = (pts: P[]) => {
  let length = 0
  for (let i = 1; i < pts.length; i += 1) length += hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return length
}

const resample = (pts: P[], step: number): P[] => {
  const out: P[] = [{ ...pts[0] }]
  let carried = 0
  for (let i = 1; i < pts.length; i += 1) {
    let a = pts[i - 1]
    const b = pts[i]
    let seg = hypot(b.x - a.x, b.y - a.y)
    while (carried + seg >= step && seg > 0) {
      const share = (step - carried) / seg
      const q = { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share }
      out.push(q)
      a = q
      seg = hypot(b.x - a.x, b.y - a.y)
      carried = 0
    }
    carried += seg
  }
  const last = pts[pts.length - 1]
  if (hypot(last.x - out[out.length - 1].x, last.y - out[out.length - 1].y) > step * 0.3) out.push({ ...last })
  else out[out.length - 1] = { ...last }
  return out
}

/** Moving average that keeps the ends in place. */
const smoothOpen = (pts: P[], radius: number, passes: number): P[] => {
  let cur = pts
  for (let pass = 0; pass < passes; pass += 1) {
    cur = cur.map((p, i) => {
      if (i === 0 || i === cur.length - 1) return p
      const r = Math.min(radius, i, cur.length - 1 - i)
      let x = 0
      let y = 0
      for (let k = -r; k <= r; k += 1) { x += cur[i + k].x; y += cur[i + k].y }
      return { x: x / (2 * r + 1), y: y / (2 * r + 1) }
    })
  }
  return cur
}

/** Smoothing that does not shrink the figure: a smoothing pass, then an opposite pass (Taubin). */
const smoothRing = (pts: P[], radius: number, passes: number): P[] => {
  let cur = pts
  const n = pts.length
  const pass = (src: P[], weight: number) => src.map((p, i) => {
    let x = 0
    let y = 0
    for (let k = -radius; k <= radius; k += 1) {
      const q = src[(i + k + n) % n]
      x += q.x
      y += q.y
    }
    return { x: p.x + weight * (x / (2 * radius + 1) - p.x), y: p.y + weight * (y / (2 * radius + 1) - p.y) }
  })
  for (let k = 0; k < passes; k += 1) cur = pass(pass(cur, 0.6), -0.63)
  return cur
}

const turnBetween = (a: P, b: P, c: P) => {
  const ux = b.x - a.x
  const uy = b.y - a.y
  const vx = c.x - b.x
  const vy = c.y - b.y
  if (!(ux || uy) || !(vx || vy)) return 0
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy))
}

/** Indices of real corners on a resampled, lightly smoothed path. */
const findCorners = (pts: P[], arm: number, minGap: number): number[] => {
  const n = pts.length
  const turn = new Array<number>(n).fill(0)
  // Near the ends the arms would be short and every wobble a corner: a corner needs most of an arm on both sides.
  const reach = Math.max(2, Math.round(arm * 1.2))
  for (let i = reach; i < n - reach; i += 1) {
    const k = Math.min(arm, i, n - 1 - i)
    turn[i] = turnBetween(pts[i - k], pts[i], pts[i + k])
  }
  const found: number[] = []
  const baseline = (i: number) => {
    const side: number[] = []
    for (const sign of [-1, 1]) {
      const vals: number[] = []
      for (let j = arm; j <= arm * 2; j += 1) {
        const at = i + sign * j
        if (at >= 2 && at < n - 2) vals.push(turn[at])
      }
      if (vals.length) side.push(vals.sort((a, b) => a - b)[vals.length >> 1])
    }
    return side.length ? Math.min(...side) : 0
  }
  for (let i = 2; i < n - 2; i += 1) {
    // Near an end of the stroke only a sharp turn is a corner; a gentle one there is a hook or a wobble.
    const nearEnd = i < arm * 2 || i > n - 1 - arm * 2
    if (deg(turn[i]) < (nearEnd ? 60 : CORNER_DEG)) continue
    let top = true
    for (let j = Math.max(2, i - arm); j <= Math.min(n - 3, i + arm); j += 1) {
      if (turn[j] > turn[i] || (turn[j] === turn[i] && j < i)) { top = false; break }
    }
    // A corner stands out from the bend of the curve around it (a spiral turns everywhere, a corner only once).
    if (!top || deg(turn[i] - baseline(i)) < PROMINENCE_DEG) continue
    // The bend must be as sharp over half the arm as over the whole arm: a corner is concentrated, a curve is not.
    const half = Math.max(1, Math.round(Math.min(arm, i, n - 1 - i) / 2))
    if (turnBetween(pts[i - half], pts[i], pts[i + half]) >= 0.6 * turn[i]) found.push(i)
  }
  // Two corners closer than minGap are one rounded corner.
  const kept: number[] = []
  for (const i of found) {
    const prev = kept[kept.length - 1]
    if (prev !== undefined && i - prev < minGap) {
      if (turn[i] > turn[prev]) kept[kept.length - 1] = i
    } else kept.push(i)
  }
  return kept
}

// ---- line / arc / Bezier fits -------------------------------------------------------------------------------

type LineFit = { c: P; dir: number; maxDev: number }

/** Orthogonal regression line through the points. */
const fitLine = (pts: P[]): LineFit => {
  const c = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length }
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const p of pts) {
    sxx += (p.x - c.x) ** 2
    syy += (p.y - c.y) ** 2
    sxy += (p.x - c.x) * (p.y - c.y)
  }
  let dir = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  // Point the direction from the first to the last sample.
  const last = pts[pts.length - 1]
  if ((last.x - pts[0].x) * Math.cos(dir) + (last.y - pts[0].y) * Math.sin(dir) < 0) dir += Math.PI
  let maxDev = 0
  for (const p of pts) maxDev = Math.max(maxDev, Math.abs(-(p.x - c.x) * Math.sin(dir) + (p.y - c.y) * Math.cos(dir)))
  return { c, dir, maxDev }
}

type Circle = { cx: number; cy: number; r: number }

const circleThrough = (a: P, b: P, c: P): Circle | null => {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-6) return null
  const a2 = a.x * a.x + a.y * a.y
  const b2 = b.x * b.x + b.y * b.y
  const c2 = c.x * c.x + c.y * c.y
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d
  return { cx, cy, r: hypot(a.x - cx, a.y - cy) }
}

/** Algebraic (Kasa) circle fit. */
const fitCircle = (pts: P[]): Circle | null => {
  const n = pts.length
  const mx = pts.reduce((s, p) => s + p.x, 0) / n
  const my = pts.reduce((s, p) => s + p.y, 0) / n
  let suu = 0
  let svv = 0
  let suv = 0
  let suuu = 0
  let svvv = 0
  let suvv = 0
  let svuu = 0
  for (const p of pts) {
    const u = p.x - mx
    const v = p.y - my
    suu += u * u
    svv += v * v
    suv += u * v
    suuu += u * u * u
    svvv += v * v * v
    suvv += u * v * v
    svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9) return null
  const uc = (svv * (suuu + suvv) - suv * (svvv + svuu)) / (2 * det)
  const vc = (suu * (svvv + svuu) - suv * (suuu + suvv)) / (2 * det)
  const cx = mx + uc
  const cy = my + vc
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  return Number.isFinite(r) ? { cx, cy, r } : null
}

const sampleArc = (circle: Circle, from: P, through: P, to: P, step: number): P[] => {
  const a0 = Math.atan2(from.y - circle.cy, from.x - circle.cx)
  const am = Math.atan2(through.y - circle.cy, through.x - circle.cx)
  const a1 = Math.atan2(to.y - circle.cy, to.x - circle.cx)
  const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  // Direction that passes the middle sample.
  const ccw = norm(am - a0) <= norm(a1 - a0)
  const sweep = ccw ? norm(a1 - a0) : -norm(a0 - a1)
  const count = Math.max(4, Math.ceil((Math.abs(sweep) * circle.r) / step))
  const out: P[] = []
  for (let i = 0; i <= count; i += 1) {
    const a = a0 + (sweep * i) / count
    out.push({ x: circle.cx + Math.cos(a) * circle.r, y: circle.cy + Math.sin(a) * circle.r })
  }
  out[0] = { ...from }
  out[out.length - 1] = { ...to }
  return out
}

type Bez = [P, P, P, P]

const bezAt = (b: Bez, t: number): P => {
  const u = 1 - t
  const w0 = u * u * u
  const w1 = 3 * u * u * t
  const w2 = 3 * u * t * t
  const w3 = t * t * t
  return { x: w0 * b[0].x + w1 * b[1].x + w2 * b[2].x + w3 * b[3].x, y: w0 * b[0].y + w1 * b[1].y + w2 * b[2].y + w3 * b[3].y }
}
const bezD1 = (b: Bez, t: number): P => {
  const u = 1 - t
  return {
    x: 3 * u * u * (b[1].x - b[0].x) + 6 * u * t * (b[2].x - b[1].x) + 3 * t * t * (b[3].x - b[2].x),
    y: 3 * u * u * (b[1].y - b[0].y) + 6 * u * t * (b[2].y - b[1].y) + 3 * t * t * (b[3].y - b[2].y),
  }
}
const bezD2 = (b: Bez, t: number): P => {
  const u = 1 - t
  return {
    x: 6 * u * (b[2].x - 2 * b[1].x + b[0].x) + 6 * t * (b[3].x - 2 * b[2].x + b[1].x),
    y: 6 * u * (b[2].y - 2 * b[1].y + b[0].y) + 6 * t * (b[3].y - 2 * b[2].y + b[1].y),
  }
}

const unit = (v: P): P => {
  const l = hypot(v.x, v.y) || 1
  return { x: v.x / l, y: v.y / l }
}

/** Schneider's least-squares cubic Bezier fit with split at the worst point (Graphics Gems). */
const fitCurve = (pts: P[], eps: number): Bez[] => {
  const n = pts.length
  if (n < 2) return []
  const back = Math.min(n - 1, 3)
  const t1 = unit({ x: pts[Math.min(n - 1, back)].x - pts[0].x, y: pts[Math.min(n - 1, back)].y - pts[0].y })
  const t2 = unit({ x: pts[n - 1 - back].x - pts[n - 1].x, y: pts[n - 1 - back].y - pts[n - 1].y })
  const out: Bez[] = []
  fitCubic(pts, 0, n - 1, t1, t2, eps * eps, out, 0)
  return out
}

const fitCubic = (pts: P[], first: number, last: number, t1: P, t2: P, err2: number, out: Bez[], depth: number) => {
  const count = last - first + 1
  if (count === 2) {
    const dist = hypot(pts[last].x - pts[first].x, pts[last].y - pts[first].y) / 3
    out.push([pts[first], { x: pts[first].x + t1.x * dist, y: pts[first].y + t1.y * dist }, { x: pts[last].x + t2.x * dist, y: pts[last].y + t2.y * dist }, pts[last]])
    return
  }
  let u = chordParams(pts, first, last)
  let bez = generateBezier(pts, first, last, u, t1, t2)
  let [maxErr, split] = maxError(pts, first, last, bez, u)
  if (maxErr < err2) { out.push(bez); return }
  if (maxErr < err2 * 16) {
    for (let i = 0; i < 6; i += 1) {
      u = reparameterize(pts, first, last, u, bez)
      bez = generateBezier(pts, first, last, u, t1, t2)
      ;[maxErr, split] = maxError(pts, first, last, bez, u)
      if (maxErr < err2) { out.push(bez); return }
    }
  }
  if (depth > 10) { out.push(bez); return }
  split = Math.min(last - 1, Math.max(first + 1, split))
  let center = unit({ x: pts[split - 1].x - pts[split + 1].x, y: pts[split - 1].y - pts[split + 1].y })
  if (!Number.isFinite(center.x)) center = { x: 1, y: 0 }
  fitCubic(pts, first, split, t1, center, err2, out, depth + 1)
  fitCubic(pts, split, last, { x: -center.x, y: -center.y }, t2, err2, out, depth + 1)
}

const chordParams = (pts: P[], first: number, last: number) => {
  const u = [0]
  for (let i = first + 1; i <= last; i += 1) u.push(u[u.length - 1] + hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  const total = u[u.length - 1] || 1
  return u.map((v) => v / total)
}

const generateBezier = (pts: P[], first: number, last: number, u: number[], t1: P, t2: P): Bez => {
  const p0 = pts[first]
  const p3 = pts[last]
  let c00 = 0
  let c01 = 0
  let c11 = 0
  let x0 = 0
  let x1 = 0
  for (let i = 0; i <= last - first; i += 1) {
    const t = u[i]
    const m = 1 - t
    const b1 = 3 * t * m * m
    const b2 = 3 * t * t * m
    const a1 = { x: t1.x * b1, y: t1.y * b1 }
    const a2 = { x: t2.x * b2, y: t2.y * b2 }
    c00 += a1.x * a1.x + a1.y * a1.y
    c01 += a1.x * a2.x + a1.y * a2.y
    c11 += a2.x * a2.x + a2.y * a2.y
    const b0 = m * m * m
    const b3 = t * t * t
    const tmp = { x: pts[first + i].x - (p0.x * (b0 + b1) + p3.x * (b2 + b3)), y: pts[first + i].y - (p0.y * (b0 + b1) + p3.y * (b2 + b3)) }
    x0 += a1.x * tmp.x + a1.y * tmp.y
    x1 += a2.x * tmp.x + a2.y * tmp.y
  }
  const det = c00 * c11 - c01 * c01
  const alpha1 = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0
  const alpha2 = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0
  const seg = hypot(p3.x - p0.x, p3.y - p0.y)
  const small = 1e-6 * seg
  if (alpha1 < small || alpha2 < small) {
    const d = seg / 3
    return [p0, { x: p0.x + t1.x * d, y: p0.y + t1.y * d }, { x: p3.x + t2.x * d, y: p3.y + t2.y * d }, p3]
  }
  return [p0, { x: p0.x + t1.x * alpha1, y: p0.y + t1.y * alpha1 }, { x: p3.x + t2.x * alpha2, y: p3.y + t2.y * alpha2 }, p3]
}

const maxError = (pts: P[], first: number, last: number, bez: Bez, u: number[]): [number, number] => {
  let worst = 0
  let at = Math.floor((last - first + 1) / 2) + first
  for (let i = first + 1; i < last; i += 1) {
    const q = bezAt(bez, u[i - first])
    const d = (q.x - pts[i].x) ** 2 + (q.y - pts[i].y) ** 2
    if (d >= worst) { worst = d; at = i }
  }
  return [worst, at]
}

const reparameterize = (pts: P[], first: number, last: number, u: number[], bez: Bez) => u.map((t, i) => {
  const p = pts[first + i]
  const q = bezAt(bez, t)
  const d1 = bezD1(bez, t)
  const d2 = bezD2(bez, t)
  const num = (q.x - p.x) * d1.x + (q.y - p.y) * d1.y
  const den = d1.x * d1.x + d1.y * d1.y + (q.x - p.x) * d2.x + (q.y - p.y) * d2.y
  if (Math.abs(den) < 1e-12) return t
  return Math.min(1, Math.max(0, t - num / den))
})

const sampleBezier = (curves: Bez[], step: number): P[] => {
  const out: P[] = []
  curves.forEach((bez, index) => {
    const approx = hypot(bez[1].x - bez[0].x, bez[1].y - bez[0].y) + hypot(bez[2].x - bez[1].x, bez[2].y - bez[1].y) + hypot(bez[3].x - bez[2].x, bez[3].y - bez[2].y)
    const count = Math.max(4, Math.ceil(approx / step))
    for (let i = index === 0 ? 0 : 1; i <= count; i += 1) out.push(bezAt(bez, i / count))
  })
  return out
}

// ---- pieces -------------------------------------------------------------------------------------------------

type Piece = {
  pts: P[]
  len: number
  type: 'line' | 'arc' | 'curve'
  /** Line: fitted direction (set exactly by the constraints) and the line's centre. */
  dir: number
  centre: P
  circle: Circle | null
  /** Vertex indices at the piece's two ends (into the vertex list). */
  v0: number
  v1: number
}

const classify = (all: P[], diagonal: number, trimStart: number, trimEnd: number): Pick<Piece, 'type' | 'dir' | 'centre' | 'circle'> => {
  // The samples next to a corner are the rounded corner, not the part: judge the part without them.
  const pts = all.length - trimStart - trimEnd >= 6 ? all.slice(trimStart, all.length - trimEnd) : all
  const len = pathLen(pts)
  const line = fitLine(pts)
  const chord = hypot(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].y - pts[0].y)
  if (line.maxDev <= Math.max(3, 0.06 * len) && chord >= 0.85 * len) {
    return { type: 'line', dir: line.dir, centre: line.c, circle: null }
  }
  const circle = fitCircle(pts)
  if (circle && circle.r > 0 && circle.r < len * 8) {
    let worst = 0
    for (const p of pts) worst = Math.max(worst, Math.abs(hypot(p.x - circle.cx, p.y - circle.cy) - circle.r))
    const sweep = len / circle.r
    if (worst <= Math.max(2.5, 0.05 * circle.r + 0.008 * diagonal) && sweep >= rad(20) && sweep <= rad(300)) {
      return { type: 'arc', dir: line.dir, centre: line.c, circle }
    }
  }
  return { type: 'curve', dir: line.dir, centre: line.c, circle: null }
}

const angDiff = (a: number, b: number, period: number) => {
  let d = (a - b) % period
  if (d > period / 2) d -= period
  if (d < -period / 2) d += period
  return d
}

/** Axis, parallel and perpendicular constraints on the straight parts. */
const constrainDirections = (pieces: Piece[], axisRad: number) => {
  const lines = pieces.filter((piece) => piece.type === 'line')
  const fixed = new Set<Piece>()
  const axisBy = new Map<Piece, true>()
  for (const piece of lines) {
    const nearest = Math.round(piece.dir / (Math.PI / 2)) * (Math.PI / 2)
    if (Math.abs(piece.dir - nearest) <= axisRad) {
      piece.dir = nearest
      fixed.add(piece)
      axisBy.set(piece, true)
    }
  }
  // Parallel groups among the others (directions are mod pi, compared on a doubled angle).
  const open = lines.filter((piece) => !fixed.has(piece))
  const groups: Piece[][] = []
  for (const piece of open) {
    const group = groups.find((g) => Math.abs(angDiff(2 * g[0].dir, 2 * piece.dir, 2 * Math.PI)) / 2 <= rad(RELATE_DEG))
    if (group) group.push(piece)
    else groups.push([piece])
  }
  for (const group of groups) {
    if (group.length < 2) continue
    let sx = 0
    let sy = 0
    for (const piece of group) { sx += piece.len * Math.cos(2 * piece.dir); sy += piece.len * Math.sin(2 * piece.dir) }
    const mean = Math.atan2(sy, sx) / 2
    for (const piece of group) {
      // Keep the pointing direction of each piece.
      const flip = Math.cos(piece.dir - mean) < 0
      piece.dir = flip ? mean + Math.PI : mean
      fixed.add(piece)
    }
  }
  // Perpendicular: an unfixed line that is nearly 90 degrees off a fixed one.
  const ordered = [...fixed].sort((a, b) => b.len - a.len)
  for (const piece of lines) {
    if (fixed.has(piece) && !(groups.some((g) => g.includes(piece) && g.length < 2))) continue
    for (const ref of ordered) {
      const d = Math.abs(angDiff(2 * (piece.dir - ref.dir) - Math.PI, 0, 2 * Math.PI)) / 2
      if (d <= rad(RELATE_DEG)) {
        const target = ref.dir + Math.PI / 2
        piece.dir = Math.cos(piece.dir - target) >= 0 ? target : target + Math.PI
        break
      }
    }
  }
}

const intersect = (a: { c: P; d: number }, b: { c: P; d: number }): P | null => {
  const ax = Math.cos(a.d)
  const ay = Math.sin(a.d)
  const bx = Math.cos(b.d)
  const by = Math.sin(b.d)
  const det = ax * by - ay * bx
  if (Math.abs(det) < Math.sin(rad(15))) return null
  const t = ((b.c.x - a.c.x) * by - (b.c.y - a.c.y) * bx) / det
  return { x: a.c.x + ax * t, y: a.c.y + ay * t }
}

const perpendicularFoot = (line: { c: P; d: number }, p: P): P => {
  const ax = Math.cos(line.d)
  const ay = Math.sin(line.d)
  const t = (p.x - line.c.x) * ax + (p.y - line.c.y) * ay
  return { x: line.c.x + ax * t, y: line.c.y + ay * t }
}

/** After the directions are fixed, each straight piece passes through the mean of its samples. */
const recentre = (piece: Piece) => {
  piece.centre = { x: piece.pts.reduce((s, p) => s + p.x, 0) / piece.pts.length, y: piece.pts.reduce((s, p) => s + p.y, 0) / piece.pts.length }
}

// ---- regular polygons and stars -----------------------------------------------------------------------------

const regularize = (vertices: P[], axisRad: number): P[] | null => {
  const n = vertices.length
  if (n < 5 || n > 12) return null
  const c = { x: vertices.reduce((s, p) => s + p.x, 0) / n, y: vertices.reduce((s, p) => s + p.y, 0) / n }
  const radii = vertices.map((p) => hypot(p.x - c.x, p.y - c.y))
  const angles = vertices.map((p) => Math.atan2(p.y - c.y, p.x - c.x))
  const step = (2 * Math.PI) / n
  // Signed order: the vertices must go round once in one direction.
  let sign = 0
  for (let i = 0; i < n; i += 1) sign += Math.sign(angDiff(angles[(i + 1) % n], angles[i], 2 * Math.PI))
  if (Math.abs(sign) < n - 1) return null
  const dir = sign > 0 ? 1 : -1
  let phaseSin = 0
  let phaseCos = 0
  angles.forEach((a, i) => { phaseSin += Math.sin(a - dir * i * step); phaseCos += Math.cos(a - dir * i * step) })
  const phase = Math.atan2(phaseSin, phaseCos)
  const even = angles.every((a, i) => Math.abs(angDiff(a, phase + dir * i * step, 2 * Math.PI)) <= rad(14))
  if (!even) return null
  const mean = (list: number[]) => list.reduce((s, v) => s + v, 0) / list.length
  const spread = (list: number[]) => (Math.max(...list) - Math.min(...list)) / mean(list)
  let rOut = 0
  let rIn = 0
  let star = false
  if (n % 2 === 0) {
    const a = radii.filter((_, i) => i % 2 === 0)
    const b = radii.filter((_, i) => i % 2 === 1)
    const ratio = mean(b) / mean(a)
    if (spread(a) <= 0.2 && spread(b) <= 0.2 && (ratio < 0.8 || ratio > 1.25) && n >= 6) {
      star = true
      rOut = Math.max(mean(a), mean(b))
      rIn = Math.min(mean(a), mean(b))
      if (mean(b) > mean(a)) return regularStar(c, rOut, rIn, phase + dir * step, dir, n, axisRad)
    }
  }
  if (!star) {
    if (spread(radii) > 0.2) return null
    rOut = mean(radii)
  }
  return star ? regularStar(c, rOut, rIn, phase, dir, n, axisRad) : regularPolygon(c, rOut, phase, dir, n, axisRad)
}

/** A regular figure turns so that its natural up/down or left/right symmetry is exact when it is close to it. */
const settlePhase = (phase: number, period: number, axisRad: number) => {
  // Snap when a vertex is within the axis limit of a multiple of 90 degrees, or the figure is that much off a flat side.
  const quarter = Math.PI / 2
  for (const offset of [0, period / 2]) {
    const rel = phase - offset
    const nearest = Math.round(rel / quarter) * quarter
    if (Math.abs(rel - nearest) <= axisRad) return nearest + offset
  }
  return phase
}

const regularPolygon = (c: P, r: number, phase: number, dir: number, n: number, axisRad: number): P[] => {
  const p0 = settlePhase(phase, (2 * Math.PI) / n, axisRad)
  return Array.from({ length: n }, (_, i) => ({ x: c.x + r * Math.cos(p0 + dir * i * ((2 * Math.PI) / n)), y: c.y + r * Math.sin(p0 + dir * i * ((2 * Math.PI) / n)) }))
}

const regularStar = (c: P, rOut: number, rIn: number, phase: number, dir: number, n: number, axisRad: number): P[] => {
  const p0 = settlePhase(phase, (2 * Math.PI) / n, axisRad)
  const step = (2 * Math.PI) / n
  return Array.from({ length: n }, (_, i) => {
    const r = i % 2 === 0 ? rOut : rIn
    return { x: c.x + r * Math.cos(p0 + dir * i * step), y: c.y + r * Math.sin(p0 + dir * i * step) }
  })
}

// ---- the whole tidy -----------------------------------------------------------------------------------------

/** Distance from point p to the polyline. */
const distToPath = (p: P, path: P[]) => {
  let best = Infinity
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]
    const b = path[i]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
    best = Math.min(best, hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)))
  }
  return best
}

const looksLikeWriting = (pts: P[], mm: number): boolean => {
  let minY = Infinity
  let maxY = -Infinity
  let minX = Infinity
  let maxX = -Infinity
  for (const p of pts) {
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
  }
  const h = maxY - minY
  const w = maxX - minX
  // A tall narrow stroke up to a few centimetres is an ascender or a stem.
  if (w < 0.5 * h && h < 25 * mm) return true
  // Small marks and words are writing; a figure is either taller or wider than a line of text.
  if (h >= 9 * mm || w >= 40 * mm) return false
  return true
}

export const tidyStroke = (
  stroke: SnappableStroke,
  sourceWidth: number,
  sourceHeight: number,
  axisSnapRad = rad(AXIS_SNAP_MID_DEG),
): TidyResult | null => {
  if (stroke.symbolId || stroke.points.length < 8) return null
  const mm = sourceWidth / A4_WIDTH_MM
  const raw: P[] = stroke.points.map((p) => ({ x: p.x * sourceWidth, y: p.y * sourceHeight }))
  const len = pathLen(raw)
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const p of raw) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
  }
  const diagonal = hypot(maxX - minX, maxY - minY)
  if (diagonal < 18 * mm || len < 20 * mm) return null
  if (looksLikeWriting(raw, mm)) return null

  const step = Math.max(1.2, len / 220)
  let path = resample(raw, step)
  if (path.length < 12) return null
  path = smoothOpen(path, 2, 2)
  const n = path.length
  const gap = hypot(path[n - 1].x - path[0].x, path[n - 1].y - path[0].y)
  let closed = gap <= Math.max(0.12 * diagonal, 3 * mm) && gap <= 0.4 * len && len > diagonal * 1.6
  if (closed && gap > 1.5 * mm) {
    // A stroke that only ends near its start is not a closed outline: the pen has to be heading back to the start.
    const back = path[Math.max(0, n - 1 - 8)]
    const hx = path[n - 1].x - back.x
    const hy = path[n - 1].y - back.y
    const gx = path[0].x - path[n - 1].x
    const gy = path[0].y - path[n - 1].y
    const cos = (hx * gx + hy * gy) / Math.max(1e-6, hypot(hx, hy) * hypot(gx, gy))
    if (cos < Math.cos(rad(70))) closed = false
  }

  const arm = Math.max(4, Math.min(14, Math.round((0.036 * len) / step)))
  const minGap = Math.max(3, Math.round(arm * 0.9))

  let ring: P[] = path
  let corners = findCorners(path, arm, minGap)
  // A closed outline is a ring: corners may also sit on its seam.
  let breaks: number[]
  if (closed) {
    ring = path.slice(0, -1)
    // The seam is a corner when the directions meeting there differ much.
    const m = ring.length
    const back = ring[(m - arm + m) % m]
    const fwd = ring[arm % m]
    const seamTurn = turnBetween(back, ring[0], fwd)
    if (deg(seamTurn) >= CORNER_DEG || corners.length === 0) corners = [0, ...corners.filter((i) => i > minGap && i < m - minGap)]
    else {
      // Rotate so that the ring starts at its first corner; the seam becomes ordinary.
      const first = corners[0]
      ring = [...ring.slice(first), ...ring.slice(0, first)]
      corners = corners.map((i) => (i - first + m) % m).sort((a, b) => a - b)
    }
    if (!corners.length || corners[0] !== 0) corners = [0, ...corners]
    breaks = corners
  } else breaks = [0, ...corners, n - 1]

  // Smooth closed figure without a corner: smooth the ring itself.
  if (closed && breaks.length === 1) {
    const sm = smoothRing(ring, Math.max(2, Math.round(arm * 0.6)), 3)
    const out = [...sm, sm[0]]
    return finish(stroke, raw, out, true, diagonal, sourceWidth, sourceHeight, { corners: 0, polygon: false })
  }

  const pieces: Piece[] = []
  const count = closed ? breaks.length : breaks.length - 1
  const source = closed ? ring : path
  const total = source.length
  for (let k = 0; k < count; k += 1) {
    const a = breaks[k]
    const b = closed ? (k + 1 < breaks.length ? breaks[k + 1] : total) : breaks[k + 1]
    let pts = source.slice(a, b + 1)
    if (closed && b >= total) pts = [...source.slice(a), source[0]]
    if (pts.length < 3) continue
    const len = pathLen(pts)
    const startsAtCorner = closed || k > 0
    const endsAtCorner = closed || k < count - 1
    const trim = Math.max(1, Math.round(arm * 0.5))
    pieces.push({ pts, len, ...classify(pts, diagonal, startsAtCorner ? trim : 0, endsAtCorner ? trim : 0), v0: 0, v1: 0 })
  }
  if (!pieces.length) return null

  constrainDirections(pieces, axisSnapRad)
  pieces.forEach((piece) => { if (piece.type === 'line') recentre(piece) })

  // Vertices: one at each break, plus the two ends of an open stroke.
  const vertexCount = closed ? pieces.length : pieces.length + 1
  const vertices: P[] = []
  for (let v = 0; v < vertexCount; v += 1) {
    const before = closed ? pieces[(v - 1 + pieces.length) % pieces.length] : pieces[v - 1]
    const after = closed ? pieces[v % pieces.length] : pieces[v]
    const at = after ? after.pts[0] : before.pts[before.pts.length - 1]
    let vertex: P = at
    if (before && after) {
      const meet = before.type === 'line' && after.type === 'line'
        ? intersect({ c: before.centre, d: before.dir }, { c: after.centre, d: after.dir })
        : null
      const mid = { x: (before.pts[before.pts.length - 1].x + after.pts[0].x) / 2, y: (before.pts[before.pts.length - 1].y + after.pts[0].y) / 2 }
      // A mitre far from the drawn corner is not the corner.
      vertex = meet && hypot(meet.x - mid.x, meet.y - mid.y) <= 0.35 * Math.min(before.len, after.len) + 2 * mm ? meet : mid
    } else if (after && after.type === 'line') {
      vertex = perpendicularFoot({ c: after.centre, d: after.dir }, after.pts[0])
    } else if (before && before.type === 'line') {
      vertex = perpendicularFoot({ c: before.centre, d: before.dir }, before.pts[before.pts.length - 1])
    }
    vertices.push(vertex)
  }
  // Corners that were drawn on top of each other (an arrow head's tip) become one point.
  const mergeDist = Math.max(0.05 * diagonal, 2.5 * mm)
  for (let a = 0; a < vertices.length; a += 1) {
    for (let b = a + 2; b < vertices.length; b += 1) {
      if (closed && a === 0 && b === vertices.length - 1) continue
      if (hypot(vertices[a].x - vertices[b].x, vertices[a].y - vertices[b].y) <= mergeDist) {
        const mid = { x: (vertices[a].x + vertices[b].x) / 2, y: (vertices[a].y + vertices[b].y) / 2 }
        vertices[a] = mid
        vertices[b] = mid
      }
    }
  }
  pieces.forEach((piece, index) => {
    piece.v0 = index
    piece.v1 = closed ? (index + 1) % vertices.length : index + 1
  })

  // Regular polygon / star from an all-straight closed outline.
  if (closed && pieces.every((piece) => piece.type === 'line')) {
    const regular = regularize(vertices, axisSnapRad)
    if (regular) {
      const out = [...regular, regular[0]]
      return finish(stroke, raw, resampleVertices(out, step), true, diagonal, sourceWidth, sourceHeight, { corners: regular.length, polygon: true })
    }
  }

  // Assemble the output piece by piece.
  const out: P[] = []
  for (const piece of pieces) {
    const from = vertices[piece.v0]
    const to = vertices[piece.v1]
    let part: P[]
    if (piece.type === 'line' || hypot(to.x - from.x, to.y - from.y) < 1e-6) {
      part = [from, to]
    } else if (piece.type === 'arc' && piece.circle) {
      const middle = piece.pts[Math.floor(piece.pts.length / 2)]
      const bulge = { x: piece.circle.cx + (middle.x - piece.circle.cx) * (piece.circle.r / Math.max(1e-6, hypot(middle.x - piece.circle.cx, middle.y - piece.circle.cy))), y: piece.circle.cy + (middle.y - piece.circle.cy) * (piece.circle.r / Math.max(1e-6, hypot(middle.x - piece.circle.cx, middle.y - piece.circle.cy))) }
      const circle = circleThrough(from, bulge, to) ?? piece.circle
      part = sampleArc(circle, from, bulge, to, Math.max(2, step * 1.5))
    } else {
      const q = piece.pts.slice()
      q[0] = from
      q[q.length - 1] = to
      const smooth = smoothOpen(q, 2, 2)
      part = sampleBezier(fitCurve(smooth, Math.max(1.5, 0.016 * piece.len)), Math.max(2, step * 1.5))
    }
    if (out.length) part = part.slice(1)
    out.push(...part)
  }
  if (closed) out.push({ ...out[0] })
  return finish(stroke, raw, resampleVertices(out, step), closed, diagonal, sourceWidth, sourceHeight, { corners: closed ? pieces.length : pieces.length - 1, polygon: closed && pieces.every((piece) => piece.type === 'line') })
}

/** Straight parts get a sample every few pixels so the ink renderer draws them the same as freehand ink. */
const resampleVertices = (pts: P[], step: number): P[] => {
  const out: P[] = [pts[0]]
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]
    const b = pts[i]
    const d = hypot(b.x - a.x, b.y - a.y)
    const k = Math.max(1, Math.ceil(d / (step * 3)))
    for (let s = 1; s <= k; s += 1) out.push({ x: a.x + ((b.x - a.x) * s) / k, y: a.y + ((b.y - a.y) * s) / k })
  }
  return out
}

const finish = (
  stroke: SnappableStroke,
  raw: P[],
  out: P[],
  closed: boolean,
  diagonal: number,
  sourceWidth: number,
  sourceHeight: number,
  meta: { corners: number; polygon: boolean },
): TidyResult | null => {
  if (out.length < 2 || out.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null
  // Never stray: every raw sample must be near the result, and the result must cover the raw stroke.
  let worst = 0
  for (const p of raw) worst = Math.max(worst, distToPath(p, out))
  if (worst > MAX_STRAY * diagonal + 2) return null
  let miss = 0
  for (let i = 0; i < out.length; i += Math.max(1, Math.floor(out.length / 60))) miss = Math.max(miss, distToPath(out[i], raw))
  if (miss > MAX_STRAY * diagonal + 2) return null
  // The result must be a visible improvement or at least not a flattening to a dot.
  if (pathLen(out) < 0.5 * pathLen(raw)) return null
  const first = stroke.points[0]
  const mean = (key: 'pressure' | 'tiltX' | 'tiltY') => stroke.points.reduce((s, p) => s + p[key], 0) / stroke.points.length
  const pressure = mean('pressure')
  const tiltX = mean('tiltX')
  const tiltY = mean('tiltY')
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
  const points: StrokePoint[] = out.map((p, i) => ({
    x: clamp01(p.x / sourceWidth),
    y: clamp01(p.y / sourceHeight),
    t: first.t + i,
    pressure,
    tiltX,
    tiltY,
    pointerType: first.pointerType || 'pen',
  }))
  return { kind: 'figure', confidence: 1, stroke: { ...stroke, points }, corners: meta.corners, closed, polygon: meta.polygon }
}

export type SnapOrTidyResult = {
  kind: ShapeSnapKind | 'figure'
  stroke: SnappableStroke
  confidence: number
}

/**
 * The hold's result: a known figure when one is certain, otherwise the tidied
 * stroke. A regular polygon that the circle fit swallowed (a hexagon is round
 * enough to pass for a circle) is the tidied polygon, not a circle.
 */
export const snapOrTidy = (
  stroke: SnappableStroke,
  sourceWidth: number,
  sourceHeight: number,
  sensitivity = SHAPE_SNAP_SENSITIVITY_DEFAULT,
  penDown?: { x: number; y: number } | null,
): SnapOrTidyResult | null => {
  const profile = shapeSnapProfile(sensitivity)
  const known = snapStrokeToShape(stroke, sourceWidth, sourceHeight, sensitivity, penDown)
  const certain = known && known.confidence >= profile.minConfidence ? known : null
  if (certain && certain.kind !== 'circle' && certain.kind !== 'ellipse') return certain
  const tidy = tidyStroke(stroke, sourceWidth, sourceHeight, profile.axisSnapRad)
  if (!certain) return tidy
  return tidy && tidy.polygon && tidy.closed && tidy.corners >= 5 ? tidy : certain
}
