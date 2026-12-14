// Measures how completely the fill reaches the border it sits under, by pixel at 4x.
// Synthetic shapes (sharp, rounded, gapped, cut, thin, thick, marker, page-sized) are rasterised the way the
// app does (barrier cells at screen pixels), filled with findEnclosedFill, then compared with the exact
// geometry at 4x: `slit` = enclosed pixels the fill misses (light line inside the border),
// `spill` = fill pixels beyond the outer edge of the border.
// Usage: node scripts/check-ink-fill-corners.mjs [--report]   (--report prints every row, never fails)
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const report = process.argv.includes('--report')
const full = process.argv.includes('--full')
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const fill = await server.ssrLoadModule('/src/lib/inkFill.ts')
const insert = await server.ssrLoadModule('/src/lib/inkFillInsert.ts')
const policy = insert.FILL_RASTER_POLICY ?? { alphaThreshold: 64, gapRadius: 3, tuckRadius: 1.5, cellFor: () => 1, gapFor: () => 3, tuckFor: () => 1.5 }

// ---- geometry -------------------------------------------------------------------------------------------
const arc = (cx, cy, r, a0, a1, n = 48) => Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(a0 + (a1 - a0) * i / n), cy + r * Math.sin(a0 + (a1 - a0) * i / n)])
const closed = (pts) => [...pts, pts[0]]
const star = (cx, cy, ro, ri) => closed(Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5; const r = i % 2 ? ri : ro; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] }))
const roundRect = (x, y, w, h, r) => closed([...arc(x + w - r, y + r, r, -Math.PI / 2, 0, 10), ...arc(x + w - r, y + h - r, r, 0, Math.PI / 2, 10), ...arc(x + r, y + h - r, r, Math.PI / 2, Math.PI, 10), ...arc(x + r, y + r, r, Math.PI, Math.PI * 1.5, 10)])
const stroke = (pts, w, alpha = 1) => ({ pts, w, alpha })
const shapes = (w) => [
  { name: 'triangle', size: [260, 240], strokes: [stroke(closed([[130, 20], [240, 220], [20, 220]]), w)], seed: [130, 150] },
  { name: 'star', size: [260, 260], strokes: [stroke(star(130, 135, 110, 45), w)], seed: [130, 135] },
  { name: 'wedge12', size: [320, 120], strokes: [stroke(closed([[10, 60], [300, 40], [300, 80]]), w)], seed: [200, 60] },
  { name: 'circle', size: [260, 260], strokes: [stroke(closed(arc(130, 130, 100, 0, Math.PI * 2, 120).slice(0, -1)), w)], seed: [130, 130] },
  { name: 'roundrect', size: [300, 200], strokes: [stroke(roundRect(20, 20, 260, 160, 30), w)], seed: [150, 100] },
  { name: 'three-strokes-gaps', size: [260, 240], strokes: [stroke([[130, 20], [236, 218]], w), stroke([[232, 222], [24, 222]], w), stroke([[20, 218], [126, 22]], w)], seals: [stroke([[236, 218], [232, 222]], w), stroke([[24, 222], [20, 218]], w), stroke([[126, 22], [130, 20]], w)], seed: [130, 150] },
  { name: 'cut-by-line', size: [260, 240], strokes: [stroke(closed([[20, 20], [240, 20], [240, 220], [20, 220]]), w), stroke([[10, 120], [250, 90]], w)], seed: [130, 60] },
  { name: 'sharp-quad', size: [300, 200], strokes: [stroke(closed([[10, 100], [150, 20], [290, 100], [150, 180]]), w)], seed: [150, 100] },
  { name: 'tiny-box', size: [60, 60], strokes: [stroke(closed([[10, 10], [50, 10], [50, 50], [10, 50]]), w)], seed: [30, 30] },
]
const pageShape = (w) => ({ name: 'page-sized', size: [800, 1100], strokes: [stroke(closed([[30, 30], [770, 30], [770, 1070], [30, 1070]]), w)], seed: [400, 500] })

