import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  INK_POINTER_IDLE_MS,
  inkPointerSessionFromSample,
  isPalmBesidePen,
  isInkTipDown,
  isInkTipUp,
  resolveInkFinishSample,
  shouldAllowNewInkPointer,
  shouldHardEndInkPointerSession,
  touchInkPointerSession,
} = await server.ssrLoadModule('/src/lib/inkPointerSession.ts')
const { applyWheelInkPolicy } = await server.ssrLoadModule('/src/lib/inkPointerPolicy.ts')
const { appendAcceptedInkPoint, resolveInkPointerDown } = await server.ssrLoadModule('/src/lib/inkSampleMap.ts')

const now = 10_000
const penDown = inkPointerSessionFromSample({
  pointerId: 7,
  pointerType: 'pen',
  buttons: 1,
  pressure: 0.55,
}, now)

try {
  assert.equal(isInkTipDown({ pointerType: 'pen', buttons: 1, pressure: 0.55 }), true)
  assert.equal(isInkTipDown({ pointerType: 'pen', buttons: 0, pressure: 0 }), false)
  assert.equal(isInkTipDown({ pointerType: 'pen', buttons: 1, pressure: 0 }), false, 'Linux Wacom hover with a stuck button bit is not tip-down')
  assert.equal(isInkTipDown({ pointerType: 'mouse', buttons: 1 }), true)
  assert.equal(isInkTipUp({ buttons: 0 }), true)
  assert.equal(isInkTipUp({ buttons: 1 }), false, 'stuck button bit is not a tip-up')
  assert.equal(isInkTipUp({ buttons: 32 }), false)

  assert.equal(
    shouldHardEndInkPointerSession(penDown, now + 16, { pointerId: 7, pointerType: 'pen', buttons: 0, pressure: 0 }),
    true,
    'pen down then buttons===0 / tip-up must end the session',
  )

  assert.equal(
    shouldHardEndInkPointerSession(penDown, now + INK_POINTER_IDLE_MS + 1),
    true,
    'pen down with no end event past the idle timeout must end the session',
  )

  assert.equal(
    shouldHardEndInkPointerSession(penDown, now + 40, { pointerId: 7, pointerType: 'pen', buttons: 1, pressure: 0.4 }),
    false,
    'a live tip-down sample must not hard-end mid-stroke',
  )

  assert.equal(
    shouldHardEndInkPointerSession(penDown, now + 80, { pointerId: 7, pointerType: 'pen', buttons: 1, pressure: 0 }),
    false,
    'Linux Wacom mid-stroke pressure flicker (buttons still 1) must not cut the stroke',
  )

  let writing = penDown
  for (let elapsed = 16; elapsed <= 4_800; elapsed += 16) {
    const pressure = elapsed % 96 === 0 ? 0 : 0.42
    const sample = { pointerId: 7, pointerType: 'pen', buttons: 1, pressure }
    writing = touchInkPointerSession(writing, sample, now + elapsed)
    assert.equal(
      shouldHardEndInkPointerSession(writing, now + elapsed, sample),
      false,
      `same-pointer writing at +${elapsed}ms (pressure=${pressure}) must stay live past the idle window`,
    )
  }
  assert.ok(writing.lastContactAt > now, 'real contact during a long stroke must keep lastContactAt moving')

  const afterTipUp = shouldHardEndInkPointerSession(penDown, now + 20, { pointerId: 7, buttons: 0, pressure: 0 })
  assert.equal(afterTipUp, true)
  assert.equal(
    shouldAllowNewInkPointer(afterTipUp ? null : penDown, { pointerId: 3, pointerType: 'mouse' }, now + 30),
    true,
    'after end, a different mouse/trackpad pointer may begin ink',
  )
  assert.equal(
    shouldAllowNewInkPointer(penDown, { pointerId: 3, pointerType: 'mouse' }, now + 80),
    true,
    'a leftover pen id must not block trackpad/mouse',
  )
  assert.equal(
    shouldAllowNewInkPointer(penDown, { pointerId: 9, pointerType: 'touch' }, now + 80),
    false,
    'live pen still rejects palm/touch until idle',
  )
  assert.equal(
    shouldAllowNewInkPointer(penDown, { pointerId: 9, pointerType: 'touch' }, now + INK_POINTER_IDLE_MS + 5),
    true,
    'after idle, another pointer is allowed',
  )
  assert.equal(isPalmBesidePen(penDown, { pointerId: 9, pointerType: 'touch' }, now + 700), true, 'a touch beside a pen that rests is a palm')
  assert.equal(isPalmBesidePen(penDown, { pointerId: 9, pointerType: 'touch' }, now + INK_POINTER_IDLE_MS + 5), false, 'a pen whose lift was missed blocks no finger')
  assert.equal(isPalmBesidePen(penDown, { pointerId: 3, pointerType: 'mouse' }, now + 80), false, 'the mouse still frees a stuck pen')
  assert.equal(isPalmBesidePen({ ...penDown, pointerType: 'touch' }, { pointerId: 9, pointerType: 'touch' }, now + 80), false, 'a second finger beside a finger is no palm')
  assert.equal(isPalmBesidePen(null, { pointerId: 9, pointerType: 'touch' }, now), false)

  const hovered = touchInkPointerSession(penDown, { pointerId: 7, pointerType: 'pen', buttons: 1, pressure: 0 }, now + 12)
  assert.equal(hovered.lastContactAt, now, 'hover must not refresh contact time')
  assert.equal(
    shouldHardEndInkPointerSession(hovered, now + 12, { pointerId: 7, pointerType: 'pen', buttons: 1, pressure: 0 }),
    false,
    'a brief pressure-0 sample right after contact is flicker, not a lift',
  )
  assert.equal(
    shouldHardEndInkPointerSession(hovered, now + INK_POINTER_IDLE_MS + 20, { pointerId: 7, pointerType: 'pen', buttons: 1, pressure: 0 }),
    true,
    'stuck-button hover after last real contact must still hard-end',
  )

  const leftover = { activePointerId: penDown.pointerId, captureId: penDown.pointerId, lastContactAt: now }
  const pan = applyWheelInkPolicy(leftover, { ctrlKey: false })
  assert.equal(pan.session.activePointerId, null, 'wheel must clear a live leftover pen')
  assert.equal(pan.allowPan, true, 'two-finger pan must not be swallowed')

  const panned = { left: -80, top: -220, width: 600, height: 800, offsetWidth: 900, offsetHeight: 1273 }
  const ghostDown = resolveInkPointerDown(
    { type: 'pointerdown', clientX: 0, clientY: 0, pressure: 0.45, pointerType: 'pen' },
    panned,
  )
  assert.equal(ghostDown.firstPoint, null)
  assert.equal(ghostDown.openStroke, true, 'ghost 0,0 down stays open for a later real sample')
  const afterGhost = []
  appendAcceptedInkPoint(
    afterGhost,
    {
      type: 'pointermove',
      clientX: panned.left + 0.22 * panned.width,
      clientY: panned.top + 0.28 * panned.height,
      timeStamp: 130,
      pressure: 0.5,
      pointerType: 'pen',
    },
    panned,
    900,
    1273,
  )
  assert.equal(afterGhost.length, 1, 'a real sample after a rejected 0,0 down must start writing')
  assert.ok(afterGhost[0].y > 0.2)

  const tipUpFinish = resolveInkFinishSample({ type: 'pointermove', clientX: 142, clientY: 388 })
  assert.deepEqual(tipUpFinish, { clientX: 142, clientY: 388 }, 'tip-up uses the real last sample, not the canvas center')
  assert.equal(resolveInkFinishSample({ type: 'pointercancel', clientX: 450, clientY: 636 }), null, 'idle/watchdog cancel must not append a center point')
  assert.equal(resolveInkFinishSample({ type: 'lostpointercapture', clientX: 450, clientY: 636 }), null)
  assert.equal(resolveInkFinishSample({ type: 'pointercancel' }), null)
  assert.equal(resolveInkFinishSample(null), null)

  console.log(JSON.stringify({
    tipUpEnds: true,
    idleEnds: true,
    midStrokeStays: true,
    pressureFlickerStays: true,
    longStrokeStays: true,
    otherPointerAfterEnd: true,
    hoverStuckButtonEndsAfterIdle: true,
    tipUpKeepsRealSample: tipUpFinish,
    cancelSkipsAppend: resolveInkFinishSample({ type: 'pointercancel', clientX: 450, clientY: 636 }) === null,
    idleMs: INK_POINTER_IDLE_MS,
  }))
  console.log('wacom-lift ok')
} finally {
  await server.close()
}
