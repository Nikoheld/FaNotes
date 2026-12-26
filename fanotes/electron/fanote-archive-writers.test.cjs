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
const { createSyncHost, syncedNoteDates, vaultIdOf } = require('./sync.cjs')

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

// Another device renamed or trashed a note and made a new one with its name: the sync puts that one in the place of ours.
const LATER = '2026-12-05T08:00:00.000Z'
const noteOf = async (entries, created = AT) => (await store.core.writeFanote({ kind: 'markdown', title: 'Notiz', created, modified: created, generator: store.generatorFor('1'), entries: Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)])) })).bytes
const entriesOf = async (file) => Object.fromEntries([...await (await store.readFanoteFile(file)).archive.readAll()].filter(([name]) => name !== 'preview.pdf').map(([name, data]) => [name, Buffer.from(data).toString('utf8')]))
const copiesIn = (root) => fs.readdirSync(root).filter((name) => /\(Konflikt/u.test(name)).map((name) => path.join(root, name))
/** Opens `name`, writes `edits` into its working copy and then replaces the archive on the disk by `theirs`. */
const replacedWhileOpen = async (t, name, edits, theirs) => {
  const { root, vault } = await setup(t)
  const file = path.join(root, `${name}.fanote`)
  fs.writeFileSync(file, await noteOf({ 'note.md': 'alter Text' }))
  const sessions = vault.sessions(root)
  const session = await sessions.open(file)
  for (const [entry, text] of Object.entries(edits)) await sessions.saveEntry(file, entry, async () => { fs.mkdirSync(path.dirname(sessions.entryPath(session, entry)), { recursive: true }); fs.writeFileSync(sessions.entryPath(session, entry), text) })
  fs.writeFileSync(`${file}.neu`, theirs)
  fs.renameSync(`${file}.neu`, file)
  return { root, file, sessions, vault }
}

test('what was added to a note is not packed into another note that took its place', async (t) => {
  const { root, file, sessions } = await replacedWhileOpen(t, 'Notiz', { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'ganz andere Notiz' }, LATER))
  await sessions.pack(file)
  assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz' })
  const copies = copiesIn(root)
  assert.equal(copies.length, 1)
  assert.deepEqual(await entriesOf(copies[0]), { 'assets/bild.txt': 'nur hier', 'note.md': 'alter Text' })
  assert.equal(fs.readFileSync(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'ganz andere Notiz')
  await sessions.pack(file)
  assert.equal(copiesIn(root).length, 1)
})

test('the same for a working copy that was left over after a crash', async (t) => {
  const { root, file, sessions } = await replacedWhileOpen(t, 'Notiz', { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'ganz andere Notiz' }, LATER))
  const other = new sessions.constructor({ workRoot: sessions.workRoot, appVersion: '1', deviceName: () => 'Test', timings: { tickMs: 1_000_000 } })
  await other.recoverAll()
  assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz' })
  assert.deepEqual(await Promise.all(copiesIn(root).map(entriesOf)), [{ 'assets/bild.txt': 'nur hier', 'note.md': 'alter Text' }])
})

for (const [what, name, created] of [['a newer version of the same note', 'Notiz', AT], ['the task list, made on two devices,', 'Hausaufgaben', LATER], ['a date nobody can read', 'Notiz', 'irgendwann']]) {
  test(`${what} still takes in what was added here`, async (t) => {
    const { root, file, sessions } = await replacedWhileOpen(t, name, { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'neuer Text' }, created))
    await sessions.pack(file)
    assert.deepEqual(await entriesOf(file), { 'assets/bild.txt': 'nur hier', 'note.md': 'neuer Text' })
    assert.deepEqual(copiesIn(root), [])
  })
}

