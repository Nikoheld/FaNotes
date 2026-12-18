// groupNeuralTextLines: (1) a stroke of 200k points overflowed the call stack (Math.min(...xs));
// (2) grouping was quadratic (16k strokes took 2 s on the main thread; now ~25 ms, near-linear via a vertical bucket index);
// (3) the lines must stay bit-identical to the original implementation (golden hash taken from it).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const N = await server.ssrLoadModule('/src/lib/neuralTextRecognition.ts')
  const big = [{ baseWidth: 3, points: Array.from({ length: 200_000 }, (_, i) => ({ x: i / 200_000, y: 0.5, t: 0, pressure: 0.5 })) }]
  const lines = N.groupNeuralTextLines(big, 1200, 1700)
  assert.equal(lines.length, 1, 'a 200k-point stroke groups into one line')

  let seed = 11
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const W = 1200
  const H = 1700 * 3
  const out = []
  for (let round = 0; round < 30; round += 1) {
    const strokes = []
    let x = 40
    let y = 60
    const count = 50 + Math.floor(rnd() * 900)
    for (let i = 0; i < count; i += 1) {
      const kind = rnd()
      const w = kind > 0.3 ? 10 + rnd() * 25 : 2 + rnd() * 3
      const h = kind > 0.3 ? 15 + rnd() * 40 : 2 + rnd() * 4
      const top = kind > 0.3 ? y + (rnd() - 0.5) * 10 : y - 10 * rnd()
      const points = []
      for (let k = 0; k < 6; k += 1) points.push({ x: (x + w * Math.abs(Math.sin(k))) / W, y: (top + h * k / 5) / H, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })
      strokes.push({ points, baseWidth: 2 + rnd() * 4 })
      x += w + 3 + rnd() * 10
      if (x > W - 80) { x = 40; y += 50 + rnd() * 20 }
    }
    out.push(N.groupNeuralTextLines(strokes, W, H).map((l) => [l.entries.length, l.minX, l.minY, l.maxX, l.maxY, l.centerY, 0]))
  }
  const hash = createHash('sha1').update(JSON.stringify(out)).digest('hex')
  assert.equal(hash, '67e8c126d8c171983b812bad0a772aaa5b76ea57', 'lines identical to the original grouping')

  // Tall enough for 45k strokes (60 a line, 45 px apart): with a shorter page most strokes lie below it and the
  // timing measures off-page input, not a note.
  const TH = 1700 * 20
  const page = (count) => {
    const strokes = []
    let x = 40
    let y = 60
    let inLine = 0
    while (strokes.length < count) {
      const letter = rnd() > 0.28
      const w = letter ? 14 + rnd() * 10 : 3
      const h = letter ? 22 + rnd() * 8 : 3
      const top = letter ? y : y - 8
      const points = []
      for (let i = 0; i < 8; i += 1) points.push({ x: (x + w * Math.abs(Math.sin(i))) / W, y: (top + h * i / 7) / TH, t: 0, pressure: 0.5 })
      strokes.push({ points, baseWidth: 3 })
      x += w + 4
      inLine += 1
      if (inLine >= 60 || x > W - 60) { x = 40; y += 45; inLine = 0 }
    }
    return strokes
  }
  // Best of three: a single GC pause or a busy CI runner must not read as quadratic growth.
  const time = (count) => {
    const strokes = page(count)
    let best = Infinity
    for (let round = 0; round < 3; round += 1) {
      const started = performance.now()
      N.groupNeuralTextLines(strokes, W, TH)
      best = Math.min(best, performance.now() - started)
    }
    return best
  }
  time(500)
  const small = time(8000)
  const large = time(32000)
  // Linear growth is 4x for 4x the strokes (about 5x measured, with GC); the earlier mildly quadratic code was about
  // 15x. 8x plus 50 ms of slack leaves a wide margin on a slow runner and still fails on any return of that growth.
  assert.ok(large < small * 8 + 50, `32k strokes ${large.toFixed(0)} ms vs 8k ${small.toFixed(0)} ms`)
  console.log(`neural line grouping: ok (8k ${small.toFixed(0)} ms, 32k ${large.toFixed(0)} ms)`)
} finally {
  await server.close()
}
