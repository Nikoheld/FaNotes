// Logic behind the lasso chrome: the rotate handle (detents within the "Einrasten beim Drehen" zone, whole degrees, unwrapped pointer angle, exact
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

  const { TURN_SNAP_CHOICES, DEFAULT_TURN_SNAP, normalizeTurnSnap } = turn
  // The "Einrasten beim Drehen" setting: Aus, 1, 3, 6 degrees; 1 by default; anything else gives 1.
  assert.deepEqual([...TURN_SNAP_CHOICES], [0, 1, 3, 6])
  assert.equal(DEFAULT_TURN_SNAP, 1)
  for (const value of [0, 1, 3, 6]) assert.equal(normalizeTurnSnap(value), value)
  for (const value of [2, 2.5, -1, 7, '3', null, undefined, Number.NaN, {}]) assert.equal(normalizeTurnSnap(value), 1, `unknown ${String(value)} -> 1`)
  // Whole degrees, always.
  assert.equal(pickTurnAngle(37.4, null, 'detents').angle, 37)
  assert.equal(pickTurnAngle(37.6, null, 'free').angle, 38)
  assert.equal(Object.is(pickTurnAngle(-0.2, null, 'free').angle, 0), true, 'no negative zero')
  assert.equal(Object.is(pickTurnAngle(-0.2, null, 'detents', 0).angle, 0), true, 'no negative zero with the setting off')
  // The default (1 degree): exactly 0 while the raw angle is within +-1, then whole degrees that follow the pen.
  assert.deepEqual(pickTurnAngle(0.7, null, 'detents'), { angle: 0, held: 0, detent: 'strong' })
  assert.deepEqual(pickTurnAngle(-1, null, 'detents'), { angle: 0, held: 0, detent: 'strong' })
  assert.deepEqual(pickTurnAngle(1, 0, 'detents'), { angle: 0, held: 0, detent: 'strong' })
  assert.deepEqual(pickTurnAngle(1.2, 0, 'detents'), { angle: 1, held: null, detent: null }, 'a held 0 lets go just past 1')
  assert.equal(pickTurnAngle(2, 0, 'detents').angle, 2, 'a 2 degree turn is 2, not 0')
  assert.equal(pickTurnAngle(-2, null, 'detents').angle, -2)
  // A slow pen from 0 to 3 degrees: 0 up to 1, then 1, 2, 3 (never back to 0 once past the zone).
  {
    let held = null
    const shown = []
    for (let raw = 0; raw <= 3.0001; raw += 0.1) { const p = pickTurnAngle(raw, held, 'detents'); held = p.held; shown.push(p.angle) }
    assert.deepEqual([...new Set(shown)], [0, 1, 2, 3], 'the default follows the pen right after 1 degree')
  }
  // Every value: the hold edges sit at +-value around every multiple of 15 (strong and weak alike), catch = release.
  for (const snap of [1, 3, 6]) {
    for (const detent of [0, 15, 45, 60, 90, -30, -45, 180, 345]) {
      const kind = detent % 45 === 0 ? 'strong' : 'weak'
      for (const side of [-1, 1]) {
        assert.deepEqual(pickTurnAngle(detent + side * snap, null, 'detents', snap), { angle: detent, held: detent, detent: kind }, `${snap}: caught at ${detent}${side > 0 ? '+' : '-'}${snap}`)
        assert.deepEqual(pickTurnAngle(detent + side * snap, detent, 'detents', snap), { angle: detent, held: detent, detent: kind }, `${snap}: held at the edge`)
        const out = detent + side * (snap + 0.2)
        assert.equal(pickTurnAngle(out, null, 'detents', snap).held, null, `${snap}: not caught at ${out}`)
        assert.equal(pickTurnAngle(out, detent, 'detents', snap).held, null, `${snap}: released at ${out} (no wider release zone)`)
        assert.equal(pickTurnAngle(out, detent, 'detents', snap).angle, Math.round(out) || 0, `${snap}: whole degrees past the edge`)
      }
    }
  }
  // 6 degrees keeps the old stickiness at 0: a 2 or 5 degree tremble stays on 0, 6.5 lets go.
  {
    let pick = pickTurnAngle(0, null, 'detents', 6)
    for (const wobble of [2, 5, -4, 5.9, -6, 1]) { pick = pickTurnAngle(wobble, pick.held, 'detents', 6); assert.equal(pick.angle, 0, `6: held at ${wobble}`) }
    assert.equal(pickTurnAngle(6.5, pick.held, 'detents', 6).angle, 7)
    assert.equal(pickTurnAngle(2, null, 'detents', 3).angle, 0, '3: a 2 degree turn stays 0')
  }
  // Aus: no detents at all, whole degrees (like Alt).
  for (const raw of [0.4, 0.7, 2, 44.6, 89.8, 91, -15.3]) {
    const want = Math.round(raw) || 0
    assert.deepEqual(pickTurnAngle(raw, null, 'detents', 0), { angle: want, held: null, detent: null }, `off: ${raw}`)
    assert.deepEqual(pickTurnAngle(raw, 90, 'detents', 0), { angle: want, held: null, detent: null }, `off ignores a stale hold: ${raw}`)
  }
  // An unknown zone value is treated as the default.
  assert.equal(pickTurnAngle(2, null, 'detents', 2.5).angle, 2)
  assert.equal(pickTurnAngle(0.8, null, 'detents', 99).angle, 0)
  // Shift gives plain 15 degree steps and Alt is free, whatever the setting.
  for (const snap of [0, 1, 3, 6]) {
    assert.deepEqual(pickTurnAngle(52, null, 'steps', snap), { angle: 45, held: 45, detent: 'strong' })
    assert.deepEqual(pickTurnAngle(53, null, 'steps', snap), { angle: 60, held: 60, detent: 'weak' })
    assert.deepEqual(pickTurnAngle(0.7, null, 'free', snap), { angle: 1, held: null, detent: null })
    assert.deepEqual(pickTurnAngle(46.4, 45, 'free', snap), { angle: 46, held: null, detent: null })
  }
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
