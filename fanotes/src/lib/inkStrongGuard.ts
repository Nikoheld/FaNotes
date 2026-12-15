/**
 * Safety net of the strong beautify level. After a row is done, every unit (strokes that touch or cross, so a letter or a joined
 * word) is compared with what was written. A unit falls back to the medium result (then to the written one) when
 *   - a touch or crossing inside it was lost or moved along its strokes,
 *   - it touches or crosses a stroke it did not touch before,
 *   - the left-to-right order of the units changed,
 *   - it is further from the baseline or from its height class than before,
 *   - it has more sharp corners than before (a round turn became a point),
 *   - a dot or accent no longer sits where it was relative to its letter.
 * The check runs on all strokes of the row and repeats until nothing is left to fix.
 */
import { closestContact, groupTouching, strokesTouch, type Pt } from './inkContacts'
import { countSharpCorners } from './inkFair'

type Pts = Pt[]

const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** The point at a share (0..1) of the length of a stroke. */
const pointAt = (pts: readonly Pt[], share: number): Pt => {
  let total = 0
  for (let i = 1; i < pts.length; i += 1) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  let want = share * total
  for (let i = 1; i < pts.length; i += 1) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (want <= seg || i === pts.length - 1) { const t = seg > 1e-9 ? Math.min(1, want / seg) : 0; return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t } }
    want -= seg
  }
  return pts[0]
}


const boxOf = (pts: readonly Pt[]) => {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x0, y0, x1, y1 }
}

const theilSen = (xs: number[], ys: number[]) => {
  const slopes: number[] = []
  for (let i = 0; i < xs.length; i += 1) for (let j = i + 1; j < xs.length; j += 1) if (Math.abs(xs[j] - xs[i]) > 1e-6) slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]))
  return median(slopes)
}

export type GuardResult = { points: Pts[]; level: ('strong' | 'medium' | 'raw')[]; fallbacks: number; remaining: string[] }

