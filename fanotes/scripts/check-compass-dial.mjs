// Logic check for the dial compass: the arc's sweep detents (capture and release like the lasso rotation, Alt free),
// where an arc starts (0/90/180/270 within 3 degrees, an ink or ruler target wins, Alt free), the ruler crossing, the
// pill text and the degree ticks. Pure functions, no browser.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { pickSweep, pickStartAngle, edgeCrossingAngle, sweepLabel, dialTickPaths, boxReach, START_SNAP_DEG } = await server.ssrLoadModule('/src/lib/compassDial.ts')
  const { TURN_CAPTURE, TURN_RELEASE } = await server.ssrLoadModule('/src/lib/inkTurnAngle.ts')
  const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got} vs ${want}`)
  const deg = Math.PI / 180

  // Same zones as the lasso rotation.
  assert.deepEqual([TURN_CAPTURE.strong, TURN_RELEASE.strong, TURN_CAPTURE.weak, TURN_RELEASE.weak], [3, 6, 1, 2.5])

  // Strong detents (every 45, so 90 too): caught within 3, held until 6 away.
  assert.equal(pickSweep(88, null, false).sweep, 90, 'raw 88 is caught by 90')
  assert.equal(pickSweep(88, null, false).detent, 'strong')
  assert.equal(pickSweep(92, null, false).sweep, 90, 'raw 92 is caught by 90')
  assert.equal(pickSweep(86.5, null, false).sweep, 86.5, 'raw 86.5 is not caught (3.5 away)')
  assert.equal(pickSweep(43.2, null, false).sweep, 45, '45 is a strong detent')
  assert.equal(pickSweep(95.5, 90, false).sweep, 90, 'a held 90 holds until 6 away')
  assert.equal(pickSweep(95.5, null, false).sweep, 95.5, 'without the hold 95.5 is free')
  assert.equal(pickSweep(96.5, 90, false).sweep, 96.5, 'released past 6')
  assert.equal(pickSweep(96.5, 90, false).held, null)
  // Weak detents (other multiples of 15): caught within 1, held until 2.5.
  assert.equal(pickSweep(59.2, null, false).sweep, 60, 'raw 59.2 is caught by 60')
  assert.equal(pickSweep(59.2, null, false).detent, 'weak')
  assert.equal(pickSweep(58.8, null, false).sweep, 58.8, 'raw 58.8 is not caught (1.2 away)')
  assert.equal(pickSweep(62.4, 60, false).sweep, 60, 'a held 60 holds until 2.5 away')
  assert.equal(pickSweep(62.6, 60, false).sweep, 62.6, 'released past 2.5')
  // Between detents the sweep follows the pen exactly (no whole-degree steps on the ink).
  assert.equal(pickSweep(37.3, null, false).sweep, 37.3)
  // Counter-clockwise works the same; never -0.
  assert.equal(pickSweep(-88, null, false).sweep, -90)
  assert.equal(Object.is(pickSweep(-0.5, null, false).sweep, -0), false, 'no -0')
  assert.equal(pickSweep(-0.5, null, false).sweep, 0)
  // Alt: free, nothing held.
  assert.deepEqual(pickSweep(88, 90, true), { sweep: 88, held: null, detent: null })
  assert.equal(pickSweep(91.7, null, true).sweep, 91.7)
  assert.equal(pickSweep(Number.NaN, null, false).sweep, 0, 'a broken angle gives no sweep')

  // A slow pen from 0 to 123 in 0.25 degree steps: the result never turns back and ends on the pen (past the 120 hold).
  {
    let held = null
    let last = -Infinity
    let turnedBack = false
    const caught = new Set()
    for (let raw = 0; raw <= 123.0001; raw += 0.25) {
      const pick = pickSweep(raw, held, false)
      held = pick.held
      if (pick.sweep < last - 1e-9) turnedBack = true
      last = pick.sweep
      if (pick.detent) caught.add(pick.sweep)
    }
    assert.equal(turnedBack, false, 'a monotonic pen gives a monotonic arc')
    assert.equal(last, 123)
    assert.deepEqual([...caught].sort((a, b) => a - b), [0, 15, 30, 45, 60, 75, 90, 105, 120], 'every detent on the way is felt')
  }
  // A pen that ends 90 +- 2 lands on exactly 90, coming from either side; with Alt it stays raw.
  for (const end of [88, 88.6, 91.4, 92]) {
    let held = null
    let pick = null
    for (let raw = 0; raw <= end + 1e-9; raw += 0.5) { pick = pickSweep(raw, held, false); held = pick.held }
    pick = pickSweep(end, held, false)
    assert.equal(pick.sweep, 90, `pen at ${end} lands on 90`)
    assert.equal(pickSweep(end, null, true).sweep, end, `Alt keeps ${end}`)
  }

  // Start angle: 0/90/180/270 within 3 degrees, Alt free, a target wins.
  assert.equal(START_SNAP_DEG, 3)
  assert.equal(pickStartAngle(2 * deg, false), 0)
  near(pickStartAngle(92.9 * deg, false), Math.PI / 2, 1e-12, '92.9 -> 90')
  near(pickStartAngle(-178 * deg, false), -Math.PI, 1e-12, '-178 -> -180')
  near(pickStartAngle(267.5 * deg, false), 270 * deg, 1e-12, '267.5 -> 270')
  assert.equal(pickStartAngle(3.5 * deg, false), 3.5 * deg, '3.5 is not caught')
  assert.equal(pickStartAngle(47 * deg, false), 47 * deg, 'no snap at 45 for the start')
  assert.equal(pickStartAngle(2 * deg, true), 2 * deg, 'Alt: where the pen is')
  assert.equal(pickStartAngle(1 * deg, false, 6 * deg), 6 * deg, 'an ink/ruler target beats the 0 degree snap')
  assert.equal(pickStartAngle(1 * deg, false, null), 0)

  // A ruler edge crossing the circle: exact angle, only within reach of the pen, only on the segment.
  {
    const c = { x: 0, y: 0 }
    const r = 100
    const a = { x: -200, y: 50 }
    const b = { x: 200, y: 50 }
    near(edgeCrossingAngle(c, r, a, b, 33 * deg, 14), 30 * deg, 1e-9, 'pen 3 degrees off the crossing snaps onto it')
    near(edgeCrossingAngle(c, r, a, b, 148 * deg, 14), 150 * deg, 1e-9, 'the other crossing on the left')
    assert.equal(edgeCrossingAngle(c, r, a, b, 60 * deg, 14), null, 'out of reach')
    assert.equal(edgeCrossingAngle(c, r, { x: 150, y: 50 }, { x: 250, y: 50 }, 30 * deg, 14), null, 'the segment ends before the circle')
    assert.equal(edgeCrossingAngle(c, r, { x: -200, y: 150 }, { x: 200, y: 150 }, 90 * deg, 60), null, 'an edge that misses the circle')
  }

  // Ink and ruler targets come before the angle snap in the component.
  {
    const source = fs.readFileSync(new URL('../src/components/DraftingGuides.tsx', import.meta.url), 'utf8')
    const body = source.slice(source.indexOf('const compassStartAngle'), source.indexOf('const beginDrag'))
    assert.ok(body.length > 100, 'compassStartAngle exists')
    const ink = body.indexOf('inkSnap(')
    const ruler = body.indexOf('edgeCrossingAngle(')
    const plain = body.lastIndexOf('pickStartAngle(raw, false)')
    assert.ok(body.indexOf('if (free) return raw') >= 0 && ink > 0 && ruler > ink && plain > ruler, 'order: Alt, ink, ruler, 0/90/180/270')
    assert.ok(/pickSweep\(rawSweepDeg, drag\.heldSweep \?\? null, altKey\)/u.test(source), 'the arc uses the sweep detents with Alt free')
    for (const gone of ['lw-compass-leg', 'lw-compass-hinge', 'lw-compass-grab', 'lw-compass-span']) assert.equal(source.includes(gone), false, `${gone} is gone`)
  }

  // Pill and ticks.
  assert.equal(sweepLabel(120.4), '120°')
  assert.equal(sweepLabel(-89.6), '90°')
  assert.equal(sweepLabel(-0.2), '0°')
  const ticks = dialTickPaths(100, 5, 10)
  assert.equal((ticks.minor.match(/M/gu) ?? []).length, 64, 'minor ticks every 5 degrees')
  assert.equal((ticks.major.match(/M/gu) ?? []).length, 8, 'major ticks every 45 degrees')
  assert.ok(ticks.major.startsWith('M100.00 0.00L110.00 0.00'), '0 degrees is east')
  near(boxReach(0, 60, 24), 30, 1e-9, 'box reach along x')
  near(boxReach(Math.PI / 2, 60, 24), 12, 1e-9, 'box reach along y')
  console.log('compass-dial ok')
} finally {
  await server.close()
}
