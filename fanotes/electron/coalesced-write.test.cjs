'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createCoalescedWriter } = require('./coalesced-write.cjs')

const setup = () => {
  const written = []
  const writer = createCoalescedWriter({ minIntervalMs: 60_000, write: async (key, text) => { written.push([key, text]) }, setTimerFn: () => ({ unref() {} }), clearTimerFn: () => {} })
  return { written, writer }
}
const request = (writer, text) => writer.request('k', () => ({ body: text, text }))

test('flushAll writes what waits for the interval', async () => {
  const { written, writer } = setup()
  request(writer, 'first')
  await writer.flushAll()
  request(writer, 'second')
  await writer.flushAll()
  assert.deepEqual(written.map((entry) => entry[1]), ['first', 'second'])
})

test('discard forgets a waiting write and the last body, so the same body is written again', async () => {
  const { written, writer } = setup()
  request(writer, 'same')
  await writer.flushAll()
  request(writer, 'stale')
  writer.discard('k')
  await writer.flushAll()
  assert.deepEqual(written.map((entry) => entry[1]), ['same'], 'a discarded request is never written')
  request(writer, 'same')
  await writer.flushAll()
  assert.deepEqual(written.map((entry) => entry[1]), ['same', 'same'])
})

test('what was gathered before a discard is not written, and a write that was under way is taken back', async () => {
  const files = new Map()
  let hold = null
  const writer = createCoalescedWriter({
    minIntervalMs: 60_000, setTimerFn: (fn, ms) => ({ ms, unref() {} }), clearTimerFn: () => {},
    write: async (key, text) => { if (hold) await hold; files.set(key, text) },
    remove: async (key) => { files.delete(key) },
  })
  const before = writer.epoch('k')
  assert.equal(writer.isEmpty('k'), true)
  // The write runs while the note is moved.
  let release
  hold = new Promise((resolve) => { release = resolve })
  request(writer, 'old place')
  const flushed = writer.flush('k')
  await new Promise((resolve) => setImmediate(resolve))
  writer.discard('k', { soon: true })
  release()
  await flushed
  assert.equal(files.has('k'), false, 'the list from before the move is gone')
  assert.equal(writer.isEmpty('k'), true)
  // A walk that began before the move ends now.
  writer.request('k', () => ({ body: 'old place', text: 'old place' }), before)
  await writer.flushAll()
  assert.equal(files.has('k'), false, 'a list read before the move is not stored')
  writer.request('k', () => ({ body: 'new place', text: 'new place' }), writer.epoch('k'))
  await writer.flushAll()
  assert.equal(files.get('k'), 'new place')
  assert.equal(writer.isEmpty('k'), false)
})

test('after a discard with `soon` the next write does not wait for the interval', async () => {
  const waits = []
  const writer = createCoalescedWriter({ minIntervalMs: 60_000, now: () => 1_000_000, write: async () => {}, setTimerFn: (_fn, ms) => { waits.push(ms); return { unref() {} } }, clearTimerFn: () => {} })
  request(writer, 'a'); await writer.flushAll()
  request(writer, 'b'); await writer.flushAll()
  writer.discard('k', { soon: true })
  request(writer, 'c')
  assert.deepEqual(waits, [0, 60_000, 0])
})
