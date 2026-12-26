'use strict'

// Settings -> storage: what is offered for deletion is never the only copy of something. Made-up notes in a temp folder.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const store = require('./fanote-store.cjs')
const { catalog, readVersion, recordSnapshot, removeVersions } = require('./fanote-history.cjs')
const { historyFolderName, listAllNoteHistories, recordNoteHistorySnapshot, setLaterApart } = require('./note-history.cjs')
const { createNoteVersions } = require('./note-versions.cjs')
const { createStorageUse } = require('./storage-use.cjs')

const DAY = 24 * 60 * 60 * 1000
const utf8 = (text) => new TextEncoder().encode(text)
const CREATED = '2026-01-01T08:00:00.000Z'

const archive = (created, text, pdf = null) => store.core.writeFanote({
  kind: pdf ? 'pdf' : 'markdown', title: 'T', created, modified: created, generator: store.generatorFor('0.0.0'),
  entries: new Map([...(pdf ? [['document.pdf', utf8(pdf)], ['note.famd', utf8(text)]] : [['note.md', utf8(text)]]), ['preview.pdf', store.placeholderPreviewPdf()]]),
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})

const setUp = async (t) => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanotes-storage-'))
  t.after(() => fsp.rm(base, { recursive: true, force: true }))
  const root = path.join(base, 'vault')
  const work = path.join(base, 'user', 'fanote-work', 'v')
  await fsp.mkdir(root, { recursive: true })
  const archivesOf = async () => (await fsp.readdir(root)).filter((name) => name.endsWith('.fanote'))
  const versions = createNoteVersions({
    root: async () => root, archives: archivesOf, absolute: async (_root, relative) => path.join(root, relative),
    isLoose: async (relative) => fs.existsSync(path.join(root, relative)), mount: async () => null,
  })
  const storage = createStorageUse({ root: async () => root, userData: () => path.join(base, 'user'), workRoot: () => work, archives: async () => (await archivesOf()).map((name) => path.join(root, name)), versions })
  /** Cuts a version of `X.fanote` and gives it an age. */
  const version = async (relative, created, text, days, pdf) => {
    const { bytes, manifest } = await archive(created, text, pdf)
    await recordSnapshot({ root, relative, bytes, manifest, force: true })
    const directory = path.join(root, '.fanotes', 'history', historyFolderName(relative))
    const index = JSON.parse(await fsp.readFile(path.join(directory, 'fanote-index.json'), 'utf8'))
    index.snapshots.at(-1).at = new Date(Date.now() - days * DAY).toISOString()
    await fsp.writeFile(path.join(directory, 'fanote-index.json'), JSON.stringify(index))
    return bytes
  }
  const row = async (id) => (await storage.list()).find((item) => item.id === id)
  /** What is kept, as `path: texts`. */
  const kept = async () => Object.fromEntries(await Promise.all((await catalog(root)).map(async (item) => [item.path, (await Promise.all(item.entries.map(async ({ id }) => Buffer.from((await readVersion(root, item.folder, id)).entries.get('note.md')).toString()))).sort()])))
  return { base, root, work, storage, version, versions, row, kept }
}

test('history: old versions of a note that is there go, the newest and those of a deleted note stay', async (t) => {
  const { root, storage, version, row } = await setUp(t)
  await version('A.fanote', CREATED, 'eins', 300)
  await version('A.fanote', CREATED, 'zwei', 200)
  await fsp.writeFile(path.join(root, 'A.fanote'), await version('A.fanote', CREATED, 'drei', 10))
  await version('Weg.fanote', '2026-02-01T08:00:00.000Z', 'nur noch hier', 300)
  await version('Weg.fanote', '2026-02-01T08:00:00.000Z', 'auch nur hier', 200)
  await fsp.writeFile(path.join(root, 'Alt.md'), 'x')
  for (const [name, days] of [['Alt.md', 300], ['Alt.md', 200], ['Fort.md', 300], ['Fort.md', 200]]) await recordNoteHistorySnapshot(root, name, `Text ${days}`, { force: true, now: Date.now() - days * DAY })

  const offered = await row('history')
  assert.equal(offered.count, 2, 'two of A; whose text versions they are cannot be proven')
  assert.ok(offered.free > 0 && offered.free < offered.bytes)
  assert.equal((await storage.free('history', offered.before)).bytes, offered.free, 'as much as was said')
  const folders = Object.fromEntries((await catalog(root)).map((item) => [item.path, item.entries.length]))
  assert.deepEqual(folders, { 'A.fanote': 1, 'Weg.fanote': 2 })
  const texts = Object.fromEntries((await listAllNoteHistories(root)).map((item) => [item.path, item.snapshots.length]))
  assert.deepEqual(texts, { 'Alt.md': 2, 'Fort.md': 2 })
  assert.equal((await row('history')).free, 0)
  assert.equal((await storage.free('history', Date.now() + DAY)).bytes, 0, 'a caller cannot ask for younger ones')
})

