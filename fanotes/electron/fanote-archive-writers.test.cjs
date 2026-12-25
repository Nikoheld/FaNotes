'use strict'

// Everybody of this app who replaces an archive that is there takes its turn: the pack of an open note, the sync and the
// importer. Each looks at the file, decides and renames; another one in between would be written over without a trace.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const store = require('./fanote-store.cjs')
const zipPool = require('./fanote-zip-pool.cjs')
const { FanoteVault } = require('./fanote-mount.cjs')
const { createFileWriteCoordinator } = require('./file-write-coordinator.cjs')
const { createSyncHost } = require('./sync.cjs')

const AT = '2026-12-01T08:00:00.000Z'
const archiveOf = async (text) => (await store.core.writeFanote({ kind: 'markdown', title: 'Notiz', created: AT, modified: AT, generator: store.generatorFor('1'), entries: { 'note.md': new TextEncoder().encode(text) } })).bytes
const hashOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const textOf = async (file) => (await store.readFanoteFile(file)).archive.readText('note.md')
const settledOr = (work, ms) => Promise.race([work.catch(() => undefined), new Promise((resolve) => { setTimeout(resolve, ms) })])

/** Wired as in main.cjs: one queue per vault path for the pack, the sync and the importer. */
const setup = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-writers-'))
  const root = path.join(base, 'vault')
  fs.mkdirSync(root)
  const { queueLogicalFileWrite } = createFileWriteCoordinator()
  const queued = (relative, operation) => queueLogicalFileWrite(root, 1, relative, operation)
  const vault = new FanoteVault({ userDataDir: path.join(base, 'user'), appVersion: '1', deviceName: () => 'Test', timings: { tickMs: 1_000_000 }, serializeArchiveWrite: (_root, file, operation) => queued(path.relative(root, file).split(path.sep).join('/'), operation) })
  const sync = createSyncHost({
    vaultRoot: async () => root, userDataDirectory: path.join(base, 'user'), safeStorage: { isEncryptionAvailable: () => false },
    trashItem: async (target) => fs.rmSync(target),
    serialize: (_root, relative, operation) => queued(relative, operation),
    aroundArchiveWrite: (at, relative, write) => vault.replaceArchive(at, path.join(at, relative), write),
  })
  t.after(async () => { await vault.dispose?.(); await zipPool.close(); fs.rmSync(base, { recursive: true, force: true }) })
  const file = path.join(root, 'Notiz.fanote')
  const first = await archiveOf('eins')
  fs.writeFileSync(file, first)
  return { root, file, first, vault, sync }
}
/** What the importer does (fanote-import.cjs `writeInto`): read, compare right before the rename, rename. */
const importInto = async (file, bytes, afterItsLook) => {
  const before = hashOf(fs.readFileSync(file))
  await store.writeFanoteFile(file, bytes, { beforeReplace: async () => {
    if (hashOf(fs.readFileSync(file)) !== before) throw new Error('changed')
    await afterItsLook()
  } })
}

for (const what of ['write', 'remove']) {
  test(`a ${what} of the sync does not get between the importer's look at an archive and its rename`, async (t) => {
    const { root, file, first, vault, sync } = await setup(t)
    const pulled = await archiveOf('vom Tablet')
    const imported = await archiveOf('eins und importiert')
    let pull
    await vault.writeIntoArchive(root, file, () => importInto(file, imported, async () => {
      const expect = { sha256: hashOf(first) }
      pull = what === 'write' ? sync.write('Notiz.fanote', pulled, 0, undefined, expect) : sync.remove('Notiz.fanote', undefined, expect)
      await settledOr(pull, 400)
    }))
    await assert.rejects(pull, /SYNC_STALE/u, 'the sync is told, and merges')
    assert.equal(await textOf(file), 'eins und importiert')
  })
}

test('the importer does not write over what the sync puts in place meanwhile', async (t) => {
  const { root, file, first, vault, sync } = await setup(t)
  const pulled = await archiveOf('vom Tablet')
  const pull = sync.write('Notiz.fanote', pulled, 0, undefined, { sha256: hashOf(first) })
  const importing = vault.writeIntoArchive(root, file, async () => {
    if (hashOf(fs.readFileSync(file)) !== hashOf(first)) return 'changed'
    await importInto(file, await archiveOf('eins und importiert'), async () => settledOr(pull, 400))
    return 'written'
  })
  const outcome = await importing
  const synced = await pull.then(() => true, () => false)
  assert.notEqual(outcome === 'written', synced, 'one of them wins, the other knows')
  assert.equal(await textOf(file), synced ? 'vom Tablet' : 'eins und importiert')
})
