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
