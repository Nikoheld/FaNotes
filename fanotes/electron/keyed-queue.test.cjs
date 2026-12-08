'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createKeyedQueue } = require('./keyed-queue.cjs')

test('operations of one key run in order, other keys are independent, failures do not block', async () => {
  const queue = createKeyedQueue()
  const order = []
  let open
  const gate = new Promise((resolve) => { open = resolve })
  const a = queue.run('k', async () => { await gate; order.push('a') })
  const b = queue.run('k', async () => { order.push('b'); throw new Error('boom') })
  const c = queue.run('k', async () => { order.push('c'); return 3 })
  await queue.run('other', async () => { order.push('other') })
  assert.deepEqual(order, ['other'])
  open()
  await a
  await assert.rejects(b, /boom/u)
  assert.equal(await c, 3)
  assert.deepEqual(order, ['other', 'a', 'b', 'c'])
})

test('a key is forgotten after its last operation and pending() lists the unfinished tails', async () => {
  const queue = createKeyedQueue()
  let open
  const gate = new Promise((resolve) => { open = resolve })
  const slow = queue.run('k', () => gate)
  assert.equal(queue.size, 1)
  assert.equal(queue.pending().length, 1)
  open()
  await slow
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(queue.size, 0)
  await assert.rejects(queue.run('x', () => Promise.reject(new Error('late'))), /late/u)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(queue.size, 0, 'a failed last operation is forgotten too')
})
