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

test('closing the pool while a big entry is still being handed over rejects it and starts no worker', async () => {
  const started = workers.length
  const entries = [{ name: 'huge.bin', data: Buffer.alloc(5 * 1024 * 1024), method: 0 }]
  const inflight = pool.writeZip({ writeZip: () => { throw new Error('must not run inline') } }, entries)
  const rejected = assert.rejects(inflight, /closed/u)
  await pool.close()
  await rejected
  assert.equal(workers.length, started)
})

test('a big entry reaches the worker whole and stays with the caller', async () => {
  const data = Buffer.from(Uint8Array.from({ length: 5 * 1024 * 1024 + 3 }, (_, index) => (index * 31) % 251))
  let asked = null
  const { postMessage } = threads.Worker.prototype
  threads.Worker.prototype.postMessage = function (message) { asked = message; setImmediate(() => this.emit('message', { id: message.id, ok: true, result: true })) }
  try {
    assert.equal(await pool.sameFamdNote(data, data), true)
  } finally {
    threads.Worker.prototype.postMessage = postMessage
  }
  assert.ok(asked.a.buffer instanceof SharedArrayBuffer, 'nothing is copied by postMessage')
  assert.equal(Buffer.compare(Buffer.from(asked.a.buffer), data), 0)
  assert.equal(data.length, 5 * 1024 * 1024 + 3, 'the caller keeps its bytes')
  await pool.close()
})