// ---- rasterisation (coverage by distance to the polyline, round joins) ------------------------------------
const paint = (mask, W, H, scale, pts, w, alpha) => {
  const r = w / 2
  for (let s = 0; s + 1 < pts.length; s += 1) {
    const [ax, ay] = pts[s], [bx, by] = pts[s + 1]
    const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - r) * scale)), x1 = Math.min(W - 1, Math.ceil((Math.max(ax, bx) + r) * scale))
    const y0 = Math.max(0, Math.floor((Math.min(ay, by) - r) * scale)), y1 = Math.min(H - 1, Math.ceil((Math.max(ay, by) + r) * scale))
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
      const px = (x + .5) / scale, py = (y + .5) / scale
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0
      if (Math.hypot(px - ax - t * dx, py - ay - t * dy) <= r) mask[y * W + x] = Math.max(mask[y * W + x], Math.round(alpha * 255))
    }
  }
}
const inkMask = (list, scale, W, H) => { const m = new Uint8Array(W * H); for (const s of list) paint(m, W, H, scale, s.pts, s.w, s.alpha); return m }
const flood = (blocked, W, H, sx, sy) => {
  const seen = new Uint8Array(W * H); const q = new Int32Array(W * H); let h = 0, t = 0
  const s = sy * W + sx; if (blocked[s]) return seen
  seen[s] = 1; q[t++] = s
  while (h < t) { const i = q[h++]; const x = i % W
    if (x > 0 && !seen[i - 1] && !blocked[i - 1]) { seen[i - 1] = 1; q[t++] = i - 1 }
    if (x < W - 1 && !seen[i + 1] && !blocked[i + 1]) { seen[i + 1] = 1; q[t++] = i + 1 }
    if (i >= W && !seen[i - W] && !blocked[i - W]) { seen[i - W] = 1; q[t++] = i - W }
    if (i < W * (H - 1) && !seen[i + W] && !blocked[i + W]) { seen[i + W] = 1; q[t++] = i + W } }
  return seen
}

