import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  inkStrokeAllowsShapeSnap,
  shapeSnapAllowsLiveSample,
  snapStrokeToShape,
} = await server.ssrLoadModule('/src/lib/shapeSnap.ts')
const { inkClosedPolygonCorners } = await server.ssrLoadModule('/src/lib/inkStrokePaint.ts')

const WIDTH = 1000
const HEIGHT = 800

const point = (x, y, index) => ({
  x, y, t: index, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen',
})

const lineStroke = (extra) => {
  const points = []
  for (let index = 0; index < 18; index += 1) {
    const t = index / 17
    points.push(point(0.12 + t * 0.62, 0.42, index))
  }
  if (extra) points.push(extra)
  return {
    points,
    baseWidth: 2.2,
    pressureEnabled: true,
    color: '#202333',
    purpose: 'handwriting',
    brush: 'fineliner',
  }
}

/**
 * Same rule as the board: a snapped figure drops every later sample, including
 * the lift. Freehand still takes the sample. A move never clears the snap.
 */
const applyLiveSample = (stroke, sample) => {
  if (!shapeSnapAllowsLiveSample(stroke.snapped)) return stroke
  return { snapped: false, points: [...stroke.points, sample] }
}

const runOnce = () => {
  assert.equal(shapeSnapAllowsLiveSample(false), true)
  assert.equal(shapeSnapAllowsLiveSample(true), false)
  assert.equal(inkStrokeAllowsShapeSnap({ purpose: 'art', brush: 'marker' }), true)
  assert.equal(inkStrokeAllowsShapeSnap({ purpose: 'handwriting', brush: 'fineliner' }), true)

  const clean = snapStrokeToShape(lineStroke(), WIDTH, HEIGHT, 50)
  assert.equal(clean?.kind, 'line')

  // A few pixels and only a handful of samples used to miss the length floor.
  const shortPoints = []
  for (let index = 0; index < 4; index += 1) {
    const t = index / 3
    shortPoints.push(point(0.2 + t * (12 / WIDTH), 0.5, index))
  }
  const short = snapStrokeToShape({ ...lineStroke(), points: shortPoints }, WIDTH, HEIGHT, 50)
  assert.equal(short?.kind, 'line', 'a 12px line still snaps')
  const shortEnd = short.stroke.points.at(-1)
  const shortSpan = Math.hypot((shortEnd.x - short.stroke.points[0].x) * WIDTH, (shortEnd.y - short.stroke.points[0].y) * HEIGHT)
  assert.ok(shortSpan > 8 && shortSpan < 16, `short line kept its length (${shortSpan.toFixed(2)}px)`)

  const circlePoints = []
  for (let index = 0; index <= 48; index += 1) {
    const angle = (index / 48) * Math.PI * 2
    circlePoints.push(point(0.5 + Math.cos(angle) * (70 / WIDTH), 0.45 + Math.sin(angle) * (70 / HEIGHT), index))
  }
  const circle = snapStrokeToShape({ ...lineStroke(), points: circlePoints }, WIDTH, HEIGHT, 50)
  assert.equal(circle?.kind, 'circle', 'a closed ring still snaps')
  // A large circle is round at 500 % zoom too: no chord leaves the curve by more than half a screen pixel (0.1 of the sheet).
  for (const radius of [40, 120, 250, 350]) {
    const drawn = Array.from({ length: 91 }, (_, index) => point(0.5 + Math.cos(index * Math.PI / 45) * (radius / WIDTH), 0.45 + Math.sin(index * Math.PI / 45) * (radius / HEIGHT), index))
    const clean = snapStrokeToShape({ ...lineStroke(), points: drawn }, WIDTH, HEIGHT, 50)
    assert.equal(clean?.kind, 'circle', `a ring of radius ${radius} snaps`)
    const ring = clean.stroke.points.map((entry) => ({ x: entry.x * WIDTH, y: entry.y * HEIGHT }))
    const centre = { x: ring.slice(1).reduce((sum, entry) => sum + entry.x, 0) / (ring.length - 1), y: ring.slice(1).reduce((sum, entry) => sum + entry.y, 0) / (ring.length - 1) }
    const off = Math.max(...ring.slice(1).map((entry, index) => Math.hypot(entry.x - centre.x, entry.y - centre.y) - Math.hypot((entry.x + ring[index].x) / 2 - centre.x, (entry.y + ring[index].y) / 2 - centre.y)))
    assert.ok(off <= 0.1, `a circle of radius ${radius} is no polygon: its chords leave it by ${off.toFixed(3)} px`)
    assert.equal(inkClosedPolygonCorners(clean.stroke.points, WIDTH, HEIGHT), null, `a circle of radius ${radius} is not painted with corners`)
  }

  // A hand never moves at one speed: it eases in, slows into the hold and often
  // stops short of the start or runs past it. Samples then bunch up on one side.
  const handRing = (rx, ry, degrees) => Array.from({ length: 61 }, (_, index) => {
    const eased = (1 - Math.cos(Math.PI * index / 60)) / 2
    const angle = 0.7 + eased * degrees * Math.PI / 180
    return point(0.5 + Math.cos(angle) * (rx / WIDTH), 0.45 + Math.sin(angle) * (ry / HEIGHT), index)
  })
  for (const degrees of [330, 360, 390, 450]) {
    const ring = snapStrokeToShape({ ...lineStroke(), points: handRing(70, 70, degrees) }, WIDTH, HEIGHT, 50)
    assert.equal(ring?.kind, 'circle', `an unevenly drawn ${degrees} degree ring snaps`)
    const xs = ring.stroke.points.map((sample) => sample.x * WIDTH)
    assert.ok(Math.abs(Math.min(...xs) - 430) < 1 && Math.abs(Math.max(...xs) - 570) < 1, `${degrees} degree ring kept its place and size`)
    const oval = snapStrokeToShape({ ...lineStroke(), points: handRing(120, 60, degrees) }, WIDTH, HEIGHT, 50)
    assert.equal(oval?.kind, 'ellipse', `an unevenly drawn ${degrees} degree oval snaps`)
  }
  const openArc = snapStrokeToShape({ ...lineStroke(), points: handRing(70, 70, 270) }, WIDTH, HEIGHT, 50)
  assert.equal(openArc, null, 'a C stays freehand')

  // A square running past its last corner turns a full circle but is not one.
  const corners = [[430, 290], [570, 290], [570, 430], [430, 430], [430, 290], [465, 290]]
  const squarePoints = corners.slice(1).flatMap(([x, y], side) => Array.from({ length: 18 }, (_, step) => {
    const [fromX, fromY] = corners[side]
    return point((fromX + (x - fromX) * step / 18) / WIDTH, (fromY + (y - fromY) * step / 18) / HEIGHT, side * 18 + step)
  }))
  const overrun = snapStrokeToShape({ ...lineStroke(), points: squarePoints }, WIDTH, HEIGHT, 100)
  assert.ok(overrun?.kind !== 'circle', 'a square drawn past its corner is not a circle')

  const dot = snapStrokeToShape({
    ...lineStroke(),
    points: Array.from({ length: 8 }, (_, index) => point(0.2, 0.5, index)),
  }, WIDTH, HEIGHT, 50)
  assert.equal(dot, null, 'a hold with no movement is not a line')
  const cleanEnd = clean.stroke.points.at(-1)
  const held = { snapped: true, points: clean.stroke.points.map((sample) => ({ ...sample })) }

  // 4px along the line and 3px off it. The old reset resumed freehand past 1.8px.
  const lift = point(cleanEnd.x + 4 / WIDTH, cleanEnd.y + 3 / HEIGHT, 99)
  const afterLift = applyLiveSample(held, lift)
  assert.equal(afterLift.snapped, true)
  assert.equal(afterLift.points.length, clean.stroke.points.length)
  assert.deepEqual(afterLift.points.at(-1), cleanEnd)

  const drag = point(cleanEnd.x + 24 / WIDTH, cleanEnd.y + 18 / HEIGHT, 100)
  const afterDrag = applyLiveSample(afterLift, drag)
  assert.equal(afterDrag.snapped, true, 'pen still down must not resume freehand')
  assert.equal(afterDrag.points.length, clean.stroke.points.length)
  assert.deepEqual(afterDrag.points.at(-1), cleanEnd)

  const freehand = { snapped: false, points: lineStroke().points }
  const freeCommitted = applyLiveSample(freehand, lift)
  assert.equal(freeCommitted.snapped, false)
  assert.equal(freeCommitted.points.length, freehand.points.length + 1)
  assert.equal(freeCommitted.points.at(-1), lift)

  // Appending the lift before the snap pulls the straight end onto that jitter.
  const hooked = snapStrokeToShape(
    lineStroke(point(0.12 + 0.62 + 6 / WIDTH, 0.42 + 5 / HEIGHT, 18)),
    WIDTH,
    HEIGHT,
    50,
  )
  assert.equal(hooked?.kind, 'line')
  const hookedEnd = hooked.stroke.points.at(-1)
  const endShift = Math.hypot((hookedEnd.x - cleanEnd.x) * WIDTH, (hookedEnd.y - cleanEnd.y) * HEIGHT)
  assert.ok(endShift > 2, `a lift sample before snap moved the line end by ${endShift.toFixed(2)}px`)

  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  assert.equal(board.includes('SHAPE_MOVE_RESET_PX'), false, 'a small move must not clear a snapped figure')
  const appendAt = board.indexOf('const appendPointerEvent = useCallback')
  const appendEnd = board.indexOf('const commitPendingSolverTap', appendAt)
  const appendBody = board.slice(appendAt, appendEnd)
  const guardAt = appendBody.indexOf('if (!shapeSnapAllowsLiveSample(shapeSnappedRef.current)) {')
  const pushAt = appendBody.indexOf('stroke.points.push(point)')
  assert.ok(guardAt >= 0 && pushAt > guardAt, 'append must drop samples before it pushes a point')
  assert.equal(appendBody.includes('shapeSnappedRef.current = false'), false)

  const finishAt = board.indexOf('const heldLongEnough = inkSampleTime(native, performance.now()) - shapeLastMoveAtRef.current')
  assert.ok(finishAt > 0, 'the hold at the lift is measured by the time of the lift itself')
  const finishSlice = board.slice(finishAt, finishAt + 1200)
  const snapAt = finishSlice.indexOf('trySnapActiveShape()')
  const captureAt = finishSlice.indexOf('const activeStroke = activeStrokeRef.current')
  const finishAppendAt = finishSlice.indexOf('appendPointerEvent(native, true)')
  assert.ok(snapAt >= 0 && captureAt > snapAt && finishAppendAt > captureAt, 'pen-up snaps, then commits that figure, then maybe takes a freehand lift')
  assert.ok(finishSlice.includes('shapeSnapAllowsLiveSample(shapeSnappedRef.current) && resolveInkFinishSample(native)'))
  assert.ok(board.includes('const livePredicted = shapeSnapAllowsLiveSample(shapeSnappedRef.current) && !draftingLockRef.current ? predicted : []'))

  const downAt = board.indexOf('penDownRef.current = null\n    tidiedRawRef.current = null\n    shapeLastMoveAtRef.current = performance.now()')
  const downAppend = board.indexOf('appendPointerEvent(event.nativeEvent)', downAt)
  assert.ok(downAt > 0 && downAppend > downAt, 'the next pen-down clears the hold before its first sample')

  return {
    points: clean.stroke.points.length,
    endShift: Math.round(endShift * 1000) / 1000,
  }
}

try {
  const first = runOnce()
  const second = runOnce()
  assert.deepEqual(first, second)
  console.log(JSON.stringify(first))
  console.log('shape snap hold ok')
} finally {
  await server.close()
}
