// Turning an ink selection with the rotate handle: which angle the pen's position means.
// Angles are degrees clockwise on screen, counted from the orientation the selection had when it was first turned
// (0 puts it back exactly). The pointer's angle is followed without wrapping, so a turn can pass 180 degrees.
// Detents catch the angle: strong ones at every 45 degrees, weak ones at the other multiples of 15. A caught angle is
// held until the pen leaves a wider zone (hysteresis), so a tremble does not shake it loose. Alt gives whole degrees
// without detents; Shift gives plain 15 degree steps. Whole degrees always.

export type TurnMode = 'detents' | 'steps' | 'free'

export type TurnDetent = 'strong' | 'weak' | null

/** How close (degrees) the pen has to come to catch a detent, and how far it has to go to let it go. */
export const TURN_CAPTURE = { strong: 3, weak: 1 } as const
export const TURN_RELEASE = { strong: 6, weak: 2.5 } as const

const kindOf = (angle: number): Exclude<TurnDetent, null> => (Math.abs(((angle % 45) + 45) % 45) < 1e-9 ? 'strong' : 'weak')

export type TurnPick = { angle: number; held: number | null; detent: TurnDetent }

/** Whole degrees, never -0. */
const whole = (value: number) => {
  const rounded = Math.round(value)
  return Object.is(rounded, -0) ? 0 : rounded
}

/**
 * The angle for a pointer at `raw` degrees (unwrapped, from the original orientation). `held` is the detent caught on the
 * previous move (null when none); hand back the `held` of the result on the next call.
 */
export const pickTurnAngle = (raw: number, held: number | null, mode: TurnMode): TurnPick => {
  if (mode === 'free') return { angle: whole(raw), held: null, detent: null }
  if (mode === 'steps') {
    const angle = whole(Math.round(raw / 15) * 15)
    return { angle, held: angle, detent: kindOf(angle) }
  }
  if (held !== null) {
    const kind = kindOf(held)
    if (Math.abs(raw - held) <= TURN_RELEASE[kind]) return { angle: held, held, detent: kind }
  }
  const near = whole(Math.round(raw / 15) * 15)
  const kind = kindOf(near)
  if (Math.abs(raw - near) <= TURN_CAPTURE[kind]) return { angle: near, held: near, detent: kind }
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
