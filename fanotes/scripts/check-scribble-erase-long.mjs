// A very long existing stroke must not make scribble detection throw (Math.min(...points) stack overflow).
import { createServer } from 'vite'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
try {
  const { detectScribbleErase } = await server.ssrLoadModule('/src/lib/scribbleErase.ts')
  const page = { width: 900, height: 1273 }
  const long = { baseWidth: 3, points: Array.from({ length: 300_000 }, (_, i) => ({ x: 0.2 + (i % 1000) / 4000, y: 0.5 })) }
  const zig = { baseWidth: 3, points: [] }
  for (let i = 0; i < 40; i += 1) zig.points.push({ x: (200 + (i % 2 ? 0 : 160) + i) / 900, y: (500 + (i % 4) * 3) / 1273 })
  detectScribbleErase(zig, [long], page)
  const match = detectScribbleErase(zig, [{ baseWidth: 3, points: [{ x: 0.3, y: 0.4 }, { x: 0.3, y: 0.41 }] }], page)
  if (match !== null && !Array.isArray(match.indexes)) throw new Error('bad match shape')
  console.log('check-scribble-erase-long ok')
} finally {
  await server.close()
}