const OTHER = '2026-03-01T08:00:00.000Z'

test('history: another note that took the name of a deleted one frees nothing of it', async (t) => {
  const { root, storage, version, row, kept } = await setUp(t)
  await version('X.fanote', CREATED, 'A eins', 300)
  await version('X.fanote', CREATED, 'A zwei', 250)
  await version('X.fanote', OTHER, 'B eins', 200)
  await fsp.writeFile(path.join(root, 'X.fanote'), await version('X.fanote', OTHER, 'B zwei', 150))
  const offered = await row('history')
  assert.equal(offered.count, 1, 'only the older one of B')
  assert.equal((await storage.free('history', offered.before)).bytes, offered.free)
  assert.deepEqual(await kept(), { 'X.fanote': ['A eins', 'A zwei', 'B zwei'] })
})

test('history: a note that has another name now keeps every version, also the newest under its old name', async (t) => {
  const { root, storage, version, row, kept } = await setUp(t)
  await version('X.fanote', CREATED, 'A eins', 300)
  await version('X.fanote', CREATED, 'A zwei', 250)
  await fsp.writeFile(path.join(root, 'Y.fanote'), (await archive(CREATED, 'A jetzt')).bytes)
  await fsp.writeFile(path.join(root, 'X.fanote'), await version('X.fanote', OTHER, 'B eins', 200))
  assert.equal((await row('history')).free, 0)
  assert.equal((await storage.free('history', Date.now())).bytes, 0)
  assert.deepEqual(await kept(), { 'X.fanote': ['A eins', 'A zwei', 'B eins'] })
})

test('history: a date nobody can read, or one that two notes have, proves nothing', async (t) => {
  const { root, version, row } = await setUp(t)
  await version('Unlesbar.fanote', 'irgendwann', 'eins', 300)
  await fsp.writeFile(path.join(root, 'Unlesbar.fanote'), await version('Unlesbar.fanote', 'irgendwann', 'zwei', 200))
  await version('Doppelt.fanote', CREATED, 'eins', 300)
  await fsp.writeFile(path.join(root, 'Doppelt.fanote'), await version('Doppelt.fanote', CREATED, 'zwei', 200))
  await fsp.writeFile(path.join(root, 'Doppelt 2.fanote'), (await archive(CREATED, 'zwei')).bytes)
  assert.equal((await row('history')).count, 0)
})

test('history: another note that comes to the path after the list, or right before the deletion, stops it', async (t) => {
  const { root, storage, version, versions, row, kept } = await setUp(t)
  await version('X.fanote', CREATED, 'A eins', 300)
  await fsp.writeFile(path.join(root, 'X.fanote'), await version('X.fanote', CREATED, 'A zwei', 200))
  const offered = await row('history')
  assert.equal(offered.count, 1)
  const [found] = await versions.oldOnes(offered.before)
  await fsp.writeFile(path.join(root, 'X.fanote'), (await archive(OTHER, 'B')).bytes)
  assert.deepEqual(await removeVersions(root, found.folder, found.entries.map(({ id }) => id), found.isStill), [], 'asked again right before')
  assert.equal((await storage.free('history', offered.before)).bytes, 0, 'and after the list')
  await fsp.rm(path.join(root, 'X.fanote'))
  assert.equal(await found.isStill(), false, 'a note that is gone')
  assert.deepEqual(await kept(), { 'X.fanote': ['A eins', 'A zwei'] })
})

test('history: a PDF that a kept version needs is handed on', async (t) => {
  const { root, storage, version, row } = await setUp(t)
  const pdf = '%PDF-1.4 '.repeat(500)
  await version('Blatt.fanote', CREATED, 'a', 300, pdf)
  await fsp.writeFile(path.join(root, 'Blatt.fanote'), await version('Blatt.fanote', CREATED, 'b', 200, pdf))
  await storage.free('history', (await row('history')).before)
  const [folder] = await catalog(root)
  assert.equal(folder.entries.length, 1)
  const { entries } = await readVersion(root, folder.folder, folder.entries[0].id)
  assert.equal(Buffer.from(entries.get('document.pdf')).toString(), pdf)
})

