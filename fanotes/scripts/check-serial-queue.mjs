// Read-modify-write updates through the serial queue never lose a change; without it they do.
//   node scripts/check-serial-queue.mjs
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { createSerialQueue } = await server.ssrLoadModule('/src/lib/serialQueue.ts')
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1))
  const makeStore = () => {
    const store = { words: [] }
    const update = async (word) => { const read = [...store.words]; await tick(); store.words = [...read, word] }
    return { store, update }
  }
  const raw = makeStore()
  await Promise.all([raw.update('a'), raw.update('b'), raw.update('c')])
  assert.equal(raw.store.words.length, 1, 'the unqueued baseline must lose updates (test is meaningful)')

  const queued = makeStore()
  const queue = createSerialQueue()
  const order = []
  await Promise.all(['a', 'b', 'c'].map((word) => queue.run(async () => { order.push(word); await queued.update(word) })))
  assert.deepEqual(queued.store.words, ['a', 'b', 'c'])
  assert.deepEqual(order, ['a', 'b', 'c'])

  const failing = createSerialQueue()
  const first = failing.run(async () => { throw new Error('boom') })
  const second = failing.run(async () => 'next')
  await assert.rejects(first, /boom/)
  assert.equal(await second, 'next', 'a failed task must not block the queue')
  console.log('Serial queue ok: no lost updates, call order kept, failures isolated.')
} finally {
  await server.close()
}
