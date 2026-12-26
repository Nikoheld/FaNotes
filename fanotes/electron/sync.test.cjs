'use strict'
// A vault whose folder is gone (an unplugged drive) is never created again by a write. A new, almost empty folder in its
// place would hide the real one, and the sync would take the missing notes for deleted ones.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { createSyncHost } = require('./sync.cjs')

const hostFor = (t, locations = {}) => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sync-root-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const vault = path.join(base, 'Notizen')
  const linked = path.join(base, 'Laufwerk')
  for (const folder of [vault, linked, path.join(base, 'state')]) fs.mkdirSync(folder)
  // The main process skips the check of the vault folder for a moment after the last one: the root is handed out unchecked.
  const host = createSyncHost({
    vaultRoot: async () => vault,
    userDataDirectory: path.join(base, 'state'),
    safeStorage: { isEncryptionAvailable: () => false },
    folderLocations: () => (locations.linked ? { Schule: [linked] } : {}),
  })
  return { host, vault, linked }
}
const bytes = Buffer.from('# Notiz\n')

test('a write creates missing folders inside the vault', async (t) => {
  const { host, vault } = hostFor(t)
  await host.write('Schule/Mathe/Notiz.md', bytes, 0)
  await host.write('Schule/Mathe/Zweite.md', bytes, 0)
  assert.equal(fs.readFileSync(path.join(vault, 'Schule', 'Mathe', 'Notiz.md'), 'utf8'), '# Notiz\n')
})

test('a write fails and leaves nothing behind when the vault folder is gone', async (t) => {
  const { host, vault } = hostFor(t)
  fs.renameSync(vault, `${vault}-weg`)
  for (const target of ['Notiz (Konflikt PC 2026-12-12 10-00).md', 'Schule/Notiz.md']) await assert.rejects(host.write(target, bytes, 0), { code: 'ENOENT' })
  assert.equal(fs.existsSync(vault), false)
})

test('a write into a linked folder creates folders only inside its location', async (t) => {
  const { host, vault, linked } = hostFor(t, { linked: true })
  await host.write('Schule/Mathe/Notiz.md', bytes, 0)
  assert.equal(fs.existsSync(path.join(linked, 'Mathe', 'Notiz.md')), true)
  assert.deepEqual(fs.readdirSync(vault), [])
})

test('the version history hears what replaces a note, before it is replaced', async (t) => {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sync-history-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  fs.writeFileSync(path.join(base, 'Notiz.md'), 'alt')
  const heard = []
  const host = createSyncHost({
    vaultRoot: async () => base,
    userDataDirectory: path.join(base, 'state'),
    safeStorage: { isEncryptionAvailable: () => false },
    beforeReplace: async (root, name, next) => { heard.push([name, Buffer.from(next).toString(), fs.readFileSync(path.join(root, name), 'utf8')]) },
  })
  await host.write('Notiz.md', bytes, 0)
  assert.deepEqual(heard, [['Notiz.md', '# Notiz\n', 'alt']])
})
