// Logic behind the lasso chrome: the rotate handle (detents with hysteresis, whole degrees, unwrapped pointer angle, exact
// return to 0), where the floating bar goes (constant size, inside the view, off the selection), and how scaling treats the
// ink's own box, the pen width and the limits.
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const turn = await server.ssrLoadModule('/src/lib/inkTurnAngle.ts')
  const select = await server.ssrLoadModule('/src/lib/inkSelect.ts')
  const bar = await server.ssrLoadModule('/src/lib/floatingBar.ts')
  const stamp = await server.ssrLoadModule('/src/lib/inkStamp.ts')
  const { pickTurnAngle, followPointerAngle, shownTurnAngle, sameOrientation } = turn

  // Whole degrees, always.
  assert.equal(pickTurnAngle(37.4, null, 'detents').angle, 37)
  assert.equal(pickTurnAngle(37.6, null, 'free').angle, 38)
  assert.equal(Object.is(pickTurnAngle(-0.2, null, 'free').angle, 0), true, 'no negative zero')
  // Strong detents catch within 3 degrees, weak ones within 1.
  assert.deepEqual(pickTurnAngle(47.5, null, 'detents'), { angle: 45, held: 45, detent: 'strong' })
  assert.deepEqual(pickTurnAngle(88, null, 'detents'), { angle: 90, held: 90, detent: 'strong' })
  assert.deepEqual(pickTurnAngle(14.4, null, 'detents'), { angle: 15, held: 15, detent: 'weak' })
  assert.equal(pickTurnAngle(17, null, 'detents').held, null)
  assert.equal(pickTurnAngle(17, null, 'detents').angle, 17)
  // Hysteresis: a held strong detent survives a 5 degree tremble and lets go beyond 6; a weak one at 2.5.
  let pick = pickTurnAngle(90, null, 'detents')
  for (const wobble of [93, 95, 86, 85.5, 94.9, 90.2]) { pick = pickTurnAngle(wobble, pick.held, 'detents'); assert.equal(pick.angle, 90, `held at ${wobble}`) }
  pick = pickTurnAngle(96.5, pick.held, 'detents')
  assert.equal(pick.angle, 97, 'let go beyond the release zone')
  assert.equal(pick.held, null)
  pick = pickTurnAngle(15, null, 'detents')
  assert.equal(pickTurnAngle(17, pick.held, 'detents').angle, 15)
  assert.equal(pickTurnAngle(18, pick.held, 'detents').angle, 18)
  // The 45 zone leaves no unreachable gap for Alt, and Shift gives plain 15 degree steps.
  assert.equal(pickTurnAngle(46.4, 45, 'free').angle, 46)
  assert.equal(pickTurnAngle(52, null, 'steps').angle, 45)
  assert.equal(pickTurnAngle(53, null, 'steps').angle, 60)
  // Unwrapped pointer angle: a turn past 180 keeps counting.
  let total = 0
  let last = 170
  for (const next of [175, -178, -170, -160]) { total = followPointerAngle(total, last, next); last = next }
  assert.equal(Math.round(total), 30)
  assert.equal(shownTurnAngle(190), -170)
  assert.equal(shownTurnAngle(-180), 180)
  assert.equal(shownTurnAngle(360), 0)
  assert.equal(sameOrientation(360, 0), true)
  assert.equal(sameOrientation(-90, 270), true)
  assert.equal(sameOrientation(10, 11), false)

  // Turning back to 0 gives the very same points (the identity turn changes nothing, not even the last bit).
  const stroke = { points: [{ x: 0.1234567, y: 0.3456789, t: 0, pressure: 0.5 }, { x: 0.4, y: 0.41, t: 1, pressure: 0.5 }], color: '#000', baseWidth: 3 }
  const base = [stroke]
  const plan = select.planInkRotation(base, [0], 0.25, 0.37, 360, 1.4)
  const same = select.rotateInkSelection(base, base, [0], plan, 1.4)
  assert.deepEqual(same[0].points, stroke.points, 'a full turn restores the exact points')
  const zero = select.rotateInkSelection(base, base, [0], select.planInkRotation(base, [0], 0.25, 0.37, 0, 1.4), 1.4)
  assert.deepEqual(zero[0].points, stroke.points, 'angle 0 restores the exact points')
  const turned = select.rotateInkSelection(base, base, [0], select.planInkRotation(base, [0], 0.25, 0.37, 37, 1.4), 1.4)
  assert.notDeepEqual(turned[0].points, stroke.points)

  // ---- the floating bar: below first, then above, beside, inside; always inside the view; never on the box when a side is free
  const view = { x: 0, y: 0, w: 1000, h: 700 }
  const barSize = { w: 180, h: 38 }
  const covers = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const anchor = { x: 400, y: 200, w: 200, h: 120 }
  const handle = { x: 488, y: 160, w: 24, h: 24 }
  let spot = bar.placeFloatingBar(anchor, barSize, view, { avoid: [handle] })
  assert.equal(spot.side, 'below')
  assert.ok(!covers({ x: spot.x, y: spot.y, ...barSize }, anchor), 'the bar is not on the box')
  spot = bar.placeFloatingBar({ ...anchor, y: 560 }, barSize, view, { avoid: [handle] })
  assert.equal(spot.side, 'above', 'no room below: above')
  spot = bar.placeFloatingBar({ x: 20, y: 20, w: 960, h: 660 }, barSize, view, {})
  assert.ok(['inside-bottom', 'inside-top', 'corner'].includes(spot.side), 'a box as big as the view gets the bar inside')
  assert.ok(spot.x >= 0 && spot.y >= 0 && spot.x + barSize.w <= view.w && spot.y + barSize.h <= view.h, 'inside the view even then')
  spot = bar.placeFloatingBar({ x: 950, y: 300, w: 30, h: 30 }, barSize, view, {})
  assert.ok(spot.x + barSize.w <= view.w && spot.x >= 0, 'a box at the right edge: the bar is pulled in')
  spot = bar.placeFloatingBar({ x: -300, y: 300, w: 200, h: 100 }, barSize, view, {})
  assert.ok(spot.x >= 0 && spot.y >= 0, 'a box scrolled out at the left: the bar stays in view')
  for (const zoom of [0.45, 1, 2, 4, 8]) {
    const sized = { x: 500 - 100 * zoom, y: 350 - 60 * zoom, w: 200 * zoom, h: 120 * zoom }
    const placed = bar.placeFloatingBar(sized, barSize, view, {})
    assert.ok(placed.x >= -0.5 && placed.y >= -0.5 && placed.x + barSize.w <= view.w + 0.5 && placed.y + barSize.h <= view.h + 0.5, `zoom ${zoom}: inside the view`)
  }

  // ---- scaling: the ink's own box, the pen width and the limits
  const inkLine = (points, extra = {}) => ({ points: points.map(([x, y]) => ({ x, y, t: 0, pressure: 0.5 })), color: '#000', baseWidth: 4, purpose: 'handwriting', ...extra })
  const line = [inkLine([[0.2, 0.3], [0.4, 0.3], [0.4, 0.5]])]
  const tight = select.tightBoundsOfInkIndexes(line, [0])
  assert.deepEqual([tight.x, tight.y, tight.width, tight.height].map((v) => Math.round(v * 1e6) / 1e6), [0.2, 0.3, 0.2, 0.2])
  const padded = select.boundsOfInkIndexes(line, [0])
  assert.ok(Math.abs(padded.x - (0.2 - 10 / 900)) < 1e-12 && Math.abs(padded.width - (0.2 + 20 / 900)) < 1e-12, 'the shown box is the ink plus its padding')
  assert.deepEqual(select.padInkRect(tight), padded)
  const grow = select.resizeInkRect(tight, 'se', 0.2, 0.2 * 1273 / 900 * 1)
  const grown = select.resizeInkSelection(line, line, [0], grow)
  assert.ok(Math.abs(grown[0].points[0].x - 0.2) < 1e-12 && Math.abs(grown[0].points[0].y - 0.3) < 1e-12, 'the opposite corner of the ink stays exactly put')
  assert.ok(grow.scaleX > 1.5 && Math.abs(grow.scaleX - grow.scaleY) < 1e-9)
  assert.ok(Math.abs(grown[0].baseWidth - 4 * grow.scaleX) < 1e-9, 'an even scale takes the pen width along')
  assert.equal(line[0].baseWidth, 4, 'the scale leaves the original stroke alone, so undo gets the old pen width back')
  assert.equal(line[0].points[0].x, 0.2, 'and its points')
  // Down and up again inside one drag: every frame is computed from the original strokes, so nothing is lost at the 0.1 floor.
  const shrunk = select.resizeInkRect(tight, 'se', -0.19, -0.19 * 1273 / 900, { minFactor: 0.001 })
  const squeezed = select.resizeInkSelection(line, line, [0], { ...shrunk, scaleX: 0.01, scaleY: 0.01 })
  assert.ok(squeezed[0].baseWidth >= 0.1 - 1e-12 && squeezed[0].baseWidth < 4, 'a big shrink stops at the pen width floor')
  const back = select.resizeInkSelection(line, line, [0], { ...grow, scaleX: 1, scaleY: 1 })
  assert.ok(Math.abs(back[0].baseWidth - 4) < 1e-9, 'back at 1x within the same drag the pen width is the original again')
  const free = select.resizeInkRect(tight, 'e', 0.3, 0, { freeStretch: true })
  const stretched = select.resizeInkSelection(line, line, [0], free)
  assert.equal(stretched[0].baseWidth, 4, 'a one-axis stretch keeps the pen width')
  const pen = await server.ssrLoadModule('/src/lib/inkPenScale.ts')
  assert.equal(pen.penWidthFactor(true, 2, 2), 2)
  assert.equal(pen.penWidthFactor(true, -0.5, 0.5), 0.5, 'a mirrored even scale takes the width along too')
  assert.equal(pen.penWidthFactor(false, 2.5, 1), 1, 'a free stretch keeps the width')
  assert.equal(pen.penWidthFactor(false, 1.5, 1.5), 1, 'also when Shift lands on equal factors (the mode is the one the drag started in)')
  const construction = [inkLine([[0.2, 0.3], [0.4, 0.3]], { construction: true, baseWidth: 2 })]
  assert.equal(select.resizeInkSelection(construction, construction, [0], select.resizeInkRect({ x: 0.2, y: 0.3, width: 0.2, height: 0.1 }, 'se', 0.2, 0.1))[0].baseWidth, 2, 'construction lines keep their width')
  // A speck does not fill the page (16x at most), and the minimum side holds.
  const speck = select.resizeInkRect({ x: 0.5, y: 0.5, width: 0.005, height: 0.005 }, 'se', 0.9, 0.9)
  assert.ok(Math.abs(speck.scaleX) <= 16 + 1e-9, `a speck grows at most 16x (${speck.scaleX})`)
  const tiny = select.resizeInkRect({ x: 0.5, y: 0.5, width: 0.1, height: 0.1 }, 'se', -0.5, -0.5)
  assert.ok(Math.abs(tiny.scaleX) * 0.1 >= 0.004 - 1e-12, 'never smaller than the minimum side')
  // Figures: a resize that would push a figure past its size limit is cut short for the box too.
  const figure = { points: [{ x: 0.5, y: 0.5, t: 0, pressure: 0.5 }], figureId: 'a', baseWidth: 200, color: '#000' }
  const range = stamp.stampFactorRange([figure], [0])
  assert.ok(Math.abs(range.max - 1.6) < 1e-9, `a 200 figure grows to 320 at most (${range.max})`)
  const limited = select.resizeInkRect({ x: 0.3, y: 0.3, width: 0.3, height: 0.3 }, 'se', 0.6, 0.6, { maxFactor: range.max, minFactor: range.min })
  assert.ok(Math.abs(limited.scaleX - 1.6) < 1e-9)
  console.log('lasso turn logic: ok')
} finally {
  await server.close()
}
