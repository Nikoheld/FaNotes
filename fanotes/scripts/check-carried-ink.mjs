// What the user did on a board that gives way to a page the app wrote (src/lib/carriedInk.ts): it joins the new page at the
// same place of the paper, even on another page box, and each change is an undo step.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error', configFile: false, optimizeDeps: { noDiscovery: true, include: [] } })
let failed = 0
const test = (name, run) => { try { run(); console.log(`PASS ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name} -> ${error.message}`) } }
try {
  const { carriedInkOf, withCarriedInk } = await vite.ssrLoadModule('/src/lib/carriedInk.ts')
  const stroke = (y, color = 'black') => ({ color, points: [{ x: 0.1, y }, { x: 0.2, y }] })
  const small = { w: 900, h: 1000, ox: 0, oy: 0 }
  const tall = { w: 900, h: 2000, ox: 0, oy: 0 }
  const [a, b, c] = [stroke(0.1), stroke(0.2), stroke(0.5)]
  test('nothing done: nothing carried', () => assert.equal(carriedInkOf([a, b], [a, b], small), null))
  test('a stroke lands on the same place of a taller page, as one undo step', () => {
    const page = [stroke(0.05)]
    const { strokes, steps } = withCarriedInk(page, carriedInkOf([a, b], [a, b, c], small), tall)
    assert.equal(strokes.length, 2); assert.equal(strokes[1].points[0].y, 0.25); assert.deepEqual(steps, [page])
    assert.equal(c.points[0].y, 0.5)
  })
  test('a page with an origin pad', () => {
    const { strokes } = withCarriedInk([], carriedInkOf([], [c], small), { w: 1000, h: 1100, ox: 100, oy: 100 })
    assert.ok(Math.abs(strokes[0].points[0].y * 1100 - 600) < 1e-9 && Math.abs(strokes[0].points[0].x * 1000 - 190) < 1e-9)
  })
  test('an erased stroke goes from the new page too, others of the same look stay', () => {
    const page = [stroke(0.05), stroke(0.1), stroke(0.4)]
    const { strokes, steps } = withCarriedInk(page, carriedInkOf([a, b], [a], small), tall)
    assert.deepEqual(strokes, [page[0], page[2]]); assert.deepEqual(steps, [page])
  })
  test('an erased stroke the new page does not have: nothing to do', () => {
    const { strokes, steps } = withCarriedInk([c], carriedInkOf([a, b], [a], small), small)
    assert.deepEqual(strokes, [c]); assert.equal(steps.length, 0)
  })
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'carried ink: all passed')
process.exit(failed ? 1 : 0)