/** Fill a shape the way the app does at `zoomMake`, judge it at `zoomView` with 4 device px per CSS px. */
const measure = async (shape, zoomMake, zoomView, opts = {}) => {
  const [SW, SH] = shape.size
  const sheet = { left: 0, top: 0, width: SW * zoomMake, height: SH * zoomMake }
  const sub = 4
  const buildBarrier = (win) => {
    const hrScale = zoomMake / win.cell * sub // HR px per sheet px
    const HW = win.cols * sub, HH = win.rows * sub
    const ox = win.originX / zoomMake, oy = win.originY / zoomMake
    const moved = shape.strokes.map((s) => ({ ...s, pts: s.pts.map(([x, y]) => [x - ox, y - oy]) }))
    const hr = inkMask(moved, hrScale, HW, HH)
    const barrier = new Uint8Array(win.cols * win.rows)
    for (let cy = 0; cy < win.rows; cy += 1) for (let cx = 0; cx < win.cols; cx += 1) {
      let sum = 0
      for (let j = 0; j < sub; j += 1) for (let i = 0; i < sub; i += 1) sum += hr[(cy * sub + j) * HW + cx * sub + i]
      barrier[cy * win.cols + cx] = sum / (sub * sub) > policy.alphaThreshold ? 1 : 0
    }
    return barrier
  }
  // The painting of the barrier is the browser's job in the app, so only the fill work is timed.
  let barrierMs = 0
  const timedBarrier = (win) => { const t = performance.now(); const b = buildBarrier(win); barrierMs += performance.now() - t; return b }
  const t0 = performance.now()
  const found = insert.findFillTwoPass(sheet, sheet, zoomMake, { x: shape.seed[0] / SW, y: shape.seed[1] / SH }, sheet.width, sheet.height, timedBarrier)
  const ms = performance.now() - t0 - barrierMs
  const result = found.result
  const cell = found.window.cell
  const zoomMakeCellScale = cell
  void zoomMakeCellScale
  // Fill polygon in sheet px (cells are in the window, which may be an inner one).
  const polyCells = result.kind === 'filled' ? result.points.map((p) => ({ x: (found.window.originX + p.x * cell) / zoomMake, y: (found.window.originY + p.y * cell) / zoomMake })) : null
  if (result.kind !== 'filled') return { kind: result.kind, ms }
  // Fill polygon in sheet px.
  const poly = polyCells
  // Truth at the viewing zoom, 4x.
  const scale = zoomView * 4
  const W = Math.ceil(SW * scale), H = Math.ceil(SH * scale)
  const solid = inkMask([...shape.strokes, ...(shape.seals ?? [])], scale, W, H)
  const real = inkMask(shape.strokes, scale, W, H)
  const inside = flood(solid, W, H, Math.floor(shape.seed[0] * scale), Math.floor(shape.seed[1] * scale))
  const filled = new Uint8Array(W * H)
  // Scanline even-odd fill of the polygon at the view scale.
  for (let y = 0; y < H; y += 1) {
    const yy = (y + .5) / scale; const xs = []
    for (let i = 0, p = poly.length - 1; i < poly.length; p = i, i += 1) {
      const a = poly[i], b = poly[p]
      if ((a.y > yy) !== (b.y > yy)) xs.push((b.x - a.x) * (yy - a.y) / (b.y - a.y) + a.x)
    }
    xs.sort((m, n) => m - n)
    for (let k = 0; k + 1 < xs.length; k += 2) { const xa = Math.max(0, Math.ceil(xs[k] * scale - .5)), xb = Math.min(W - 1, Math.floor(xs[k + 1] * scale - .5)); for (let x = xa; x <= xb; x += 1) filled[y * W + x] = 1 }
  }
  let slit = 0, spill = 0, interior = 0, edge = 0
  for (let i = 0; i < W * H; i += 1) {
    if (inside[i]) { interior += 1; if (!filled[i]) slit += 1 }
    if (filled[i] && !inside[i] && !solid[i]) spill += 1
    // Border pixels whose neighbour is interior: the inner edge length.
    if (solid[i] && (inside[i - 1] || inside[i + 1] || inside[i - W] || inside[i + W])) edge += 1
  }
  // Worst light slit: longest run of unfilled interior pixels along a row or column (device px).
  let worst = 0
  for (let y = 0; y < H; y += 1) { let run = 0; for (let x = 0; x < W; x += 1) { if (inside[y * W + x] && !filled[y * W + x]) { run += 1; if (run > worst) worst = run } else run = 0 } }
  for (let x = 0; x < W; x += 1) { let run = 0; for (let y = 0; y < H; y += 1) { if (inside[y * W + x] && !filled[y * W + x]) { run += 1; if (run > worst) worst = run } else run = 0 } }
  if (process.env.FILL_DUMP === `${shape.name}:${opts.pen}:${zoomMake}:${zoomView}`) {
    const { writeFileSync } = await import('node:fs')
    const out = Buffer.alloc(W * H * 3)
    for (let i = 0; i < W * H; i += 1) { const c = solid[i] ? [30, 30, 30] : inside[i] && !filled[i] ? [255, 0, 0] : filled[i] && !inside[i] ? [0, 0, 255] : filled[i] ? [150, 220, 150] : [255, 255, 255]; out.set(c, i * 3) }
    writeFileSync(process.env.FILL_DUMP_FILE, Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), out]))
  }
  void real
  return { kind: 'filled', slit, spill, interior, edge, worst, share: edge ? slit / edge : 0, ms, points: result.points.length }
}

