'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')

const threads = require('node:worker_threads')
const workers = []
threads.Worker = class extends EventEmitter {
  constructor() { super(); this.terminated = false; workers.push(this) }
  unref() {}
  postMessage() {}
  terminate() { this.terminated = true; return Promise.resolve(0) }
}
const pool = require('./fanote-zip-pool.cjs')

test('closing the pool rejects archive work that is still in flight', async () => {
  const entries = [{ name: 'big.bin', data: Buffer.alloc(pool.INLINE_BELOW_BYTES + 1), method: 0 }]
  const inflight = pool.writeZip({ writeZip: () => { throw new Error('must not run inline') } }, entries)
  const rejected = assert.rejects(inflight, /closed/u)
  await pool.close()
  await rejected
  assert.equal(workers[0].terminated, true)
})
