// Laser pointer logic: one burst of drawing stays whole and fades as one piece after the rest,
// the path is one smooth curve (no per-segment strokes that bead or leave gaps), memory is capped.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const laser = await server.ssrLoadModule('/src/lib/laserPointer.ts')
  const { LaserTrail, LASER_HOLD_MS, traceLaserPath, paintLaserTrail, LASER_COLORS, laserColorById } = laser

  // A burst: nothing fades while the pen keeps moving, however long.
  const trail = new LaserTrail()
  trail.begin(0, 0, 0)
  for (let t = 1; t <= 300; t += 1) assert.equal(trail.add(t * 4, Math.sin(t / 9) * 30, t * 20), true)
  assert.equal(trail.restDue(300 * 20 + LASER_HOLD_MS - 1), false, 'still holding')
  assert.equal(trail.restDue(300 * 20 + LASER_HOLD_MS), true, 'rest after the hold time')
  // A second stroke inside the hold time joins the same trail (circle a word, then underline it).
  assert.equal(trail.begin(10, 80, 6100), false)
  trail.add(60, 80, 6120)
  assert.equal(trail.strokes.length, 2)
  assert.equal(trail.restDue(6120 + 500), false)
  // Once fading, a new press starts fresh.
  trail.fading = true
  assert.equal(trail.add(70, 80, 8000), false, 'no points join a fading trail')
  assert.equal(trail.begin(5, 5, 8100), true)
  assert.equal(trail.strokes.length, 1)
  assert.equal(trail.fading, false)
  // Jitter below the step is dropped and does not count as activity.
  const still = new LaserTrail()
  still.begin(0, 0, 0)
  assert.equal(still.add(0.4, 0.4, 500), false)
  assert.equal(still.lastActivity, 0)
  // Memory cap keeps the end points and the shape.
  const long = new LaserTrail()
  long.begin(0, 0, 0)
  for (let i = 1; i < 4000; i += 1) long.add(i * 3, (i % 50) * 2, i)
  const total = long.strokes.reduce((sum, s) => sum + s.length, 0)
  assert.ok(total <= 1700, `capped at ${total}`)
  assert.deepEqual(long.strokes[0][0], { x: 0, y: 0 })

  // The path: moveTo, one quadratic curve per inner point, one final lineTo; a tap is a dot.
  const ops = []
  const rec = { beginPath: () => ops.push('b'), moveTo: () => ops.push('m'), lineTo: () => ops.push('l'), quadraticCurveTo: () => ops.push('q') }
  traceLaserPath(rec, [{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 0 }, { x: 30, y: 5 }])
  assert.deepEqual(ops, ['b', 'm', 'q', 'q', 'l'])
  ops.length = 0
  traceLaserPath(rec, [{ x: 4, y: 4 }])
  assert.deepEqual(ops, ['b', 'm', 'l'])

  // Painting: each pass is one path per stroke, so a stroke costs a constant number of canvas calls however long.
  let strokes = 0
  const ctx = { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() { strokes += 1 }, save() {}, restore() {}, setTransform() {} }
  const canvas = { width: 100, height: 100, getContext: () => ctx }
  paintLaserTrail(canvas, long.strokes, '#ff2d2d')
  assert.equal(strokes, 5, 'five passes for one long stroke')
  strokes = 0
  paintLaserTrail(canvas, [], '#ff2d2d')
  assert.equal(strokes, 0, 'an empty trail paints nothing')

  assert.ok(LASER_COLORS.length >= 3 && LASER_COLORS.every((c) => /^#[0-9a-f]{6}$/.test(c.hex)))
  assert.equal(laserColorById('nope').id, LASER_COLORS[0].id)
  console.log('laser pointer checks passed')
} finally {
  await server.close()
}
