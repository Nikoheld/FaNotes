// The eraser end of a pen (button 5 / buttons bit 32) and pen hover, at the handler level: which action a sample
// resolves to, that the eraser latch holds through lifts and ends on release, and that hover never counts as contact.
// (Chromium's CDP drops bit 32 and synthetic pointer events do not reach the board the way a tablet's do, so the real-app
// check covers hover with the pen only.)  Run: node scripts/check-pen-eraser-end.mjs
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { tabletButtonIdentityFromPointer, tabletButtonActionFromPointer, DEFAULT_TABLET_BUTTON_ACTIONS } = await server.ssrLoadModule('/src/lib/tabletButtons.ts')
  const { nextPenEraserHold, penEraserHeldFor } = await server.ssrLoadModule('/src/lib/penEraserHold.ts')
  const { isPenEraserEnd } = await server.ssrLoadModule('/src/lib/penDevice.ts')
  const { isInkTipDown, isInkTipUp, shouldHardEndInkPointerSession, inkPointerSessionFromSample } = await server.ssrLoadModule('/src/lib/inkPointerSession.ts')
  const map = DEFAULT_TABLET_BUTTON_ACTIONS
  const pen = (buttons, button = -1, pointerId = 9, pressure = 0.5) => ({ type: 'pointermove', pointerId, pointerType: 'pen', buttons, button, pressure })

  for (const sample of [pen(32, 5), pen(32), pen(33), pen(0, 5)]) {
    assert.equal(tabletButtonIdentityFromPointer(sample), 'pen-eraser', `eraser end ${JSON.stringify(sample)}`)
    assert.equal(tabletButtonActionFromPointer(map, sample), 'eraser')
    assert.ok(isPenEraserEnd(sample))
  }
  assert.equal(tabletButtonActionFromPointer({ ...map, 'pen-eraser': 'undo' }, pen(32, 5)), 'undo', 'a remapped eraser end follows the binding')
  assert.equal(tabletButtonIdentityFromPointer(pen(1, 0)), 'pen-tip', 'the tip alone is the tip')
  assert.equal(tabletButtonIdentityFromPointer(pen(0)), 'pen-tip', 'hover is not a button')

  assert.ok(isInkTipDown(pen(32)), 'eraser contact is contact')
  assert.ok(!isInkTipUp(pen(32)))
  assert.ok(isInkTipUp(pen(0)), 'hover is tip up')
  assert.ok(!isInkTipDown(pen(0)), 'hover is no contact')
  const session = inkPointerSessionFromSample(pen(32, 5), 0)
  assert.equal(shouldHardEndInkPointerSession(session, 10, pen(32)), false, 'moving with the eraser end keeps the session')
  assert.equal(shouldHardEndInkPointerSession(session, 20, pen(0)), true, 'lifting the eraser end ends it')

  // Hover with the eraser end in range, touch, lift, touch again, release.
  let hold = null
  hold = nextPenEraserHold(hold, pen(32), map, true)
  assert.ok(hold && penEraserHeldFor(hold, 9), 'the eraser end latches')
  assert.equal(penEraserHeldFor(hold, 10), false, 'another pen is not held')
  hold = nextPenEraserHold(hold, pen(33), map, true)
  assert.ok(hold, 'contact keeps the latch')
  hold = nextPenEraserHold(hold, pen(32), map, true)
  assert.ok(hold, 'a lift keeps the latch while the eraser stays in range')
  assert.equal(nextPenEraserHold(hold, pen(32), map, false), null, 'leaving the sheet ends it')
  assert.equal(nextPenEraserHold(hold, pen(0), map, true), null, 'turning the pen over ends it')
  // A pen tip after the eraser end writes (no stuck eraser).
  assert.equal(nextPenEraserHold(null, pen(1, 0), map, true), null)
  assert.equal(tabletButtonActionFromPointer(map, pen(1, 0)), map['pen-tip'])
  console.log('pen eraser end: ok')
} finally {
  await server.close()
}
