/**
 * Where handwritten strokes touch or cross (page pixels). The strong beautify
 * level keeps strokes that belong together (the bar of an H, the stem and the
 * bar of a t, the joined pieces of a word) as one unit, and checks afterwards
 * that no touch or crossing was lost or made.
 */

export type Pt = { x: number; y: number }

export type Contact = { dist: number; /** place along stroke a (0..1) */ fa: number; /** place along stroke b (0..1) */ fb: number }

const cumulative = (pts: readonly Pt[]) => {
  const cum = new Array<number>(pts.length).fill(0)
  for (let i = 1; i < pts.length; i += 1) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return cum
}

const bounds = (pts: readonly Pt[]) => {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x0, y0, x1, y1 }
}

/** Closest point of segment p-q to c: distance and the share (0..1) along the segment. */
const toSegment = (c: Pt, p: Pt, q: Pt) => {
  const dx = q.x - p.x
  const dy = q.y - p.y
  const len2 = dx * dx + dy * dy
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / len2)) : 0
  return { dist: Math.hypot(c.x - (p.x + dx * t), c.y - (p.y + dy * t)), t }
}

const crossing = (a: Pt, b: Pt, c: Pt, d: Pt): { ta: number; tb: number } | null => {
  const rx = b.x - a.x; const ry = b.y - a.y
  const sx = d.x - c.x; const sy = d.y - c.y
  const den = rx * sy - ry * sx
  if (Math.abs(den) < 1e-12) return null
  const ta = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den
  const tb = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den
  return ta >= 0 && ta <= 1 && tb >= 0 && tb <= 1 ? { ta, tb } : null
}

/** The closest place of two strokes (0 when they cross), as shares of their lengths. `stopAt` ends the search early once a contact that close is found. */
export const closestContact = (a: readonly Pt[], b: readonly Pt[], stopAt = 0): Contact => {
  const ca = cumulative(a)
  const cb = cumulative(b)
  const la = Math.max(1e-9, ca[ca.length - 1])
  const lb = Math.max(1e-9, cb[cb.length - 1])
  let best: Contact = { dist: Infinity, fa: 0, fb: 0 }
  for (let i = 1; i < a.length; i += 1) {
    for (let j = 1; j < b.length; j += 1) {
      const hit = crossing(a[i - 1], a[i], b[j - 1], b[j])
      if (hit) return { dist: 0, fa: (ca[i - 1] + (ca[i] - ca[i - 1]) * hit.ta) / la, fb: (cb[j - 1] + (cb[j] - cb[j - 1]) * hit.tb) / lb }
    }
  }
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 1; j < b.length; j += 1) {
      const r = toSegment(a[i], b[j - 1], b[j])
      if (r.dist < best.dist) best = { dist: r.dist, fa: ca[i] / la, fb: (cb[j - 1] + (cb[j] - cb[j - 1]) * r.t) / lb }
    }
    if (best.dist <= stopAt) return best
  }
  for (let j = 0; j < b.length; j += 1) {
    for (let i = 1; i < a.length; i += 1) {
      const r = toSegment(b[j], a[i - 1], a[i])
      if (r.dist < best.dist) best = { dist: r.dist, fa: (ca[i - 1] + (ca[i] - ca[i - 1]) * r.t) / la, fb: cb[j] / lb }
    }
    if (best.dist <= stopAt) return best
  }
  return best
}

/** Do the two strokes touch (closer than `reach`) or cross? Cheap rejection by bounding boxes first. */
export const strokesTouch = (a: readonly Pt[], b: readonly Pt[], reach: number): boolean => {
  const ba = bounds(a)
  const bb = bounds(b)
  if (ba.x1 + reach < bb.x0 || bb.x1 + reach < ba.x0 || ba.y1 + reach < bb.y0 || bb.y1 + reach < ba.y0) return false
  return closestContact(a, b, reach).dist <= reach
}

/** Groups of strokes (indexes into `strokes`) that touch or cross, one group per connected set. */
export const groupTouching = (strokes: readonly (readonly Pt[])[], reach: number): number[][] => {
  const parent = strokes.map((_, i) => i)
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
  for (let i = 0; i < strokes.length; i += 1) {
    for (let j = i + 1; j < strokes.length; j += 1) {
      if (find(i) !== find(j) && strokesTouch(strokes[i], strokes[j], reach)) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, number[]>()
  strokes.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]) })
  return [...groups.values()]
}
