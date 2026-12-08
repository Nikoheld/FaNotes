'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const history = require('./note-history.cjs')

const DAY = 24 * 60 * 60 * 1000
const BASE = Date.parse('2026-03-01T10:00:00Z')

const withVault = async (run) => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'note-history-'))
  try {
    await run(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const onlyHistoryDir = (root) => {
  const base = path.join(root, '.fanotes', 'history')
  const [name] = fs.readdirSync(base)
  return path.join(base, name)
}

test('concurrent snapshots of one note are all recorded', async () => {
  await withVault(async (root) => {
    // Two writes 13 hours apart: the weekly one and a 12-hour one. Both are due, neither may overwrite the other.
    await Promise.all([
      history.recordNoteHistorySnapshot(root, 'a.md', 'first', { now: BASE }),
      history.recordNoteHistorySnapshot(root, 'a.md', 'second', { now: BASE + 13 * 60 * 60 * 1000 }),
      history.listNoteHistory(root, 'a.md', BASE),
    ])
    const list = await history.listNoteHistory(root, 'a.md', BASE + 14 * 60 * 60 * 1000)
    assert.equal(list.length, 2)
    const files = fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.md'))
    assert.equal(files.length, 2, 'no orphaned snapshot file')
    assert.deepEqual(fs.readdirSync(onlyHistoryDir(root)).filter((name) => name.endsWith('.tmp')), [])
  })
})

test('the index is flushed before it replaces the old one', async () => {
  await withVault(async (root) => {
    const fsp = require('node:fs/promises')
    const realOpen = fsp.open
    let syncs = 0
    fsp.open = async (...args) => {
      const handle = await realOpen.apply(fsp, args)
      const realSync = handle.sync.bind(handle)
      handle.sync = () => { syncs += 1; return realSync() }
      return handle
    }
    try {
      await history.recordNoteHistorySnapshot(root, 'a.md', 'text', { now: BASE })
    } finally {
      fsp.open = realOpen
    }
    assert.ok(syncs >= 2, `snapshot and index are both synced (${syncs})`)
  })
})

test('an index with junk entries does not break the history', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'a.md', 'one', { now: BASE })
    const directory = onlyHistoryDir(root)
    const indexFile = path.join(directory, 'index.json')
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    index.snapshots.push(null, 7, { id: '../../escape', createdAt: new Date(BASE).toISOString() })
    fs.writeFileSync(indexFile, JSON.stringify(index))
    const victim = path.join(root, '.fanotes', 'escape.md')
    fs.writeFileSync(victim, 'keep')
    const list = await history.listNoteHistory(root, 'a.md', BASE + 1000)
    assert.equal(list.length, 1)
    await history.recordNoteHistorySnapshot(root, 'a.md', 'two', { now: BASE + 2 * DAY, force: true })
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep')
  })
})

test('relocate and copy keep the history readable', async () => {
  await withVault(async (root) => {
    await history.recordNoteHistorySnapshot(root, 'old/a.md', 'text', { now: BASE })
    assert.equal(await history.copyNoteHistory(root, 'old/a.md', 'copy/a.md'), 1)
    assert.equal(await history.relocateNoteHistory(root, 'old', 'new', true), 1)
    const moved = await history.listNoteHistory(root, 'new/a.md', BASE)
    const copied = await history.listNoteHistory(root, 'copy/a.md', BASE)
    assert.equal(moved.length, 1)
    assert.equal((await history.readNoteHistory(root, 'copy/a.md', copied[0].id)).content, 'text')
    assert.equal((await history.listNoteHistory(root, 'old/a.md', BASE)).length, 0)
  })
})