/** What the sync state says of the note (engine.ts, `noteDates`). */
const recordDates = ({ root, vault }, record) => {
  const [relative, folder] = ['Notiz.fanote', path.join(path.dirname(root), 'user')]
  fs.mkdirSync(path.join(folder, 'sync'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'sync', `state-${vaultIdOf(root)}.json`), JSON.stringify({ version: 1, files: { [relative]: record } }))
  vault.options.recordedDates = (at, archivePath) => syncedNoteDates(folder, at, path.relative(at, archivePath))
}
const EARLIER = '2026-11-01T08:00:00.000Z'
test('an older note that took the place is another note too', async (t) => {
  const { root, file, sessions } = await replacedWhileOpen(t, 'Notiz', { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'ganz andere Notiz' }, EARLIER))
  await sessions.pack(file)
  assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz' })
  assert.deepEqual(await Promise.all(copiesIn(root).map(entriesOf)), [{ 'assets/bild.txt': 'nur hier', 'note.md': 'alter Text' }])
})
for (const [word, common] of [['earlier', EARLIER], ['later', LATER]]) for (const [when, record] of [['before', { created: AT, dates: [common, AT] }], ['after', { created: common, dates: [common, AT] }]]) {
  test(`a note converted twice: the server's archive with the ${word} common date is the same note, state written ${when} the pull`, async (t) => {
    const at = await replacedWhileOpen(t, 'Notiz', { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'neuer Text' }, common))
    recordDates(at, record)
    await at.sessions.pack(at.file)
    assert.deepEqual(await entriesOf(at.file), { 'assets/bild.txt': 'nur hier', 'note.md': 'neuer Text' })
    assert.deepEqual(copiesIn(at.root), [])
  })
}
test('the record of another note does not make the two one', async (t) => {
  const at = await replacedWhileOpen(t, 'Notiz', { 'assets/bild.txt': 'nur hier' }, await noteOf({ 'note.md': 'ganz andere Notiz' }, EARLIER))
  recordDates(at, { created: EARLIER })
  await at.sessions.pack(at.file)
  assert.deepEqual(await entriesOf(at.file), { 'note.md': 'ganz andere Notiz' })
  assert.equal(copiesIn(at.root).length, 1)
})
// The cases the sync and the tablet use: here `local` is the open copy and `remote` the archive that comes in its place.
test('the shared cases of another note under one name', async (t) => {
  const shared = JSON.parse(fs.readFileSync(path.join(__dirname, '../scripts/fixtures/fanote-note-dates-cases.json'), 'utf8'))
  const { root, file, vault } = await setup(t)
  const sessions = vault.sessions(root)
  const list = path.join(root, 'Kalender.fanote')
  const dateOf = (base64) => store.core.openFanote(new Uint8Array(Buffer.from(base64, 'base64'))).manifest.created
  let checked = 0
  for (const item of shared.filter(({ remote }) => remote)) {
    const dates = [item.baseCreated, ...(item.localCreated ? [item.localCreated] : [])]
    const [mine, theirs] = [dateOf(item.local), dateOf(item.remote)]
    // Refused for the date of `local` itself: that is not what a working copy is asked.
    if (!item.merged && store.core.isAnotherNote(mine, dates)) continue
    vault.options.recordedDates = async () => dates
    const session = { archivePath: item.managed ? list : file, manifest: { created: mine } }
    assert.equal(await sessions.replacedByAnother(session, { sha256: String(checked), archive: { manifest: { created: theirs } } }), !item.merged, item.name)
    checked += 1
  }
  assert.ok(checked >= 20, String(checked))
})

