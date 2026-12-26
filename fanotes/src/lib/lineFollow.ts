import type { StrokePoint } from '../../../src/types'
import { pinToAxis, snapLineToAxis } from './shapeSnap'

/**
 * A line the hold straightened keeps following the pen until it lifts. The
 * start stays on the point where the pen touched down. While the end is
 * within the axis limit the line is exactly horizontal or vertical; once the
 * pen leaves that range the line is free, so a slant just beside the axis is
 * possible too: pull the end out and bring it back to the angle wanted. Close
 * to the axis again (under 2 degrees) it locks back.
 */
export type LineFollow = {
  /** Pen-down point and current end, in page pixels. */
  anchor: { x: number; y: number }
  /** The same pen-down point as 0..1 of the page: an axis lock reuses these numbers unchanged. */
  anchorNorm: { x: number; y: number }
  end: { x: number; y: number }
  moved: boolean
  released: boolean
}

const RELOCK_RAD = (2 * Math.PI) / 180

export const startLineFollow = (
  anchor: { x: number; y: number },
  anchorNorm: { x: number; y: number },
  end: { x: number; y: number },
): LineFollow => ({
  anchor, anchorNorm, end, moved: false, released: false,
})

/**
 * The page can grow, or its sheet change its height, while the line follows the pen. The points of the line are moved with
 * that; the line is drawn anew from where they are now, not from where the hold found them.
 */
export const keepFollowOnLine = (state: LineFollow, points: readonly { x: number; y: number }[], pageWidth: number, pageHeight: number) => {
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) return
  // Both count: a page that grows keeps the pixels of the line and changes its fractions, a stretched one the reverse.
  const shares = Math.abs(state.anchorNorm.x - first.x) + Math.abs(state.anchorNorm.y - first.y)
  if (shares < 1e-9 && Math.hypot(state.anchor.x - first.x * pageWidth, state.anchor.y - first.y * pageHeight) < 1e-6) return
  state.anchor = { x: first.x * pageWidth, y: first.y * pageHeight }
  state.anchorNorm = { x: first.x, y: first.y }
  state.end = { x: last.x * pageWidth, y: last.y * pageHeight }
}

/**
 * Next end of the line for a pen sample. `deadPx` is the still-hold wobble and
 * the small move as the pen leaves the glass: smaller moves change nothing.
 */
export const followLineSample = (
  state: LineFollow,
  pen: { x: number; y: number },
  axisRad: number,
  deadPx: number,
): { end: { x: number; y: number }; changed: boolean } => {
  if (!state.moved && Math.hypot(pen.x - state.end.x, pen.y - state.end.y) < deadPx) return { end: state.end, changed: false }
  state.moved = true
  const tilt = (point: { x: number; y: number }) => Math.atan2(
    Math.min(Math.abs(point.y - state.anchor.y), Math.abs(point.x - state.anchor.x)),
    Math.max(Math.abs(point.y - state.anchor.y), Math.abs(point.x - state.anchor.x)),
  )
  const limit = state.released ? RELOCK_RAD : axisRad
  let end = pen
  if (tilt(pen) <= limit) end = snapLineToAxis(state.anchor, pen, limit)[1]
  else state.released = true
  if (end.x === state.end.x && end.y === state.end.y) return { end: state.end, changed: false }
  state.end = end
  return { end, changed: true }
}

/** Sampled points of the line, in the pen's own sample style. */
export const lineFollowPoints = (
  state: LineFollow,
  template: StrokePoint,
  pageWidth: number,
  pageHeight: number,
): StrokePoint[] => {
  const { anchor, end } = state
  const steps = Math.max(2, Math.round(Math.hypot(end.x - anchor.x, end.y - anchor.y) / 10))
  const points: StrokePoint[] = []
  for (let step = 0; step <= steps; step += 1) {
    const share = step / steps
    // The first and the last sample are exactly the pen-down point and the end.
    const x = step === 0 ? anchor.x : step === steps ? end.x : anchor.x + (end.x - anchor.x) * share
    const y = step === 0 ? anchor.y : step === steps ? end.y : anchor.y + (end.y - anchor.y) * share
    points.push({ ...template, x: x / pageWidth, y: y / pageHeight, t: template.t + step })
  }
  return pinToAxis(points, state.anchorNorm, end.y === anchor.y, end.x === anchor.x)
}
