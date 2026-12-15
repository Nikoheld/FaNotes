// The compass as a dial: what the pen's position means while an arc is drawn, and where an arc starts.
// The sweep is counted in degrees from the start point (unwrapped, so an arc may pass 180). Detents catch it like the
// lasso rotation (inkTurnAngle.ts): strong ones at every 45 degrees (90 included), weak ones at the other multiples of
// 15. A caught sweep is held until the pen leaves a wider zone, so a trembling hand does not shake it loose. Between
// detents, and always with Alt, the sweep follows the pen exactly (no whole-degree steps on the ink; the pill rounds).
// The start point snaps to the four main directions of the page (0 = east, clockwise on screen) unless Alt is held;
// an ink or ruler target near the start point wins over that.
import { TURN_CAPTURE, TURN_RELEASE, type TurnDetent } from './inkTurnAngle'

export type SweepPick = { sweep: number; held: number | null; detent: TurnDetent }

/** How close (degrees) the start point has to come to 0/90/180/270 to snap there. */
export const START_SNAP_DEG = 3

const detentKind = (angle: number): Exclude<TurnDetent, null> => (Math.abs(((angle % 45) + 45) % 45) < 1e-9 ? 'strong' : 'weak')

/**
 * The sweep (degrees) for a pen at `raw` degrees from the start. `held` is the detent caught on the previous move (null
 * when none); hand back the `held` of the result on the next call. `free` (Alt) never snaps.
 */
export const pickSweep = (raw: number, held: number | null, free: boolean): SweepPick => {
  if (free || !Number.isFinite(raw)) return { sweep: Number.isFinite(raw) ? raw : 0, held: null, detent: null }
  if (held !== null) {
    const kind = detentKind(held)
    if (Math.abs(raw - held) <= TURN_RELEASE[kind]) return { sweep: held, held, detent: kind }
  }
  const near = Math.round(raw / 15) * 15 || 0
  const kind = detentKind(near)
  if (Math.abs(raw - near) <= TURN_CAPTURE[kind]) return { sweep: near, held: near, detent: kind }
  return { sweep: raw, held: null, detent: null }
}

/**
 * Where an arc starts (radians, page angle). `target` is the angle of an ink or ruler point the start snapped to (it
 * wins); else the start snaps to 0/90/180/270 degrees within START_SNAP_DEG, unless `free`.
 */
export const pickStartAngle = (raw: number, free: boolean, target: number | null = null) => {
  if (target !== null && Number.isFinite(target)) return target
  if (free) return raw
  const quarter = Math.PI / 2
  const near = Math.round(raw / quarter) * quarter
  return Math.abs(raw - near) <= START_SNAP_DEG * Math.PI / 180 ? near : raw
}

/** The sweep shown in the pill: whole degrees, never "-0". */
export const sweepLabel = (sweepDeg: number) => {
  const whole = Math.round(Math.abs(sweepDeg))
  return `${whole}°`
}

/**
 * Where a straight edge (a, b, in screen-like px) crosses a circle (centre c, radius r): the crossing nearest to `near`
 * (radians), as an angle, or null when the edge misses the circle or the crossing is farther than `reach` px from the
 * point of the circle at `near`.
 */
export const edgeCrossingAngle = (
  c: { x: number; y: number },
  r: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
  near: number,
  reach: number,
) => {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const fx = a.x - c.x
  const fy = a.y - c.y
  const qa = dx * dx + dy * dy
  if (qa < 1e-12) return null
  const qb = 2 * (fx * dx + fy * dy)
  const qc = fx * fx + fy * fy - r * r
  const disc = qb * qb - 4 * qa * qc
  if (disc < 0) return null
  const root = Math.sqrt(disc)
  const pen = { x: c.x + Math.cos(near) * r, y: c.y + Math.sin(near) * r }
  let best: number | null = null
  let bestGap = reach
  for (const t of [(-qb - root) / (2 * qa), (-qb + root) / (2 * qa)]) {
    if (t < -1e-9 || t > 1 + 1e-9) continue
    const x = a.x + t * dx
    const y = a.y + t * dy
    const gap = Math.hypot(x - pen.x, y - pen.y)
    if (gap <= bestGap) {
      bestGap = gap
      best = Math.atan2(y - c.y, x - c.x)
    }
  }
  return best
}

/**
 * Degree ticks on the outside of the band, fixed to the page: one path, minor every 5 degrees, major every 45.
 * `inner` is the radius the ticks start at, `minor`/`major` their lengths (all px).
 */
export const dialTickPaths = (inner: number, minor: number, major: number) => {
  let minorPath = ''
  let majorPath = ''
  for (let deg = 0; deg < 360; deg += 5) {
    const isMajor = deg % 45 === 0
    const a = deg * Math.PI / 180
    const cos = Math.cos(a)
    const sin = Math.sin(a)
    const outer = inner + (isMajor ? major : minor)
    const piece = `M${(cos * inner).toFixed(2)} ${(sin * inner).toFixed(2)}L${(cos * outer).toFixed(2)} ${(sin * outer).toFixed(2)}`
    if (isMajor) majorPath += piece
    else minorPath += piece
  }
  return { minor: minorPath, major: majorPath }
}

/** Half-extent of a w×h box seen along direction `angle`: how far its centre must stay from a line across it. */
export const boxReach = (angle: number, width: number, height: number) => (
  Math.abs(Math.cos(angle)) * width / 2 + Math.abs(Math.sin(angle)) * height / 2
)
