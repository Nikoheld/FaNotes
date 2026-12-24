// Pen strokes drawn on a board that gives way to a page the app wrote (src/lib/carriedInk.ts): they join the new page at the
// same place of the sheet, even on a sheet of another size, and each is an undo step.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error', configFile: false, optimizeDeps: { noDiscovery: true, include: [] } })
let failed = 0
const test = (name, run) => { try { run(); console.log(`PASS ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name} -> ${error.message}`) } }
try {
  const { carriedStroke, withCarriedInk } = await vite.ssrLoadModule('/src/lib/carriedInk.ts')
  const stroke = (y, color = 'black') => ({ color, points: [{ x: 0.1, y }, { x: 0.2, y }] })
  const small = { w: 900, h: 1000, ox: 0, oy: 0 }
  const tall = { w: 900, h: 2000, ox: 0, oy: 0 }
  const [c, d] = [stroke(0.5), stroke(0.9)]
  test('strokes land on the same place of a taller sheet, each as one undo step', () => {
    const page = [stroke(0.05)]
    const { strokes, steps } = withCarriedInk(page, [carriedStroke(c, small), carriedStroke(d, small)], tall)
    assert.deepEqual(strokes.map((one) => one.points[0].y), [0.05, 0.25, 0.45])
    assert.deepEqual(steps, [page, strokes.slice(0, 2)])
    assert.equal(c.points[0].y, 0.5)
  })
  test('the sheet changes between two strokes, and the board scales its own ink after the first', () => {
    const drawn = stroke(0.5)
    const first = carriedStroke(drawn, small)
    drawn.points[0].y = 0.25
    const { strokes } = withCarriedInk([], [first, carriedStroke(stroke(0.25), tall)], small)
    assert.deepEqual(strokes.map((one) => one.points[0].y), [0.5, 0.5])
  })
  test('a page with an origin pad', () => {
    const { strokes } = withCarriedInk([], [carriedStroke(c, small)], { w: 1000, h: 1100, ox: 100, oy: 100 })
    assert.ok(Math.abs(strokes[0].points[0].y * 1100 - 600) < 1e-9 && Math.abs(strokes[0].points[0].x * 1000 - 190) < 1e-9)
  })
  test('a PDF note that got shorter: the stroke stays on the last page', () => {
    assert.equal(withCarriedInk([], [carriedStroke(d, tall)], small, true).strokes[0].points[0].y, 1)
    assert.equal(withCarriedInk([], [carriedStroke(d, tall)], small).strokes[0].points[0].y, 1.8)
  })
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'carried ink: all passed')
process.exit(failed ? 1 : 0)