test('a copy that was saved without an edit follows the other note without a conflict copy', async (t) => {
  const { root, file, sessions } = await replacedWhileOpen(t, 'Notiz', { 'note.md': 'alter Text' }, await noteOf({ 'note.md': 'ganz andere Notiz' }, LATER))
  await sessions.pack(file)
  assert.equal(fs.readFileSync(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'ganz andere Notiz')
  assert.deepEqual(copiesIn(root), [])
})

// The same with the note open in the window (FanoteSessions.waitsForWindow): what the window still has goes into the old note.
const openInWindow = async (t, edits = {}) => {
  let call = null
  const told = []
  const at = await replacedWhileOpen(t, 'Notiz', edits, await noteOf({ 'note.md': 'ganz andere Notiz' }, LATER))
  const { root, file, sessions, vault } = at
  Object.assign(vault.options, { onReplaced: (event) => told.push(event) })
  sessions.windowCall = () => call
  vault.setWindowNotes(root, [file])
  const inWork = () => fs.readFileSync(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8')
  const save = (number, name, text) => {
    call = number
    const saved = sessions.saveEntry(file, name, async () => fs.writeFileSync(sessions.entryPath(sessions.get(file), name), text))
    call = null
    return saved
  }
  const shows = (number) => { call = number; vault.showsReplacement(root, file); call = null }
  return { ...at, told, inWork, save, shows }
}

for (const [what, edits] of [['an unedited', {}], ['an edited', { 'note.md': 'alter Text, bearbeitet' }]]) {
  test(`${what} note stays in its working copy until the window has saved into it`, async (t) => {
    const { root, file, sessions, vault, told, inWork, save, shows } = await openInWindow(t, edits)
    await vault.archiveChanged(root, file)
    await sessions.pack(file)
    await sessions.tick()
    assert.equal(told.length, 1)
    assert.equal(inWork(), edits['note.md'] ?? 'alter Text')
    assert.deepEqual(copiesIn(root), [])
    await assert.rejects(sessions.flush(file, 'structure'), /andere Notiz/u, 'no rename or share meanwhile')
    await save(1, 'note.md', 'zuletzt getippt')
    await save(2, 'note.famd', 'Striche')
    const result = await vault.takeReplacement(root, file)
    assert.equal(result.taken, true)
    assert.deepEqual(copiesIn(root), [result.conflictPath])
    assert.deepEqual(await entriesOf(result.conflictPath), { 'note.famd': 'Striche', 'note.md': 'zuletzt getippt' })
    assert.equal(inWork(), 'ganz andere Notiz')
    // Saves that set out with the old note, also one that comes in after the window shows the new one.
    await assert.rejects(save(3, 'note.md', 'zu spät'), /NOTE_STALE/u)
    shows(5)
    await assert.rejects(save(4, 'note.famd', 'zu spät'), /NOTE_STALE/u)
    await save(6, 'note.md', 'ganz andere Notiz, bearbeitet')
    await sessions.pack(file)
    assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz, bearbeitet' })
    assert.equal(copiesIn(root).length, 1)
  })
}

test('nothing unsaved: the new note is taken without a conflict copy', async (t) => {
  const { root, file, vault, inWork } = await openInWindow(t)
  await vault.archiveChanged(root, file)
  assert.deepEqual(await vault.takeReplacement(root, file), { taken: true })
  assert.equal(inWork(), 'ganz andere Notiz')
  assert.deepEqual(copiesIn(root), [])
})

test('when the conflict copy cannot be written the working copy stays the old note', async (t) => {
  const { root, file, sessions, vault, inWork } = await openInWindow(t, { 'note.md': 'nur hier' })
  await vault.archiveChanged(root, file)
  const write = sessions.writeConflictCopy
  sessions.writeConflictCopy = async () => { throw new Error('ENOSPC') }
  await assert.rejects(vault.takeReplacement(root, file), /ENOSPC/u)
  assert.equal(inWork(), 'nur hier')
  assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz' })
  sessions.writeConflictCopy = write
  const { conflictPath } = await vault.takeReplacement(root, file)
  assert.deepEqual(await entriesOf(conflictPath), { 'note.md': 'nur hier' })
})

test('a crash before the window took the new note: the start keeps the old one as a conflict copy', async (t) => {
  const { root, file, sessions, vault, save } = await openInWindow(t)
  await vault.archiveChanged(root, file)
  await save(1, 'note.md', 'vor dem Absturz')
  const other = new sessions.constructor({ workRoot: sessions.workRoot, appVersion: '1', deviceName: () => 'Test', timings: { tickMs: 1_000_000 } })
  await other.recoverAll()
  assert.deepEqual(await entriesOf(file), { 'note.md': 'ganz andere Notiz' })
  assert.deepEqual(await Promise.all(copiesIn(root).map(entriesOf)), [{ 'note.md': 'vor dem Absturz' }])
})

test('deleted first, then another note of that name: the open one still gets what the window has', async (t) => {
  const { root, file, vault, told, save } = await openInWindow(t)
  const theirs = fs.readFileSync(file)
  fs.rmSync(file)
  assert.equal((await vault.archiveChanged(root, file)).action, 'gone')
  await vault.sessions(root).tick()
  assert.equal(fs.existsSync(file), false, 'nothing brings the deleted note back')
  fs.writeFileSync(file, theirs)
  await vault.archiveChanged(root, file)
  assert.equal(told.length, 1)
  await save(1, 'note.md', 'noch getippt')
  const { conflictPath } = await vault.takeReplacement(root, file)
  assert.deepEqual(await entriesOf(conflictPath), { 'note.md': 'noch getippt' })
})

test('a note that the app makes anew at the path of a deleted one is that note at once', async (t) => {
  const { root, file, vault, told, sessions } = await openInWindow(t)
  const theirs = fs.readFileSync(file)
  fs.rmSync(file)
  await vault.archiveChanged(root, file)
  await vault.startAnew(root, file)
  fs.writeFileSync(file, theirs)
  const session = await sessions.open(file)
  assert.equal(fs.readFileSync(sessions.entryPath(session, 'note.md'), 'utf8'), 'ganz andere Notiz')
  assert.equal(told.length, 0)
})

test('a tab nobody has touched for long keeps its working copy: another note is still seen as another one', async (t) => {
  const { root, file, vault, told, sessions, save } = await openInWindow(t)
  const theirs = fs.readFileSync(file)
  fs.writeFileSync(file, await noteOf({ 'note.md': 'alter Text' }))
  await vault.archiveChanged(root, file)
  sessions.now = () => Date.now() + 60 * 60_000
  await sessions.tick()
  assert.ok(sessions.get(file))
  fs.writeFileSync(file, theirs)
  await save(1, 'note.md', 'nach langer Zeit getippt')
  await sessions.pack(file)
  assert.equal(told.length, 1)
  const { conflictPath } = await vault.takeReplacement(root, file)
  assert.deepEqual(await entriesOf(conflictPath), { 'note.md': 'nach langer Zeit getippt' })
  vault.setWindowNotes(root, [])
  sessions.now = () => Date.now() + 200 * 60_000
  await sessions.tick()
  sessions.now = () => Date.now() + 201 * 60_000
  await sessions.tick()
  assert.equal(sessions.get(file), null, 'without a tab it is closed')
})

// The window takes the new note and never says that it shows it.
const takenNotShown = async (t) => {
  const at = await openInWindow(t)
  await at.vault.archiveChanged(at.root, at.file)
  await at.save(1, 'note.md', 'alter Text, bearbeitet')
  const { conflictPath } = await at.vault.takeReplacement(at.root, at.file)
  assert.deepEqual(await entriesOf(conflictPath), { 'note.md': 'alter Text, bearbeitet' })
  await assert.rejects(at.save(2, 'note.md', 'alt'), /NOTE_STALE/u)
  return at
}

test('the window reloads or crashes after the new note was taken: the new window can write into it', async (t) => {
  const { vault, save, inWork, root, file } = await takenNotShown(t)
  await vault.windowStartsAnew(10)
  await assert.rejects(save(9, 'note.md', 'noch vom alten Fenster'), /NOTE_STALE/u)
  await save(11, 'note.md', 'neu bearbeitet')
  vault.setWindowNotes(root, [file])
  await save(12, 'note.md', 'neu bearbeitet, weiter')
  assert.equal(inWork(), 'neu bearbeitet, weiter')
  assert.equal(copiesIn(root).length, 1)
})

test('the window reloads or crashes before it took the new note: what it had saved is in a copy, the new window reads the new note', async (t) => {
  const { root, file, sessions, vault, told, save, inWork } = await openInWindow(t)
  await vault.archiveChanged(root, file)
  await save(1, 'note.md', 'vor dem Absturz')
  const anew = vault.windowStartsAnew(10)
  const late = save(2, 'note.md', 'noch vom alten Fenster')
  await anew
  await assert.rejects(late, /NOTE_STALE/u)
  assert.deepEqual(await Promise.all(copiesIn(root).map(entriesOf)), [{ 'note.md': 'vor dem Absturz' }])
  assert.equal(inWork(), 'ganz andere Notiz')
  vault.setWindowNotes(root, [file])
  await save(11, 'note.md', 'neu bearbeitet')
  await sessions.pack(file)
  assert.deepEqual(await entriesOf(file), { 'note.md': 'neu bearbeitet' })
  assert.equal(told.length, 1)
})

test('a window that was not listening yet, or failed while it loaded the new note, is told again until it shows it', async (t) => {
  const { root, file, sessions, vault, told, shows, save } = await openInWindow(t)
  const at = Date.now()
  let after = 0
  sessions.now = () => at + after
  await vault.archiveChanged(root, file)
  for (after of [1_000, 6_000]) await sessions.tick()
  assert.equal(told.length, 2, 'not taken yet')
  await vault.takeReplacement(root, file)
  for (after of [7_000, 12_000, 13_000, 18_000]) await sessions.tick()
  assert.equal(told.length, 4, 'taken, not shown')
  assert.deepEqual(await vault.takeReplacement(root, file), { taken: true })
  shows(5)
  for (after of [24_000, 30_000]) await sessions.tick()
  assert.equal(told.length, 4, 'shown')
  assert.deepEqual(await vault.takeReplacement(root, file), { taken: true, current: true })
  await save(6, 'note.md', 'neu bearbeitet')
})

test('it is told by the path the old note had, also when the new one is of another kind', async (t) => {
  const { root, file, sessions, vault, told } = await openInWindow(t)
  const { bytes } = await store.core.writeFanote({ kind: 'famd', title: 'Notiz', created: LATER, modified: LATER, generator: store.generatorFor('1'), entries: { 'note.famd': new TextEncoder().encode('Seite'), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  fs.writeFileSync(file, bytes)
  await vault.archiveChanged(root, file)
  await vault.takeReplacement(root, file)
  sessions.now = () => Date.now() + 60_000
  await sessions.tick()
  assert.deepEqual(told.map(({ kind }) => kind), ['markdown', 'markdown'])
  assert.equal(sessions.get(file).manifest.kind, 'famd')
})

test('the tab is closed and the note opened again: the new tab can write, a late save of the old one cannot', async (t) => {
  const { root, file, vault, save, inWork } = await takenNotShown(t)
  vault.setWindowNotes(root, [])
  await assert.rejects(save(3, 'note.md', 'beim Schliessen'), /NOTE_STALE/u)
  const sessions = vault.sessions(root)
  sessions.windowCall = () => 4
  vault.setWindowNotes(root, [file])
  await save(5, 'note.md', 'neu bearbeitet')
  assert.equal(inWork(), 'neu bearbeitet')
})

test('the tab is closed and stays closed: after a moment the app can write into the note again', async (t) => {
  const { root, file, sessions, vault, save, inWork } = await takenNotShown(t)
  vault.setWindowNotes(root, [])
  await sessions.tick()
  await assert.rejects(save(3, 'note.md', 'beim Schliessen'), /NOTE_STALE/u)
  sessions.now = () => Date.now() + 6_000
  await sessions.tick()
  await save(4, 'note.md', 'von der App ergänzt')
  assert.equal(inWork(), 'von der App ergänzt')
})

test('the same note changed elsewhere never waits for the window', async (t) => {
  const { root, file, vault, told, sessions } = await openInWindow(t)
  fs.writeFileSync(file, await noteOf({ 'note.md': 'vom Tablet' }))
  await vault.archiveChanged(root, file)
  assert.equal(told.length, 0)
  assert.equal(fs.readFileSync(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'vom Tablet')
})

// A preview is rendered beside everything else and then packed into the archive. Is the note deleted meanwhile (another
// device, a file manager), that is no reason to write it again: it would come back on every device.
/** Starts the preview of an unchanged note and runs `meanwhile` when it is rendered, before it is packed. */
const previewWhile = async (t, name, meanwhile, inWindow = false) => {
  const { root, vault, sync } = await setup(t)
  const file = path.join(root, `${name}.fanote`)
  const bytes = await noteOf({ 'note.md': 'alter Text' })
  fs.writeFileSync(file, bytes)
  const sessions = vault.sessions(root)
  await sessions.open(file)
  if (inWindow) vault.setWindowNotes(root, [file])
  const packed = []
  sessions.onPacked = (info) => packed.push(info.reason)
  sessions.renderPreview = async () => { await meanwhile({ file, sync, sessions, root, vault, bytes }); return Buffer.from('%PDF-1.4 neu') }
  sessions.startPreview(sessions.get(file))
  await sessions.previewWork
  return { file, sessions, packed, root, vault }
}
const byHand = async ({ file }) => fs.rmSync(file)

for (const [name, what] of [['Hausaufgaben', 'the task list'], ['Kalender', 'the calendar'], ['Notiz', 'a note without a tab']]) {
  test(`${what}, deleted while its preview is made, stays deleted`, async (t) => {
    const { file, packed, root, vault, sessions } = await previewWhile(t, name, byHand)
    assert.equal(fs.existsSync(file), false)
    assert.deepEqual(packed, [])
    await vault.archiveChanged(root, file)
    assert.equal(sessions.get(file), null, 'its working copy goes')
  })

  test(`${what}, deleted by the sync while the pack of its preview waits for its turn, stays deleted`, async (t) => {
    let removing
    const { file } = await previewWhile(t, name, async ({ sync, bytes }) => {
      // The pack is asked for while the sync has the file in its hands (trash of the desktop).
      removing = sync.remove(`${name}.fanote`, undefined, { sha256: hashOf(bytes) })
    })
    await removing
    assert.equal(fs.existsSync(file), false)
  })
}

test('a preview that nothing disturbs is packed', async (t) => {
  const { file, packed } = await previewWhile(t, 'Hausaufgaben', async () => undefined)
  assert.deepEqual(packed, ['preview'])
  assert.equal(await textOf(file), 'alter Text')
})

test('what was typed into a note that is deleted while its preview is made is not lost', async (t) => {
  const { file, sessions } = await previewWhile(t, 'Hausaufgaben', async ({ file: at, sessions: held }) => {
    // Written past the session: only a look at the files tells.
    fs.writeFileSync(held.entryPath(held.get(at), 'note.md'), 'eben getippt')
    fs.rmSync(at)
  })
  await sessions.pack(file)
  assert.equal(await textOf(file), 'eben getippt')
})

test('a version from elsewhere that the pack takes in is told to the window, like one that is reloaded', async (t) => {
  const reloaded = []
  const { file, sessions } = await previewWhile(t, 'Hausaufgaben', async ({ file: at, sessions: held }) => {
    held.onReloaded = (info) => reloaded.push(info)
    fs.writeFileSync(`${at}.neu`, await noteOf({ 'note.md': 'von einem anderen Programm' }))
    fs.renameSync(`${at}.neu`, at)
  })
  assert.equal(fs.readFileSync(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'von einem anderen Programm')
  assert.deepEqual(reloaded.map((info) => [info.archivePath, info.kind, info.entries]), [[file, 'markdown', ['note.md']]])
})

test('a pack that takes nothing in tells the window nothing', async (t) => {
  const reloaded = []
  await previewWhile(t, 'Hausaufgaben', async ({ sessions: held }) => { held.onReloaded = (info) => reloaded.push(info) })
  assert.deepEqual(reloaded, [])
})

// Only a note nobody edited stays away. An edit whose archive is missing is the only copy of it.
for (const restart of [false, true]) {
  test(`an edit that could not be packed (full disk) is written although its archive is gone${restart ? ', also after a restart' : ''}`, async (t) => {
    const { root, vault } = await setup(t)
    const file = path.join(root, 'Hausaufgaben.fanote')
    fs.writeFileSync(file, await noteOf({ 'note.md': 'alter Text' }))
    const sessions = vault.sessions(root)
    const session = await sessions.open(file)
    await sessions.saveEntry(file, 'note.md', async () => { fs.writeFileSync(sessions.entryPath(session, 'note.md'), 'nur hier') })
    const write = store.writeFanoteFile
    store.writeFanoteFile = async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) }
    try { await assert.rejects(sessions.pack(file), /no space/u) } finally { store.writeFanoteFile = write }
    fs.rmSync(file)
    if (restart) await new sessions.constructor({ workRoot: sessions.workRoot, appVersion: '1', deviceName: () => 'Test', timings: { tickMs: 1_000_000 } }).recoverAll()
    else await sessions.pack(file)
    assert.equal(await textOf(file), 'nur hier')
    assert.deepEqual(copiesIn(root), [])
  })
}

test('the same for a crash right after the save, before anything was marked as edited', async (t) => {
  const { root, vault } = await setup(t)
  const file = path.join(root, 'Kalender.fanote')
  fs.writeFileSync(file, await noteOf({ 'note.md': 'alter Text' }))
  const sessions = vault.sessions(root)
  const session = await sessions.open(file)
  fs.writeFileSync(sessions.entryPath(session, 'note.md'), 'vor dem Absturz')
  fs.rmSync(file)
  await new sessions.constructor({ workRoot: sessions.workRoot, appVersion: '1', deviceName: () => 'Test', timings: { tickMs: 1_000_000 } }).recoverAll()
  assert.equal(await textOf(file), 'vor dem Absturz')
})
