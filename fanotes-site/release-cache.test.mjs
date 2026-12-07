import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promises as fsPromises } from 'node:fs'
import { createReleaseCache, createReleaseListStore } from './release-cache.mjs'
import { readReleaseShare } from './release-list.mjs'

test('a fresh listing is reused and a stale one is returned while the next load runs', async () => {
  let clock = 1_000
  let loads = 0
  let release = { version: '2026.10.6' }
  const cache = createReleaseCache(async () => {
    loads += 1
    return release
  }, 5_000, () => clock)
  assert.deepEqual(await cache.get(), { version: '2026.10.6' })
  assert.deepEqual(await cache.get('stable'), { version: '2026.10.6' })
  assert.equal(loads, 1)
  clock += 5_000
  release = { version: '2026.10.7' }
  assert.deepEqual(await cache.get(), { version: '2026.10.6' })
  assert.equal(loads, 2)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(await cache.get(), { version: '2026.10.7' })
  assert.equal(loads, 2)
})

test('a failed refresh keeps the previous listing', async () => {
  let clock = 0
  let fail = false
  const cache = createReleaseCache(async () => {
    if (fail) throw new Error('share down')
    return { version: '1' }
  }, 10, () => clock)
  assert.deepEqual(await cache.get(), { version: '1' })
  fail = true
  clock = 10
  assert.deepEqual(await cache.get(), { version: '1' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(await cache.get(), { version: '1' })
})

test('a health check does not wait for a share that never answers', async () => {
  const cache = createReleaseCache(() => new Promise(() => {}), 5_000, () => 0)
  const started = Date.now()
  assert.equal(await cache.get('stable', 30), null)
  assert.ok(Date.now() - started < 500)
  assert.equal(await cache.get('stable', 30), null)
})

test('a second health check does not wait again while the share is still silent', async () => {
  const cache = createReleaseCache(() => new Promise(() => {}), 5_000, () => 0)
  const first = Date.now()
  assert.equal(await cache.get('stable', 40), null)
  assert.ok(Date.now() - first >= 30)
  const second = Date.now()
  assert.equal(await cache.get('stable', 40), null)
  assert.ok(Date.now() - second < 25)
})

test('the first load failure is visible', async () => {
  const cache = createReleaseCache(async () => { throw new Error('share down') }, 10, () => 0)
  await assert.rejects(cache.get(), /share down/)
})

test('a release share listing reads files and checksums from the directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-release-'))
  try {
    await writeFile(join(dir, 'FaNotes.AppImage'), 'package')
    await writeFile(join(dir, 'SHA256SUMS'), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  FaNotes.AppImage\n')
    const share = await readReleaseShare(dir, { timeoutMs: 5_000 })
    assert.deepEqual([...share.files].sort(), ['FaNotes.AppImage', 'SHA256SUMS'])
    assert.match(share.checksums, /FaNotes\.AppImage/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a release share listing that runs too long is killed and stays in flight until it exits', async () => {
  let killed = ''
  let onExit = null
  const child = {
    stdout: { on() {} },
    kill(signal) { killed = signal },
    on(event, fn) { if (event === 'exit') onExit = fn },
  }
  let timer = null
  const pending = readReleaseShare('/releases', {
    spawnImpl: (cmd, args) => {
      assert.equal(args.at(-2), '--')
      assert.equal(args.at(-1), '/releases')
      assert.equal(cmd, process.execPath)
      return child
    },
    timeoutMs: 15,
    setTimeoutImpl: (fn, ms) => {
      timer = { fn, ms }
      return { unref() {} }
    },
    clearTimeoutImpl: () => { timer = null },
  })
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  assert.equal(timer.ms, 15)
  timer.fn()
  assert.equal(killed, 'SIGKILL')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)
  onExit(null)
  await assert.rejects(pending, /release list failed/)
  assert.equal(settled, true)
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))
const listFailure = () => Object.assign(new Error('release list failed'), { code: 'ELIST' })
const quietLog = () => { const lines = []; return { lines, warn: (line) => lines.push(line), error: (line) => lines.push(`ERROR ${line}`) } }

test('a failed share read is retried once before it counts', async () => {
  let loads = 0
  const log = quietLog()
  const cache = createReleaseCache(async () => {
    loads += 1
    if (loads === 1) throw listFailure()
    return { version: '1' }
  }, 1_000, () => 0, { retryDelayMs: 0, log })
  assert.deepEqual(await cache.get(), { version: '1' })
  assert.equal(loads, 2)
  assert.deepEqual(log.lines, [], 'a retry that works logs nothing')
})

test('an outage logs one warning, serves the last good list and recovers', async () => {
  let clock = 0
  let down = false
  let loads = 0
  const log = quietLog()
  const cache = createReleaseCache(async () => {
    loads += 1
    if (down) throw listFailure()
    return { version: 'good' }
  }, 1_000, () => clock, { retryDelayMs: 0, staleRetryMs: 100, log })
  assert.deepEqual(await cache.get(), { version: 'good' })
  down = true
  for (let round = 0; round < 5; round += 1) {
    clock += 1_000
    assert.deepEqual(await cache.get(), { version: 'good' }, 'never fails while a good list exists')
    await settle()
  }
  const warnings = log.lines.filter((line) => line.startsWith('Release list') && line.includes('failed'))
  assert.equal(warnings.length, 1, `one warning for the whole outage: ${log.lines.join(' | ')}`)
  assert.ok(!log.lines.some((line) => line.startsWith('ERROR')))
  // A failed refresh is looked at again soon, not after a whole TTL.
  const before = loads
  clock += 150
  await cache.get()
  await settle()
  assert.ok(loads > before, 'retried after the short stale window')
  down = false
  clock += 1_000
  await cache.get()
  await settle()
  assert.ok(log.lines.some((line) => /readable again/u.test(line)), 'the end of the outage is logged')
})

test('after a restart the last good list on disk serves while the share is down', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-release-state-'))
  try {
    const store = createReleaseListStore(dir, { fs: fsPromises, join })
    // The cache saves the list in the background (fire and forget). Track that write and wait for it instead of
    // sleeping a fixed time, which a slow or busy disk on a CI runner outlasted.
    const writes = []
    const tracked = { read: store.read, write: (...args) => { const done = store.write(...args); writes.push(done); return done } }
    const release = { linux: { version: '2026.11.2', packages: { appimage: { fileName: 'a.AppImage', url: '/download/appimage' } } }, windows: null }
    const first = createReleaseCache(async () => release, 1_000, () => 0, { persist: tracked, log: quietLog() })
    await first.get()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(writes.length, 1, 'the good list is saved once')
    await Promise.all(writes)
    const log = quietLog()
    const second = createReleaseCache(async () => { throw listFailure() }, 1_000, () => 0, { retryDelayMs: 0, persist: store, log })
    assert.deepEqual(await second.get(), release, 'cold start with a dead share serves the stored list')
    assert.deepEqual(await second.get(), release)
    assert.equal(log.lines.length, 1, 'one warning')
    // Nothing stored and a dead share: the failure is still visible.
    const empty = createReleaseCache(async () => { throw listFailure() }, 1_000, () => 0, { retryDelayMs: 0, persist: createReleaseListStore(join(dir, 'nowhere'), { fs: fsPromises, join }), log: quietLog() })
    await assert.rejects(empty.get(), /release list failed/)
    // A damaged file is ignored, never trusted.
    await writeFile(join(dir, '.release-list-stable.json'), '{"v":1,"value":{"linux":{"version":1}}}')
    assert.equal(await store.read('stable'), null)
    await writeFile(join(dir, '.release-list-stable.json'), 'not json')
    assert.equal(await store.read('stable'), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an unwritable state directory never breaks the listing', async () => {
  const store = createReleaseListStore('/nonexistent/state/dir', { fs: fsPromises, join })
  const cache = createReleaseCache(async () => ({ linux: { version: '1', packages: {} } }), 1_000, () => 0, { persist: store, log: quietLog() })
  assert.equal((await cache.get()).linux.version, '1')
})

test('an unknown channel is not masked by a stored list of another channel', async () => {
  const cache = createReleaseCache(async (channel) => { if (channel !== 'stable') throw new Error('Unbekannter Release-Kanal.'); return { version: '1' } }, 1_000, () => 0, { log: quietLog() })
  await cache.get('stable')
  await assert.rejects(cache.get('bogus'), /Unbekannter/)
})

test('a stale listing is retried only after staleRetryMs while the share stays down', async () => {
  let clock = 0
  let loads = 0
  let down = false
  const cache = createReleaseCache(async () => {
    loads += 1
    if (down) throw Object.assign(new Error('share down'), { code: 'EOTHER' })
    return { version: '1' }
  }, 5_000, () => clock, { staleRetryMs: 30_000, log: { warn() {} } })
  await cache.get()
  down = true
  clock = 6_000
  await cache.get() // stale: triggers one refresh that fails
  await new Promise((resolve) => setTimeout(resolve, 0))
  const afterFirstFailure = loads
  for (let i = 0; i < 4; i += 1) {
    clock += 1_000
    assert.deepEqual(await cache.get(), { version: '1' })
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  assert.equal(loads, afterFirstFailure, 'no reload inside the stale retry window')
  clock += 30_000
  await cache.get()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(loads, afterFirstFailure + 1, 'one retry after the window')
})

test('a failed lookup with nothing to serve is remembered briefly, then tried again', async () => {
  let clock = 0
  let calls = 0
  let fail = true
  const cache = createReleaseCache(async () => {
    calls += 1
    if (fail) throw new Error('boom')
    return { v: 1 }
  }, 60_000, () => clock, { failureTtlMs: 10_000, log: { warn() {} } })
  await assert.rejects(cache.get('x'), /boom/u)
  assert.equal(calls, 1)
  clock = 5_000
  await Promise.all([1, 2, 3].map(() => assert.rejects(cache.get('x'), /boom/u)))
  assert.equal(calls, 1, 'no new lookup inside the negative-cache window')
  clock = 11_000
  fail = false
  assert.deepEqual(await cache.get('x'), { v: 1 })
  assert.equal(calls, 2)
})

test('a stale snapshot is served for one retry window after a failed refresh, not refreshed on every request', async () => {
  let clock = 0
  let calls = 0
  let fail = false
  const cache = createReleaseCache(async () => {
    calls += 1
    if (fail) throw new Error('outage')
    return { n: calls }
  }, 10_000, () => clock, { staleRetryMs: 4_000, log: { warn() {} } })
  await cache.get('x')
  fail = true
  clock = 20_000
  await cache.get('x')
  await new Promise((resolve) => setImmediate(resolve))
  const failed = calls
  clock = 22_000
  for (let i = 0; i < 4; i += 1) await cache.get('x')
  assert.equal(calls, failed)
})
