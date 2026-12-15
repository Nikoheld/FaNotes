import assert from 'node:assert/strict'
import { createServer } from 'vite'

/**
 * Shape recognition on a rough hand: at max sensitivity a quickly drawn,
 * wobbly figure snaps; lines only go flat when they are really close to
 * horizontal; letters stay freehand; ink drawn along a ruler or set square is
 * left alone.
 */
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { snapStrokeToShape, shapeSnapProfile } = await server.ssrLoadModule('/src/lib/shapeSnap.ts')
const { strokeRunsAlongDraftingTool, draftingEdges, defaultRulerPose, defaultSetSquarePose } = await server.ssrLoadModule('/src/lib/draftingTools.ts')

const WIDTH = 900
const HEIGHT = 1273

/** Deterministic noise so a run is repeatable. */
const random = (seed) => {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/** Smooth wobble: a hand drifts, it does not jitter per sample. */
const wobble = (rand, amplitude) => {
  const phases = [rand() * Math.PI * 2, rand() * Math.PI * 2, rand() * Math.PI * 2]
  const freqs = [1 + rand() * 1.5, 3 + rand() * 2, 7 + rand() * 3]
  return (t) => amplitude * (
    0.6 * Math.sin(freqs[0] * Math.PI * t + phases[0])
    + 0.3 * Math.sin(freqs[1] * Math.PI * t + phases[1])
    + 0.1 * Math.sin(freqs[2] * Math.PI * t + phases[2])
  )
}

const stroke = (pts) => ({
  points: pts.map(([x, y], index) => ({ x: x / WIDTH, y: y / HEIGHT, t: index * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
  baseWidth: 2.2,
  pressureEnabled: true,
  color: '#202333',
  purpose: 'handwriting',
  brush: 'fineliner',
})

/** Rough polyline through vertices: each side bows and wobbles, corners get rounded. */
const roughPath = (vertices, seed, amount, closed) => {
  const rand = random(seed)
  const ring = closed ? [...vertices, vertices[0]] : vertices
  const out = []
  for (let side = 1; side < ring.length; side += 1) {
    const [ax, ay] = ring[side - 1]
    const [bx, by] = ring[side]
    const length = Math.hypot(bx - ax, by - ay)
    const nx = -(by - ay) / length
    const ny = (bx - ax) / length
    const bend = wobble(rand, length * amount)
    const steps = Math.max(8, Math.round(length / 6))
    for (let step = side === 1 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps
      // No offset at the corners themselves, so sides meet.
      const off = bend(t) * Math.sin(Math.PI * t)
      out.push([ax + (bx - ax) * t + nx * off, ay + (by - ay) * t + ny * off])
    }
  }
  if (closed) {
    // The pen stops a little short of or past where it started.
    const [sx, sy] = out[0]
    const [ex, ey] = out.at(-1)
    out[out.length - 1] = [ex + (rand() - 0.5) * 14, ey + (rand() - 0.5) * 14]
    void sx
    void sy
  }
  return out
}

const roughRing = (cx, cy, rx, ry, seed, amount, sweepDeg = 360) => {
  const rand = random(seed)
  const radial = wobble(rand, amount)
  const start = rand() * Math.PI * 2
  return Array.from({ length: 80 }, (_, index) => {
    const t = index / 79
    const angle = start + t * sweepDeg * Math.PI / 180
    const scale = 1 + radial(t)
    return [cx + Math.cos(angle) * rx * scale, cy + Math.sin(angle) * ry * scale]
  })
}

const snapRate = (make, kinds, sensitivity, seeds = 24) => {
  let hits = 0
  for (let seed = 1; seed <= seeds; seed += 1) {
    const result = snapStrokeToShape(stroke(make(seed)), WIDTH, HEIGHT, sensitivity)
    if (result && kinds.includes(result.kind)) hits += 1
  }
  return hits / seeds
}

const LINE = Number(process.env.LINE ?? 0.07)
const RING = Number(process.env.RING ?? 0.18)
const POLY = Number(process.env.POLY ?? 0.12)
const report = {}
const rough = {
  line: [(seed) => roughPath([[200, 400], [620, 470]], seed, LINE, false), ['line']],
  circle: [(seed) => roughRing(450, 500, 110, 110, seed, RING), ['circle']],
  ellipse: [(seed) => roughRing(450, 500, 170, 90, seed, RING), ['ellipse']],
  rectangle: [(seed) => roughPath([[260, 300], [640, 300], [640, 520], [260, 520]], seed, POLY, true), ['rectangle']],
  square: [(seed) => roughPath([[300, 300], [520, 300], [520, 520], [300, 520]], seed, POLY, true), ['square', 'rectangle']],
  triangle: [(seed) => roughPath([[300, 600], [600, 600], [450, 340]], seed, POLY, true), ['triangle']],
}
for (const [name, [make, kinds]] of Object.entries(rough)) {
  const atMax = snapRate(make, kinds, 100)
  const atMid = snapRate(make, kinds, 50)
  report[name] = { max: atMax, mid: atMid }
  assert.ok(atMax >= 0.9, `rough ${name} snaps at max sensitivity (${atMax})`)
  assert.ok(atMax >= atMid, `max is at least as generous as 50 for ${name}`)
}

// Lines snap flat only when they are really close to the axis, at every setting.
const tilted = (degrees) => {
  const rad = degrees * Math.PI / 180
  return stroke(Array.from({ length: 40 }, (_, index) => {
    const t = index / 39
    return [200 + Math.cos(rad) * 400 * t, 500 - Math.sin(rad) * 400 * t]
  }))
}
const angleOf = (result) => {
  const a = result.stroke.points[0]
  const b = result.stroke.points.at(-1)
  return Math.atan2(-(b.y - a.y) * HEIGHT, (b.x - a.x) * WIDTH) * 180 / Math.PI
}
for (const sensitivity of [0, 50, 100]) {
  for (const degrees of [10.5, 12, 15, 20]) {
    const result = snapStrokeToShape(tilted(degrees), WIDTH, HEIGHT, sensitivity)
    assert.equal(result?.kind, 'line', `${degrees}° at ${sensitivity}`)
    assert.ok(Math.abs(angleOf(result) - degrees) < 0.5, `${degrees}° line keeps its slant at ${sensitivity} (got ${angleOf(result).toFixed(2)}°)`)
    const steep = snapStrokeToShape(tilted(90 - degrees), WIDTH, HEIGHT, sensitivity)
    assert.ok(Math.abs(angleOf(steep) - (90 - degrees)) < 0.5, `${90 - degrees}° line stays off vertical at ${sensitivity}`)
  }
  const nearly = snapStrokeToShape(tilted(1.5), WIDTH, HEIGHT, sensitivity)
  assert.ok(Math.abs(angleOf(nearly)) < 1e-6, `a 1.5° line goes flat at ${sensitivity}`)
}
assert.ok(shapeSnapProfile(100).axisSnapRad <= 9.01 * Math.PI / 180)
// The limit now is 5 / 8 / 9 degrees: a 6 degree line goes flat at 50 and 100, a 10 degree line keeps its slant at 100.
assert.ok(Math.abs(angleOf(snapStrokeToShape(tilted(6), WIDTH, HEIGHT, 50))) < 1e-6, '6° goes flat at 50')
assert.ok(Math.abs(angleOf(snapStrokeToShape(tilted(6), WIDTH, HEIGHT, 0)) - 6) < 0.5, '6° keeps its slant at 0')
assert.ok(Math.abs(angleOf(snapStrokeToShape(tilted(10), WIDTH, HEIGHT, 100)) - 10) < 0.5, '10° keeps its slant at 100')

// Letters and scribbles stay freehand even at max.
const letters = {
  S: Array.from({ length: 60 }, (_, index) => {
    const t = index / 59
    return [400 + Math.sin(t * Math.PI * 2) * 30 * (t < 0.5 ? -1 : 1), 400 + t * 90]
  }),
  W: [[300, 400], [330, 480], [360, 420], [390, 480], [420, 400]].flatMap(([x, y], index, all) => {
    if (!index) return [[x, y]]
    const [px, py] = all[index - 1]
    return Array.from({ length: 10 }, (_, step) => [px + (x - px) * (step + 1) / 10, py + (y - py) * (step + 1) / 10])
  }),
  zigzag: Array.from({ length: 80 }, (_, index) => [300 + index * 4, 400 + (index % 8 < 4 ? index % 8 : 8 - index % 8) * 10]),
  spiral: Array.from({ length: 90 }, (_, index) => {
    const angle = index / 89 * Math.PI * 4
    const radius = 20 + index * 1.2
    return [450 + Math.cos(angle) * radius, 450 + Math.sin(angle) * radius]
  }),
}
for (const [name, pts] of Object.entries(letters)) {
  const result = snapStrokeToShape(stroke(pts), WIDTH, HEIGHT, 100)
  assert.equal(result, null, `${name} stays freehand at max (got ${result?.kind})`)
}

// Ink along a ruler or set square edge is a construction and is not recognized.
const ruler = { kind: 'ruler', pose: defaultRulerPose() }
const square = { kind: 'setSquare', pose: defaultSetSquarePose() }
for (const tool of [ruler, square]) {
  const edge = draftingEdges(tool.kind, tool.pose, WIDTH, HEIGHT)[0]
  const along = Array.from({ length: 30 }, (_, index) => {
    const t = 0.1 + index / 29 * 0.8
    return { x: edge.ax + (edge.bx - edge.ax) * t, y: edge.ay + (edge.by - edge.ay) * t }
  })
  assert.equal(strokeRunsAlongDraftingTool(along, [tool], WIDTH, HEIGHT), true, `a line along the ${tool.kind} counts as drawn on it`)
  const away = along.map((point) => ({ x: point.x, y: point.y + 60 / HEIGHT }))
  assert.equal(strokeRunsAlongDraftingTool(away, [tool], WIDTH, HEIGHT), false, `a line far from the ${tool.kind} is free`)
}
assert.equal(strokeRunsAlongDraftingTool([{ x: 0.5, y: 0.5 }], [], WIDTH, HEIGHT), false)

console.log(JSON.stringify(report))
console.log('shape snap rough ok')
await server.close()
