// Held-still tidy of any stroke: a straight line, arc or smooth curve per part, exact axis / parallel / regular parts,
// never worse than the raw stroke, and no trigger on handwriting. Synthetic hand-drawn figures (wobble, jitter, tilt) and
// the repo's real handwriting lines (IAM-OnDB, ScaDS). TIDY_SHOTS=<dir> writes tidy.svg (raw grey, tidied blue).
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { FIGURES, handDraw, asStroke, W, H, MM } from './lib/tidy-figures.mjs'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { tidyStroke, snapOrTidy } = await server.ssrLoadModule('/src/lib/strokeTidy.ts')
const { snapStrokeToShape } = await server.ssrLoadModule('/src/lib/shapeSnap.ts')

const px = (pts) => pts.map((p) => ({ x: p.x * W, y: p.y * H }))
const dist = (p, path) => {
  let best = Infinity
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]; const b = path[i]
    const dx = b.x - a.x; const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2))
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy))
  }
  return best
}
const hausdorff = (a, b) => Math.max(...a.map((p) => dist(p, b)))
/** Sharp turns (more than 35 degrees over a 3 mm arm) of a path: its visible corners. */
const cornerCount = (pts) => {
  const arm = 3 * MM
  const out = []
  let acc = 0
  const cum = pts.map((p, i) => (i ? (acc += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y)) : 0))
  const at = (s) => { let j = 0; while (j < pts.length - 1 && cum[j] < s) j += 1; return pts[j] }
  const turn = (s) => {
    const a = at(s - arm); const b = at(s); const c = at(s + arm)
    const ux = b.x - a.x; const uy = b.y - a.y; const vx = c.x - b.x; const vy = c.y - b.y
    return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) * 180 / Math.PI
  }
  for (let s = arm; s < acc - arm; s += 0.5 * MM) {
    if (turn(s) < 35) continue
    let top = true
    for (let d = -arm; d <= arm; d += 0.5 * MM) if (turn(s + d) > turn(s) + 1e-9) { top = false; break }
    if (top && (!out.length || s - out.at(-1) > arm)) out.push(s)
  }
  return out.length
}

const SEEDS = [3, 4, 5, 6, 7, 8]
// Corners inside the path (a closed outline starts and ends on one, which is not counted).
const expectCorners = { L: 1, zigzag: 3, house: 4, trapezoid: 3, hexagon: 5, irregularPolygon: 5, star: 9, lightning: 5 }
const results = {}
let svg = ''
const names = Object.keys(FIGURES)
for (const [index, name] of names.entries()) {
  let ok = 0
  let worstStray = 0
  let cornerHits = 0
  for (const seed of SEEDS) {
    const stroke = asStroke(handDraw(name, { seed: seed + index * 7, tiltDeg: seed % 2 ? 1.5 : -2 }))
    const raw = px(stroke.points)
    const result = snapOrTidy(stroke, W, H, 50)
    if (!result) continue
    ok += 1
    const out = px(result.stroke.points)
    const diag = Math.hypot(Math.max(...raw.map((p) => p.x)) - Math.min(...raw.map((p) => p.x)), Math.max(...raw.map((p) => p.y)) - Math.min(...raw.map((p) => p.y)))
    worstStray = Math.max(worstStray, hausdorff(raw, out) / diag)
    if (expectCorners[name] !== undefined && result.kind === 'figure' && cornerCount(out) === expectCorners[name]) cornerHits += 1
    if (seed === SEEDS[0] && process.env.TIDY_SHOTS) {
      const xs = raw.map((p) => p.x); const ys = raw.map((p) => p.y)
      const x0 = Math.min(...xs); const y0 = Math.min(...ys)
      const k = Math.min(250 / (Math.max(...xs) - x0 + 1), 250 / (Math.max(...ys) - y0 + 1))
      const col = index % 4; const row = Math.floor(index / 4)
      const line = (pts, color, w) => `<polyline fill="none" stroke="${color}" stroke-width="${w}" points="${pts.map((p) => `${((p.x - x0) * k + col * 300 + 20).toFixed(1)},${((p.y - y0) * k + row * 300 + 30).toFixed(1)}`).join(' ')}"/>`
      svg += `<text x="${col * 300 + 8}" y="${row * 300 + 16}" font-size="12" font-family="sans-serif">${name} (${result.kind})</text>${line(raw, '#999', 1.5)}${line(out, '#1565c0', 2)}`
    }
  }
  results[name] = { ok, worstStray: Math.round(worstStray * 1000) / 1000, cornerHits }
}
console.table(results)
for (const name of names) {
  assert.ok(results[name].ok >= SEEDS.length - 1, `${name}: tidied in ${results[name].ok}/${SEEDS.length} draws`)
  assert.ok(results[name].worstStray <= 0.09, `${name}: stays near the raw stroke (${results[name].worstStray})`)
  if (expectCorners[name] !== undefined) assert.ok(results[name].cornerHits >= SEEDS.length - 1, `${name}: ${expectCorners[name]} corners in ${results[name].cornerHits}/${SEEDS.length} draws`)
}
if (process.env.TIDY_SHOTS) writeFileSync(`${process.env.TIDY_SHOTS}/tidy.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${Math.ceil(names.length / 4) * 300}"><rect width="100%" height="100%" fill="#fff"/>${svg}</svg>`)

