// Hand-drawn test figures for the stroke tidy (synthetic: wobble, jitter, rounded corners, a small tilt).
export const MM = 1000 / 210
export const W = 1000
export const H = 1400

export const makeRng = (seed0 = 5) => {
  let seed = seed0
  const uni = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const gauss = () => Math.sqrt(-2 * Math.log(uni() + 1e-9)) * Math.cos(2 * Math.PI * uni())
  return { uni, gauss }
}

const poly = (vertices, closed = false) => {
  const out = []
  const ring = closed ? [...vertices, vertices[0]] : vertices
  for (let i = 1; i < ring.length; i += 1) {
    const [x0, y0] = ring[i - 1]
    const [x1, y1] = ring[i]
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0)))
    for (let k = 0; k < n; k += 1) out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n])
  }
  out.push(ring[ring.length - 1])
  return out
}
const param = (f, n) => Array.from({ length: n + 1 }, (_, i) => f(i / n))

const bubble = () => {
  // rounded rectangle 60 x 36 with a tail, corner radius 5
  const r = 5
  const pts = []
  const arc = (cx, cy, a0) => { for (let k = 0; k <= 6; k += 1) { const a = a0 + (k / 6) * (Math.PI / 2); pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]) } }
  pts.push([r, 0])
  pts.push([60 - r, 0]); arc(60 - r, r, -Math.PI / 2)
  pts.push([60, 36 - r]); arc(60 - r, 36 - r, 0)
  pts.push([30, 36]); pts.push([22, 48]); pts.push([20, 36])
  pts.push([r, 36]); arc(r, 36 - r, Math.PI / 2)
  pts.push([0, r]); arc(r, r, Math.PI)
  pts.push([r, 0])
  return poly(pts)
}

const cloud = () => {
  // five bumps: arcs between cusps on a flat-ish base
  const out = []
  const bumps = [[0, 30, 14, 30, 22], [14, 30, 30, 32, 24], [30, 32, 48, 30, 24], [48, 30, 60, 30, 18], [60, 30, 0, 30, 8]]
  void bumps
  const centres = [[10, 22, 10], [24, 12, 12], [42, 12, 12], [56, 22, 10]]
  // outline: start bottom-left, go over four circles, back along the base
  const pt = (cx, cy, r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  const seg = (cx, cy, r, a0, a1) => { const n = 14; for (let k = 0; k <= n; k += 1) out.push(pt(cx, cy, r, a0 + ((a1 - a0) * k) / n)) }
  seg(10, 22, 10, Math.PI * 0.55, Math.PI * 1.45)
  seg(24, 12, 12, Math.PI * 1.05, Math.PI * 1.85)
  seg(42, 12, 12, Math.PI * 1.2, Math.PI * 1.95)
  seg(56, 22, 10, Math.PI * 1.45, Math.PI * 2.45)
  out.push([46, 32], [20, 32], pt(10, 22, 10, Math.PI * 0.55))
  void centres
  return out
}

export const FIGURES = {
  L: () => poly([[0, 0], [0, 40], [30, 40]]),
  zigzag: () => poly([[0, 0], [15, 25], [30, 0], [45, 25], [60, 0]]),
  arrow: () => poly([[0, 20], [50, 20], [38, 8], [50, 20], [38, 32]]),
  house: () => poly([[0, 20], [0, 50], [40, 50], [40, 20], [20, 0], [0, 20]]),
  star: () => poly(Array.from({ length: 10 }, (_, i) => [25 + (i % 2 ? 10 : 25) * Math.cos(-Math.PI / 2 + (i * Math.PI) / 5), 25 + (i % 2 ? 10 : 25) * Math.sin(-Math.PI / 2 + (i * Math.PI) / 5)]), true),
  heart: () => param((t) => { const a = t * 2 * Math.PI + Math.PI; return [1.7 * 16 * Math.sin(a) ** 3, -1.7 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))] }, 160).map(([x, y]) => [x + 30, y + 28]),
  cloud,
  bubble,
  sCurve: () => param((t) => [20 * Math.sin(t * 2 * Math.PI), t * 60], 120),
  parabola: () => param((t) => [t * 60 - 30, 40 * (t * 2 - 1) ** 2], 100).map(([x, y]) => [x + 30, y]),
  sine: () => param((t) => [t * 90, 10 * Math.sin(t * 4 * Math.PI)], 200),
  spiral: () => param((t) => { const a = t * 5 * Math.PI; return [(3 + 8 * t * 2.5) * Math.cos(a), (3 + 8 * t * 2.5) * Math.sin(a)] }, 200).map(([x, y]) => [x + 30, y + 30]),
  figureEight: () => param((t) => { const a = t * 2 * Math.PI; const d = 1 + Math.sin(a) ** 2; return [30 * Math.cos(a) / d, 30 * Math.sin(a) * Math.cos(a) / d] }, 200).map(([x, y]) => [x + 30, y + 15]),
  trapezoid: () => poly([[0, 30], [10, 0], [40, 0], [50, 30]], true),
  hexagon: () => poly(Array.from({ length: 6 }, (_, i) => [25 + 25 * Math.cos((i * Math.PI) / 3), 25 + 25 * Math.sin((i * Math.PI) / 3)]), true),
  irregularPolygon: () => poly([[0, 10], [18, 0], [42, 8], [48, 30], [30, 44], [6, 34]], true),
  lightning: () => poly([[22, 0], [6, 26], [20, 26], [10, 54], [36, 20], [22, 20], [30, 0]]),
}

/** Hand-draw a figure: round corners a little, add low-frequency wobble and jitter, tilt, sample like a pen. */
export const handDraw = (name, { seed = 3, tiltDeg = 0, wobble = 0.5, jitter = 0.12, scale = 1, at = [40, 60] } = {}) => {
  const { uni, gauss } = makeRng(seed)
  let pts = FIGURES[name]()
  // rounded corners: moving average over ~1.6 mm
  const avg = (a, r) => a.map((_, i) => { let x = 0; let y = 0; let c = 0; for (let k = -r; k <= r; k += 1) { const q = a[Math.min(a.length - 1, Math.max(0, i + k))]; x += q[0]; y += q[1]; c += 1 } return [x / c, y / c] })
  const first = pts[0]
  const last = pts[pts.length - 1]
  pts = avg(pts, 1)
  pts[0] = first
  pts[pts.length - 1] = last
  const ph1 = uni() * 6.28
  const ph2 = uni() * 6.28
  const cosT = Math.cos((tiltDeg * Math.PI) / 180)
  const sinT = Math.sin((tiltDeg * Math.PI) / 180)
  let t = 0
  return pts.map(([x, y], i) => {
    const wx = wobble * (Math.sin(i / 7 + ph1) + 0.5 * Math.sin(i / 3.1 + ph2)) + gauss() * jitter
    const wy = wobble * (Math.cos(i / 8 + ph2) + 0.5 * Math.sin(i / 2.7 + ph1)) + gauss() * jitter
    const px = (x * scale + wx)
    const py = (y * scale + wy)
    const rx = px * cosT - py * sinT
    const ry = px * sinT + py * cosT
    t += 8
    return { x: (at[0] + rx) * MM / W, y: (at[1] + ry) * MM / H, t, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }
  })
}

export const asStroke = (points) => ({ points, baseWidth: 2.2, pressureEnabled: true, color: '#202333', purpose: 'handwriting', brush: 'fineliner' })
