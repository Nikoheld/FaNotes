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
  console.log('compass-snap ok')
} finally {
  await server.close()
}
