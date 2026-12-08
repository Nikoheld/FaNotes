'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const { singleFlight } = require('./single-flight.cjs')

test('callers that arrive while the job runs share one run', async () => {
  let runs = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const once = singleFlight(async () => { runs += 1; await gate; return 'vault' })
  const calls = [once(), once(), once()]
  release()
  assert.deepEqual(await Promise.all(calls), ['vault', 'vault', 'vault'])
  assert.equal(runs, 1)
})

test('after it settles the next call runs again, also after a failure', async () => {
  let runs = 0
  const once = singleFlight(async () => { runs += 1; if (runs === 1) throw new Error('first'); return runs })
  await assert.rejects(once(), /first/u)
  assert.equal(await once(), 2)
  assert.equal(await once(), 3)
})

test('all waiting callers see the same failure', async () => {
  const once = singleFlight(async () => { throw new Error('no vault') })
  const results = await Promise.allSettled([once(), once()])
  assert.deepEqual(results.map((result) => result.status), ['rejected', 'rejected'])
})
