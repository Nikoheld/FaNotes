/**
 * Fairing of one handwritten stroke for the strongest beautify level.
 *
 * The stroke is cut at its real corners (a turn that stays sharp when looked at
 * from close by), every part between two corners is smoothed without shrinking
 * it (Taubin smoothing, the ends of a part stay where they are), and a part that
 * is nearly straight (stems and bars: l, t, T, H, A) becomes nearly straight.
 * Loops, dots, the corners and the ends of the stroke (where joined letters
 * meet) stay. The result has as many samples as the input: each written sample
 * is moved to the faired curve at the same place along the stroke, so time and
 * pressure keep their meaning.
 */

type XY = { x: number; y: number }

/** The sampling step of the fairing is a twelfth of the letter height (0.3 mm for letters of 3.5 mm), within these limits. */
const STEP_SHARE = 1 / 12
const STEP_MIN_MM = 0.15
const STEP_MAX_MM = 0.8
/** Arm of the corner test in steps (about 1.2 mm), and the short arm that must still show the turn. */
const ARM = 4
const SHORT_ARM = 2
const CORNER_DEG = 65
/** The turn seen from the short arm must be this share of the turn seen from the long arm (a round curve halves, a corner does not). */
const SHARP_SHARE = 0.72
const TAUBIN_PAIRS = 50
const LAMBDA = 0.5
const MU = -0.53
/** A whole stroke is a stem or a bar when it sags no more than this share of its length; a part between two corners must be nearly straight and long against the letter. */
const STRAIGHT_DEV_WHOLE = 0.07
const STRAIGHT_DEV_PART = 0.035
const STRAIGHT_BLEND = 0.92

const turnOf = (a: XY, b: XY, c: XY) => {
  const ux = b.x - a.x
  const uy = b.y - a.y
  const vx = c.x - b.x
  const vy = c.y - b.y
  if (!(ux || uy) || !(vx || vy)) return 0
  return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy))
}

const lightSmooth = (pts: XY[]): XY[] => {
  let cur = pts
  for (let pass = 0; pass < 2; pass += 1) {
    const next = cur.slice()
    for (let i = 1; i < cur.length - 1; i += 1) next[i] = { x: (cur[i - 1].x + 2 * cur[i].x + cur[i + 1].x) / 4, y: (cur[i - 1].y + 2 * cur[i].y + cur[i + 1].y) / 4 }
    cur = next
  }
  return cur
}

/** Indexes of the sharp corners of an evenly sampled path. */
const sharpCorners = (path: XY[]): number[] => {
  const m = path.length
  if (m < 2 * ARM + 2) return []
  const q = lightSmooth(path)
  const long = new Array<number>(m).fill(0)
  const short = new Array<number>(m).fill(0)
  for (let k = ARM; k < m - ARM; k += 1) {
    long[k] = turnOf(q[k - ARM], q[k], q[k + ARM])
    short[k] = turnOf(q[k - SHORT_ARM], q[k], q[k + SHORT_ARM])
  }
  const limit = (CORNER_DEG * Math.PI) / 180
  const corners: number[] = []
  for (let k = ARM; k < m - ARM; k += 1) {
    if (long[k] < limit || short[k] < SHARP_SHARE * long[k]) continue
    let peak = true
    for (let j = Math.max(ARM, k - ARM); j <= Math.min(m - ARM - 1, k + ARM); j += 1) if (long[j] > long[k] || (long[j] === long[k] && j < k)) { peak = false; break }
    if (peak) corners.push(k)
  }
  return corners
}

const taubin = (piece: XY[]): XY[] => {
  let cur = piece.map((p) => ({ ...p }))
  for (let pair = 0; pair < TAUBIN_PAIRS; pair += 1) {
    for (const factor of [LAMBDA, MU]) {
      const next = cur.map((p) => ({ ...p }))
      for (let i = 1; i < cur.length - 1; i += 1) {
        next[i].x = cur[i].x + factor * ((cur[i - 1].x + cur[i + 1].x) / 2 - cur[i].x)
        next[i].y = cur[i].y + factor * ((cur[i - 1].y + cur[i + 1].y) / 2 - cur[i].y)
      }
      cur = next
    }
  }
  return cur
}

