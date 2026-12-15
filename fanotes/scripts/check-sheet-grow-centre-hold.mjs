// The centre hold leaves a sheet in place that grew under a held pointer.
//   Regression: at a zoom where the sheet fits the window it is held in the middle. A stroke near the left (or right)
//   edge grew the sheet while the pen was down, the grow panned the camera so the ink stayed put, and the hold then
//   centred the wider sheet: everything already drawn moved by half the new width while the pen kept going, so the
//   stroke bent or broke. The hold now keeps such a sheet where it is while the pointer is down and after the lift,
//   as long as it is fully inside the window; a zoom or view reset centres it, and so does a sheet that left the window.
// Pure logic on a mock scroller (no browser). The real gesture is check-sheet-grow-under-pen-electron.mjs.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})
const {
  PAPER_CENTRED_ATTR,
  PAPER_KEPT_IN_PLACE_ATTR,
  centrePageInViewportIfFits,
  paperCentreHoldKeepsPlace,
  syncPaperCentreHold,
} = await server.ssrLoadModule('/src/lib/paperView.ts')

// --- the decision ---------------------------------------------------------------
const view = { left: 100, right: 1100 }
const inside = { left: 300, right: 900 }
const outside = { left: 60, right: 700 }
assert.equal(paperCentreHoldKeepsPlace({ kept: false, grewUnderPointer: false, pointerHeld: true }, inside, view), false, 'a sheet that did not grow is centred as before')
assert.equal(paperCentreHoldKeepsPlace({ kept: false, grewUnderPointer: true, pointerHeld: true }, outside, view), true, 'under the pen it never moves, even past the window edge')
assert.equal(paperCentreHoldKeepsPlace({ kept: true, grewUnderPointer: false, pointerHeld: false }, inside, view), true, 'after the lift it stays while it is fully inside the window')
assert.equal(paperCentreHoldKeepsPlace({ kept: true, grewUnderPointer: false, pointerHeld: false }, outside, view), false, 'after the lift a sheet that left the window is centred again')

// --- the hold on a mock scroller --------------------------------------------------
// The sheet's left edge is at content x 1000; on screen at 1000 - scrollLeft. Window 1190 px wide, at x 0.
const attributes = new Map()
let pageWidth = 500
let pageLeft = 1000
const paper = { querySelector: () => null, classList: { contains: (name) => name === 'unified-paper' }, getBoundingClientRect: () => ({ left: pageLeft - scroller.scrollLeft, width: pageWidth }) }
const scroller = {
  clientWidth: 1190,
  scrollLeft: 0,
  getBoundingClientRect: () => ({ left: 0 }),
  querySelector: () => null,
  getAttribute: (name) => attributes.get(name) ?? null,
  setAttribute: (name, value) => attributes.set(name, value),
  removeAttribute: (name) => attributes.delete(name),
}
const screenLeft = () => pageLeft - scroller.scrollLeft
assert.equal(syncPaperCentreHold(scroller, paper, true), true)
assert.equal(screenLeft(), 345, 'a held sheet is centred')
// A stroke at the left edge grows the sheet by 100 px; the grow pans the camera by the same 100 px (stay-put).
pageWidth = 600
scroller.scrollLeft += 100
const pinned = screenLeft()
syncPaperCentreHold(scroller, paper, true, true)
assert.equal(screenLeft(), pinned, 'while the pen is down the grown sheet stays where the grow put it')
assert.equal(attributes.has(PAPER_KEPT_IN_PLACE_ATTR), true)
syncPaperCentreHold(scroller, paper, true, false)
assert.equal(screenLeft(), pinned, 'the lift does not move it')
scroller.scrollTop = 400
syncPaperCentreHold(scroller, paper, true, false)
assert.equal(screenLeft(), pinned, 'a later scroll does not move it either')
assert.equal(attributes.get(PAPER_CENTRED_ATTR), '600', 'still held: no sideways pan')
// A zoom or view reset centres it again and ends the keep.
centrePageInViewportIfFits(scroller, paper)
assert.equal(screenLeft(), 295, 'a zoom centres it again')
assert.equal(attributes.has(PAPER_KEPT_IN_PLACE_ATTR), false)
// Grows past the window edge under the pen: it stays while the pen is down, the lift centres it.
for (let step = 0; step < 4; step += 1) { pageWidth += 120; scroller.scrollLeft += 120; syncPaperCentreHold(scroller, paper, true, true) }
assert.equal(screenLeft(), 295 - 480, 'four grows under the pen: the old paper stays put, the sheet reaches out of the window on the left')
pageWidth = 1100
scroller.scrollLeft += 20
syncPaperCentreHold(scroller, paper, true, true)
assert.ok(screenLeft() < 0, 'the sheet now reaches past the left edge of the window')
syncPaperCentreHold(scroller, paper, true, false)
assert.equal(screenLeft(), 45, 'after the lift a sheet that left the window is centred again')
assert.equal(attributes.has(PAPER_KEPT_IN_PLACE_ATTR), false)
// Without a pointer (a pane resize, typed text) the hold centres as before.
pageWidth = 700
syncPaperCentreHold(scroller, paper, true, false)
assert.equal(screenLeft(), 245, 'a sheet that changed without a pointer is centred as before')
// A sheet wider than the window is not held and loses the keep.
attributes.set(PAPER_KEPT_IN_PLACE_ATTR, '')
pageWidth = 1400
assert.equal(syncPaperCentreHold(scroller, paper, true, true), false)
assert.equal(attributes.has(PAPER_KEPT_IN_PLACE_ATTR), false, 'a sheet that pans again drops the keep')

await server.close()
console.log('sheet grow centre hold ok')
