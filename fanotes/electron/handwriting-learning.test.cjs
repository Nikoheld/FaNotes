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
const learning = require('./handwriting-learning.cjs')

test('switching the vault rejects the old requests and clears their timers', async () => {
  const cleared = []
  const realClear = global.clearTimeout
  global.clearTimeout = (timer) => { cleared.push(timer); return realClear(timer) }
  try {
    const old = learning.request('/vault-a', '/tmp/ud', 'snapshot')
    const rejected = assert.rejects(old, /Vault changed/u)
    learning.request('/vault-b', '/tmp/ud', 'snapshot').catch(() => {})
    await rejected
    assert.equal(cleared.length, 1, 'the old request timer was cleared')
    assert.equal(workers[0].terminated, true)
    learning.stop()
  } finally {
    global.clearTimeout = realClear
  }
})
