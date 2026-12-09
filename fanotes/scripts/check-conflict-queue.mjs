// Background conflict resolution queue (src/lib/sync/conflictQueue.ts): a stub engine with a slow resolveConflict.
//   - two choices queued back to back while the first is slow: both are applied, strictly in order, never overlapping;
//   - a 'changed' result and a thrown error end the entry as such and the queue goes on;
//   - the same conflict cannot be queued twice while pending;
//   - sign-out, a vault switch or a disposed engine fail queued entries without calling the engine.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true } })
try {
  const { ConflictQueue } = await vite.ssrLoadModule('/src/lib/sync/conflictQueue.ts')
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (test) => { for (let i = 0; i < 200 && !test(); i += 1) await sleep(5); assert.ok(test(), 'condition reached') }
  const group = (id) => ({ id, title: `Notiz ${id}`, path: `${id}.md`, pairs: [] })
  const makeEngine = (script = {}) => {
    const listeners = new Set()
    const engine = {
      state: { account: { accountId: 'acc' }, vaultId: 'v1' },
      calls: [], active: 0, overlap: false, disposed: false,
      subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
      getState: () => engine.state,
      isDisposed: () => engine.disposed,
      emit: () => { for (const listener of listeners) listener() },
      async resolveConflict(g, keep) {
        engine.calls.push(`${g.id}:${keep}:start`)
        engine.active += 1
        if (engine.active > 1) engine.overlap = true
        await sleep(script[g.id]?.delay ?? 0)
        engine.active -= 1
        engine.calls.push(`${g.id}:${keep}:end`)
        if (script[g.id]?.throws) throw new Error(script[g.id].throws)
        return { status: script[g.id]?.status ?? 'resolved', message: '' }
      },
    }
    return engine
  }
  const states = (queue) => queue.getSnapshot().map((entry) => `${entry.group.id}=${entry.state}`).join(' ')

  // Two back to back while the first is slow.
  {
    const engine = makeEngine({ a: { delay: 60 }, b: { delay: 5 } })
    const queue = new ConflictQueue(engine)
    let notified = 0
    queue.subscribe(() => { notified += 1 })
    assert.equal(queue.enqueue(group('a'), 'copy', { 'a.md': 'x' }), true)
    assert.equal(queue.enqueue(group('b'), 'original', {}), true)
    assert.equal(queue.enqueue(group('a'), 'both', {}), false, 'a pending conflict is not queued twice')
    assert.equal(queue.isPending('a') && queue.isPending('b'), true)
    assert.equal(states(queue), 'a=running b=queued', 'returns at once; first runs, second waits')
    await until(() => queue.pendingCount() === 0)
    assert.deepEqual(engine.calls, ['a:copy:start', 'a:copy:end', 'b:original:start', 'b:original:end'], 'applied in order')
    assert.equal(engine.overlap, false, 'never two at once')
    assert.equal(states(queue), 'a=done b=done')
    assert.ok(notified >= 4)
    queue.dismiss(queue.getSnapshot()[0].id)
    assert.equal(states(queue), 'b=done', 'a finished entry can be dismissed')
  }

  // changed returns the conflict to the list; an error does not stop the queue.
  {
    const engine = makeEngine({ a: { status: 'changed' }, b: { throws: 'kaputt' } })
    const queue = new ConflictQueue(engine)
    queue.enqueue(group('a'), 'copy', {})
    queue.enqueue(group('b'), 'copy', {})
    queue.enqueue(group('c'), 'both', {})
    await until(() => queue.pendingCount() === 0)
    assert.equal(states(queue), 'a=changed b=failed c=done')
    assert.equal(queue.getSnapshot()[1].message, 'kaputt')
    assert.equal(queue.isPending('a'), false, 'a changed conflict is no longer pending')
    assert.equal(queue.enqueue(group('a'), 'original', {}), true, 'and can be chosen again')
    await until(() => queue.pendingCount() === 0)
    assert.equal(queue.getSnapshot().filter((entry) => entry.group.id === 'a').length, 1, 'the new attempt replaces the old result')
  }

  // Sign-out fails the pending ones; the running one is left to the engine.
  {
    const engine = makeEngine({ a: { delay: 40 } })
    const queue = new ConflictQueue(engine)
    queue.enqueue(group('a'), 'copy', {})
    queue.enqueue(group('b'), 'copy', {})
    queue.enqueue(group('c'), 'copy', {})
    engine.state = { account: null, vaultId: 'v1' }
    engine.emit()
    assert.equal(states(queue), 'a=running b=failed c=failed')
    await until(() => queue.pendingCount() === 0)
    assert.deepEqual(engine.calls, ['a:copy:start', 'a:copy:end'], 'queued entries never reached the engine')
    assert.match(queue.getSnapshot()[1].message, /Beide Fassungen sind noch da/u)
    assert.equal(queue.enqueue(group('d'), 'copy', {}), true)
    assert.equal(queue.getSnapshot().find((entry) => entry.group.id === 'd').state, 'failed', 'signed out: failed at once')
    assert.deepEqual(engine.calls.length, 2)
  }

  // Another vault, another account, a disposed engine.
  for (const [name, change] of [
    ['vault switch', (engine) => { engine.state = { account: { accountId: 'acc' }, vaultId: 'v2' } }],
    ['other account', (engine) => { engine.state = { account: { accountId: 'other' }, vaultId: 'v1' } }],
    ['dispose', (engine) => { engine.disposed = true }],
  ]) {
    const engine = makeEngine({ a: { delay: 30 } })
    const queue = new ConflictQueue(engine)
    queue.enqueue(group('a'), 'copy', {})
    queue.enqueue(group('b'), 'copy', {})
    change(engine)
    engine.emit()
    await until(() => queue.pendingCount() === 0)
    assert.equal(states(queue), 'a=done b=failed', name)
    assert.deepEqual(engine.calls, ['a:copy:start', 'a:copy:end'], `${name}: the second is never applied`)
  }
  console.log('check-conflict-queue: ok')
} finally {
  await vite.close()
}
