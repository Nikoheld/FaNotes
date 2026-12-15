/**
 * True when one of the strokes already is a full circle around the same centre with the same radius (within `tolMm`).
 * A second tap on the same circle then has nothing to add: it would only stack identical ink.
 * `rx`/`ry` are the radii of the circle in normalised sheet units, `radiusMm` in millimetres.
 */
export const hasSameCircle = (
  strokes: ReadonlyArray<{ points: ReadonlyArray<{ x: number; y: number }> }>,
  x: number,
  y: number,
  rx: number,
  ry: number,
  radiusMm: number,
  tolMm = 0.1,
): boolean => {
  if (!(rx > 0) || !(ry > 0) || !(radiusMm > 0)) return false
  const mmX = radiusMm / rx
  const mmY = radiusMm / ry
  const offRing = (point: { x: number; y: number }) => Math.abs(Math.hypot((point.x - x) * mmX, (point.y - y) * mmY) - radiusMm) > tolMm
  for (const stroke of strokes) {
    const points = stroke.points
    if (points.length < 24 || offRing(points[0])) continue
    const step = Math.max(1, Math.floor(points.length / 72))
    let ok = true
    let previous = Number.NaN
    let first = Number.NaN
    let widest = 0
    for (let index = 0; index < points.length && ok; index += step) {
      const point = points[index]
      if (offRing(point)) { ok = false; break }
      const angle = Math.atan2((point.y - y) * mmY, (point.x - x) * mmX)
      if (Number.isNaN(first)) first = angle
      else widest = Math.max(widest, Math.abs(Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous))))
      previous = angle
    }
    if (!ok) continue
    // Closed: the last point meets the first, and no step of the walk jumps more than 20 degrees.
    const last = points[points.length - 1]
    const closed = Math.hypot((last.x - points[0].x) * mmX, (last.y - points[0].y) * mmY) <= 2 * tolMm + 1e-6
    if (closed && widest < Math.PI / 9 && !offRing(last)) return true
  }
  return false
}
