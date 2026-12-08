// Kanti+ server stores replace their files through writeFileAtomic: the bytes are fsynced before the rename.
// Synthetic data only.
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const syncDir = await mkdtemp(join(tmpdir(), 'kanti-atomic-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir
const { createKantiWebStore } = await import('./kanti-web-api.mjs')
const { updateChangeLog } = await import('./schulnetz-api.mjs')

/** Counts fsync calls on handles opened for writing while `work` runs. */
const countSyncs = async (work) => {
  const original = fs.open
  let syncs = 0
  fs.open = async (...args) => {
    const handle = await original.apply(fs, args)
    const sync = handle.sync.bind(handle)
    handle.sync = () => { syncs += 1; return sync() }
    return handle
  }
  try { await work() } finally { fs.open = original }
  return syncs
}

test('a changed browser session is fsynced before it replaces the old file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kanti-atomic-'))
  try {
    const store = createKantiWebStore({ root })
    const created = await store.createSession('Browser', [])
    const hash = (await readdir(join(root, 'web', 'sessions')))[0].replace(/\.json$/u, '')
    const syncs = await countSyncs(() => store.updateSession(hash, (session) => ({ ...session, label: 'Changed' })))
    assert.ok(created)
    assert.ok(syncs >= 1, 'the replacement file is fsynced')
    assert.deepEqual((await readdir(join(root, 'web', 'sessions'))).filter((name) => name.endsWith('.tmp')), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a change log replacement is fsynced and leaves no temporary file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kanti-atomic-'))
  try {
    const file = join(root, 'log.txt')
    const syncs = await countSyncs(() => updateChangeLog(file, () => ['a', 'b']))
    assert.ok(syncs >= 1)
    assert.deepEqual(await readdir(root), ['log.txt'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