/** Names of the problems of `now` against `raw` (empty when the row is sound). Exported so a check can run it over many samples. */
export const strongViolations = (raw: Pts[], now: Pts[], medH: number, mm: number): { strokes: number[]; why: string }[] => {
  const out: { strokes: number[]; why: string }[] = []
  const reach = 0.15 * medH
  const groups = groupTouching(raw, reach)
  const groupOf = new Array<number>(raw.length).fill(-1)
  groups.forEach((g, gi) => g.forEach((i) => { groupOf[i] = gi }))
  const members = (a: number, b: number) => [...new Set([...groups[groupOf[a]], ...groups[groupOf[b]]])]
  // 1 + 2: touches and crossings.
  for (let i = 0; i < raw.length; i += 1) {
    for (let j = i + 1; j < raw.length; j += 1) {
      const before = closestContact(raw[i], raw[j], reach)
      if (before.dist <= reach) {
        // The two strokes still meet at the same place of both: the points at the written shares of their lengths are still together.
        const qa = pointAt(now[i], before.fa)
        const qb = pointAt(now[j], before.fb)
        if (Math.hypot(qa.x - qb.x, qa.y - qb.y) > Math.max(reach * 1.6, before.dist + 0.1 * medH) + 0.1 * medH) out.push({ strokes: members(i, j), why: 'a touch or crossing was lost or moved' })
      } else if (strokesTouch(now[i], now[j], reach * 0.6)) out.push({ strokes: members(i, j), why: 'a new touch or crossing' })
    }
  }
  // Units.
  const unitIdx = groups.map((g) => g)
  const rawBox = unitIdx.map((g) => boxOf(g.flatMap((i) => raw[i])))
  const nowBox = unitIdx.map((g) => boxOf(g.flatMap((i) => now[i])))
  const cx = (b: ReturnType<typeof boxOf>) => (b.x0 + b.x1) / 2
  // 3: order.
  const order = unitIdx.map((_, u) => u).sort((a, b) => cx(rawBox[a]) - cx(rawBox[b]))
  for (let k = 0; k < order.length; k += 1) {
    for (let m = k + 1; m < Math.min(order.length, k + 4); m += 1) {
      const a = order[k]; const b = order[m]
      if (cx(rawBox[b]) - cx(rawBox[a]) > 0.3 * medH && cx(nowBox[b]) < cx(nowBox[a])) out.push({ strokes: [...unitIdx[a], ...unitIdx[b]], why: 'letters changed order' })
    }
  }
  // 4: baseline (the raw fit serves both).
  const big = unitIdx.map((g, u) => ({ u, small: rawBox[u].y1 - rawBox[u].y0 < 0.45 * medH }))
  const lettered = big.filter((b) => !b.small).map((b) => b.u)
  if (lettered.length >= 3) {
    const centers = lettered.map((u) => cx(rawBox[u]))
    const bottoms = lettered.map((u) => rawBox[u].y1)
    const slope = theilSen(centers, bottoms)
    const intercept = median(bottoms.map((b, i) => b - slope * centers[i]))
    const heights: { u: number; h: number }[] = []
    for (const u of lettered) {
      const off = intercept + slope * cx(rawBox[u]) - rawBox[u].y1
      const offNow = intercept + slope * cx(rawBox[u]) - nowBox[u].y1
      if (-off > 0.3 * medH) continue
      if (Math.abs(off) <= 0.5 * medH && Math.abs(offNow) > Math.abs(off) + 0.1 * medH) out.push({ strokes: unitIdx[u], why: 'further from the baseline' })
      if (rawBox[u].x1 - rawBox[u].x0 <= 1.5 * medH) heights.push({ u, h: rawBox[u].y1 - rawBox[u].y0 })
    }
    // 5: height classes, as the strong level sorts them.
    if (heights.length >= 4) {
      const sorted = heights.map((h) => h.h).sort((a, b) => a - b)
      const xHeight = median(sorted.slice(0, Math.max(2, Math.ceil(sorted.length * 0.6))))
      const tall = sorted.filter((h) => h > 1.45 * xHeight)
      const tallHeight = tall.length >= 2 ? median(tall) : 0
      for (const { u, h } of heights) {
        const target = h > 1.45 * xHeight ? tallHeight : xHeight
        if (!target) continue
        const hNow = nowBox[u].y1 - nowBox[u].y0
        if (Math.abs(hNow - target) > Math.abs(h - target) + 0.1 * medH) out.push({ strokes: unitIdx[u], why: 'further from its height' })
      }
    }
  }
  // 6: round turns stay round.
  for (let i = 0; i < raw.length; i += 1) {
    const before = countSharpCorners(raw[i].map((p) => p.x), raw[i].map((p) => p.y), mm, medH)
    const after = countSharpCorners(now[i].map((p) => p.x), now[i].map((p) => p.y), mm, medH)
    if (after > before) out.push({ strokes: groups[groupOf[i]], why: 'a round turn became a corner' })
  }
  // 7: a dot or accent keeps its place on its letter.
  for (let i = 0; i < raw.length; i += 1) {
    const g = groups[groupOf[i]]
    if (g.length !== 1) continue
    const b = rawBox[groupOf[i]]
    if (b.y1 - b.y0 >= 0.5 * medH || b.x1 - b.x0 >= 1.2 * medH) continue
    let best = -1; let bestD = Infinity
    unitIdx.forEach((other, u) => { if (u !== groupOf[i] && other.length && rawBox[u].y1 - rawBox[u].y0 >= 0.5 * medH) { const d = Math.abs(cx(rawBox[u]) - cx(b)); if (d < bestD) { bestD = d; best = u } } })
    if (best < 0 || bestD > 1.2 * medH) continue
    const dxRaw = (b.x0 + b.x1) / 2 - cx(rawBox[best]); const dyRaw = (b.y0 + b.y1) / 2 - (rawBox[best].y0 + rawBox[best].y1) / 2
    const nb = nowBox[groupOf[i]]
    const dxNow = (nb.x0 + nb.x1) / 2 - cx(nowBox[best]); const dyNow = (nb.y0 + nb.y1) / 2 - (nowBox[best].y0 + nowBox[best].y1) / 2
    if (Math.hypot(dxNow - dxRaw, dyNow - dyRaw) > 0.4 * medH) out.push({ strokes: [...g, ...unitIdx[best]], why: 'a dot left its letter' })
  }
  return out
}

/**
 * Returns the points of a row after the safety net: strong where it is sound, the medium result where it is not, the written
 * points as the last resort. `remaining` lists problems the net could not remove (must stay empty).
 */
export const guardStrong = (raw: Pts[], strong: Pts[], medium: Pts[], medH: number, mm: number): GuardResult => {
  const level = raw.map(() => 'strong' as 'strong' | 'medium' | 'raw')
  const pick = (): Pts[] => raw.map((r, i) => (level[i] === 'strong' ? strong[i] : level[i] === 'medium' ? medium[i] : r))
  let fallbacks = 0
  for (let round = 0; round < 6; round += 1) {
    const bad = strongViolations(raw, pick(), medH, mm)
    if (!bad.length) return { points: pick(), level, fallbacks, remaining: [] }
    let moved = false
    for (const { strokes } of bad) {
      for (const i of strokes) {
        if (level[i] === 'strong') { level[i] = 'medium'; moved = true; fallbacks += 1 } else if (level[i] === 'medium' && round >= 1) { level[i] = 'raw'; moved = true }
      }
    }
    if (!moved) break
  }
  const left = strongViolations(raw, pick(), medH, mm)
  if (left.length) {
    // Last resort: the whole row as written.
    level.fill('raw')
    return { points: raw, level, fallbacks, remaining: strongViolations(raw, raw, medH, mm).map((v) => v.why) }
  }
  return { points: pick(), level, fallbacks, remaining: [] }
}
