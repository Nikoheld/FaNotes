import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const fill = await server.ssrLoadModule('/src/lib/inkFill.ts')

const W = 120
const H = 100
const blank = () => new Uint8Array(W * H)
const ring = (mask, cx, cy, r, width = 2, gapFrom = null, gapTo = null) => {
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const d = Math.hypot(x + .5 - cx, y + .5 - cy)
    if (Math.abs(d - r) > width / 2) continue
    const angle = Math.atan2(y + .5 - cy, x + .5 - cx)
    if (gapFrom != null && angle >= gapFrom && angle <= gapTo) continue
    mask[y * W + x] = 1
  }
}
const evenOddArea = (points) => {
  let count = 0
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (fill.pointInFill(points, x + .5, y + .5)) count += 1
  return count
}

try {
  // Closed circle fills, roughly pi r^2, and the fill stays inside the ink's outer edge.
  const circle = blank()
  ring(circle, 60, 50, 30)
  const result = fill.findEnclosedFill(circle, W, H, 60, 50)
  assert.equal(result.kind, 'filled')
  const area = evenOddArea(result.points)
  assert.ok(area > Math.PI * 28 * 28 && area < Math.PI * 31.2 * 31.2, `circle area ${area}`)
  assert.ok(result.bounds.x0 >= 28 && result.bounds.x1 <= 92, JSON.stringify(result.bounds))
  assert.ok(!fill.pointInFill(result.points, 60 + 33, 50))

  // Outside the circle reaches the border: open.
  assert.equal(fill.findEnclosedFill(circle, W, H, 5, 5).kind, 'open')
  // Tapping the ink itself does nothing.
  assert.equal(fill.findEnclosedFill(circle, W, H, 90, 50).kind, 'on-ink')
  assert.equal(fill.findEnclosedFill(circle, W, H, -1, 50).kind, 'outside')

  // A small hand-drawn gap (4 cells) still closes; a wide one does not.
  const gap = blank()
  ring(gap, 60, 50, 30, 2, -0.07, 0.07)
  assert.equal(fill.findEnclosedFill(gap, W, H, 60, 50).kind, 'filled')
  const wide = blank()
  ring(wide, 60, 50, 30, 2, -0.5, 0.5)
  assert.equal(fill.findEnclosedFill(wide, W, H, 60, 50).kind, 'open')

  // A ring inside the area stays a hole; its own inside is a separate fill.
  const donut = blank()
  ring(donut, 60, 50, 30)
  ring(donut, 60, 50, 10)
  const outer = fill.findEnclosedFill(donut, W, H, 60, 28)
  assert.equal(outer.kind, 'filled')
  assert.ok(outer.rings >= 2)
  assert.ok(!fill.pointInFill(outer.points, 60.5, 50.5), 'the inner disc is not filled')
  assert.ok(fill.pointInFill(outer.points, 60.5, 30.5))
  const inner = fill.findEnclosedFill(donut, W, H, 60, 50)
  assert.equal(inner.kind, 'filled')
  assert.ok(inner.area < outer.area)

  // Rectangle: simplified to few points.
  const box = blank()
  for (let x = 20; x < 100; x += 1) { box[20 * W + x] = 1; box[80 * W + x] = 1 }
  for (let y = 20; y <= 80; y += 1) { box[y * W + 20] = 1; box[y * W + 99] = 1 }
  const boxFill = fill.findEnclosedFill(box, W, H, 50, 50)
  assert.equal(boxFill.kind, 'filled')
  assert.ok(boxFill.points.length <= 20, `box points ${boxFill.points.length}`)

  // Point budget.
  const capped = fill.findEnclosedFill(circle, W, H, 60, 50, { maxPoints: 40 })
  assert.ok(capped.points.length <= 40, `capped ${capped.points.length}`)

  // joinRings closes on the first ring's start.
  const joined = fill.joinRings([[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }]])
  assert.deepEqual(joined.at(-1), { x: 0, y: 0 })
  console.log('ink fill checks passed')
} finally {
  await server.close()
}
