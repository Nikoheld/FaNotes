// Axis snap of a held straight line: the limit (data), the exact pen-down coordinate and the line that follows the pen.
// Synthetic hand model: the direction error of a quick hand line aimed at an axis is about 2 degrees at 30 mm and
// falls with the length; real strokes of the repo's handwriting set are checked for false triggers in check-tidy-stroke.mjs.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { snapStrokeToShape, shapeSnapProfile, AXIS_SNAP_MAX_DEG, snapLineToAxis } = await server.ssrLoadModule('/src/lib/shapeSnap.ts')
const { startLineFollow, followLineSample, keepFollowOnLine, lineFollowPoints } = await server.ssrLoadModule('/src/lib/lineFollow.ts')

const W = 1000
const H = 1400
const MM = W / 210
let seed = 11
const uni = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
const gauss = () => Math.sqrt(-2 * Math.log(uni() + 1e-9)) * Math.cos(2 * Math.PI * uni())

/** A hand line of `lengthMm` aimed at `aimDeg`, with a direction error that shrinks with length and a little wobble. */
const handLine = (x0, y0, lengthMm, aimDeg, sdDeg) => {
  const angle = ((aimDeg + gauss() * sdDeg) * Math.PI) / 180
  const L = lengthMm * MM
  const n = Math.max(12, Math.round(L / 6))
  const points = []
  const wob = 0.25 * MM
  for (let i = 0; i <= n; i += 1) {
    const share = i / n
    points.push({
      x: (x0 + Math.cos(angle) * L * share + gauss() * wob * 0.4) / W,
      y: (y0 + Math.sin(angle) * L * share + gauss() * wob * 0.4) / H,
      t: i * 10, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen',
    })
  }
  return { points, baseWidth: 2.2, pressureEnabled: true, color: '#202333', purpose: 'handwriting', brush: 'fineliner' }
}

// ---- 1. the limit ----
const sdFor = (lengthMm) => 2.2 * Math.sqrt(30 / lengthMm) // degrees
const lengths = [10, 20, 40, 80, 150]
const tilts = [0, 6, 8, 10, 12, 15, 20, 30]
const limitsDeg = [4, 6, 8, 9, 12]
const rows = []
for (const limit of limitsDeg) {
  const row = { limit }
  for (const aim of [0, 10, 15, 30]) {
    let hit = 0
    let total = 0
    for (const length of lengths) {
      for (let k = 0; k < 120; k += 1) {
        const sd = aim === 0 ? sdFor(length) : 1.2
        const line = handLine(100, 400, length, aim, sd)
        const a = line.points[0]
        const b = line.points.at(-1)
        const tilt = (Math.atan2(Math.abs((b.y - a.y) * H), Math.abs((b.x - a.x) * W)) * 180) / Math.PI
        total += 1
        if (tilt <= limit) hit += 1
      }
    }
    row[`aim${aim}`] = Math.round((hit / total) * 100)
  }
  rows.push(row)
}
console.log('share of lines snapped to the axis (percent), by limit and aimed angle, lengths 10-150 mm:')
console.table(rows)
const at = (limit) => rows.find((row) => row.limit === limit)
assert.ok(at(4).aim0 < 95, 'the old 4 degrees leave crooked lines')
assert.ok(at(8).aim0 >= 95, '8 degrees catch nearly every line aimed at the axis')
assert.ok(at(8).aim15 <= 5 && at(9).aim15 <= 8, 'a line meant at 15 degrees stays slanted')
assert.ok(at(12).aim10 > at(9).aim10 + 3, '12 degrees would start eating deliberate 10 degree slants')
assert.equal(AXIS_SNAP_MAX_DEG, 9)
assert.equal(Math.round((shapeSnapProfile(50).axisSnapRad * 180) / Math.PI), 8)
assert.equal(Math.round((shapeSnapProfile(100).axisSnapRad * 180) / Math.PI), 9)
assert.equal(Math.round((shapeSnapProfile(0).axisSnapRad * 180) / Math.PI), 5)

