'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createFileWriteCoordinator } = require('./file-write-coordinator.cjs')

const tick = () => new Promise((resolve) => setImmediate(resolve))
const gate = () => { let open; const promise = new Promise((resolve) => { open = resolve }); return { promise, open } }

test('writes to one path run in order, even when an earlier one fails', async () => {
  const { queueFileWrite } = createFileWriteCoordinator()
  const order = []
  const slow = gate()
  const first = queueFileWrite('/v/a.md', async () => { await slow.promise; order.push('first') })
  const second = queueFileWrite('/v/a.md', async () => { order.push('second'); throw new Error('boom') })
  const third = queueFileWrite('/v/a.md', async () => { order.push('third'); return 3 })
  const other = queueFileWrite('/v/b.md', async () => { order.push('other') })
  await other
  assert.deepEqual(order, ['other'], 'a different path is not held back')
  slow.open()
  await first
  await assert.rejects(second, /boom/u)
  assert.equal(await third, 3)
  assert.deepEqual(order, ['other', 'first', 'second', 'third'])
})

test('a barrier waits for earlier writes below it, and later writes wait for the barrier', async () => {
  const { queueFileWrite, beginFileMutationBarrier, pendingWrites } = createFileWriteCoordinator()
  const order = []
  const slow = gate()
  const before = queueFileWrite('/v/dir/a.md', async () => { await slow.promise; order.push('before') })
  const barrier = beginFileMutationBarrier('/v/dir', { recursive: true })
  const after = queueFileWrite('/v/dir/b.md', async () => { order.push('after') })
  const unrelated = queueFileWrite('/v/other.md', async () => { order.push('unrelated') })
  await unrelated
  assert.equal(pendingWrites().length >= 2, true)
  let waited = false
  const preceding = barrier.waitForPrecedingOperations().then(() => { waited = true })
  await tick()
  assert.equal(waited, false, 'still waiting for the write queued before the barrier')
  slow.open()
  await preceding
  assert.deepEqual(order, ['unrelated', 'before'])
  barrier.release()
  await after
  assert.deepEqual(order, ['unrelated', 'before', 'after'])
  barrier.release()
})

test('writes queued during an invalidating barrier fail instead of resurrecting the old path', async () => {
  const { queueFileWrite, beginFileMutationBarrier } = createFileWriteCoordinator()
  const barrier = beginFileMutationBarrier('/v/note.md')
  let ran = false
  const late = queueFileWrite('/v/note.md', async () => { ran = true })
  barrier.invalidateQueuedWrites()
  barrier.release()
  await assert.rejects(late, /verschoben oder gelöscht/u)
  assert.equal(ran, false)
  const fine = beginFileMutationBarrier('/v/keep.md')
  const kept = queueFileWrite('/v/keep.md', async () => 'ok')
  fine.release()
  assert.equal(await kept, 'ok', 'without invalidation the write still runs after the barrier')
})

test('overlapping barriers are ordered and never deadlock', async () => {
  const { beginFileMutationBarrier } = createFileWriteCoordinator()
  const outer = beginFileMutationBarrier('/v/dir', { recursive: true })
  const inner = beginFileMutationBarrier('/v/dir/sub/x.md')
  const disjoint = beginFileMutationBarrier('/v/else')
  let innerReady = false
  const waiting = inner.waitForPrecedingOperations().then(() => { innerReady = true })
  await disjoint.waitForPrecedingOperations()
  await tick()
  assert.equal(innerReady, false, 'the inner mutation waits for the outer one')
  outer.release()
  await waiting
  assert.equal(innerReady, true)
  inner.release()
  disjoint.release()
})

test('logical writes serialise per vault, generation and path', async () => {
  const { queueLogicalFileWrite } = createFileWriteCoordinator()
  const order = []
  const slow = gate()
  const a = queueLogicalFileWrite('/v', 1, 'n.fanote', async () => { await slow.promise; order.push('a') })
  const b = queueLogicalFileWrite('/v', 1, 'n.fanote', async () => { order.push('b') })
  const c = queueLogicalFileWrite('/v', 2, 'n.fanote', async () => { order.push('c') })
  await c
  assert.deepEqual(order, ['c'])
  slow.open()
  await Promise.all([a, b])
  assert.deepEqual(order, ['c', 'a', 'b'])
})
