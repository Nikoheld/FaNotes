// Logic check for the compass needle: what it snaps to (stroke ends, crossings, circle centres, grid), whole-step
// radii with detents, and the typed radius. Pure functions, no browser.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { snapCompassPoint, detentRadiusMm, parseRadiusInput, formatCompassRadius, fitCircle, segmentCrossing } = await server.ssrLoadModule('/src/lib/compassSnap.ts')
  const sheet = { width: 900, height: 1273 }
  const n = (x, y) => ({ x: x / sheet.width, y: y / sheet.height })
  const seg = (a, b) => ({ points: [n(...a), n(...b)] })
  const circle = (cx, cy, r, count = 120) => ({ points: Array.from({ length: count + 1 }, (_, k) => n(cx + r * Math.cos(2 * Math.PI * k / count), cy + r * Math.sin(2 * Math.PI * k / count))) })
  const px = (snap) => (snap ? [snap.x * sheet.width, snap.y * sheet.height] : null)
  const near = (got, want, tol, what) => { assert.ok(got && Math.hypot(got[0] - want[0], got[1] - want[1]) <= tol, `${what}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`) }
  const reach = { reachPx: 14 }

  // A stroke end, within reach and out of it.
  const strokes = [seg([100, 100], [300, 100])]
  let snap = snapCompassPoint(n(104, 96).x, n(104, 96).y, strokes, sheet, reach)
  assert.equal(snap?.kind, 'point')
  near(px(snap), [100, 100], 1e-6, 'stroke end')
  assert.equal(snapCompassPoint(n(130, 100).x, n(130, 100).y, strokes, sheet, reach), null, 'a point on the line away from its ends is not a target')

  // A crossing of two strokes beats the plain ends nearby and is exact.
  const cross = [seg([100, 200], [300, 260]), seg([100, 260], [300, 200])]
  snap = snapCompassPoint(n(205, 233).x, n(205, 233).y, cross, sheet, reach)
  assert.equal(snap?.kind, 'cross')
  near(px(snap), [200, 230], 1e-6, 'crossing')

  // The centre of a circle, whole and as a long arc; a short arc has no centre.
  const ring = [circle(400, 400, 60)]
  snap = snapCompassPoint(n(404, 395).x, n(404, 395).y, ring, sheet, reach)
  assert.equal(snap?.kind, 'centre')
  near(px(snap), [400, 400], 0.01, 'circle centre')
  const arc = { points: ring[0].points.slice(0, 50) }
  snap = snapCompassPoint(n(404, 395).x, n(404, 395).y, [arc], sheet, reach)
  assert.equal(snap?.kind, 'centre', 'a 150 degree arc still has a centre')
  const shortArc = { points: ring[0].points.slice(0, 10) }
  assert.equal(snapCompassPoint(n(404, 395).x, n(404, 395).y, [shortArc], sheet, reach), null, 'a 30 degree arc has no centre')

  // A circle crossing a line, exactly where the polyline of the circle meets it.
  const circleAndLine = [circle(500, 500, 50), seg([400, 500], [700, 500])]
  snap = snapCompassPoint(n(552, 503).x, n(552, 503).y, circleAndLine, sheet, reach)
  assert.equal(snap?.kind, 'cross')
  near(px(snap), [550, 500], 0.01, 'circle and line')

  // Hidden construction strokes and fills are no targets.
  assert.equal(snapCompassPoint(n(104, 96).x, n(104, 96).y, [{ ...seg([100, 100], [300, 100]), construction: true }], sheet, { ...reach, hideConstruction: true }), null)
  assert.equal(snapCompassPoint(n(104, 96).x, n(104, 96).y, [{ ...seg([100, 100], [300, 100]), brush: 'fill' }], sheet, reach), null)

  // Grid only when nothing else is in reach, and it is the nearest crossing of the lattice.
  snap = snapCompassPoint(n(63, 71).x, n(63, 71).y, [], sheet, { ...reach, gridPx: 30 })
  assert.equal(snap?.kind, 'grid')
  near(px(snap), [60, 60 + 30 * Math.round(11 / 30)], 1e-6, 'grid')
  snap = snapCompassPoint(n(104, 96).x, n(104, 96).y, strokes, sheet, { ...reach, gridPx: 30 })
  assert.equal(snap?.kind, 'point', 'an ink point wins over a grid crossing')

  // Reach scales with the caller: out of reach gives nothing.
  assert.equal(snapCompassPoint(n(120, 100).x, n(120, 100).y, strokes, sheet, { reachPx: 6 }), null)
  assert.equal(snapCompassPoint(0.5, 0.5, strokes, sheet, { reachPx: 0 }), null)

  // Segment crossing and the circle fit.
  near(Object.values(segmentCrossing({ ax: 0, ay: 0, bx: 10, by: 10 }, { ax: 0, ay: 10, bx: 10, by: 0 })), [5, 5], 1e-9, 'segment crossing')
  assert.equal(segmentCrossing({ ax: 0, ay: 0, bx: 10, by: 0 }, { ax: 0, ay: 1, bx: 10, by: 1 }), null)
  const fitted = fitCircle(ring[0].points, sheet.width, sheet.height)
  assert.ok(fitted && Math.abs(fitted.r - 60) < 1e-6 && Math.abs(fitted.cx - 400) < 1e-6, 'exact circle fit')
  const wobbly = ring[0].points.map((p, k) => ({ x: p.x + (k % 2 ? 1 : -1) * 40 / sheet.width, y: p.y }))
  assert.equal(fitCircle(wobbly, sheet.width, sheet.height), null, 'a ragged ring is no circle')

  // Radius detents: whole millimetres, 1/16 inch, free with Alt.
  assert.equal(detentRadiusMm(40.4, 'cm'), 40)
  assert.equal(detentRadiusMm(40.6, 'cm'), 41)
  assert.equal(detentRadiusMm(40.4, 'cm', true), 40.4)
  assert.ok(Math.abs(detentRadiusMm(25.4 * 1.52, 'in') - 25.4 * 1.5) < 1e-9, 'inches in sixteenths')
  // Whole centimetres and half centimetres pull harder when the pixels are few (zoomed out), never when zoomed in.
  assert.equal(detentRadiusMm(40.9, 'cm', false, 4.286), 40, '4 cm held within 0.9 mm at 100 %')
  assert.equal(detentRadiusMm(41.5, 'cm', false, 4.286), 42, 'but not 1.5 mm away')
  assert.equal(detentRadiusMm(43.9, 'cm', false, 12.9), 44, 'zoomed in the detent is just the whole millimetre')
  assert.equal(detentRadiusMm(34.3, 'cm', false, 2.1), 35, '3.5 cm held when zoomed out')

  // Typed radius.
  for (const [text, unit, mm] of [['4', 'cm', 40], ['4,5', 'cm', 45], ['40 mm', 'cm', 40], ['4cm', 'in', 40], ['1.5 in', 'cm', 38.1], ['2"', 'cm', 50.8], ['1', 'in', 25.4]]) {
    const got = parseRadiusInput(text, unit)
    assert.ok(got !== null && Math.abs(got - mm) < 1e-9, `${text} (${unit}) -> ${got}`)
  }
  for (const text of ['', 'abc', '-3', '4 furlong', '4 cm 3']) assert.equal(parseRadiusInput(text, 'cm'), null, `"${text}" is no radius`)
  assert.equal(formatCompassRadius(40, 'cm'), '4 cm')
  assert.equal(formatCompassRadius(42.5, 'cm'), '4,25 cm')
  assert.equal(formatCompassRadius(7, 'cm'), '7 mm')
  assert.equal(formatCompassRadius(25.4, 'in'), '1,00″')

  // Big note: 1500 strokes, 120k ink points. The first move works out the boxes, later moves only look at what is near.
  {
    const rng = (() => { let a = 12345; return () => { a = (a * 1664525 + 1013904223) % 4294967296; return a / 4294967296 } })()
    const big = []
    for (let k = 0; k < 1500; k += 1) {
      const cx = 40 + rng() * 820
      const cy = 40 + rng() * 1190
      const arc = k % 5 === 0
      big.push({ points: Array.from({ length: 80 }, (_, i) => (arc
        ? n(cx + 30 * Math.cos(i * 0.06), cy + 30 * Math.sin(i * 0.06))
        : n(cx + i * 0.8 + 2 * Math.sin(i), cy + 6 * Math.sin(i * 0.3)))) })
    }
    const sizes = [sheet, { width: 900, height: 1500 }]
    const times = []
    let first = 0
    for (let m = 0; m < 600; m += 1) {
      const where = n(60 + (m * 37) % 780, 60 + (m * 91) % 1100)
      const t0 = performance.now()
      snapCompassPoint(where.x, where.y, big, m < 300 ? sizes[0] : sizes[1], reach)
      const dt = performance.now() - t0
      if (m === 0) first = dt
      else times.push(dt)
    }
    times.sort((p, q) => p - q)
    const p95 = times[Math.floor(times.length * 0.95)]
    console.log(`compass-snap perf: 120k points, first move ${first.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, max ${times[times.length - 1].toFixed(2)} ms`)
    assert.ok(first < 100 && p95 < 8, `big note: first ${first}, p95 ${p95}`)
    // The centre of a far arc is still found (it lies outside the arc's box).
    const far = [{ points: Array.from({ length: 60 }, (_, i) => n(300 + 80 * Math.cos(-2.2 + i * 0.03), 400 + 80 * Math.sin(-2.2 + i * 0.03))) }, ...big.slice(0, 50)]
    const centre = snapCompassPoint(n(303, 398).x, n(303, 398).y, far, sheet, reach)
    near(px(centre), [300, 400], 1, 'arc centre outside its box')
  }

  // The same circle again is recognised (centre and radius within 0.1 mm), another one is not.
  {
    const { hasSameCircle } = await server.ssrLoadModule('/src/lib/compassCircle.ts')
    const mmX = 0.01
    const rx = 20 * mmX
    const round = { points: Array.from({ length: 227 }, (_, k) => ({ x: 0.4 + rx * Math.cos(2 * Math.PI * k / 226), y: 0.5 + rx * Math.sin(2 * Math.PI * k / 226) })) }
    assert.equal(hasSameCircle([round], 0.4, 0.5, rx, rx, 20), true)
    assert.equal(hasSameCircle([round], 0.4 + 0.002, 0.5, rx, rx, 20), false, '0.2 mm off is another circle')
    assert.equal(hasSameCircle([round], 0.4, 0.5, rx * 1.01, rx * 1.01, 20.2), false, 'another radius')
    assert.equal(hasSameCircle([{ points: round.points.slice(0, 150) }], 0.4, 0.5, rx, rx, 20), false, 'an arc is not the whole circle')
  }

  // A pose saved with the old radius lock stays usable: the lock is dropped, the radius changes and survives.
  {
    const { asCompassPose, defaultCompassPose, clampCompassRadius } = await server.ssrLoadModule('/src/lib/draftingTools.ts')
    const old = { x: 0.3, y: 0.4, rotation: 1, radiusMm: 40, locked: true, pinned: false }
    const normal = asCompassPose(old)
    assert.equal('locked' in normal, false, 'the legacy lock is dropped')
    assert.equal(asCompassPose({ ...old, radiusMm: clampCompassRadius(55) }).radiusMm, 55, 'drag, +/- and typing set the radius of a formerly locked pose')
    assert.equal('locked' in defaultCompassPose(), false, 'new poses carry no lock, older readers use their default')
    assert.equal(normal.x, 0.3)
    const fs = await import('node:fs')
    for (const file of ['DraftingGuides.tsx', 'DraftingPanel.tsx']) assert.equal(/compass\??\.locked|pose\??\.locked|\.locked\b/u.test(fs.readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8')), false, `${file} never reads the lock`)
  }
  console.log('compass-snap ok')
} finally {
  await server.close()
}