/** A nearly straight part is drawn nearly straight: its samples move toward the chord. */
const straighten = (piece: XY[], mm: number, letterPx: number, whole: boolean): XY[] => {
  const a = piece[0]
  const b = piece[piece.length - 1]
  const chord = Math.hypot(b.x - a.x, b.y - a.y)
  if (chord < 2.5 * mm || chord < (whole ? 0.6 : 0.8) * letterPx) return piece
  const nx = (b.x - a.x) / chord
  const ny = (b.y - a.y) / chord
  let dev = 0
  let path = 0
  for (let i = 0; i < piece.length; i += 1) {
    dev = Math.max(dev, Math.abs((piece[i].x - a.x) * ny - (piece[i].y - a.y) * nx))
    if (i) path += Math.hypot(piece[i].x - piece[i - 1].x, piece[i].y - piece[i - 1].y)
  }
  if (dev > (whole ? STRAIGHT_DEV_WHOLE : STRAIGHT_DEV_PART) * chord || path > 1.12 * chord) return piece
  return piece.map((p) => {
    const along = (p.x - a.x) * nx + (p.y - a.y) * ny
    const fx = a.x + nx * along
    const fy = a.y + ny * along
    return { x: p.x + STRAIGHT_BLEND * (fx - p.x), y: p.y + STRAIGHT_BLEND * (fy - p.y) }
  })
}

/**
 * Faired positions of the samples (page pixels), or null when the stroke is too
 * short to fair (a dot, a tick).
 */
export const fairStroke = (xs: readonly number[], ys: readonly number[], mm: number, letterPx = 3.5 * mm): { x: number[]; y: number[] } | null => {
  const n = xs.length
  if (n < 6) return null
  const cum = new Array<number>(n).fill(0)
  for (let i = 1; i < n; i += 1) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  const total = cum[n - 1]
  if (total < 3 * mm) return null
  const step = Math.min(STEP_MAX_MM * mm, Math.max(STEP_MIN_MM * mm, letterPx * STEP_SHARE))
  const m = Math.max(8, Math.round(total / step))
  // Even resampling along the written path.
  const path: XY[] = []
  let seg = 1
  for (let k = 0; k <= m; k += 1) {
    const s = (k / m) * total
    while (seg < n - 1 && cum[seg] < s) seg += 1
    const span = cum[seg] - cum[seg - 1]
    const t = span > 1e-9 ? (s - cum[seg - 1]) / span : 0
    path.push({ x: xs[seg - 1] + (xs[seg] - xs[seg - 1]) * t, y: ys[seg - 1] + (ys[seg] - ys[seg - 1]) * t })
  }
  const breaks = [0, ...sharpCorners(path), m]
  const faired: XY[] = new Array(m + 1)
  for (let b = 0; b < breaks.length - 1; b += 1) {
    const from = breaks[b]
    const to = breaks[b + 1]
    let piece = path.slice(from, to + 1)
    if (piece.length >= 5) piece = straighten(taubin(piece), mm, letterPx, breaks.length === 2)
    piece.forEach((p, i) => { faired[from + i] = p })
  }
  // Every written sample goes to the faired curve at its own place along the stroke.
  const outX = new Array<number>(n)
  const outY = new Array<number>(n)
  for (let i = 0; i < n; i += 1) {
    const u = (cum[i] / total) * m
    const lo = Math.min(m - 1, Math.floor(u))
    const t = u - lo
    outX[i] = faired[lo].x + (faired[lo + 1].x - faired[lo].x) * t
    outY[i] = faired[lo].y + (faired[lo + 1].y - faired[lo].y) * t
  }
  outX[0] = xs[0]
  outY[0] = ys[0]
  outX[n - 1] = xs[n - 1]
  outY[n - 1] = ys[n - 1]
  return { x: outX, y: outY }
}

/** Number of sharp corners of a stroke, seen the way the fairing sees them (the guard of the strong level compares it before and after). */
export const countSharpCorners = (xs: readonly number[], ys: readonly number[], mm: number, letterPx = 3.5 * mm): number => {
  const n = xs.length
  if (n < 6) return 0
  const cum = new Array<number>(n).fill(0)
  for (let i = 1; i < n; i += 1) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  const total = cum[n - 1]
  if (total < 3 * mm) return 0
  const step = Math.min(STEP_MAX_MM * mm, Math.max(STEP_MIN_MM * mm, letterPx * STEP_SHARE))
  const m = Math.max(8, Math.round(total / step))
  const path: XY[] = []
  let seg = 1
  for (let k = 0; k <= m; k += 1) {
    const s = (k / m) * total
    while (seg < n - 1 && cum[seg] < s) seg += 1
    const span = cum[seg] - cum[seg - 1]
    const t = span > 1e-9 ? (s - cum[seg - 1]) / span : 0
    path.push({ x: xs[seg - 1] + (xs[seg] - xs[seg - 1]) * t, y: ys[seg - 1] + (ys[seg] - ys[seg - 1]) * t })
  }
  return sharpCorners(path).length
}
