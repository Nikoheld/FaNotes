import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const m = await server.ssrLoadModule('/src/lib/inkBoardMath.ts')
  const stroke = (points, baseWidth = 2) => ({ points, baseWidth })
  const line = stroke([{ x: 0.1, y: 0.2, t: 0 }, { x: 0.3, y: 0.4, t: 100 }])

  assert.equal(m.bottomOfStrokes([], 1000), 0)
  assert.equal(m.bottomOfStrokes([line, stroke([{ x: 0.5, y: 0.9 }])], 1000), 900)
  assert.deepEqual(m.inkAbsoluteBounds([line], 900, 1000), { maxX: 270, maxY: 400 })
  assert.deepEqual(m.inkAbsoluteBounds([], 900, 1000), { maxX: 0, maxY: 0 })

  assert.deepEqual(m.selectionBetween({ x: 0.5, y: 0.6 }, { x: 0.2, y: 0.1 }), { x: 0.2, y: 0.1, width: 0.3, height: 0.5 })

  const box = { x: 0.302, y: 0.2, width: 0.1, height: 0.1 }
  assert.equal(m.strokeIntersectsSelection(line, box, 900), true, 'the 0.003 padding reaches a box 0.002 away')
  assert.equal(m.strokeIntersectsSelection(line, { ...box, x: 0.31 }, 900), false, 'a box 0.01 away is a miss')
  assert.equal(m.strokeIntersectsSelection(line, { ...box, x: 0.5 }, 900), false)
  assert.equal(m.strokeIntersectsSelection(stroke([]), box, 900), false)
  // A wide brush pads further than the minimum.
  assert.equal(m.strokeIntersectsSelection(stroke([{ x: 0.5, y: 0.5 }], 18), { x: 0.505, y: 0.5, width: 0.1, height: 0.1 }, 900), true)

  assert.equal(m.strokeCenterY(line), 0.30000000000000004)
  assert.equal(m.strokeCenterY(stroke([])), 0)

  const dot = (w, t) => ({ points: [{ x: 0.5, y: 0.5, t: 0 }, { x: 0.5 + w / 900, y: 0.5, t }] })
  assert.equal(m.isShortTapStroke(dot(8, 320), 900, 1000), true)
  assert.equal(m.isShortTapStroke(dot(10, 320), 900, 1000), false)
  assert.equal(m.isShortTapStroke(dot(8, 321), 900, 1000), false)
  assert.equal(m.isShortTapStroke({ points: [] }, 900, 1000), false)

  assert.equal(m.median([]), 0)
  assert.equal(m.median([3, 1, 2]), 2)
  assert.equal(m.median([4, 1, 3, 2]), 2.5)
  const values = [3, 1, 2]
  m.median(values)
  assert.deepEqual(values, [3, 1, 2], 'median does not reorder its input')

  const a = { x0: 0, y0: 0, x1: 10, y1: 10 }
  const b = { x0: 10, y0: 5, x1: 20, y1: 8 }
  assert.deepEqual(m.unionLiveInkRect(a, b), { x0: 0, y0: 0, x1: 20, y1: 10 })
  assert.equal(m.unionLiveInkRect(null, b), b)
  assert.equal(m.unionLiveInkRect(a, null), a)
  assert.equal(m.unionLiveInkRect(null, null), null)
  assert.equal(m.liveInkRectsTouch(a, b), true, 'shared edge touches')
  assert.equal(m.liveInkRectsTouch(a, { x0: 11, y0: 0, x1: 12, y1: 1 }), false)

  const pts = [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, { x: 0.3, y: 0.3 }, { x: 0.4, y: 0.4 }]
  // Segment 1..2 also covers one neighbour each side, so all four points.
  assert.deepEqual(m.liveInkSegmentBox(pts, 1, 2, 100, 100, 2), { x0: 8, y0: 8, x1: 42, y1: 42 })
  // Reversed bounds and out-of-range indexes clamp.
  assert.deepEqual(m.liveInkSegmentBox(pts, 3, 0, 100, 100, 0), { x0: 10, y0: 10, x1: 40, y1: 40 })
  assert.equal(m.liveInkSegmentBox([], 0, 0, 100, 100, 1), null)
  assert.equal(m.liveInkSegmentBox(pts, 9, 12, 100, 100, 1), null, 'a range past the last point paints nothing')
  // Texture seeds: same formula as the inline copies it replaced.
  const oldSeed = (now, pid) => Math.max(1, Math.round((now * 1_000 + pid * 7_919) % 2_147_483_647))
  for (const [now, pid] of [[0, 0], [1234.5678, 3], [9_999_999.123, 41], [2_500_000, 7]]) assert.equal(m.strokeTextureSeed(now, pid), oldSeed(now, pid))
  assert.equal(m.strokeTextureSeed(0), 1, 'never below 1')
  assert.equal(m.strokeTextureSeed(1000, 2, 31), Math.round((1000 * 1000 + 2 * 7919 + 31) % 2_147_483_647))
  assert.ok(m.strokeTextureSeed(5e9, 9) < 2_147_483_647)
  // Tap stamps: the fields the figure, graph and pictogram placers shared, in the order the page saved them.
  const here = { x: 0.25, y: 0.5, t: 7 }
  const pen = m.stampStrokeBase(here, 120, { drawing: false, penColor: '#112233', brushColor: '#aabbcc', effect: 'neon', opacity: 0.4 }, 77)
  assert.deepEqual(pen, { points: [here], baseWidth: 120, pressureEnabled: false, color: '#112233', purpose: 'art', brush: 'fineliner', colorEffect: 'solid', opacity: 1, textureSeed: 77 })
  assert.deepEqual(Object.keys(pen), ['points', 'baseWidth', 'pressureEnabled', 'color', 'purpose', 'brush', 'colorEffect', 'opacity', 'textureSeed'])
  const marker = m.stampStrokeBase(here, 72, { drawing: true, penColor: '#112233', brushColor: '#aabbcc', effect: 'neon', opacity: 0.4 }, 5)
  assert.equal(marker.color, '#aabbcc')
  assert.equal(marker.colorEffect, 'neon')
  assert.equal(marker.opacity, 0.4)
  assert.equal(marker.points[0], here, 'the stamp keeps the very point it was placed at')
  console.log('ink board math ok')
} finally {
  await server.close()
}
