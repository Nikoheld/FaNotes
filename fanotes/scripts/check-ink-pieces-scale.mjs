// planInkPieces grouped every dot/crossbar by scanning every letter on the page: 20k strokes took 3-4 s per lasso
// (40k took 33 s). The windowed search must give the same groups and stay near-linear.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const P = await server.ssrLoadModule('/src/lib/inkPieces.ts')
  let seed = 3
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const W = 1200
  const H = 1700 * 12
  const page = (count) => {
    const strokes = []
    let x = 40
    let y = 60
    while (strokes.length < count) {
      const letter = rnd() > 0.28
      const w = letter ? 14 + rnd() * 10 : 3 + rnd() * 2
      // Every 97th stroke is a very tall letter, so the grid's oversize path is compared too.
      const h = strokes.length % 97 === 96 ? 1500 : letter ? 22 + rnd() * 8 : 3 + rnd() * 2
      const top = letter ? y : y - 6 - rnd() * 4
      const points = []
      for (let i = 0; i < 10; i += 1) points.push({ x: (x + w * Math.abs(Math.sin(i))) / W, y: (top + h * i / 9) / H })
      strokes.push({ points, baseWidth: 3 })
      x += w + 4
      if (x > W - 60) { x = 40; y += 45 }
    }
    return strokes
  }
  // Reference: the original all-letters scan, on the pieces the real planner made.
  const reference = (pieces) => {
    const groups = pieces.map((piece) => piece.group)
    const own = pieces.map((_, index) => index)
    const attaches = (mark, host) => {
      const centerX = (mark.minX + mark.maxX) / 2
      if (centerX < host.minX - 8 || centerX > host.maxX + 8) return false
      if (mark.height > host.height * 0.55 && mark.width > host.width * 0.7) return false
      const gap = Math.max(0, Math.max(mark.minY, host.minY) - Math.min(mark.maxY, host.maxY))
      return gap <= Math.min(36, Math.max(18, host.height * 0.45))
    }
    pieces.forEach((mark, markIndex) => {
      if (mark.kind !== 'mark') return
      let host = null
      let best = Infinity
      for (const letter of pieces) {
        if (letter.kind !== 'letter' || letter.strokeIndex === mark.strokeIndex && letter.start === mark.start) continue
        if (!attaches(mark.bounds, letter.bounds)) continue
        const gap = Math.hypot(
          (mark.bounds.minX + mark.bounds.maxX) / 2 - (letter.bounds.minX + letter.bounds.maxX) / 2,
          (mark.bounds.minY + mark.bounds.maxY) / 2 - (letter.bounds.minY + letter.bounds.maxY) / 2,
        )
        if (gap < best) { best = gap; host = letter }
      }
      if (host) groups[markIndex] = own[pieces.indexOf(host)]
    })
    return groups
  }
  for (const count of [1, 40, 600, 3000]) {
    const strokes = page(count)
    const pieces = P.planInkPieces(strokes, W, H)
    // group of a piece before attaching is its own index, and a host keeps its own, so the reference can start from that.
    const expected = reference(pieces.map((piece, index) => ({ ...piece, group: index })))
    assert.deepEqual(pieces.map((piece) => piece.group), expected, `same groups for ${count} strokes`)
  }
  // Near-linear: 4x the strokes may take about 4x the time (quadratic: 16x; before the fix 33 s for 40k).
  const time = (count) => {
    const strokes = page(count)
    P.planInkPieces(page(500), W, H)
    const started = performance.now()
    P.planInkPieces(strokes, W, H)
    return performance.now() - started
  }
  const small = time(10000)
  const large = time(40000)
  assert.ok(large < small * 9 + 200, `40k strokes ${large.toFixed(0)} ms vs 10k ${small.toFixed(0)} ms grows faster than linear`)
  console.log(`ink pieces scale: ok (10k ${small.toFixed(0)} ms, 40k ${large.toFixed(0)} ms)`)
} finally {
  await server.close()
}
