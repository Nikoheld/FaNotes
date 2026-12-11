import assert from 'node:assert/strict'
import { createServer } from 'vite'

/**
 * Recognized straight-edged figures drawn with the Marker or the Textmarker
 * are painted as one closed path with mitred corners (inkClosedPolygonCorners).
 * Only the triangle, square and rectangle that shape recognition stores are
 * matched: circles, ellipses, lines and freehand ink keep their old paint, and
 * the paint margin covers the mitre tip. The pixels are checked in real
 * Electron by check-marker-corners-electron.mjs.
 */
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { snapStrokeToShape } = await server.ssrLoadModule('/src/lib/shapeSnap.ts')
  const { inkClosedPolygonCorners, inkStrokePaintMargin, INK_POLYGON_MITER_LIMIT } = await server.ssrLoadModule('/src/lib/inkStrokePaint.ts')

  const SW = 900
  const SH = 1273
  let seed = 11
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  const rough = (corners, jitter = 4) => {
    const points = []
    corners.forEach((a, side) => {
      const b = corners[(side + 1) % corners.length]
      for (let k = 0; k < 20; k += 1) {
        const t = k / 20
        points.push({ x: a[0] + (b[0] - a[0]) * t + (rand() - 0.5) * jitter, y: a[1] + (b[1] - a[1]) * t + (rand() - 0.5) * jitter })
      }
    })
    points.push({ x: corners[0][0] + 2, y: corners[0][1] + 1 })
    return points.map((p, i) => ({ x: p.x / SW, y: p.y / SH, t: i * 16, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }))
  }
  const stroke = (points, brush) => ({ points, baseWidth: 14, pressureEnabled: false, color: '#2563eb', purpose: 'art', brush, colorEffect: 'solid', opacity: 1 })
  const snap = (corners, brush) => snapStrokeToShape(stroke(rough(corners), brush), SW, SH, 50)

  for (const brush of ['marker', 'highlighter']) {
    const triangle = snap([[60, 280], [170, 130], [280, 280]], brush)
    assert.equal(triangle?.kind, 'triangle', `${brush}: the rough triangle snaps`)
    assert.equal(inkClosedPolygonCorners(triangle.stroke.points, SW, SH)?.length, 3, `${brush}: a snapped triangle has three corners`)
    const rectangle = snap([[340, 130], [560, 130], [560, 280], [340, 280]], brush)
    assert.ok(rectangle && ['rectangle', 'square'].includes(rectangle.kind), `${brush}: the rough rectangle snaps`)
    const corners = inkClosedPolygonCorners(rectangle.stroke.points, SW, SH)
    assert.equal(corners?.length, 4, `${brush}: a snapped rectangle has four corners`)
    // The same figure at another bitmap size (zoom, thumbnail) is still one.
    assert.equal(inkClosedPolygonCorners(rectangle.stroke.points, SW / 4, SH / 4)?.length, 4, `${brush}: a small bitmap still finds the corners`)
    assert.equal(inkClosedPolygonCorners(rectangle.stroke.points, SW * 3, SH * 3)?.length, 4, `${brush}: a zoomed bitmap still finds the corners`)
  }

  // A snapped circle and ellipse turn a little at every sample: they keep the round path.
  const ring = (rx, ry) => Array.from({ length: 33 }, (_, i) => [700 + rx * Math.cos(i / 32 * 2 * Math.PI), 400 + ry * Math.sin(i / 32 * 2 * Math.PI)])
  for (const [rx, ry] of [[80, 80], [100, 55]]) {
    const curved = snapStrokeToShape(stroke(rough(ring(rx, ry).slice(0, 32), 2), 'marker'), SW, SH, 50)
    assert.ok(curved && ['circle', 'ellipse'].includes(curved.kind), `a rough ring ${rx}x${ry} snaps to a curve (${curved?.kind})`)
    assert.equal(inkClosedPolygonCorners(curved.stroke.points, SW, SH), null, `a snapped ${curved.kind} is not a polygon`)
  }

  // A snapped line is open; freehand ink never ends exactly on its first sample.
  const line = snapStrokeToShape(stroke([0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ x: (100 + k * 30) / SW, y: (500 + (k % 2)) / SH, t: k * 16, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })), 'marker'), SW, SH, 50)
  assert.equal(line?.kind, 'line', 'a rough horizontal line snaps')
  assert.equal(inkClosedPolygonCorners(line.stroke.points, SW, SH), null, 'a snapped line is not a polygon')
  assert.equal(inkClosedPolygonCorners(rough([[60, 280], [170, 130], [280, 280]]), SW, SH), null, 'a freehand triangle stays freehand')
  // A closed freehand loop whose sides wobble is not a polygon either.
  const loop = rough([[60, 280], [170, 130], [280, 280]])
  loop[loop.length - 1] = { ...loop[0] }
  assert.equal(inkClosedPolygonCorners(loop, SW, SH), null, 'a wobbly closed loop is not a polygon')

  // The mitre tip stays inside the paint margin, which the dirty boxes use.
  for (const brush of ['marker', 'highlighter']) {
    const margin = inkStrokePaintMargin({ baseWidth: 30, pressureEnabled: false, brush, purpose: 'art' }, 1)
    assert.ok(margin >= 30 * INK_POLYGON_MITER_LIMIT / 2, `${brush}: margin ${margin} covers the mitre tip`)
  }
  // Other brushes keep their margin.
  assert.equal(inkStrokePaintMargin({ baseWidth: 30, pressureEnabled: false, brush: 'fineliner', purpose: 'art' }, 1), 30 * 1.5 / 2 + 2)

  console.log('marker corners: ok')
} finally {
  await server.close()
}