// ---- exact parts ----
const draw = (name, seed, tilt) => snapOrTidy(asStroke(handDraw(name, { seed, tiltDeg: tilt })), W, H, 50)
{
  const L = px(draw('L', 3, 2).stroke.points)
  const xs = new Set(L.filter((p, i) => i < L.length * 0.4).map((p) => p.x.toFixed(6)))
  assert.equal(xs.size, 1, 'the upright of the L is exactly vertical')
  const ys = new Set(L.slice(Math.ceil(L.length * 0.75)).map((p) => p.y.toFixed(6)))
  assert.equal(ys.size, 1, 'the foot of the L is exactly horizontal')
}
{
  const t = px(draw('trapezoid', 4, 1.5).stroke.points)
  const top = t.filter((p) => Math.abs(p.y - Math.min(...t.map((q) => q.y))) < 1e-6)
  const bottom = t.filter((p) => Math.abs(p.y - Math.max(...t.map((q) => q.y))) < 1e-6)
  assert.ok(top.length > 8 && bottom.length > 8, 'both parallel sides of the trapezoid are exactly horizontal')
}
{
  const star = draw('star', 5, 1.5)
  const pts = px(star.stroke.points)
  const c = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length }
  const far = pts.map((p) => Math.hypot(p.x - c.x, p.y - c.y))
  assert.ok(Math.max(...far) / Math.min(...far) < 3.2 && cornerCount(pts) === 9, 'the star has ten corners')
  const tips = pts.filter((p) => Math.hypot(p.x - c.x, p.y - c.y) > Math.max(...far) * 0.97)
  assert.ok(tips.length >= 5, 'five equal tips')
}

// ---- known figures stay what they were; a hexagon is no circle ----
{
  const hex = draw('hexagon', 3, 1)
  assert.equal(hex.kind, 'figure', 'a hexagon is tidied as a polygon, not turned into a circle')
  const circle = snapOrTidy(asStroke(handDraw('spiral', { seed: 3 }).slice(0, 5)), W, H, 50)
  assert.equal(circle, null, 'too short a stroke is left alone')
}

// ---- handwriting: no trigger ----
const cases = JSON.parse(readFileSync(new URL('./fixtures/ink-recognition-cases.json', import.meta.url), 'utf8'))
let strokes = 0
let triggered = 0
for (const item of cases) {
  const k = (150 * MM) / item.sourceWidth
  for (const s of item.strokes) {
    if (s.length < 8) continue
    strokes += 1
    const pts = s.map((p, i) => ({ x: (p[0] * item.sourceWidth * k) / W, y: (p[1] * item.sourceHeight * k) / H, t: i * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }))
    if (tidyStroke(asStroke(pts), W, H)) triggered += 1
  }
}
console.log(`handwriting: ${triggered} of ${strokes} real strokes would be tidied after a hold`)
assert.ok(triggered / strokes <= 0.01, 'at most 1 percent of real handwriting strokes, and only when also held')

// ---- it only ever runs after the hold ----
const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
assert.equal(board.split('snapOrTidy(').length - 1, 1, 'one call site')
const callAt = board.indexOf('snapOrTidy(')
assert.ok(board.lastIndexOf('const trySnapActiveShape', callAt) > board.lastIndexOf('const onShapeDwellElapsed', callAt) - 5000, 'called from the hold snap')
assert.ok(board.includes('const heldLongEnough') && board.includes('if (heldLongEnough && !shapeSnappedRef.current) trySnapActiveShape()'))
// one undo gives the raw stroke back
assert.ok(board.includes('tidiedRawRef') && board.includes('withRaw[tidiedAt] = tidiedRaw'))
void snapStrokeToShape
console.log('tidy stroke checks passed')
await server.close()
