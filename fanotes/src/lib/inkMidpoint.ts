/**
 * Midpoint tool: snapping a tap to a stroke end, a sharp corner or an earlier
 * midpoint mark, and the small "x" that marks the middle. Pure, so a Node check
 * and the Android port run the same steps. Positions are 0–1 of the sheet;
 * `sheetWidth` and `sheetHeight` are the sheet's on-screen size in CSS px / dp.
 */

export type MidpointPoint = { x: number; y: number }

export type MidpointStroke = {
  brush?: string
  points: ReadonlyArray<MidpointPoint>
}

export const MIDPOINT_SNAP_PX = 12
export const MIDPOINT_ARM_PX = 5
/** Minimum turn (degrees) for a polyline vertex to count as a sharp corner. */
export const MIDPOINT_CORNER_DEG = 50
/** Samples closer than this (px) are merged before corners are measured, so pen jitter is no corner. */
const CORNER_STEP_PX = 5

export const midpointOf = (a: MidpointPoint, b: MidpointPoint): MidpointPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** Decimates a polyline to vertices at least `step` px apart. The last sample always stays. */
const decimate = (points: ReadonlyArray<MidpointPoint>, sheetWidth: number, sheetHeight: number, step: number) => {
  const out: MidpointPoint[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (!last || Math.hypot((point.x - last.x) * sheetWidth, (point.y - last.y) * sheetHeight) >= step) out.push(point)
  }
  const end = points[points.length - 1]
  if (out.length && out[out.length - 1] !== end) {
    const last = out[out.length - 1]
    if (Math.hypot((end.x - last.x) * sheetWidth, (end.y - last.y) * sheetHeight) < step && out.length > 1) out[out.length - 1] = end
    else out.push(end)
  }
  return out
}

/** Snap candidates of one stroke: both ends and every sharp corner. */
export const strokeSnapTargets = (stroke: MidpointStroke, sheetWidth: number, sheetHeight: number): MidpointPoint[] => {
  if (stroke.points.length === 0) return []
  const first = stroke.points[0]
  const last = stroke.points[stroke.points.length - 1]
  const targets: MidpointPoint[] = [first]
  if (stroke.points.length > 1) targets.push(last)
  if (stroke.points.length < 3) return targets
  const path = decimate(stroke.points, sheetWidth, sheetHeight, CORNER_STEP_PX)
  for (let index = 1; index < path.length - 1; index += 1) {
    const ax = (path[index].x - path[index - 1].x) * sheetWidth
    const ay = (path[index].y - path[index - 1].y) * sheetHeight
    const bx = (path[index + 1].x - path[index].x) * sheetWidth
    const by = (path[index + 1].y - path[index].y) * sheetHeight
    const la = Math.hypot(ax, ay)
    const lb = Math.hypot(bx, by)
    if (la === 0 || lb === 0) continue
    const cos = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))
    if (Math.acos(cos) * 180 / Math.PI >= MIDPOINT_CORNER_DEG) targets.push(path[index])
  }
  return targets
}

export type MidpointSnap = { x: number; y: number; snapped: boolean }

/**
 * The tap, or the nearest snap target within `radiusPx`. Fills never snap.
 * `centres` are the centres of earlier midpoint marks.
 */
export const snapMidpointTap = (
  tap: MidpointPoint,
  strokes: ReadonlyArray<MidpointStroke>,
  centres: ReadonlyArray<MidpointPoint>,
  sheetWidth: number,
  sheetHeight: number,
  radiusPx = MIDPOINT_SNAP_PX,
): MidpointSnap => {
  let best: MidpointPoint | null = null
  let bestDistance = radiusPx
  const consider = (candidate: MidpointPoint) => {
    const distance = Math.hypot((candidate.x - tap.x) * sheetWidth, (candidate.y - tap.y) * sheetHeight)
    if (distance <= bestDistance) {
      bestDistance = distance
      best = candidate
    }
  }
  for (const centre of centres) consider(centre)
  const rx = radiusPx / sheetWidth
  const ry = radiusPx / sheetHeight
  for (const stroke of strokes) {
    if (stroke.brush === 'fill' || stroke.points.length === 0) continue
    // Cheap reject: the tap must be near the stroke's box before corners are measured.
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
    if (tap.x < x0 - rx || tap.x > x1 + rx || tap.y < y0 - ry || tap.y > y1 + ry) continue
    for (const target of strokeSnapTargets(stroke, sheetWidth, sheetHeight)) consider(target)
  }
  return best ? { x: (best as MidpointPoint).x, y: (best as MidpointPoint).y, snapped: true } : { x: tap.x, y: tap.y, snapped: false }
}

/** Two short crossing segments (an "x") around `centre`, arms of `armPx` on screen. */
export const midpointMarkSegments = (
  centre: MidpointPoint,
  sheetWidth: number,
  sheetHeight: number,
  armPx = MIDPOINT_ARM_PX,
): Array<[MidpointPoint, MidpointPoint]> => {
  const dx = armPx / sheetWidth
  const dy = armPx / sheetHeight
  return [
    [{ x: centre.x - dx, y: centre.y - dy }, { x: centre.x + dx, y: centre.y + dy }],
    [{ x: centre.x - dx, y: centre.y + dy }, { x: centre.x + dx, y: centre.y - dy }],
  ]
}

/** Width of the "x" strokes: three quarters of the pen, never thinner than 1.5. */
export const midpointMarkWidth = (penWidth: number) => Math.max(1.5, penWidth * 0.75)