// ---- 2. through the real snap: the line sits on the pen-down coordinate ----
let worst = 0
let snappedCount = 0
for (const [aim, length] of [[0, 40], [0, 120], [2.5, 60], [7, 70], [90, 50], [87, 90], [-6, 30], [180, 80], [263, 60]]) {
  for (let k = 0; k < 15; k += 1) {
    const line = handLine(120 + k * 20, 300 + k * 13, length, aim, 0.4)
    // A hook as the pen lands: the first samples run off sideways.
    if (k % 3 === 0) { line.points[1].y += 6 / H; line.points[2].y += 4 / H; line.points[2].x -= 3 / W }
    const down = { x: line.points[0].x, y: line.points[0].y }
    const result = snapStrokeToShape(line, W, H, 50)
    assert.ok(result && result.kind === 'line', `line ${aim}/${length} k=${k} snaps`)
    const out = result.stroke.points
    const horizontal = out.every((p) => p.y === out[0].y)
    const vertical = out.every((p) => p.x === out[0].x)
    assert.ok(horizontal || vertical, `axis locked ${aim}/${length}`)
    snappedCount += 1
    worst = Math.max(worst, horizontal ? Math.abs(out[0].y - down.y) * H : Math.abs(out[0].x - down.x) * W)
    assert.equal(out[0].x, down.x, 'the start is the pen-down point (x)')
    assert.equal(out[0].y, down.y, 'the start is the pen-down point (y)')
  }
}
console.log(`pen-down offset of ${snappedCount} snapped lines: max ${worst} px`)
assert.equal(worst, 0)

// A first sample that the board filtered: the recorded pen-down point still wins.
{
  const line = handLine(200, 500, 80, 3, 0.2)
  const penDown = { x: 199 / W, y: 497.25 / H }
  const out = snapStrokeToShape(line, W, H, 50, penDown).stroke.points
  assert.ok(out.every((p) => p.y === penDown.y), 'horizontal line on the recorded pen-down y')
}

// ---- 3. a line that follows the pen ----
{
  const anchor = { x: 300, y: 500 }
  const norm = { x: anchor.x / W, y: anchor.y / H }
  const axis = shapeSnapProfile(50).axisSnapRad
  const state = startLineFollow(anchor, norm, { x: 700, y: 500 })
  const dead = 2.5 * MM
  assert.equal(followLineSample(state, { x: 701, y: 501 }, axis, dead).changed, false, 'lift jitter changes nothing')
  assert.equal(followLineSample(state, { x: 760, y: 508 }, axis, dead).end.y, 500, 'inside the limit the end stays on the axis')
  let r = followLineSample(state, { x: 760, y: 600 }, axis, dead)
  assert.equal(r.end.y, 600, 'outside the limit the line follows the pen')
  r = followLineSample(state, { x: 760, y: 530 }, axis, dead)
  assert.equal(r.end.y, 530, 'a slant just beside the axis can be chosen')
  r = followLineSample(state, { x: 760, y: 501 }, axis, dead)
  assert.equal(r.end.y, 500, 'back on the axis it locks again')
  const pts = lineFollowPoints(state, { x: 0, y: 0, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }, W, H)
  assert.ok(pts.every((p) => p.y === norm.y) && pts[0].x === norm.x)
  // The page doubles its height while the line follows: its points were moved with that, and it goes on from there.
  const g = startLineFollow({ x: 300, y: 500 }, { x: 0.3, y: 0.5 }, { x: 700, y: 500 })
  const points = [{ x: 0.3, y: 0.25 }, { x: 0.7, y: 0.25 }]
  keepFollowOnLine(g, points, 1000, 2000)
  followLineSample(g, { x: 760, y: 502 }, axis, dead)
  assert.deepEqual(lineFollowPoints(g, { x: 0.3, y: 0.25, t: 0, pressure: 0.5 }, 1000, 2000).map(({ y }) => y).filter((y) => y !== 0.25), [], 'the line stays where it was drawn when the page grows')
  const v = startLineFollow(anchor, norm, { x: 300, y: 900 })
  assert.equal(followLineSample(v, { x: 308, y: 1000 }, axis, dead).end.x, 300, 'vertical keeps the pen-down x')
}
assert.deepEqual(snapLineToAxis({ x: 10, y: 20 }, { x: 100, y: 30 }, 0.2).map((p) => p.y), [20, 20])
console.log('axis snap checks passed')
await server.close()
