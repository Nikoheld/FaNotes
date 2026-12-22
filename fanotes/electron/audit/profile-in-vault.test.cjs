'use strict'

// A vault can hold the profile: the home folder as vault on Windows or macOS. The journal says "never sent", so no scan of the
// vault may come across it or its key. The folder sync and isSyncablePath: scripts/check-audit-client.mjs.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const folderLocations = require('../folder-locations.cjs')
const { mapTreeEntries } = require('../fanote-mount.cjs')
const { createSyncHost } = require('../sync.cjs')
const { isListedTreeFile } = require('../tree-files.cjs')
const { createTreeReader } = require('../tree-reader.cjs')
const { mergeTreeEntries } = require('../tree-scan.cjs')
const { choiceFile, createJournal } = require('./journal.cjs')

const setup = async (context) => {
  // As the app does it: on Windows only the native form turns a short name (RUNNER~1) into the real one, and the reader
  // leaves out folders whose real path is not inside the vault.
  const vault = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-home-')))
  context.after(() => fs.rmSync(vault, { recursive: true, force: true }))
  const profile = path.join(vault, 'AppData', 'Roaming', 'FaNotes')
  fs.mkdirSync(path.join(vault, '.fanotes'))
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Notiz.md'), '# x\n')
  fs.writeFileSync(path.join(profile, 'config.json'), '{}')
  const journal = createJournal({ userData: () => profile, secrets: () => [] })
  journal.open()
  journal.record('info', 'open', 'note', { note: 'Notiz.md' })
  journal.time('ipc.read-file', 1)
  journal.close()
  fs.writeFileSync(choiceFile(profile), '{"on":true}')
  const own = fs.readdirSync(profile, { recursive: true }).map(String).filter((name) => /key$|jsonl$/u.test(name))
  assert.equal(own.length, 3, 'key, events and figures are there')
  return { vault, profile }
}
const check = (found) => {
  const paths = found.map((item) => item.replace(/\\/gu, '/'))
  assert.ok(paths.includes('Notiz.md'))
  assert.ok(paths.some((item) => item.startsWith('AppData/Roaming/FaNotes')), 'the scan does go into the profile')
  assert.deepEqual(paths.filter((item) => /audit|journal|jsonl|(?:^|\/)key/u.test(item)), [])
}

test('a leak is seen with either kind of slash', () => {
  const seen = ['Notiz.md', 'AppData\\Roaming\\FaNotes\\config.json']
  check(seen)
  for (const leak of ['key', '.audit', '.audit\\key', '.audit/key', '.audit\\journal\\2026-12-22-1.jsonl', '.journal-choice.json']) assert.throws(() => check([...seen, `AppData\\Roaming\\FaNotes\\${leak}`]), leak)
})

test('the sync of the app', async (context) => {
  const { vault, profile } = await setup(context)
  const host = createSyncHost({ vaultRoot: async () => vault, userDataDirectory: profile, safeStorage: { isEncryptionAvailable: () => false } })
  const found = await host.scan()
  check((Array.isArray(found) ? found : found.files).map((item) => item.path))
})

test('the file tree, which search, shares and exports start from', async (context) => {
  const { vault } = await setup(context)
  const inside = (root, item) => { const relative = path.relative(root, item); return relative === '' || !relative.startsWith('..') }
  const reader = createTreeReader({ folderLocations, folderLocationMap: () => ({}), withTreeIoSlot: (operation) => operation(), isListedTreeFile, isInsideRoot: inside, mergeTreeEntries, mapFanoteTreeEntries: mapTreeEntries, maxDepth: 80 })
  const flat = (entries) => entries.flatMap((entry) => [entry.relativePath, ...flat(entry.children ?? [])])
  check(flat(await reader.readTreeDirectory(vault, vault)))
})
