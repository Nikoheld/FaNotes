'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const { createRememberedState, MIN_GAP_MS } = require('./remembered-state.cjs')

const setup = (flush) => {
  let at = 1000
  let timer = null
  const flushed = []
  const state = createRememberedState({
    flush: flush ?? (() => flushed.push(at)),
    clock: () => at,
    setTimer: (run, wait) => { timer = { run, due: at + wait }; return timer },
    clearTimer: () => { timer = null },
  })
  const advance = (ms) => { at += ms; if (timer && timer.due <= at) { const { run } = timer; timer = null; run() } }
  return { state, flushed, advance, waiting: () => timer !== null }
}

test('the first request writes at once, the next ones share one write after the gap', () => {
  const { state, flushed, advance } = setup()
  state.written()
  assert.deepEqual(flushed, [1000])
  for (let i = 0; i < 4; i += 1) { advance(1000); state.written() }
  assert.equal(flushed.length, 1)
  advance(1000)
  assert.deepEqual(flushed, [1000, 1000 + MIN_GAP_MS])
})

test('focus lost and closing write at once and take a waiting write along', () => {
  const { state, flushed, advance, waiting } = setup()
  state.written(); advance(100); state.written()
  assert.equal(waiting(), true)
  state.now()
  assert.equal(flushed.length, 2)
  assert.equal(waiting(), false)
})

test('a failing write reaches nobody, and the next one is tried', () => {
  let tries = 0
  const { state, advance } = setup(() => { tries += 1; throw new Error('session gone') })
  state.written(); state.now(); advance(MIN_GAP_MS); state.written()
  assert.equal(tries, 3)
})

test('the window asks for the write after a quiet moment, never while a pen, finger or button is down', async (t) => {
  const { installKeepRemembered, QUIET_MS, MAX_WAIT_MS } = await import('../src/lib/keepRemembered.ts')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let at = 1000
  t.mock.method(performance, 'now', () => at)
  const view = Object.assign(new EventTarget(), { setTimeout: (run, wait) => setTimeout(run, wait), clearTimeout: (timer) => clearTimeout(timer) })
  let writes = 0
  const stop = installKeepRemembered(view, () => { writes += 1 })
  const send = (type, pointerId) => view.dispatchEvent(Object.assign(new Event(type), { pointerId }))
  const pass = (ms) => { at += ms; t.mock.timers.tick(ms) }

  send('keyup'); pass(QUIET_MS - 1)
  assert.equal(writes, 0)
  pass(1)
  assert.equal(writes, 1)

  // A stroke that begins before the write is due holds it back until the pen is up and it is quiet.
  send('keyup'); pass(500); send('pointerdown', 7); pass(60_000); send('keyup'); pass(60_000)
  assert.equal(writes, 1)
  send('pointerup', 7); pass(QUIET_MS)
  assert.equal(writes, 2)

  // Without a pause: one write every MAX_WAIT_MS.
  for (let waited = 0; waited < MAX_WAIT_MS + 1000; waited += 500) { send('keyup'); pass(500) }
  assert.equal(writes, 3)
  stop(); pass(QUIET_MS); send('keyup'); pass(QUIET_MS)
  assert.equal(writes, 3)
})
