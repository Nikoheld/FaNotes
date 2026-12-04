// .fanote and linked folders ("Ordnerpfad", electron/folder-locations.cjs). A vault folder can live elsewhere on disk;
// the tree and sync read it from there and hide the vault folder of that name. Covers:
// 1. the conversion converts a linked folder where it lives (archives next to the legacy files, in the right one of
//    several locations), never the hidden vault folder, never an offline linked folder; the backup holds the linked
//    files; convert back restores them in the linked folder, byte-identical;
// 2. the repair of the 2026.12.1-beta.5 state (made here with a converter without the links, as beta.5 ran): the only
//    copy moves into the linked folder, an older twin of a linked note is set aside into the backup, nothing is
//    deleted or overwritten, and convert back still works afterwards;
// 3. two devices synced through the real sync server module (temp data, 127.0.0.1): a device with the link converts
//    through the renderer's controller; the other device gets the linked notes as archives, the moved archive as a
//    new note, never the set-aside twin, and loses nothing; an edit on the other device lands in the linked folder.
// Synthetic data only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost, knownSyncPaths } = require('../electron/sync.cjs')
const convert = require('../electron/fanote-convert.cjs')
const store = require('../electron/fanote-store.cjs')

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-fanote-linked-'))
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const put = (base, relative, content) => {
  const target = path.join(base, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  const when = new Date(Date.parse('2026-11-20T10:00:00.000Z'))
  fs.utimesSync(target, when, when)
}
const has = (base, relative) => fs.existsSync(path.join(base, ...relative.split('/')))
const text = (base, relative) => fs.readFileSync(path.join(base, ...relative.split('/')), 'utf8')
/** Every file below `base` (dot folders included only when `internal`). */
const files = (base, { internal = false } = {}, dir = '') => {
  const out = []
  let entries = []
  try { entries = fs.readdirSync(path.join(base, dir), { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const relative = dir ? `${dir}/${entry.name}` : entry.name
    if (!internal && entry.name.startsWith('.')) continue
    if (entry.isDirectory()) out.push(...files(base, { internal }, relative))
    else out.push(relative)
  }
  return out.sort()
}
const archiveText = async (file, entry = 'note.md') => (await store.readFanoteFile(file)).archive.readText(entry)
const leftover = async (file, title, body) => {
  const entries = new Map([['note.md', new TextEncoder().encode(body)], ['preview.pdf', store.placeholderPreviewPdf()]])
  const { bytes } = await store.core.writeFanote({ kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1-beta.5'), entries, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return sha(file)
}
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3000, 7), Buffer.from('\n%%EOF\n')])
const results = []
const check = async (name, run) => {
  const started = Date.now()
  try {
    await run()
    results.push(true)
    console.log(`PASS ${name} (${Date.now() - started} ms)`)
  } catch (error) {
    results.push(false)
    console.log(`FAIL ${name}\n${error?.stack ?? error}`)
  }
}

/** A vault with a linked folder `Physik`, a folder `Chemie` with two locations and an offline linked folder `Bio`. */
const makeVault = (name) => {
  const base = path.join(temporary, name)
  const vault = path.join(base, 'FaNotes')
  const physik = path.join(base, 'extern', 'Physik')
  const chemieA = path.join(base, 'extern', 'ChemieA')
  const chemieB = path.join(base, 'extern', 'ChemieB')
  put(vault, 'Allgemein/Notiz.md', '# Notiz\n\nim Vault\n')
  // The vault folders of the linked folders: hidden by the link. A leftover copy from before the link stays there.
  put(vault, 'Physik/Versteckt.md', '# Versteckt\n\nalte Kopie im Vault-Ordner\n')
  put(vault, 'Physik/Kraft.md', '# Kraft\n\nALT im Vault-Ordner\n')
  fs.mkdirSync(path.join(vault, 'Chemie'), { recursive: true })
  put(vault, 'Bio/Zelle.md', '# Zelle\n\nim Vault-Ordner eines Ordners, dessen Laufwerk fehlt\n')
  put(physik, 'Kraft.md', '# Kraft\n\nF = m a\n')
  put(physik, 'Kraft.famd', '---\nfanotes: 1\n---\n# Kraft\n\nF = m a\n')
  put(physik, 'Skript.pdf', PDF)
  put(physik, 'Unter/Energie.md', '# Energie\n\nE = mc2\n')
  put(physik, 'Roman.story/story.json', '{"title":"Roman","binder":[]}\n')
  fs.mkdirSync(chemieA, { recursive: true })
  put(chemieB, 'Salz.md', '# Salz\n\nNaCl\n')
  const map = { Physik: [physik], Chemie: [chemieA, chemieB], Bio: [path.join(base, 'extern', 'USB-Stick', 'Bio')] }
  return { base, vault, physik, chemieA, chemieB, map }
}
const linkedHashes = (v) => Object.fromEntries([
  ...files(v.physik).map((relative) => [`P:${relative}`, sha(path.join(v.physik, ...relative.split('/')))]),
  ...files(v.chemieB).map((relative) => [`C:${relative}`, sha(path.join(v.chemieB, ...relative.split('/')))]),
])

try {
  // ── 1. Conversion and convert back with linked folders ──
  await check('a linked folder converts where it lives; the hidden vault folder and an offline folder are left alone', async () => {
    const v = makeVault('one')
    const hiddenBefore = Object.fromEntries(['Physik/Versteckt.md', 'Physik/Kraft.md', 'Bio/Zelle.md'].map((relative) => [relative, sha(path.join(v.vault, ...relative.split('/')))]))
    const linkedBefore = linkedHashes(v)
    const converter = convert.createConverter({ folderLocations: () => v.map, deviceName: 'Test' })
    const run = await converter.convertVault(v.vault)
    assert.equal(run.failed, 0, JSON.stringify(run))
    assert.deepEqual(files(v.physik), ['Kraft.fanote', 'Roman.fanote', 'Skript.fanote', 'Unter/Energie.fanote'], 'the archives are in the linked folder')
    assert.deepEqual(files(v.chemieB), ['Salz.fanote'], 'next to the legacy file, in the second location')
    assert.deepEqual(files(v.chemieA), [], 'not in the first location')
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.fanote', 'Bio/Zelle.md', 'Physik/Kraft.md', 'Physik/Versteckt.md'], 'nothing new in the vault folders of linked folders')
    for (const [relative, hash] of Object.entries(hiddenBefore)) assert.equal(sha(path.join(v.vault, ...relative.split('/'))), hash, `${relative} untouched`)
    assert.equal(await archiveText(path.join(v.physik, 'Kraft.fanote')), '# Kraft\n\nF = m a\n', 'the linked note, not the hidden copy')
    assert.ok((await archiveText(path.join(v.physik, 'Kraft.fanote'), 'note.famd')).includes('fanotes: 1'), 'with its companion')
    assert.ok(run.removedPaths.includes('Physik/Kraft.md') && run.removedPaths.includes('Chemie/Salz.md'), 'sync hears of the replaced legacy files under their vault paths')
    const backup = path.join(v.vault, '.fanotes', 'legacy-backup', run.migrationId)
    assert.equal(sha(path.join(backup, 'Physik', 'Kraft.md')), linkedBefore['P:Kraft.md'], 'the backup holds the linked file')
    assert.equal(sha(path.join(backup, 'Chemie', 'Salz.md')), linkedBefore['C:Salz.md'])
    assert.equal(sha(path.join(backup, 'Physik', 'Roman.story', 'story.json')), linkedBefore['P:Roman.story/story.json'])
    assert.ok(!fs.existsSync(path.join(backup, 'Physik', 'Versteckt.md')) && !fs.existsSync(path.join(backup, 'Bio')), 'and nothing of the hidden or offline folders')
    assert.deepEqual((await converter.listArchives(v.vault)).paths, ['Allgemein/Notiz.fanote', 'Chemie/Salz.fanote', 'Physik/Kraft.fanote', 'Physik/Roman.fanote', 'Physik/Skript.fanote', 'Physik/Unter/Energie.fanote'])
    assert.equal(await converter.physicalPath(v.vault, 'Chemie/Salz.fanote'), path.join(v.chemieB, 'Salz.fanote'))
    // A second run changes nothing.
    const again = await converter.convertStragglers(v.vault)
    assert.equal(again.converted, 0)
    // Convert back: the legacy files return in the linked folders, byte-identical.
    const reverted = await converter.revertVault(v.vault, null)
    assert.deepEqual(reverted.failed, [], JSON.stringify(reverted.failed))
    assert.deepEqual(linkedHashes(v), linkedBefore, 'every linked file is back, byte-identical, and no archive is left there')
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.md', 'Bio/Zelle.md', 'Physik/Kraft.md', 'Physik/Versteckt.md'])
    for (const [relative, hash] of Object.entries(hiddenBefore)) assert.equal(sha(path.join(v.vault, ...relative.split('/'))), hash, `${relative} still untouched`)
  })

  await check('links that cannot be read stop the conversion instead of converting the hidden folders', async () => {
    const v = makeVault('unreadable')
    const converter = convert.createConverter({ folderLocations: () => { throw new Error('Die Ordnerzuordnungen konnten nicht gelesen werden.') } })
    await assert.rejects(() => converter.runBatch(v.vault), /Ordnerzuordnungen/u)
    assert.ok(has(v.vault, 'Physik/Kraft.md') && !has(v.vault, 'Physik/Kraft.fanote') && !has(v.vault, 'Allgemein/Notiz.fanote'))
  })

  // ── 2. The repair of the beta.5 state ──
  /** The beta.5 state of a vault: the conversion without the links converts the hidden vault folders. */
  const beta5State = async (v, options = {}) => {
    const beta5 = convert.createConverter({ deviceName: 'beta5' })
    const broken = options.limit ? await beta5.runBatch(v.vault, { limit: options.limit }) : await beta5.convertVault(v.vault)
    assert.equal(broken.failed, 0)
    return broken
  }
  const leftoversOf = (v) => files(path.join(v.vault, '.fanotes', 'linked-leftovers'))

  await check('the beta.5 state is repaired: the only copy moves in, another version becomes a conflict copy, nothing is lost', async () => {
    const v = makeVault('repair')
    const linkedBefore = linkedHashes(v)
    await beta5State(v)
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.fanote', 'Bio/Zelle.fanote', 'Physik/Kraft.fanote', 'Physik/Versteckt.fanote'], 'the beta.5 bug: archives in the hidden vault folders')
    assert.deepEqual(linkedHashes(v), linkedBefore, 'beta.5 left the linked files alone')
    const hidden = { kraft: sha(path.join(v.vault, 'Physik', 'Kraft.fanote')), versteckt: sha(path.join(v.vault, 'Physik', 'Versteckt.fanote')), zelle: sha(path.join(v.vault, 'Bio', 'Zelle.fanote')) }
    const notices = []
    const locked = []
    const fixed = convert.createConverter({
      folderLocations: () => v.map,
      deviceName: 'Test',
      // The vault never synced on this device: an archive with no note of its name is the only copy.
      knownSyncPaths: () => null,
      withNoteLock: async (paths, operation) => { locked.push(...paths); return operation() },
      onLinkedRepair: (root, result) => notices.push(result),
    })
    const repaired = await fixed.repairLinkedLeftovers(v.vault)
    assert.deepEqual(repaired.moved.map((item) => item.path), ['Physik/Versteckt.fanote'])
    assert.deepEqual(repaired.conflicts.map((item) => item.path), ['Physik/Kraft.fanote'], 'other content than the linked Kraft.md')
    assert.deepEqual(repaired.setAside, [])
    assert.deepEqual(repaired.waiting, ['Bio/Zelle.fanote'], 'an offline linked folder waits (its drive may hold a newer note)')
    assert.ok(locked.includes('Physik/Versteckt.fanote') && locked.includes('Physik/Kraft.fanote'), 'each archive is repaired under its write lock')
    assert.equal(notices.length, 1, 'one notice')
    assert.equal(sha(path.join(v.physik, 'Versteckt.fanote')), hidden.versteckt, 'the only copy is in the linked folder, unchanged')
    const conflict = repaired.conflicts[0].to
    assert.match(conflict, /^Physik\/Kraft \(Konflikt Test \d{4}-\d\d-\d\d \d\d-\d\d\)\.fanote$/u)
    assert.equal(sha(path.join(v.physik, path.posix.basename(conflict))), hidden.kraft, 'the other version sits beside the linked note')
    assert.deepEqual(linkedHashes(v), { ...linkedBefore, 'P:Versteckt.fanote': hidden.versteckt, [`P:${path.posix.basename(conflict)}`]: hidden.kraft }, 'the linked files are untouched')
    assert.equal(sha(path.join(v.vault, 'Bio', 'Zelle.fanote')), hidden.zelle)
    assert.ok(!has(v.vault, 'Physik/Kraft.fanote') && !has(v.vault, 'Physik/Versteckt.fanote'))
    // H1: nothing of the repair is a backup Settings would offer to "restore".
    assert.ok((await fixed.listBackups(v.vault)).every((backup) => !files(path.join(v.vault, '.fanotes', 'legacy-backup', backup.id)).some((file) => file.includes('linked-leftovers'))))
    const journal = JSON.parse(fs.readFileSync(path.join(v.vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
    const kraftItem = journal.items.find((item) => item.target === 'Physik/Kraft.fanote')
    assert.equal(kraftItem.state, 'superseded', 'convert back will not restore the beta.5 twin over the linked note')
    assert.equal(kraftItem.linkedConflict, conflict)
    assert.equal(journal.items.find((item) => item.target === 'Physik/Versteckt.fanote').state, 'removed', 'a moved archive keeps its item (undo restores it in the linked folder)')
    // Again: nothing to do.
    const second = await fixed.repairLinkedLeftovers(v.vault)
    assert.equal(second.moved.length + second.conflicts.length + second.setAside.length + second.failed.length, 0)
    // Now the linked notes convert in place (the repair also runs before every batch).
    const run = await fixed.convertVault(v.vault)
    assert.equal(run.failed, 0, JSON.stringify(run))
    assert.deepEqual(files(v.physik).filter((file) => !file.includes('Konflikt')), ['Kraft.fanote', 'Roman.fanote', 'Skript.fanote', 'Unter/Energie.fanote', 'Versteckt.fanote'])
    assert.equal(await archiveText(path.join(v.physik, 'Kraft.fanote')), '# Kraft\n\nF = m a\n')
    // Medium: an archive in the hidden folder later never settles an item this version planned through the links.
    await leftover(path.join(v.vault, 'Physik', 'Kraft.fanote'), 'Kraft', '# Kraft\n\nnoch eine Kopie\n')
    await fixed.repairLinkedLeftovers(v.vault)
    const after = JSON.parse(fs.readFileSync(path.join(v.vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
    assert.equal(after.items.find((item) => item.located && item.target === 'Physik/Kraft.fanote').state, 'removed', 'the linked note keeps its item')
    // Convert back everything: linked notes come back in place, the moved one as its legacy file in the linked folder.
    const reverted = await fixed.revertVault(v.vault, null)
    // Only the note of the offline folder waits (its archive stays where beta.5 put it until the drive is back).
    assert.deepEqual(reverted.failed.map((item) => item.path), ['Bio/Zelle.md'], JSON.stringify(reverted.failed))
    assert.equal(sha(path.join(v.vault, 'Bio', 'Zelle.fanote')), hidden.zelle)
    assert.equal(sha(path.join(v.physik, 'Kraft.md')), linkedBefore['P:Kraft.md'])
    assert.equal(sha(path.join(v.physik, 'Unter', 'Energie.md')), linkedBefore['P:Unter/Energie.md'])
    assert.equal(text(v.physik, 'Versteckt.md'), '# Versteckt\n\nalte Kopie im Vault-Ordner\n', 'the moved note comes back in the linked folder')
    assert.ok(!has(v.vault, 'Physik/Kraft.md') && !has(v.vault, 'Physik/Versteckt.md'), 'nothing is restored into the hidden folder')
  })

  await check('the repair sets aside what it cannot place: same content, and (N1) no twin in a vault that ever synced', async () => {
    const v = makeVault('aside')
    // Same content as the linked Kraft.md (a beta.5 copy of the same note).
    await leftover(path.join(v.vault, 'Physik', 'Kraft.fanote'), 'Kraft', '# Kraft\n\nF = m a\n')
    const same = sha(path.join(v.vault, 'Physik', 'Kraft.fanote'))
    // No note of that name in the linked folder.
    await leftover(path.join(v.vault, 'Physik', 'Weg.fanote'), 'Weg', '# Weg\n\nim verknüpften Ordner gelöscht?\n')
    const gone = sha(path.join(v.vault, 'Physik', 'Weg.fanote'))
    const linkedBefore = linkedHashes(v)
    // N1: the vault synced, and the user deleted `Weg` in the linked folder: the finished delete left no trace in
    // the sync state (an empty set). It must not come back.
    const synced = convert.createConverter({ folderLocations: () => v.map, knownSyncPaths: () => new Set(['Physik/Kraft.md']) })
    const first = await synced.repairLinkedLeftovers(v.vault)
    assert.deepEqual(first.setAside.map((item) => [item.path, item.reason]), [['Physik/Kraft.fanote', 'same'], ['Physik/Weg.fanote', 'no-twin']])
    assert.deepEqual(first.moved, [])
    assert.deepEqual(linkedHashes(v), linkedBefore, 'nothing comes into the linked folder: a deleted note stays deleted')
    const aside = leftoversOf(v)
    assert.equal(aside.length, 2)
    assert.ok(aside.every((file) => /^\d{4}-\d\d-\d\dT[\d-]+Z\/Physik\/(?:Kraft|Weg)\.fanote$/u.test(file)), aside.join(','))
    assert.equal(sha(path.join(v.vault, '.fanotes', 'linked-leftovers', ...aside.find((file) => file.endsWith('Kraft.fanote')).split('/'))), same)
    assert.equal(sha(path.join(v.vault, '.fanotes', 'linked-leftovers', ...aside.find((file) => file.endsWith('Weg.fanote')).split('/'))), gone, 'kept, never deleted')
    assert.ok(!fs.existsSync(path.join(v.vault, '.fanotes', 'legacy-backup')), 'H1: no backup folder that Settings could restore')
    assert.deepEqual(await synced.listBackups(v.vault), [])
    // A sync state that cannot be read counts as synced.
    await leftover(path.join(v.vault, 'Physik', 'Unter', 'Alt.fanote'), 'Alt', '# Alt\n')
    const userData = path.join(temporary, 'aside-userdata')
    put(userData, `sync/state-${createHash('sha256').update(path.resolve(v.vault)).digest('hex').slice(0, 32)}.json`, '{kaputt')
    assert.equal((await knownSyncPaths(userData, v.vault)).size, 0)
    assert.equal(await knownSyncPaths(path.join(temporary, 'aside-none'), v.vault), null, 'no state: never synced')
    const broken = convert.createConverter({ folderLocations: () => v.map, knownSyncPaths: (root) => knownSyncPaths(userData, root) })
    assert.deepEqual((await broken.repairLinkedLeftovers(v.vault)).setAside.map((item) => [item.path, item.reason]), [['Physik/Unter/Alt.fanote', 'no-twin']])
    assert.ok(!has(v.physik, 'Unter/Alt.fanote'))
    // A vault that never synced on this device: the only copy moves in.
    await leftover(path.join(v.vault, 'Physik', 'Neu.fanote'), 'Neu', '# Neu\n')
    const local = convert.createConverter({ folderLocations: () => v.map })
    assert.deepEqual((await local.repairLinkedLeftovers(v.vault)).moved.map((item) => item.path), ['Physik/Neu.fanote'])
    assert.ok(has(v.physik, 'Neu.fanote'))
  })

  await check('low: a linked folder that turns read-only during a run is settled as skipped; the run finishes', async () => {
    if (process.getuid?.() === 0) { console.log('  (skipped: root ignores folder permissions)'); return }
    const v = makeVault('readonly-later')
    const linkedBefore = linkedHashes(v)
    const fixed = convert.createConverter({ folderLocations: () => v.map, now: (() => { let t = Date.parse('2026-12-04T10:00:00Z'); return () => (t += 5_000) })() })
    const first = await fixed.runBatch(v.vault, { limit: 1 })
    assert.equal(first.finished, false)
    const lock = (directory, mode) => { fs.chmodSync(directory, mode); for (const entry of fs.readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory()) lock(path.join(directory, entry.name), mode) }
    lock(v.physik, 0o555)
    try {
      const run = await fixed.runBatch(v.vault, { limit: 200 })
      assert.equal(run.finished, true, `the run finishes instead of waiting forever: ${JSON.stringify(run)}`)
      assert.ok(run.skipped.some((item) => item.path === 'Physik/Kraft.md' && item.reason === 'read-only'), JSON.stringify(run.skipped))
      assert.equal(sha(path.join(v.physik, 'Kraft.md')), linkedBefore['P:Kraft.md'], 'the note stays in the old format')
      const journal = JSON.parse(fs.readFileSync(path.join(v.vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
      assert.equal(journal.items.find((item) => item.mainPath === 'Physik/Kraft.md').state, 'excluded')
    } finally {
      lock(v.physik, 0o755)
    }
  })

  await check('H3/medium: an archive that cannot be moved never blocks conversion or undo, and leaves no copies', async () => {
    if (process.getuid?.() === 0) { console.log('  (skipped: root ignores folder permissions)'); return }
    const v = makeVault('locked')
    await beta5State(v)
    const hiddenDir = path.join(v.vault, 'Physik')
    const before = { kraft: sha(path.join(hiddenDir, 'Kraft.fanote')), versteckt: sha(path.join(hiddenDir, 'Versteckt.fanote')) }
    fs.chmodSync(hiddenDir, 0o555)
    try {
      const notices = []
      const fixed = convert.createConverter({ folderLocations: () => v.map, knownSyncPaths: () => new Set(), onLinkedRepair: (root, result) => notices.push(result) })
      const run = await fixed.convertVault(v.vault)
      assert.equal(run.failed, 0, 'the conversion runs')
      assert.ok(has(v.physik, 'Kraft.fanote') && has(v.physik, 'Unter/Energie.fanote'), 'the linked notes are converted')
      assert.deepEqual(notices[0].failed.map((item) => item.path).sort(), ['Physik/Kraft.fanote', 'Physik/Versteckt.fanote'], 'and the stuck archives are reported')
      for (let round = 0; round < 3; round += 1) await fixed.repairLinkedLeftovers(v.vault)
      assert.deepEqual(files(hiddenDir), ['Kraft.fanote', 'Versteckt.fanote'], 'they stay where they are')
      assert.equal(sha(path.join(hiddenDir, 'Kraft.fanote')), before.kraft)
      assert.equal(sha(path.join(hiddenDir, 'Versteckt.fanote')), before.versteckt)
      assert.ok(!files(v.physik).some((file) => /Versteckt|Konflikt/u.test(file)), 'no copy piles up in the linked folder')
      assert.deepEqual(leftoversOf(v), [], 'nor in the leftovers')
      assert.ok(!fs.existsSync(path.join(v.vault, '.fanotes', 'linked-leftovers')) || fs.readdirSync(path.join(v.vault, '.fanotes', 'linked-leftovers')).length === 0, 'no empty folders pile up')
      const reverted = await fixed.revertVault(v.vault, null)
      assert.ok(reverted && Array.isArray(reverted.failed), 'the undo runs')
      assert.ok(has(v.physik, 'Kraft.md'), 'and converts the linked notes back')
    } finally {
      fs.chmodSync(hiddenDir, 0o755)
    }
  })

  await check('medium: a read-only linked folder is skipped before any backup and reported', async () => {
    if (process.getuid?.() === 0) { console.log('  (skipped: root ignores folder permissions)'); return }
    const v = makeVault('readonly')
    const linkedBefore = linkedHashes(v)
    const lock = (directory, mode) => { fs.chmodSync(directory, mode); for (const entry of fs.readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory()) lock(path.join(directory, entry.name), mode) }
    lock(v.physik, 0o555)
    try {
      const fixed = convert.createConverter({ folderLocations: () => v.map })
      const run = await fixed.runBatch(v.vault, { limit: 200 })
      assert.ok(run.skipped.some((item) => item.path === 'Physik/Kraft.md' && item.reason === 'read-only'), JSON.stringify(run.skipped))
      assert.equal(run.failed, 0)
      const physikOnly = (hashes) => Object.fromEntries(Object.entries(hashes).filter(([key]) => key.startsWith('P:')))
      assert.deepEqual(physikOnly(linkedHashes(v)), physikOnly(linkedBefore), 'the linked files are untouched')
      const backups = path.join(v.vault, '.fanotes', 'legacy-backup')
      assert.ok(!files(backups).some((file) => file.includes('Physik/')), 'nothing of it was backed up')
      assert.ok(has(v.chemieB, 'Salz.fanote'), 'other folders convert')
    } finally {
      lock(v.physik, 0o755)
    }
  })

  await check('H2: a note found during an open beta.5 run gets its own backup; undo restores the linked text', async () => {
    const v = makeVault('h2')
    const linkedKraft = sha(path.join(v.physik, 'Kraft.md'))
    // beta.5 was stopped after three notes: the hidden Kraft.md was backed up under `Physik/Kraft.md` and converted.
    const broken = await beta5State(v, { limit: 3 })
    assert.equal(broken.finished, false, 'the beta.5 run is still open')
    assert.ok(has(v.vault, 'Physik/Kraft.fanote'))
    const fixed = convert.createConverter({ folderLocations: () => v.map, knownSyncPaths: () => new Set() })
    const run = await fixed.convertVault(v.vault)
    assert.ok(has(v.physik, 'Kraft.fanote') && !has(v.physik, 'Kraft.md'), 'the linked note is converted in the open run')
    const journal = JSON.parse(fs.readFileSync(path.join(v.vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
    const item = journal.items.find((entry) => entry.mainPath === 'Physik/Kraft.md' && entry.legacy['Physik/Kraft.md'] === linkedKraft && entry.state === 'removed')
    assert.ok(item, JSON.stringify(journal.items.map((entry) => [entry.mainPath, entry.state, entry.located])))
    assert.equal(item.migrationId, run.migrationId)
    const backup = path.join(v.vault, '.fanotes', 'legacy-backup', item.migrationId, ...(item.backupSub ? [item.backupSub] : []), ...(item.backupNames?.['Physik/Kraft.md'] ?? 'Physik/Kraft.md').split('/'))
    assert.equal(sha(backup), linkedKraft, 'its backup holds the linked text, not the hidden twin')
    const reverted = await fixed.revertVault(v.vault, null)
    assert.ok(!reverted.failed.some((entry) => entry.path === 'Physik/Kraft.md'), JSON.stringify(reverted.failed))
    assert.equal(sha(path.join(v.physik, 'Kraft.md')), linkedKraft, 'convert back restores the linked text')
  })

  await check('H2: a legacy note recreated during an open run is never removed with an old backup', async () => {
    const vault = path.join(temporary, 'h2-plain', 'FaNotes')
    put(vault, 'A/Erste.md', '# Erste\n\nalt\n')
    put(vault, 'B/Zweite.md', '# Zweite\n\n2\n')
    const converter = convert.createConverter({})
    const first = await converter.runBatch(vault, { limit: 1 })
    assert.equal(first.finished, false)
    assert.ok(has(vault, 'A/Erste.fanote') && !has(vault, 'A/Erste.md'))
    // The user makes a new note of that name before the run goes on.
    put(vault, 'A/Erste.md', '# Erste\n\nneu geschrieben\n')
    const fresh = sha(path.join(vault, 'A', 'Erste.md'))
    await converter.convertVault(vault)
    const journal = JSON.parse(fs.readFileSync(path.join(vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
    const item = journal.items.find((entry) => entry.mainPath === 'A/Erste.md' && entry.legacy['A/Erste.md'] === fresh)
    assert.ok(item && item.state === 'removed', JSON.stringify(journal.items.map((entry) => [entry.mainPath, entry.state])))
    const backup = path.join(vault, '.fanotes', 'legacy-backup', item.migrationId, ...(item.backupSub ? [item.backupSub] : []), ...(item.backupNames?.['A/Erste.md'] ?? 'A/Erste.md').split('/'))
    assert.equal(sha(backup), fresh, 'the new text is in the backup')
    assert.equal(await archiveText(path.join(vault, ...item.target.split('/'))), '# Erste\n\nneu geschrieben\n')
  })

  await check('H1: a backup folder that is no run cannot be restored', async () => {
    const vault = path.join(temporary, 'h1', 'FaNotes')
    put(vault, 'Notiz.md', '# Notiz\n')
    const converter = convert.createConverter({})
    await converter.convertVault(vault)
    put(vault, '.fanotes/legacy-backup/0123456789abcdef/.backup-info.json', '{"id":"0123456789abcdef","kind":"undo-archives"}')
    put(vault, '.fanotes/legacy-backup/0123456789abcdef/Fremd.fanote', 'x')
    const listed = await converter.listBackups(vault)
    assert.equal(listed.find((backup) => backup.id === '0123456789abcdef')?.revertible, false)
    assert.ok(listed.some((backup) => backup.revertible === true))
    await assert.rejects(() => converter.revertVault(vault, '0123456789abcdef'), (error) => error.code === 'no-run')
    assert.ok(has(vault, 'Notiz.fanote'), 'nothing changed')
  })

  await check('medium: moves never overwrite and never leave half a file', async () => {
    const dir = path.join(temporary, 'move')
    put(dir, 'a/Quelle.fanote', 'Inhalt')
    put(dir, 'b/Ziel.fanote', 'schon da')
    assert.equal(await convert.moveExclusive(path.join(dir, 'a', 'Quelle.fanote'), path.join(dir, 'b', 'Ziel.fanote')), 'exists')
    assert.equal(text(dir, 'b/Ziel.fanote'), 'schon da')
    // A copy that breaks halfway (a full drive, a pulled stick): no file under the final name, the source stays.
    const broken = async (from, to) => { fs.writeFileSync(to, 'Inh'); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }
    await assert.rejects(() => convert.moveExclusive(path.join(dir, 'a', 'Quelle.fanote'), path.join(dir, 'c', 'Neu.fanote'), { forceCopy: true, copy: broken }))
    assert.ok(!has(dir, 'c/Neu.fanote'), 'no half file under the final name')
    assert.deepEqual(files(path.join(dir, 'c'), { internal: true }), [], 'no temporary file left')
    assert.equal(text(dir, 'a/Quelle.fanote'), 'Inhalt')
    assert.equal(await convert.moveExclusive(path.join(dir, 'a', 'Quelle.fanote'), path.join(dir, 'c', 'Neu.fanote'), { forceCopy: true }), 'moved')
    assert.equal(text(dir, 'c/Neu.fanote'), 'Inhalt')
    assert.ok(!has(dir, 'a/Quelle.fanote'))
  })

  await check('medium: a name in two locations of one linked folder is logged', async () => {
    const v = makeVault('twice')
    put(v.chemieA, 'Salz.md', '# Salz\n\nanderswo\n')
    const logs = []
    const fixed = convert.createConverter({ folderLocations: () => v.map, log: (message, data) => logs.push([message, data]) })
    await fixed.convertVault(v.vault)
    assert.ok(logs.some(([message, data]) => /two locations/u.test(message) && data.paths.includes('Chemie/Salz.md')), JSON.stringify(logs))
    assert.equal(await archiveText(path.join(v.chemieA, 'Salz.fanote')), '# Salz\n\nanderswo\n', 'the first location is the note')
    // The note of the second location is never lost (it may convert later under a numbered name).
    const second = files(v.chemieB)
    assert.ok(second.includes('Salz.md') || second.some((file) => /^Salz \(\d+\)\.fanote$/u.test(file)), second.join(','))
  })

  await check('sync: a linked folder whose every location is offline is not read from the hidden vault folder', async () => {
    const base = path.join(temporary, 'offline-sync')
    const vault = path.join(base, 'FaNotes')
    put(vault, 'Physik/Alt.md', '# Alt\n\nveraltete Kopie im Vault-Ordner\n')
    put(vault, 'Notiz.md', '# Notiz\n')
    // N2: archives the repair set aside stay on this device (Android skips them too).
    put(vault, '.fanotes/linked-leftovers/2026-12-04T10-00-00-000Z/Physik/Alt.fanote', 'x')
    const userData = path.join(base, 'userdata')
    fs.mkdirSync(userData, { recursive: true })
    const host = createSyncHost({ vaultRoot: async () => vault, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, folderLocations: () => ({ Physik: [path.join(base, 'USB-Stick', 'Physik')] }) })
    const scanned = (await host.scan()).map((entry) => entry.path)
    assert.deepEqual(scanned, ['Notiz.md'], 'the stale copy is not uploaded')
    assert.equal(await host.stat('Physik/Alt.md'), null)
    await assert.rejects(() => host.read('Physik/Alt.md'))
    await assert.rejects(() => host.write('Physik/Alt.md', new TextEncoder().encode('x'), Date.now()), (error) => error.code === 'EUNAVAILABLE')
    assert.deepEqual(await host.unavailable(), ['Physik'])
  })

  // ── 3. Two devices ──
  await check('two devices: the linked device converts and repairs; the other gets the right notes and loses nothing', async () => {
    globalThis.window = Object.assign(Object.create(null), {
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (...args) => clearTimeout(...args),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      fanotes: { platform: 'test' },
      location: { origin: 'http://127.0.0.1' },
    })
    process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
    process.env.FANOTES_FANOTE_MIGRATION = '1'
    const PORT = 20_200 + Math.floor(Math.random() * 300)
    const ORIGIN = `http://127.0.0.1:${PORT}`
    process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
    const nodeFetch = globalThis.fetch
    globalThis.fetch = async (input, init = {}) => {
      const headers = new Headers(init.headers)
      if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
      return nodeFetch(input, { ...init, headers })
    }
    const originalLog = console.log
    console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
    const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
    const httpServer = createHttpServer(async (request, response) => {
      if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
      response.writeHead(404)
      response.end()
    })
    await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
    const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
    try {
      const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
      const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
      const { FanoteMigrationController } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')
      const createDevice = (name, root, map = {}) => {
        const userData = path.join(temporary, `userdata-${name}`)
        fs.mkdirSync(root, { recursive: true })
        fs.mkdirSync(userData, { recursive: true })
        const host = createSyncHost({ vaultRoot: async () => root, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target, { recursive: true, force: true }) }, folderLocations: () => map })
        const engine = new SyncEngine(new SyncApi(ORIGIN))
        const settings = { vaultSync: true }
        engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => settings.vaultSync, setVaultSync: (value) => { settings.vaultSync = value }, mergeBases: true, appVersion: () => '2026.12.1' })
        const handlers = new Map()
        const notices = []
        convert.registerFanoteConversionIpc({
          handle: (channel, handler) => handlers.set(channel, handler),
          host: { vaultRoot: async () => root, isEnabled: () => true, chooseDirectory: async () => null, appVersion: 'test', deviceName: name, folderLocations: () => map, onLinkedRepair: (_root, result) => notices.push(result), knownSyncPaths: (vault) => knownSyncPaths(userData, vault) },
        })
        const C = convert.CONVERT_CHANNELS
        const call = (channel, ...args) => handlers.get(channel)(null, ...args)
        const ipc = {
          status: () => call(C.status), batch: (options) => call(C.batch, options), stragglers: (options) => call(C.stragglers, options),
          preflight: (options) => call(C.preflight, options), removed: (paths) => call(C.removed, paths), revert: (id, options) => call(C.revert, id, options),
          archives: () => call(C.archives), setNewNotePolicy: (policy) => call(C.policy, policy), backups: () => call(C.backups),
          deleteBackup: (id) => call(C.deleteBackup, id), exportLegacy: async () => ({ canceled: true }),
        }
        const controller = new FanoteMigrationController()
        controller.attach(ipc, engine, true, { sharedRoots: async () => [], busyWaitMs: 10, recheckMs: 60_000 })
        return { name, root, host, engine, settings, controller, notices }
      }
      const syncOk = async (device, label) => {
        await device.engine.syncNow('manual')
        const state = device.engine.getState()
        assert.equal(state.status, 'idle', `${label}: ${state.error}`)
        assert.deepEqual(state.failed, [], `${label}: nothing failed`)
        return state
      }
      // Device A: `Physik` linked; its hidden vault folder in the beta.5 state (archives written there, the leftover
      // legacy copies removed). Device B: no link, everything in its vault.
      const base = path.join(temporary, 'sync')
      const physik = path.join(base, 'extern', 'Physik')
      const rootA = path.join(base, 'A')
      put(rootA, 'Allgemein/Notiz.md', '# Notiz\n\nim Vault\n')
      put(physik, 'Kraft.md', '# Kraft\n\nF = m a\n')
      put(physik, 'Unter/Energie.md', '# Energie\n\nE = mc2\n')
      fs.mkdirSync(path.join(rootA, 'Physik'), { recursive: true })
      const A = createDevice('Laptop', rootA, { Physik: [physik] })
      const B = createDevice('Tablet', path.join(base, 'B'))
      await A.engine.start()
      await A.engine.register('fanote-linked@example.com', 'korrektes pferd batterie')
      A.settings.vaultSync = true
      A.engine.vaultSyncChanged()
      await B.engine.start()
      await B.engine.login('fanote-linked@example.com', 'korrektes pferd batterie')
      B.settings.vaultSync = true
      B.engine.vaultSyncChanged()
      put(physik, 'Allein.md', '# Allein\n\nnoch im verknüpften Ordner\n')
      await syncOk(A, 'A uploads')
      await syncOk(B, 'B pulls')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.md', 'Physik/Allein.md', 'Physik/Kraft.md', 'Physik/Unter/Energie.md'])
      // N1: the user deletes `Allein` in the linked folder; the delete finishes on both devices (no trace is left).
      fs.rmSync(path.join(physik, 'Allein.md'))
      A.engine.markDeleted('Physik/Allein.md')
      await syncOk(A, 'A uploads the delete')
      await syncOk(B, 'B pulls the delete')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.md', 'Physik/Kraft.md', 'Physik/Unter/Energie.md'])
      const twin = await leftover(path.join(rootA, 'Physik', 'Kraft.fanote'), 'Kraft', '# Kraft\n\nALT\n')
      const only = await leftover(path.join(rootA, 'Physik', 'Allein.fanote'), 'Allein', '# Allein\n\nnur hier\n')
      await syncOk(A, 'A: the hidden archives are not seen')
      await syncOk(B, 'B pulls')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.md', 'Physik/Kraft.md', 'Physik/Unter/Energie.md'], 'beta.5 archives in the hidden folder never reached the server')

      // A converts (claim, batches with the repair first, done), then both devices sync.
      await A.controller.start()
      assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
      const conflictName = files(physik).find((file) => file.startsWith('Kraft (Konflikt Laptop '))
      assert.deepEqual(files(physik), [conflictName, 'Kraft.fanote', 'Unter/Energie.fanote'], 'A: converted in the linked folder, the other version beside the linked note, the deleted note not brought back')
      const asideAllein = files(path.join(rootA, '.fanotes', 'linked-leftovers')).find((file) => file.endsWith('Physik/Allein.fanote'))
      assert.ok(asideAllein && sha(path.join(rootA, '.fanotes', 'linked-leftovers', ...asideAllein.split('/'))) === only, 'A: it is set aside, never deleted')
      assert.equal(A.notices[0].setAside.find((item) => item.path === 'Physik/Allein.fanote')?.reason, 'no-twin')
      assert.equal(sha(path.join(physik, conflictName)), twin)
      assert.deepEqual(files(rootA), ['Allgemein/Notiz.fanote'], 'A: nothing in the hidden vault folder')
      assert.equal(A.notices.length, 1)
      await syncOk(A, 'A uploads the conversion')
      await syncOk(B, 'B pulls the conversion')
      await syncOk(A, 'A again')
      await syncOk(B, 'B again')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.fanote', `Physik/${conflictName}`, 'Physik/Kraft.fanote', 'Physik/Unter/Energie.fanote'], 'B: archives for the linked notes and the conflict copy; no legacy duplicate; the deleted note stays deleted')
      assert.equal(await archiveText(path.join(B.root, 'Physik', 'Kraft.fanote')), '# Kraft\n\nF = m a\n', 'B: the linked note under its name, never the twin')
      assert.deepEqual(files(physik), [conflictName, 'Kraft.fanote', 'Unter/Energie.fanote'], 'A: sync deleted nothing in the linked folder')

      // H1: a backup folder that is no run is never "restored": the account stays converted.
      put(rootA, '.fanotes/legacy-backup/0123456789abcdef/.backup-info.json', '{"id":"0123456789abcdef","kind":"undo-archives"}')
      put(rootA, '.fanotes/legacy-backup/0123456789abcdef/Physik/Alt.fanote', 'x')
      await A.controller.refresh()
      assert.equal(await A.controller.restoreBackup('0123456789abcdef'), false)
      assert.match(A.controller.getState().message ?? '', /keiner Umwandlung/u)
      assert.equal((await A.engine.fanoteFormatState()).state, 'converted', 'the server was never asked to revert')

      // An edit on B reaches A in the linked folder, not in the vault folder.
      const edited = await store.core.writeFanote({ kind: 'markdown', title: 'Kraft', created: '2026-12-03T08:00:00.000Z', modified: '2026-12-04T09:00:00.000Z', generator: store.generatorFor('test'), entries: new Map([['note.md', new TextEncoder().encode('# Kraft\n\nF = m a, auf B ergänzt\n')], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
      fs.writeFileSync(path.join(B.root, 'Physik', 'Kraft.fanote'), edited.bytes)
      await syncOk(B, 'B uploads an edit')
      await syncOk(A, 'A pulls it')
      assert.equal(await archiveText(path.join(physik, 'Kraft.fanote')), '# Kraft\n\nF = m a, auf B ergänzt\n', 'A: the edit is in the linked folder')
      assert.deepEqual(files(path.join(rootA, 'Physik')), [], 'A: still nothing in the hidden vault folder')
      A.engine.dispose()
      B.engine.dispose()
    } finally {
      await vite.close()
      httpServer.close()
      console.log = originalLog
    }
  })
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}

const failed = results.filter((value) => !value).length
console.log(`\n${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
console.log('check-fanote-linked: ok')
