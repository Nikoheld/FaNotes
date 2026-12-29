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
  const { pageWithStrokes, watchLeavingSheet } = await vite.ssrLoadModule('/src/lib/leavingInk.ts')
  const page = (more) => JSON.stringify({ title: 'Heft', sourceWidth: 900, sourceHeight: 1000, updatedAt: 'alt', inkHistory: { alt: true }, strokes: [stroke(0.4)], ...more })
  test('a waiting stroke on its stored page, for the recovery: nothing of the page is lost, and it is a newer one', () => {
    const made = JSON.parse(pageWithStrokes(page(), [carriedStroke(c, small)], withCarriedInk, { pdf: false, now: 'neu' }))
    assert.deepEqual([made.title, made.updatedAt, made.sourceHeight, made.inkHistory], ['Heft', 'neu', 1000, undefined])
    assert.deepEqual(made.strokes.map((one) => one.points[0].y), [0.4, 0.5])
  })
  test('drawn below the end of the stored page: the page grows, and all strokes keep their place', () => {
    const made = JSON.parse(pageWithStrokes(page(), [carriedStroke(d, tall)], withCarriedInk, { pdf: false, now: 'neu' }))
    assert.equal(made.sourceHeight, 1800)
    assert.deepEqual(made.strokes.map((one) => Math.round(one.points[0].y * made.sourceHeight)), [400, 1800])
  })
  test('the same on a page with bands, whose places are fractions as well: it does not grow', () => {
    const made = JSON.parse(pageWithStrokes(page({ sections: [{}] }), [carriedStroke(d, tall)], withCarriedInk, { pdf: false, now: 'neu' }))
    assert.equal(made.sourceHeight, 1000)
    assert.deepEqual(made.strokes.map((one) => one.points[0].y), [0.4, 1])
  })
  test('a page that is damaged is none: it is never taken for an empty one', () => {
    assert.throws(() => pageWithStrokes('{', [carriedStroke(c, small)], withCarriedInk, { pdf: false, now: 'neu' }))
  })
  test('a PDF in another width of the window: the stroke keeps its place in the stored page, not on the screen', () => {
    const stored = { w: 1200, h: 1600, ox: 0, oy: 0 }
    assert.equal(withCarriedInk([], [{ ...carriedStroke(c, stored), stored: true }], small, true, stored).strokes[0].points[0].y, 0.5)
  })
  await (async () => {
    // A window of its own: listeners, one frame and its paint, when the test says so.
    const heard = new Map(), frames = [], ports = []
    class Element { closest() { return null } }
    const window = {
      addEventListener: (type, run) => heard.set(type, [...heard.get(type) ?? [], run]),
      removeEventListener: (type, run) => heard.set(type, (heard.get(type) ?? []).filter((one) => one !== run)),
      setTimeout: () => 0,
    }
    Object.assign(globalThis, { window, Element, document: { hidden: false }, requestAnimationFrame: (run) => frames.push(run) })
    globalThis.MessageChannel = class { constructor() { this.port1 = { close: () => {} }; this.port2 = { postMessage: () => ports.push(() => this.port1.onmessage()) } } }
    const send = (type, over = {}) => {
      const event = { type, pointerId: 1, pointerType: 'pen', button: 0, clientX: 50, clientY: 50, timeStamp: performance.now(), target: new Element(), cancelable: true, preventDefault() {}, stopImmediatePropagation() { this.stopped = true }, ...over }
      for (const run of [...heard.get(type) ?? []]) if (!event.stopped) run(event)
      return Boolean(event.stopped)
    }
    const strokes = [], refused = []
    const area = { left: 0, top: 0, right: 100, bottom: 100 }
    const sheet = { area, takes: () => true, stroke: (gesture) => gesture.events.map(({ event }) => event.type), page: () => ({}) }
    const watch = watchLeavingSheet({ sheet, area: () => area, onStroke: (made) => strokes.push(made), onRefused: () => refused.push(1) })
    const whole = () => { const kept = send('pointerdown'); send('pointermove'); send('pointerup'); return kept }
    test('before the new note is painted a press is one on the old note, beside it is none', () => {
      assert.equal(whole(), true)
      watch.changed()
      assert.equal(whole(), true)
      frames.splice(0).forEach((run) => run())
      assert.equal(whole(), true)
      assert.equal(send('pointerdown', { clientX: 150 }), false)
      assert.deepEqual(strokes, Array(3).fill(['pointerdown', 'pointermove', 'pointerup']))
    })
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    const before = performance.now()
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    ports.splice(0).forEach((run) => run())
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    test('after that it is one on the new note, but one made before and handed out late is not', () => {
      assert.equal(whole(), false)
      assert.equal(send('pointerdown', { timeStamp: before }), true)
      watch.finish()
      assert.deepEqual(strokes.at(-1), ['pointerdown'])
      assert.equal(strokes.length, 4)
    })
    test('an old note whose board is not there: the press is told, never swallowed silently', () => {
      watchLeavingSheet({ sheet: null, area: () => area, onStroke: () => assert.fail('no board'), onRefused: () => refused.push(1) })
      assert.equal(send('pointerdown'), true)
      assert.equal(refused.length, 1)
    })
  })()
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'carried ink: all passed')
process.exit(failed ? 1 : 0)