test('copies set aside: only one whose whole content is in a note goes', async (t) => {
  const { root, work, storage, row } = await setUp(t)
  await fsp.writeFile(path.join(root, 'A.fanote'), (await archive(CREATED, 'steht in der Notiz')).bytes)
  const keep = async (name, files) => {
    for (const [file, text] of Object.entries(files)) {
      await fsp.mkdir(path.dirname(path.join(work, 'kept', name, file)), { recursive: true })
      await fsp.writeFile(path.join(work, 'kept', name, file), text)
    }
  }
  await keep('doppelt', { 'session.json': '{', 'entries/note.md': 'steht in der Notiz', 'entries/preview.pdf': 'alt', 'base/note.md': 'davor' })
  await keep('einzig', { 'session.json': '{', 'entries/note.md': 'steht in der Notiz', 'entries/note.famd': 'Striche, die sonst nirgends sind' })
  await keep('fremd', { 'entries/note.md': 'steht in der Notiz', 'etwas.bin': 'unbekannt' })
  await keep('leer', { 'session.json': '{' })
  assert.equal((await row('kept')).count, 1)
  await storage.free('kept')
  assert.deepEqual((await fsp.readdir(path.join(work, 'kept'))).sort(), ['einzig', 'fremd', 'leer'])
})

test('copies set aside: a note whose bytes are damaged does not count as the other copy', async (t) => {
  const { root, work, row } = await setUp(t)
  const text = 'Zeile mit Inhalt '.repeat(200)
  const { bytes } = await archive(CREATED, text)
  const { dataOffset, compressedSize } = store.core.readZipDirectory(bytes).byName.get('note.md')
  const broken = Buffer.from(bytes)
  for (let at = 0; at < compressedSize; at += 1) broken[dataOffset + at] ^= 0xff
  await fsp.writeFile(path.join(root, 'A.fanote'), broken)
  await fsp.mkdir(path.join(work, 'kept', 'k', 'entries'), { recursive: true })
  await fsp.writeFile(path.join(work, 'kept', 'k', 'entries', 'note.md'), text)
  const offered = await row('kept')
  assert.ok(offered.bytes > 0)
  assert.equal(offered.free, 0)
})

test('the import tool goes whole; what belongs to notes is only shown', async (t) => {
  const { base, root, storage, row } = await setUp(t)
  await fsp.mkdir(path.join(base, 'user', 'tool-cache', 'onenote', 'v1'), { recursive: true })
  await fsp.writeFile(path.join(base, 'user', 'tool-cache', 'onenote', 'v1', 'tool'), 'x'.repeat(5000))
  await fsp.mkdir(path.join(root, '.fanotes', 'worksheets'), { recursive: true })
  await fsp.writeFile(path.join(root, '.fanotes', 'worksheets', 'a.png'), 'x')
  assert.equal((await row('onenote')).free, 5000)
  assert.equal((await storage.free('onenote')).bytes, 5000)
  assert.equal(await row('onenote'), undefined)
  assert.equal((await row('worksheets')).free, 0)
  await assert.rejects(storage.free('worksheets'))
  await assert.rejects(storage.free('backups'))
})

test('text versions are never offered and never go: of a gone note, of one that had the name before, of the note itself, set apart', async (t) => {
  const { root, storage, version, row } = await setUp(t)
  const early = '2025-01-01T08:00:00.000Z'
  const text = (relative, days, noteCreated) => recordNoteHistorySnapshot(root, relative, `${relative} ${days} ${noteCreated}`, { now: Date.now() - days * DAY, force: true, noteCreated })
  for (const [relative, created] of [['Weg.md', early], ['Weg.md', undefined], ['A.md', early], ['A.md', undefined], ['A.md', CREATED]]) for (const days of [300, 200]) await text(relative, days, created)
  await setLaterApart(root, 'Weg.md', (await listAllNoteHistories(root)).find((item) => item.path === 'Weg.md').snapshots.slice(0, 2).map(({ id }) => id))
  // Archive versions of the same two names: of these, only the older one of the note that is there may go.
  await version('Weg.fanote', early, 'weg', 300)
  await version('A.fanote', early, 'früher', 300)
  await version('A.fanote', CREATED, 'eins', 200)
  await fsp.writeFile(path.join(root, 'A.fanote'), await version('A.fanote', CREATED, 'zwei', 100))
  const files = async () => {
    const names = (await fsp.readdir(path.join(root, '.fanotes', 'history'), { recursive: true })).filter((name) => /\.(?:md|famd)$|(?:^|\/)index\.json$/u.test(name.split(path.sep).join('/'))).sort()
    return Promise.all(names.map(async (name) => [name, await fsp.readFile(path.join(root, '.fanotes', 'history', name), 'utf8')]))
  }
  const before = await files()
  assert.equal(before.filter(([name]) => name.endsWith('.md')).length, 10)
  assert.equal((await row('history')).count, 1)
  for (const id of ['history', 'kept', 'onenote']) await storage.free(id, Date.now())
  assert.deepEqual(await files(), before)
  assert.equal((await row('history')).count, 0)
  assert.equal((await catalog(root)).flatMap((item) => item.entries).length, 3)
})