// ---- the matrix -------------------------------------------------------------------------------------------
const rows = []
const run = async (shape, penName, zm, zv) => { rows.push({ shape: shape.name, pen: penName, make: zm, view: zv, ...(await measure(shape, zm, zv, { pen: penName })) }) }
const pens = { thin: [1.5, 1], pen: [3, 1], thick: [9, 1], marker: [16, 0.4] }
try {
  for (const [penName, [w, alpha]] of Object.entries(pens)) {
    for (const base of shapes(w)) {
      const shape = { ...base, strokes: base.strokes.map((s) => ({ ...s, alpha })), seals: base.seals }
      for (const [zm, zv] of full ? [[1, 1], [0.5, 0.5], [2, 2], [4, 4], [0.5, 4], [1, 4]] : [[1, 1], [0.5, 2]]) await run(shape, penName, zm, zv)
    }
  }
  const page = pageShape(3)
  for (const [zm, zv] of full ? [[0.5, 0.5], [1, 1]] : [[0.5, 0.5]]) await run(page, 'pen', zm, zv)

  // Time: the page-sized fill (coarse pass only), median of 5 runs. Main took about 18 ms here, the first fine version 285 ms.
  const times = []
  for (let n = 0; n < 5; n += 1) times.push((await measure(page, 0.5, 0.5)).ms)
  times.sort((a, b) => a - b)
  const median = times[2]
  const small = []
  for (let n = 0; n < 5; n += 1) small.push((await measure(shapes(3)[1], 1, 1)).ms)
  small.sort((a, b) => a - b)
  console.log(`fill time: page-sized median ${median.toFixed(0)} ms, star at 100 % median ${small[2].toFixed(0)} ms`)
  let worstShare = 0, worstRun = 0, worstSpill = 0, failures = 0, openCount = 0
  for (const row of rows) {
    if (row.kind !== 'filled') { openCount += 1; if (report) console.log(`${row.shape} ${row.pen} ${row.make}->${row.view}: ${row.kind}`); continue }
    worstShare = Math.max(worstShare, row.share); worstRun = Math.max(worstRun, row.worst); worstSpill = Math.max(worstSpill, row.spill / Math.max(1, row.edge))
    if (report) console.log(`${row.shape.padEnd(18)} ${row.pen.padEnd(6)} ${String(row.make).padStart(3)}->${String(row.view).padEnd(3)} slit ${String(row.slit).padStart(6)}px share ${row.share.toFixed(3)} worst ${String(row.worst).padStart(3)}px spill ${String(row.spill).padStart(6)} (${(row.spill / Math.max(1, row.edge)).toFixed(3)}) ${row.ms.toFixed(0)}ms pts ${row.points}`)
  }
  const totalMs = rows.reduce((a, r) => a + (r.ms ?? 0), 0)
  console.log(`fill corners: ${rows.length} cases, worst slit share ${worstShare.toFixed(3)} px/edge px, worst slit run ${worstRun} device px, worst spill ${worstSpill.toFixed(3)} px/edge px, ${openCount} not filled, max points ${Math.max(...rows.filter((r) => r.points).map((r) => r.points))}`)
  if (!report) {
    assert.ok(median < 150, `page-sized fill ${median} ms (budget 150, aim 60)`)
    assert.ok(small[2] < 150, `small fill ${small[2]} ms`)
    assert.equal(openCount, 0, 'every shape must fill')
    // Before the fix: slit share up to 22, runs up to 1500 device px (a wedge tip), spill up to 28.
    assert.ok(worstRun <= 40, `light slit of ${worstRun} device px`)
    assert.ok(worstShare <= 0.3, `slit share ${worstShare}`)
    assert.ok(worstSpill <= 0.01, `spill ${worstSpill}`)
    const plain = rows.filter((r) => r.kind === 'filled' && r.shape !== 'three-strokes-gaps')
    assert.ok(Math.max(...plain.map((r) => r.share)) <= 0.04, 'slit share of closed shapes')
    console.log('ink fill corner checks passed')
  }
} finally {
  await server.close()
}
