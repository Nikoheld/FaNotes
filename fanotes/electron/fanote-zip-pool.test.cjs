'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const threads = require('node:worker_threads')
const workers = []
threads.Worker = class extends EventEmitter {
  constructor() { super(); this.terminated = false; workers.push(this) }
  ref() { this.held = true }
  unref() { this.held = false }
  postMessage() {}
  terminate() { this.terminated = true; return Promise.resolve(0) }
}
const pool = require('./fanote-zip-pool.cjs')

test('the worker keeps the process alive only while it writes', async () => {
  const entries = [{ name: 'big.bin', data: Buffer.alloc(pool.INLINE_BELOW_BYTES + 1), method: 0 }]
  const writing = [pool.writeZip({}, entries), pool.writeZip({}, entries)]
  const worker = workers.at(-1)
  assert.equal(worker.held, true)
  worker.emit('message', { id: 1, ok: true, result: 'one' })
  assert.equal(worker.held, true, 'the second archive is still being written')
  worker.emit('message', { id: 2, ok: true, result: 'two' })
  assert.deepEqual(await Promise.all(writing), ['one', 'two'])
  assert.equal(worker.held, false)
  await pool.close()
})

test('closing the pool rejects archive work that is still in flight', async () => {
  const entries = [{ name: 'big.bin', data: Buffer.alloc(pool.INLINE_BELOW_BYTES + 1), method: 0 }]
  const inflight = pool.writeZip({ writeZip: () => { throw new Error('must not run inline') } }, entries)
  const rejected = assert.rejects(inflight, /closed/u)
  await pool.close()
  await rejected
  assert.equal(workers.at(-1).terminated, true)
})
