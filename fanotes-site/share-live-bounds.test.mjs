// Live shares in memory are capped: above the limit the least recently used idle ones are unloaded (state stays on disk).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

process.env.FANOTES_SHARE_LIVE_MAX_LOADED = '3'
process.env.FANOTES_SHARE_LIVE_TRIM_GRACE_MS = '1000'
const { createShareLive } = await import('./share-live.mjs')

test('shares above the in-memory cap are unloaded, oldest idle first, and reload from disk', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-live-bounds-'))
  try {
    let clock = 1_000_000
    const records = new Map()
    const ids = Array.from({ length: 6 }, (_, index) => `${String(index).repeat(2)}a1b2c3d4e5f60718293a4b5c6d7e`.slice(0, 32).padEnd(32, 'f'))
    for (const id of ids) records.set(id, { id, mode: 'edit', notes: [{ path: 'a.md', title: 'a', content: `text of ${id}` }] })
    const live = createShareLive({
      root,
      readRecord: async (id) => records.get(id) ?? null,
      writeRecord: async (id, value) => { records.set(id, value) },
      withShareLock: (_id, task) => task(),
      now: () => clock,
    })
    for (const id of ids) {
      await live.state(id, { path: 'a.md', since: 0 })
      clock += 2000
    }
    await live.trim()
    assert.equal(live._loadedCount(), 3, 'six loaded, three kept')
    // The oldest were unloaded: asking again reloads the same text from disk.
    const again = await live.state(ids[0], { path: 'a.md', since: 0 })
    assert.ok(again.snapshot)
    await live.trim()
    assert.equal(live._loadedCount(), 3)
    await live.flushAll()
    live._forget()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable live state or log is an error, not an empty state; a file that is not JSON is moved aside', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-live-read-'))
  try {
    const id = 'ab'.repeat(16)
    const records = new Map([[id, { id, mode: 'edit', notes: [{ path: 'a.md', title: 'a', content: 'kept text' }] }]])
    const open = () => createShareLive({
      root,
      readRecord: async (shareId) => records.get(shareId) ?? null,
      writeRecord: async (shareId, value) => { records.set(shareId, value) },
      withShareLock: (_id, task) => task(),
    })
    const first = open()
    const created = await first.state(id, { path: 'a.md', since: 0 })
    await first.flushAll()
    first._forget()
    // A read error other than "no such file" (a directory stands in for EIO) must not be treated as empty.
    const jsonFile = join(root, `${id}.live.json`)
    const saved = readFileSync(jsonFile, 'utf8')
    rmSync(jsonFile)
    mkdirSync(jsonFile)
    await assert.rejects(() => open().state(id, { path: 'a.md', since: 0 }), (error) => error?.code === 'EISDIR')
    assert.equal(statSync(jsonFile).isDirectory(), true)
    rmSync(jsonFile, { recursive: true })
    writeFileSync(jsonFile, saved)
    const logFile = join(root, `${id}.live.log`)
    rmSync(logFile, { force: true })
    mkdirSync(logFile)
    await assert.rejects(() => open().state(id, { path: 'a.md', since: 0 }), (error) => error?.code === 'EISDIR')
    rmSync(logFile, { recursive: true })
    // The same state loads again once the read works, with the same lineage.
    const again = open()
    const loaded = await again.state(id, { path: 'a.md', since: 0 })
    assert.equal(loaded.lineage, created.lineage)
    await again.flushAll()
    again._forget()
    // A file that is not JSON is kept aside before the new state replaces it.
    writeFileSync(jsonFile, '{"lineage":')
    const third = open()
    await third.state(id, { path: 'a.md', since: 0 })
    assert.equal(readdirSync(root).some((name) => name.startsWith(`${id}.live.json.corrupt-`)), true)
    await third.flushAll()
    third._forget()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
