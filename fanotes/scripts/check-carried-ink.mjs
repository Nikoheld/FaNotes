// Pen strokes drawn on a board that gives way to a page the app wrote (src/lib/carriedInk.ts): they join the new page at the
// same place of the sheet, even on a sheet of another size, and each is an undo step.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error', configFile: false, optimizeDeps: { noDiscovery: true, include: [] } })
let failed = 0
const test = (name, run) => { try { run(); console.log(`PASS ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name} -> ${error.message}`) } }
try {
  const { carriedStroke, roomFor, withCarriedInk } = await vite.ssrLoadModule('/src/lib/carriedInk.ts')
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
    const end = { color: 'black', points: [{ x: 0.1, y: 0.99 }, { x: 0.1, y: 1.01 }] }
    assert.deepEqual(withCarriedInk([], [carriedStroke(end, small)], small, true).strokes[0].points.map((point) => point.y), [0.99, 1.01], 'one that only runs over the end is not moved')
  })
  test('a scribble takes away what it was drawn over, as one undo step; any other stroke is kept', () => {
    const page = [stroke(0.05), stroke(0.5)]
    const erase = (strokes) => strokes.slice(0, 1)
    const { strokes, steps } = withCarriedInk(page, [{ ...carriedStroke(c, small), mayErase: true }, carriedStroke(d, small)], small, false, small, erase)
    assert.deepEqual([strokes.map((one) => one.points[0].y), steps[0]], [[0.05, 0.9], page])
  })
  test('the room a stroke needs, and none when it is on the page', () => {
    assert.equal(roomFor([stroke(0.5)], small, { x: 108, y: 144 }), null)
    assert.deepEqual(roomFor([stroke(1.2)], small, { x: 108, y: 144 }), { w: 900, h: 1344, padX: 0, padY: 0 })
    assert.equal(roomFor([], small), null, 'a scribble that only took something away')
  })
  const { pageWithStrokes, watchLeavingSheet } = await vite.ssrLoadModule('/src/lib/leavingInk.ts')
  const page = (more) => JSON.stringify({ title: 'Heft', sourceWidth: 900, sourceHeight: 1000, updatedAt: 'alt', inkHistory: { alt: true }, strokes: [stroke(0.4)], ...more })
  test('a waiting stroke on its stored page, for the recovery: nothing of the page is lost, and it is a newer one', () => {
    const made = JSON.parse(pageWithStrokes(page(), [carriedStroke(c, small)], withCarriedInk, { now: 'neu' }))
    assert.deepEqual([made.title, made.updatedAt, made.sourceHeight, made.inkHistory], ['Heft', 'neu', 1000, undefined])
    assert.deepEqual(made.strokes.map((one) => one.points[0].y), [0.4, 0.5])
  })
  test('drawn below the end of the stored page: the page grows, and all strokes keep their place', () => {
    const made = JSON.parse(pageWithStrokes(page(), [carriedStroke(d, tall)], withCarriedInk, { now: 'neu' }))
    assert.equal(made.sourceHeight, 1800)
    assert.deepEqual(made.strokes.map((one) => Math.round(one.points[0].y * made.sourceHeight)), [400, 1800])
  })
  test('the same on a page with bands: they stay where they are on it as well', () => {
    const made = JSON.parse(pageWithStrokes(page({ sections: [{ top: 0.2, bodyTop: 0.25 }] }), [carriedStroke(d, tall)], withCarriedInk, { now: 'neu' }))
    const px = (value) => Math.round(value * made.sourceHeight)
    assert.deepEqual([made.sourceHeight, ...made.strokes.map((one) => px(one.points[0].y)), px(made.sections[0].top), px(made.sections[0].bodyTop)], [1800, 400, 1800, 200, 250])
  })
  test('drawn left of the page, above it or right of it: paper is added there, and everything keeps its place on it', () => {
    const at = (x, y) => ({ color: 'black', points: [{ x, y }, { x: x + 0.05, y }] })
    const made = JSON.parse(pageWithStrokes(page({ sourceOriginX: 10, sections: [{ top: 0.2, bodyTop: 0.25, left: 0.1, width: 0.5 }] }), [carriedStroke(at(-0.1, -0.2), small), carriedStroke(at(1.1, 0.5), small)], withCarriedInk, { now: 'neu' }))
    assert.deepEqual([made.sourceWidth, made.sourceHeight, made.sourceOriginX, made.sourceOriginY], [1125, 1200, 90, 200])
    const px = ({ x, y }) => [Math.round(x * made.sourceWidth), Math.round(y * made.sourceHeight)]
    assert.deepEqual(made.strokes.map((one) => px(one.points[0])), [[170, 600], [0, 0], [1080, 700]])
    assert.deepEqual([Math.round(made.sections[0].left * made.sourceWidth), Math.round(made.sections[0].top * made.sourceHeight)], [170, 400])
  })
  test('beside the pages of a PDF: the copy gets paper there, and its pages stay under their ink', () => {
    const made = JSON.parse(pageWithStrokes(page({ pdfLayout: { column: 700, top: 0, gap: 8, border: 0 } }), [carriedStroke({ color: 'black', points: [{ x: 1.1, y: 1.2 }] }, small)], withCarriedInk, { now: 'neu' }))
    assert.deepEqual([made.sourceWidth, made.sourceHeight, made.pdfLayout.left, Math.round(made.strokes[1].points[0].y * 1200)], [990, 1200, 100, 1200])
  })
  test('a page that is damaged is none: it is never taken for an empty one', () => {
    assert.throws(() => pageWithStrokes('{', [carriedStroke(c, small)], withCarriedInk, { now: 'neu' }))
  })
  test('a PDF in another width of the window: the stroke keeps its place in the stored page, not on the screen', () => {
    const stored = { w: 1200, h: 1600, ox: 0, oy: 0 }
    assert.equal(withCarriedInk([], [{ ...carriedStroke(c, stored), stored: true }], small, true, stored).strokes[0].points[0].y, 0.5)
  })
  await (async () => {
    // A window of its own: listeners, one frame and its paint, when the test says so.
    const heard = new Map(), frames = [], ports = []
    class Element {
      constructor(at = null) { this.at = at }
      closest(names) { return names === '.unified-paper' && this.paper ? this : null }
      contains(other) { return other === this }
      getBoundingClientRect() { return this.at }
    }
    /** What lies over the notes. */
    const over = []
    const timers = new Set()
    const delays = []
    const window = {
      addEventListener: (type, run) => heard.set(type, [...heard.get(type) ?? [], run]),
      removeEventListener: (type, run) => heard.set(type, (heard.get(type) ?? []).filter((one) => one !== run)),
      setTimeout: (run) => delays.push(run),
      setInterval: (run) => { timers.add(run); return run },
      clearInterval: (run) => timers.delete(run),
    }
    const paper = new Element()
    paper.paper = true
    const document = {
      hidden: false, querySelectorAll: () => over,
      elementFromPoint: (x, y) => over.find(({ at }) => x >= at.left && x <= at.right && y >= at.top && y <= at.bottom) ?? paper,
    }
    Object.assign(globalThis, { window, Element, document, requestAnimationFrame: (run) => frames.push(run) })
    globalThis.MessageChannel = class { constructor() { this.port1 = { close: () => {} }; this.port2 = { postMessage: () => ports.push(() => this.port1.onmessage()) } } }
    const send = (type, over = {}) => {
      const event = { type, pointerId: 1, pointerType: 'pen', button: 0, buttons: type === 'pointerup' ? 0 : 1, pressure: 0.5, clientX: 50, clientY: 50, timeStamp: performance.now(), target: paper, cancelable: true, preventDefault() {}, stopImmediatePropagation() { this.stopped = true }, ...over }
      for (const run of [...heard.get(type) ?? []]) if (!event.stopped) run(event)
      return Boolean(event.stopped)
    }
    const strokes = [], refused = []
    const area = { left: 0, top: 0, right: 100, bottom: 100 }
    const types = (gesture) => gesture.events.map(({ event }) => event.type)
    const sheet = { look: () => ({ area, stroke: types }), takes: () => 'ink', pan: () => {}, page: () => ({}) }
    const watch = watchLeavingSheet({ sheet, view: () => area, onStroke: (made) => strokes.push(made), onRefused: () => refused.push(1) > 0 })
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
      heard.clear()
      let asked = 0
      watchLeavingSheet({ sheet: null, view: () => { asked += 1; return area }, onStroke: () => assert.fail('no board'), onRefused: () => refused.push(1) > 0 })
      assert.equal(asked, 0, 'a change of notes lays nothing out for it')
      assert.equal(send('pointerdown'), true)
      assert.equal(refused.length, 1)
    })
    /** A note that is left anew; the ones before hear nothing any more. */
    const leave = (own = {}) => {
      heard.clear(); frames.length = 0; timers.clear(); over.length = 0
      const made = []
      const left = watchLeavingSheet({ sheet: { ...sheet, ...own }, view: () => area, onStroke: (stroke) => made.push(stroke), onRefused: () => true })
      return { made, left }
    }
    const frame = () => frames.splice(0).forEach((run) => run())
    const later = (ms, run) => { const now = performance.now; performance.now = () => now.call(performance) + ms; try { run() } finally { performance.now = now } }
    test('the last sheet is released after late presses, once a stroke still under the pen has been handed on', () => {
      heard.clear(); frames.length = 0; delays.length = 0
      const events = []
      const left = watchLeavingSheet({
        sheet, view: () => area, onStroke: (stroke) => events.push(stroke), onRefused: () => true,
        onStopped: () => events.push('released'),
      })
      send('pointerdown')
      left.changed(); frame(); ports.splice(0).forEach((run) => run())
      delays.splice(0).forEach((run) => run())
      assert.deepEqual(events, [])
      send('pointermove'); send('pointerup')
      delays.splice(0).forEach((run) => run())
      assert.deepEqual(events, [['pointerdown', 'pointermove', 'pointerup'], 'released'])
    })
    test('what lies over the note gets its press; gone since, nothing is written where it was', () => {
      const { made } = leave()
      const list = new Element({ left: 0, top: 0, right: 40, bottom: 100 })
      over.push(list); frame()
      assert.equal(send('pointerdown', { clientX: 20, target: list }), false)
      over.length = 0
      assert.equal(send('pointerdown', { clientX: 20 }), true)
      assert.equal(made.length, 0)
      assert.equal(send('pointerdown', { clientX: 60 }), true)
      send('pointerup')
      assert.equal(made.length, 1)
    })
    test('the sheet is scrolled after the note was left: the stroke stands where the last frame showed it', () => {
      let top = 0
      const { made } = leave({ look: () => { const at = top; return { area, stroke: () => at } } })
      top = 300; frame()
      send('pointerdown'); send('pointerup')
      assert.deepEqual(made, [300])
    })
    test('a lift that never came: a move without contact, another press or silence ends the stroke, and nothing more joins it', () => {
      const { made, left } = leave()
      send('pointerdown'); send('pointermove'); send('pointermove', { buttons: 0, pressure: 0 }); send('pointermove')
      assert.deepEqual([made, left.penDown()], [[['pointerdown', 'pointermove']], false])
      send('pointerdown'); send('pointerdown', { clientX: 150 })
      assert.deepEqual([made.length, left.penDown()], [2, false])
      send('pointerdown'); [...timers].forEach((run) => run())
      assert.equal(left.penDown(), true)
      later(1700, () => [...timers].forEach((run) => run()))
      assert.deepEqual([made.length, left.penDown(), timers.size], [3, false, 0])
      send('pointermove'); send('pointerup')
      assert.deepEqual(made.at(-1), ['pointerdown', 'pointermove', 'pointerup'])
    })
    test('the hand beside the pen neither ends its stroke nor writes', () => {
      const { made, left } = leave()
      send('pointerdown')
      assert.equal(send('pointerdown', { pointerId: 9, pointerType: 'touch' }), true)
      assert.deepEqual([made.length, left.penDown()], [0, true])
    })
    test('a press that is none of the board goes on untouched, one that would change its page does nothing, and pan mode pans', () => {
      let does = 'pass'
      const moved = []
      const { made } = leave({ takes: () => does, pan: (...by) => moved.push(by) })
      assert.equal(send('pointerdown'), false)
      does = 'none'
      assert.equal(send('pointerdown'), true)
      does = 'pan'
      assert.equal(send('pointerdown'), true)
      send('pointermove', { clientX: 60, clientY: 45 }); send('pointerup'); send('pointermove', { clientX: 90 })
      assert.deepEqual([moved, made.length], [[[10, -5]], 0])
    })
  })()
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'carried ink: all passed')
process.exit(failed ? 1 : 0)
