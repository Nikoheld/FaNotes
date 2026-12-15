// Turning an ink selection with the rotate handle: which angle the pen's position means.
// Angles are degrees clockwise on screen, counted from the orientation the selection had when it was first turned
// (0 puts it back exactly). The pointer's angle is followed without wrapping, so a turn can pass 180 degrees.
// Detents sit at every multiple of 15 degrees (the ones at 45, 90, ... are "strong", only for the look). The user's
// "Einrasten beim Drehen" setting (turnSnapDegrees) is how far the pen may be from a detent and still be held there: one
// zone for catching and letting go, the same for every detent. 0 (Aus) means no detents. Alt gives whole degrees
// without detents; Shift gives plain 15 degree steps. Whole degrees always.

export type TurnMode = 'detents' | 'steps' | 'free'

export type TurnDetent = 'strong' | 'weak' | null

/** The choices of the "Einrasten beim Drehen" setting, in degrees (0 = Aus). */
export const TURN_SNAP_CHOICES = [0, 1, 3, 6] as const

export type TurnSnapDegrees = (typeof TURN_SNAP_CHOICES)[number]

/** Default: the angle shows exactly 0 only while the pen is within 1 degree of it. */
export const DEFAULT_TURN_SNAP: TurnSnapDegrees = 1

/** A stored setting value as a known choice; anything else gives the default. */
export const normalizeTurnSnap = (value: unknown): TurnSnapDegrees =>
  (TURN_SNAP_CHOICES as readonly unknown[]).includes(value) ? value as TurnSnapDegrees : DEFAULT_TURN_SNAP

/** Strong detents at every 45 degrees, weak ones at the other multiples of 15 (the hold zone is the same for both). */
export const turnDetentKind = (angle: number): Exclude<TurnDetent, null> => (Math.abs(((angle % 45) + 45) % 45) < 1e-9 ? 'strong' : 'weak')

/**
 * The detent (a multiple of 15) that holds a pen at `raw` degrees with a hold zone of `snap` degrees, or null. `held` is
 * the detent held on the previous move; it keeps holding while the pen is inside its zone.
 */
export const turnDetentAt = (raw: number, held: number | null, snap: number): number | null => {
  const zone = normalizeTurnSnap(snap)
  if (zone === 0 || !Number.isFinite(raw)) return null
  if (held !== null && Math.abs(raw - held) <= zone) return held
  const near = Math.round(raw / 15) * 15 || 0
  return Math.abs(raw - near) <= zone ? near : null
}

export type TurnPick = { angle: number; held: number | null; detent: TurnDetent }

/** Whole degrees, never -0. */
const whole = (value: number) => {
  const rounded = Math.round(value)
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * The angle for a pointer at `raw` degrees (unwrapped, from the original orientation). `held` is the detent caught on the
 * previous move (null when none); hand back the `held` of the result on the next call. `snap` is the hold zone in
 * degrees (the "Einrasten beim Drehen" setting; 0 = no detents).
 */
export const pickTurnAngle = (raw: number, held: number | null, mode: TurnMode, snap: number = DEFAULT_TURN_SNAP): TurnPick => {
  if (mode === 'free') return { angle: whole(raw), held: null, detent: null }
  if (mode === 'steps') {
    const angle = whole(Math.round(raw / 15) * 15)
    return { angle, held: angle, detent: turnDetentKind(angle) }
  }
  const detent = turnDetentAt(raw, held, snap)
  if (detent !== null) return { angle: detent, held: detent, detent: turnDetentKind(detent) }
  return { angle: whole(raw), held: null, detent: null }
}

/** The angle of an unwrapped pointer track: adds the shortest step from `previous` to `next` (both -180..180) to `total`. */
export const followPointerAngle = (total: number, previous: number, next: number) => {
  let step = next - previous
  if (step > 180) step -= 360
  if (step <= -180) step += 360
  return total + step
}

/** An angle shown to the user: -180..180, to one decimal. */
export const shownTurnAngle = (angle: number) => {
  let value = angle % 360
  if (value > 180) value -= 360
  if (value <= -180) value += 360
  // One decimal: a dragged angle is whole, a typed one may be 22.5.
  const tenth = Math.round(value * 10) / 10
  return Object.is(tenth, -0) ? 0 : tenth
}

/** True when two angles are the same orientation. */
export const sameOrientation = (a: number, b: number) => {
  const gap = (((a - b) % 360) + 360) % 360
  return gap < 1e-6 || 360 - gap < 1e-6
}
