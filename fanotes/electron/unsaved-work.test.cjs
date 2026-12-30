'use strict'

// Work that could not be saved at a close: capture of failed writes, the store in the profile, putting it back, and the
// copy in a folder of the user's choice. The whole way through the real app is scripts/check-quit-save-failed.mjs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { APART, batchIsSettled, createUnsavedStore, createWriteCapture, digest, exportBatch, failureReason, isLaterInk, isSavedInk, joinSidePages, restoreBatch } = require('./unsaved-work.cjs')
const { createInkVersions } = require('./ink-versions.cjs')
const beta8 = require('../scripts/fixtures/unsaved-work-beta8.cjs')

const temporary = (t) => {
  const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-unsaved-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}
const failure = (code) => Object.assign(new Error(`${code}: failed`), { code })
const text = (notePath, content, base, extra = {}) => ({ kind: 'text', key: `text\0${notePath}`, path: notePath, data: { content }, ...(base !== undefined ? { base } : {}), ...extra })
const ink = (notePath, stamp, base) => ({ kind: 'ink', key: `ink\0${notePath}`, path: notePath, data: { id: 'ink-1', title: 'T', drawingJson: JSON.stringify({ updatedAt: stamp, strokes: [1] }) }, ...(base !== undefined ? { base } : {}) })

/** The same page with what was known of the note it was drawn on, whose text was `words`. */
const drawnOn = (item, words) => ({ ...item, data: { ...item.data, madeOn: proseFacts(words) } })
/** A vault in memory with the handlers a restore uses. */
const { parseFamd, serializeFamd } = require('./famd.cjs')
const { proseFacts } = require('./ink-identity.cjs')
const { composeSidePages, readSidePages } = require('./side-pages-save.cjs')
const { isUnreadableSidePages, judgeSidePages } = require('./sidePagesMerge.mjs')
const fakeVault = (files = {}, { readOnly = [] } = {}) => {
  const vault = { files: { ...files }, ink: {}, side: {}, fields: [], worksheets: {} }
  const io = {
    copyName: (stem) => `${stem} (wiederhergestellt)`,
    noteFacts: async (notePath) => (notePath in vault.files ? proseFacts(vault.files[notePath]) : null),
    noteExists: async (notePath) => notePath in vault.files,
    readText: async (notePath) => { if (!(notePath in vault.files)) throw failure('ENOENT'); return vault.files[notePath] },
    writeText: async (notePath, content) => { if (readOnly.includes(notePath)) throw failure('EACCES'); vault.files[notePath] = content },
    readInk: async (notePath) => vault.ink[notePath] ?? null,
    saveInk: async (payload) => { vault.ink[payload.noteRelativePath] = { id: payload.id, updatedAt: JSON.parse(payload.drawingJson).updatedAt }; return { id: payload.id } },
    readInkRecord: async () => ({ title: 'T', drawingJson: JSON.stringify({ updatedAt: '2026-01-01T00:00:00.000Z', strokes: ['old'] }) }),
    readSidePages: async (notePath) => vault.side[notePath] ?? null,
    writeSidePages: async (notePath, source, known) => { vault.side[notePath] = known === undefined ? source : composeSidePages({ existing: vault.side[notePath] ?? null, source, known }).text },
    mergeTextFields: async (notePath, ops) => { vault.fields.push({ notePath, ops }) },
    createNote: async (folder, name) => { const created = [folder, name].filter(Boolean).join('/'); assert.ok(!(created in vault.files)); vault.files[created] = ''; return created },
    readPdf: async () => Buffer.from('%PDF'),
    createPdf: async (folder, name) => { const created = [folder, name].filter(Boolean).join('/'); vault.files[created] = 'pdf'; return created },
    readWorksheet: async (id) => vault.worksheets[id] ?? null,
    saveWorksheet: async (document) => { vault.worksheets[document.id] = document },
  }
  return { vault, io }
}

test('the reason of a failed write is one of the fixed words', () => {
  assert.equal(failureReason(failure('EACCES'), { vaultReachable: false }), 'vault-missing')
  assert.equal(failureReason(failure('EACCES')), 'read-only')
  assert.equal(failureReason(failure('EROFS')), 'read-only')
  assert.equal(failureReason(failure('ENOSPC')), 'disk-full')
  assert.equal(failureReason(failure('ENOENT')), 'missing')
  assert.equal(failureReason(failure('EIO')), 'offline')
  assert.equal(failureReason(new Error('etwas anderes')), 'other')
  assert.equal(failureReason(null), 'slow')
  assert.equal(failureReason(new Error('NOTE_UNSURE: nobody can say whether a.md is the note this handwriting was made on.')), 'unclear')
})

test('strokes for a note whose own handwriting is damaged become a copy beside it; another failed read keeps them stored', async () => {
  const marked = 'Text\n<!-- fanotes-ink:ink-9 -->\n'
  const { io, vault } = fakeVault({ 'a.md': marked })
  io.readInk = async () => { throw new Error('Die gespeicherte Handschrift der Notiz ist beschädigt oder kann nicht sicher gelesen werden.') }
  const batch = { items: [ink('a.md', '2026-02-01T00:00:00.000Z')] }
  const done = await restoreBatch(batch, io)
  assert.deepEqual(done.notes, [{ path: 'a.md', outcome: 'copy', copyPath: 'a (wiederhergestellt).md' }])
  assert.equal(vault.files['a.md'], marked, 'the note is untouched')
  assert.deepEqual(Object.keys(vault.ink), ['a (wiederhergestellt).md'])
  assert.notEqual(vault.ink['a (wiederhergestellt).md'].id, 'ink-9', 'the copy has a drawing of its own')
  io.readInk = async () => { throw failure('EIO') }
  assert.equal((await restoreBatch(batch, io)).notes[0].outcome, 'kept')
})

test('failed writes are kept only while closing, and a later success clears them', async () => {
  const capture = createWriteCapture((channel, args) => (channel === 'write' ? { kind: 'text', key: args[0], path: args[0], data: { content: args[1] } } : null))
  assert.equal(capture.started('read', ['a']), null)
  capture.settled(capture.started('write', ['a', '1']), failure('EACCES'))
  assert.deepEqual(capture.items(), [], 'not closing: nothing is unsaved yet')
  assert.equal(capture.items({ hung: true })[0].data.content, '1', 'a window that hangs later still has its last failed save kept')
  capture.arm()
  capture.settled(capture.started('write', ['a', '2']), failure('EACCES'))
  assert.equal(capture.items()[0].data.content, '2')
  assert.equal(capture.items()[0].error.code, 'EACCES')
  const running = capture.started('write', ['a', '3'])
  assert.equal(capture.items()[0].data.content, '3', 'a running write is the newest content')
  capture.settled(running)
  assert.deepEqual(capture.items({ hung: true }), [])
  await capture.idle(50)
})

test('a batch survives, replaces the one of the same session and ignores damage', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  assert.equal(store.save({ vaultPath: '/v', items: [text('a.md', 'x', 'y', { context: true })] }), false, 'context alone is nothing to keep')
  assert.equal(store.save({ vaultPath: '/v', items: [text('a.md', 'eins\r\näöü 😀', '')] }), true)
  assert.equal(store.save({ vaultPath: '/v', items: [text('a.md', 'zwei', '')] }), true)
  assert.equal(fs.readdirSync(directory).length, 1, 'one batch per session')
  assert.deepEqual(store.list(), [], 'this session does not offer its own batch')
  const later = createUnsavedStore({ directory })
  const [batch] = later.list()
  assert.equal(batch.items[0].data.content, 'zwei')
  assert.equal(batch.items[0].base, '')
  // A batch without its batch.json (the app was killed while writing) does not count.
  fs.mkdirSync(path.join(directory, '20260101000000-aaaaaaaaaaaa'))
  assert.equal(later.list().length, 1)
  fs.writeFileSync(path.join(directory, batch.id, 'item-1.json'), '{"content":"falsch"}')
  assert.deepEqual(later.read(batch.id).items, [], 'a damaged item is not restored')
  later.remove('../..')
  store.discardSession()
  assert.deepEqual(later.list(), [])
})

test('a sealed batch stays when the same session saves again', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  store.save({ vaultPath: '/v', items: [text('a.md', 'eins', '')] })
  store.sealSession()
  store.save({ vaultPath: '/v', items: [text('b.md', 'zwei', '')] })
  store.discardSession()
  assert.deepEqual(createUnsavedStore({ directory }).list().map((batch) => batch.items[0].path), ['a.md'])
})

test('a book in a window of its own closes with its own work: the pages of the main window are neither forgotten nor stored twice', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  const page = (key) => ({ ...text(`${key}.md`, key, ''), key })
  const left = () => createUnsavedStore({ directory }).list().flatMap((batch) => batch.items.map((item) => item.path)).sort()
  assert.equal(store.keep('m', { vaultPath: '/v', items: [page('m')], owner: 'main' }), true)
  assert.equal(store.keep('b', { vaultPath: '/v', items: [page('b')], owner: 'book' }), true)
  store.save({ vaultPath: '/v', items: [page('b')], owner: 'book' })
  assert.deepEqual(left(), ['b.md', 'm.md'], 'each once')
  assert.equal(store.sessionIds('book').length, 1)
  store.sealSession('book')
  // The main window goes on: a later state of its page takes the place of the one before, and saved it goes.
  store.keep('m', { vaultPath: '/v', items: [{ ...page('m'), data: { content: 'neuer' } }], owner: 'main' })
  assert.deepEqual(left(), ['b.md', 'm.md'], 'still once')
  store.keep('m', { vaultPath: '/v', items: [], owner: 'main' })
  assert.deepEqual(left(), ['b.md'], 'the page of the main window is saved, what the book left behind stays')
  store.discardSession('book')
  assert.deepEqual(left(), ['b.md'])
})

test('the main window asks for both: its batch takes the place of what the book had stored, once', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  const page = (key) => ({ ...text(`${key}.md`, key, ''), key })
  store.save({ vaultPath: '/v', items: [page('b')], owner: 'book' })
  store.save({ vaultPath: '/v', items: [page('m'), page('b')] })
  assert.deepEqual(createUnsavedStore({ directory }).list().flatMap((batch) => batch.items.map((item) => item.path)).sort(), ['b.md', 'm.md'])
})

test('a window that hangs is closed with its own writes only', () => {
  const capture = createWriteCapture((_channel, args) => ({ kind: 'text', key: args[0], path: args[0], data: {} }))
  capture.settled(capture.started('write', ['main'], 'main'), failure('EACCES'))
  capture.started('write', ['book'], 'book')
  assert.deepEqual(capture.items({ hung: true, only: 'book' }).map((item) => item.key), ['book'])
  assert.deepEqual(capture.items({ hung: true }).map((item) => item.key).sort(), ['book', 'main'])
})

test('a profile that cannot be written is reported, not hidden', (t) => {
  const directory = temporary(t)
  fs.writeFileSync(path.join(directory, 'file'), '')
  assert.equal(createUnsavedStore({ directory: path.join(directory, 'file') }).save({ vaultPath: '/v', items: [text('a.md', 'x', '')] }), false)
})

test('a note goes back in place only when its file is still the one it was based on', async () => {
  const { vault, io } = fakeVault({ 'same.md': 'alt\n', 'newer.md': 'neuer Stand', 'done.md': 'fertig' })
  const batch = { id: 'x', items: [text('same.md', 'alt\nneu', 'alt'), text('newer.md', 'ungespeichert', 'alter Stand'), text('done.md', 'fertig\n', 'x'), text('gone.md', 'noch da', 'x')] }
  const { notes, left } = await restoreBatch(batch, io)
  assert.deepEqual(notes.map((note) => note.outcome), ['restored', 'copy', 'unchanged', 'copy'])
  assert.deepEqual(left, [])
  assert.equal(vault.files['same.md'], 'alt\nneu')
  assert.equal(vault.files['newer.md'], 'neuer Stand', 'the newer file is untouched')
  assert.equal(vault.files['newer (wiederhergestellt).md'], 'ungespeichert')
  assert.equal(vault.files['gone (wiederhergestellt).md'], 'noch da')
})

test('an unknown base never overwrites', async () => {
  const { vault, io } = fakeVault({ 'a.md': 'auf der Platte' })
  const { notes } = await restoreBatch({ id: 'x', items: [text('a.md', 'ungespeichert')] }, io)
  assert.equal(notes[0].outcome, 'copy')
  assert.equal(vault.files['a.md'], 'auf der Platte')
})

test('a note that is still read-only becomes a copy; a vault that fails keeps the item stored', async () => {
  const locked = fakeVault({ 'a.md': 'alt' }, { readOnly: ['a.md'] })
  const copied = await restoreBatch({ id: 'x', items: [text('a.md', 'neu', 'alt')] }, locked.io)
  assert.equal(copied.notes[0].outcome, 'copy')
  assert.equal(locked.vault.files['a (wiederhergestellt).md'], 'neu')
  const broken = fakeVault({ 'a.md': 'alt' })
  broken.io.writeText = async () => { throw failure('EIO') }
  const kept = await restoreBatch({ id: 'x', items: [text('a.md', 'neu', 'alt')] }, broken.io)
  assert.deepEqual(kept.notes[0], { path: 'a.md', outcome: 'kept', reason: 'offline' })
  assert.equal(kept.left.length, 1)
})

test('handwriting: in place on the same version, as a copy with its own drawing on a newer one', async () => {
  const old = '2026-01-01T00:00:00.000Z'
  const mine = '2026-01-02T00:00:00.000Z'
  const newer = '2026-01-03T00:00:00.000Z'
  const first = fakeVault({ 'a.md': 'Text\n' })
  assert.equal((await restoreBatch({ id: 'x', items: [drawnOn(ink('a.md', mine, null), 'Text\n')] }, first.io)).notes[0].outcome, 'restored')
  assert.equal(first.vault.ink['a.md'].updatedAt, mine)
  assert.equal(first.vault.files['a.md'], 'Text\n<!-- fanotes-ink:ink-1 -->\n', 'the first ink adds its marker')
  const second = fakeVault({ 'a.md': 'Text\n<!-- fanotes-ink:ink-1 -->\n' })
  second.vault.ink['a.md'] = { id: 'ink-1', updatedAt: newer }
  const result = await restoreBatch({ id: 'x', items: [ink('a.md', mine, old)] }, second.io)
  assert.equal(result.notes[0].outcome, 'copy')
  assert.equal(second.vault.ink['a.md'].updatedAt, newer, 'the newer ink is untouched')
  const copy = second.vault.ink['a (wiederhergestellt).md']
  assert.equal(copy.updatedAt, mine)
  assert.notEqual(copy.id, 'ink-1')
  assert.ok(second.vault.files['a (wiederhergestellt).md'].includes(copy.id))
})

test('handwriting on its own page: the save starts from the name the page has now, not from that of the last session', async () => {
  const { io, vault } = fakeVault({ 'a.md': 'Text\n<!-- fanotes-ink:ink-1 -->\n' })
  const old = '2026-01-01T00:00:00.000Z'
  vault.ink['a.md'] = { id: 'ink-1', updatedAt: old, inkVersion: 'as just read' }
  const saved = []
  const item = ink('a.md', '2026-01-02T00:00:00.000Z', old)
  item.data.inkBase = 'a page of the last session'
  await restoreBatch({ id: 'x', items: [item] }, { ...io, saveInk: async (payload) => { saved.push(payload); return { id: payload.id } } })
  // A page whose name nobody knows; no page at all.
  delete vault.ink['a.md'].inkVersion
  const restore = (entry) => restoreBatch({ id: 'x', items: [entry] }, { ...io, saveInk: async (payload) => { saved.push(payload); return { id: payload.id } } })
  await restore(item)
  delete vault.ink['a.md']
  await restore({ ...drawnOn(item, 'Text\n<!-- fanotes-ink:ink-1 -->\n'), base: null })
  assert.deepEqual(saved.map((payload) => payload.inkBase), ['as just read', undefined, ''])
})

test('of two pages of one note the later one is kept, and none that is in the file already', () => {
  const [one, two] = [ink('a.md', '2026-01-01T00:00:00.000Z', null), ink('a.md', '2026-01-02T00:00:00.000Z', null)]
  assert.equal(isLaterInk(two, one), true)
  assert.equal(isLaterInk(one, two), false)
  assert.equal(isLaterInk(one, one), false)
  assert.equal(isLaterInk({ data: { drawingJson: '{' } }, one), false)
  assert.equal(isSavedInk({ ...one, base: '2026-01-02T00:00:00.000Z' }), true)
  assert.equal(isSavedInk({ ...two, base: '2026-01-01T00:00:00.000Z' }), false)
  assert.equal(isSavedInk(one), false)
  assert.equal(isSavedInk({ ...one, base: undefined }), false)
})

test('a page is only named after the file while the file holds exactly that page', () => {
  const versions = createInkVersions()
  const [first, second] = [{ ino: 1, size: 1, mtimeMs: 1 }, { ino: 2, size: 2, mtimeMs: 2 }]
  const loaded = versions.add('a.famd', first, 'one')
  assert.equal(versions.fileOf(loaded), 'one')
  assert.equal(versions.fileOf(versions.saved(loaded, 'a.famd', second, 'two')), 'two')
  assert.equal(versions.fileOf(versions.saved(loaded, 'a.famd', null, 'what the window has of it')), null, 'strokes of another device are in the file too')
  assert.equal(versions.fileOf(versions.saved(loaded, 'b.famd', second, 'two')), null, 'written into another file')
  assert.equal(versions.fileOf(''), '')
  assert.deepEqual([loaded, versions.saved(loaded, 'a.famd', second, 'two'), '', 'unknown'].map(versions.isOwn), [false, true, false, false])
  assert.equal(versions.fileOf('unknown'), null)
})

test('a worksheet is replaced only in the version it was loaded with, stories are left to the window', async () => {
  const { vault, io } = fakeVault()
  vault.worksheets = { one: { id: 'one', updatedAt: 'a' }, two: { id: 'two', updatedAt: 'newer' } }
  const sheet = (id) => ({ kind: 'worksheet', key: `worksheet\0${id}`, path: 'n.md', data: { document: { id, updatedAt: 'a', marks: [1] } } })
  const story = { kind: 'story', key: 'story\0B.story/story.json', path: 'B.story/story.json', data: { content: '{}' } }
  const result = await restoreBatch({ id: 'x', items: [sheet('one'), sheet('two'), story] }, io)
  assert.deepEqual(result.notes.map((note) => note.outcome), ['restored', 'kept'])
  assert.equal(vault.worksheets.two.marks, undefined)
  assert.deepEqual(result.stories, [{ batch: 'x', key: story.key, path: story.path, content: '{}' }])
  assert.equal(result.left.length, 2)
})

test('a batch whose content reached the disk after all is settled', async () => {
  const { io, vault } = fakeVault({ 'a.md': 'neu\n', 'b.pdf': 'pdf' })
  vault.side['b.pdf'] = 'seiten'
  const side = { kind: 'sidePages', key: 's', path: 'b.pdf', data: { source: 'seiten' }, base: digest('x') }
  assert.equal(await batchIsSettled({ items: [text('a.md', 'neu', 'alt'), side] }, io), true)
  assert.equal(await batchIsSettled({ items: [text('a.md', 'anders', 'alt')] }, io), false)
})

test('a copy is written as ordinary files and never replaces anything', async (t) => {
  const parent = temporary(t)
  fs.mkdirSync(path.join(parent, 'FaNotes'))
  const scene = { paragraphs: [{ runs: [{ text: 'Erster ' }, { text: 'Absatz' }] }, { deleted: true, runs: [{ text: 'weg' }] }] }
  const directory = await exportBatch([
    text('A/Notiz.md', 'eins äöü', ''),
    text('B/notiz.md', 'zwei', ''),
    ink('Blatt.pdf', '2026-01-01T00:00:00.000Z'),
    { kind: 'story', key: 'a', path: 'Buch.story/scenes/s1.json', data: { content: JSON.stringify(scene) } },
    { kind: 'story', key: 'b', path: 'Buch.story/../../boese.json', data: { content: 'x' } },
    { kind: 'story', key: 'c', path: 'Buch.story/story.json', data: { content: 'eins' } },
    { kind: 'story', key: 'd', path: 'Alt/Buch.story/story.json', data: { content: 'zwei' } },
  ], parent, { folderName: 'FaNotes', serializeFamd: (markdown, payload) => JSON.stringify({ markdown, payload }), stripPayload: (value) => value, readPdf: async () => { throw failure('EIO') } })
  assert.equal(directory, path.join(parent, 'FaNotes 2'))
  assert.equal(fs.readFileSync(path.join(directory, 'Notiz.md'), 'utf8'), 'eins äöü')
  assert.equal(fs.readFileSync(path.join(directory, 'notiz 2.md'), 'utf8'), 'zwei')
  assert.ok(fs.existsSync(path.join(directory, 'Blatt.famd')))
  assert.equal(fs.readFileSync(path.join(directory, 'Buch.txt'), 'utf8').trim(), 'Erster Absatz')
  assert.equal(fs.readFileSync(path.join(directory, 'Buch.story', 'story.json'), 'utf8'), 'eins')
  assert.equal(fs.readFileSync(path.join(directory, 'Buch 2.story', 'story.json'), 'utf8'), 'zwei')
  assert.deepEqual(fs.readdirSync(parent).sort(), ['FaNotes', 'FaNotes 2'])
})

const beside = (...names) => serializeFamd('', { updatedAt: '2026-12-01T08:00:00.000Z', ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'b.pdf', updatedAt: '2026-12-01T08:00:00.000Z', ink: names.length ? [{ page: 1, width: 595, height: 842, ink: { sourceWidth: 820, sourceHeight: 1160, strokes: names.map((id) => ({ id, points: [0, 1, 2].map((at) => ({ x: 0.1 + at / 50, y: id.charCodeAt(0) / 200, t: at })) })) } }] : [] }, worksheets: [] }, 'v1')
const strokesBeside = (text) => readSidePages(text).ink.ink.flatMap((entry) => entry.ink.strokes.map((stroke) => stroke.id)).sort().join('')
const besidePdf = (source, known, base) => ({ kind: 'sidePages', key: 'sidePages\0b.pdf', path: 'b.pdf', data: { source, known }, base })

test('pages beside a PDF come back together with whatever the file has by then', async () => {
  const batch = { id: 'x', items: [besidePdf(beside('A', 'B'), beside('A'), digest('another version'))] }
  const { io, vault } = fakeVault({ 'b.pdf': 'pdf' })
  vault.side['b.pdf'] = beside('A', 'C')
  assert.equal(await batchIsSettled(batch, io), false)
  assert.deepEqual((await restoreBatch(batch, io)).notes, [{ path: 'b.pdf', outcome: 'restored' }])
  assert.equal(strokesBeside(vault.side['b.pdf']), 'ABC')
  assert.equal(await batchIsSettled(batch, io), true, 'nothing is offered twice')
  assert.deepEqual((await restoreBatch(batch, io)).notes, [{ path: 'b.pdf', outcome: 'unchanged' }])
  // The file is gone: it comes back.
  delete vault.side['b.pdf']
  assert.equal((await restoreBatch(batch, io)).notes[0].outcome, 'restored')
  assert.equal(strokesBeside(vault.side['b.pdf']), 'AB')
})

test('pages beside a PDF whose file is damaged go into a copy, and the file stays', async () => {
  const { io, vault } = fakeVault({ 'b.pdf': 'pdf' })
  vault.side['b.pdf'] = 'kaputt'
  const [note] = (await restoreBatch({ id: 'x', items: [besidePdf(beside('A'), null)] }, io)).notes
  assert.equal(note.outcome, 'copy')
  assert.equal(vault.side['b.pdf'], 'kaputt')
  assert.equal(strokesBeside(vault.side[note.copyPath]), 'A')
})

test('pages kept by an older version, which had opened a damaged file as an empty one, go into a copy as well', async () => {
  const { io, vault } = fakeVault({ 'b.pdf': 'pdf' })
  vault.side['b.pdf'] = 'kaputt'
  const [note] = (await restoreBatch({ id: 'x', items: [{ ...besidePdf(beside('A'), null, digest('kaputt')), data: { source: beside('A') } }] }, io)).notes
  assert.deepEqual([note.outcome, vault.side['b.pdf'], strokesBeside(vault.side[note.copyPath])], ['copy', 'kaputt', 'A'])
})

test('two boards of one PDF that both wait are one: from what the first started with to what the last has', () => {
  // The second began with what the first had, took A away and drew D; C came into the file in between.
  const joined = joinSidePages({ source: beside('A', 'B'), known: beside('A') }, { source: beside('B', 'C', 'D'), known: beside('A', 'B', 'C') })
  assert.equal(strokesBeside(composeSidePages({ existing: beside('A', 'C'), ...joined }).text), 'BCD')
})

// The merge itself (side-pages-save.cjs).
{
  /** A stroke on a page, `x` and `y` in fractions of it. `width`: px of the layout it was written in. */
  const stroke = (name, x, y, { width = 3, color = '#111111' } = {}) => ({ id: name, color, brush: 'pen', opacity: 1, baseWidth: width, points: Array.from({ length: 6 }, (_, at) => ({ x: x + at * 0.02, y, pressure: 0.5, t: 1000 * (1 + x) + at * 8 })) })
  const page = (number, strokes, sourceWidth = 820) => ({ page: number, width: 595, height: 842, ink: { schemaVersion: 1, paperStyle: 'blank', sourceWidth, sourceHeight: sourceWidth * 842 / 595, strokes } })
  const file = (...pages) => serializeFamd('', { updatedAt: '2026-12-01T08:00:00.000Z', ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'a.pdf', updatedAt: '2026-12-01T08:00:00.000Z', ink: pages }, worksheets: [] }, 'v1')
  const names = (text) => readSidePages(text).ink.ink.map((entry) => `${entry.page}:${entry.ink.strokes.map((one) => one.id).join('')}`).join(' ')
  const [A, B, C, D] = [stroke('A', 0.1, 0.1), stroke('B', 0.1, 0.2), stroke('C', 0.1, 0.3), stroke('D', 0.5, 0.4)]

  test('the file is what the board started from: its pages are written as they are', () => {
    const known = file(page(1, [A]))
    const source = file(page(1, [A, B]))
    assert.deepEqual(composeSidePages({ existing: known, source, known }), { text: source, changed: true, arrived: false })
    assert.deepEqual(composeSidePages({ existing: null, source, known: null }), { text: source, changed: true, arrived: false })
    // The file has gone since: nothing is there that could be newer.
    assert.equal(composeSidePages({ existing: null, source, known }).text, source)
  })

  test('a late save never takes away what another board has written since', () => {
    const next = composeSidePages({ existing: file(page(1, [A, C]), page(2, [D])), source: file(page(1, [A, B])), known: file(page(1, [A])) })
    assert.equal(names(next.text), '1:ABC 2:D')
    assert.equal(next.arrived, true)
    assert.equal(names(composeSidePages({ existing: file(page(1, [C])), source: file(page(1, [B])), known: null }).text), '1:BC')
  })

  test('what was erased on either side goes, and what was changed on the other stays', () => {
    const known = file(page(1, [A, B]), page(2, [D]))
    assert.equal(names(composeSidePages({ existing: file(page(1, [A, B, C]), page(2, [D])), source: file(page(1, [B])), known }).text), '1:BC')
    assert.equal(names(composeSidePages({ existing: file(page(1, [A])), source: file(page(1, [A, B, C]), page(2, [D])), known }).text), '1:AC')
    const moved = stroke('B', 0.4, 0.6)
    assert.equal(names(composeSidePages({ existing: file(page(1, [A])), source: file(page(1, [A, moved]), page(2, [D])), known }).text), '1:AB')
    // Both gave it a new colour: both stay.
    const two = composeSidePages({ existing: file(page(1, [A, { ...stroke('B', 0.1, 0.2, { color: '#ff0000' }) }]), page(2, [D])), source: file(page(1, [A, stroke('B', 0.1, 0.2, { color: '#0000ff' })]), page(2, [D])), known })
    assert.equal(names(two.text), '1:ABB 2:D')
  })

  test('the same strokes written in another layout are the same strokes', () => {
    // A window half as wide: line widths are px of it, positions have been there and back.
    const narrow = (one) => ({ ...one, baseWidth: one.baseWidth / 2, points: one.points.map((point) => ({ ...point, x: point.x * 410 / 410 + 1e-9, y: point.y })) })
    const known = file(page(1, [A, B]))
    const next = composeSidePages({ existing: file(page(1, [A, B, C])), source: file(page(1, [narrow(A), narrow(B), narrow(D)], 410)), known })
    assert.equal(names(next.text), '1:ABDC')
    const widths = readSidePages(next.text).ink.ink[0].ink.strokes.map((one) => one.baseWidth)
    assert.deepEqual(widths, [1.5, 1.5, 1.5, 1.5], 'the one from the file is as thick as the others')
  })

  test('a save that got through although nobody heard of it doubles nothing', () => {
    const [known, source] = [file(page(1, [A])), file(page(1, [A, B]))]
    assert.deepEqual(composeSidePages({ existing: file(page(1, [A, B])).replace('08:00:00', '09:00:00'), source, known }).changed, false)
    assert.equal(names(composeSidePages({ existing: file(page(1, [A, B, C])), source, known }).text), '1:ABC')
    // Drawn twice at one place is two strokes.
    assert.equal(names(composeSidePages({ existing: file(page(1, [A, C])), source: file(page(1, [A, B, B])), known }).text), '1:ABBC')
  })

  test('an opacity or a width that changed on the board is written', () => {
    const known = file(page(1, [A, B]))
    for (const changed of [{ ...A, opacity: 0.4 }, { ...A, baseWidth: 9 }]) {
      const next = composeSidePages({ existing: file(page(1, [A, B, C])), source: file(page(1, [changed, B])), known })
      assert.equal(next.changed, true)
      assert.ok(readSidePages(next.text).ink.ink[0].ink.strokes.some((one) => one.opacity === changed.opacity && one.baseWidth === changed.baseWidth))
    }
  })

  test('a file that cannot be read is never replaced', () => {
    const [good, source] = [file(page(1, [A])), file(page(1, [B]))]
    const damaged = {
      empty: '', zeros: '\0'.repeat(good.length), text: 'nur Text', cut: good.slice(0, good.length / 2), 'cut in the header': good.slice(0, 20),
      header: good.replace('chars=', 'chrs='), length: good.replace(/chars=\d+/u, 'chars=9'), 'a page without a number': good.replace('"page":1', '"page":0'),
      'the end is zeros': `${good.slice(0, good.length / 2)}${'\0'.repeat(good.length / 2)}`, 'a checksum': serializeFamd('', parseFamd(good).payload, 'v2').replace(/crc=[0-9a-f]{8}/u, 'crc=00000000'),
    }
    const newer = {
      pages: good.replace('"schemaVersion":1,"kind"', '"schemaVersion":2,"kind"'), payload: good.replace('"fanotes-famd-v1"', '"fanotes-famd-v3"'), header: good.replace('fanotes-famd:v1', 'fanotes-famd:v3'),
    }
    for (const [state, files] of [['damaged', damaged], ['newer', newer]]) {
      for (const [what, existing] of Object.entries(files)) {
        assert.notEqual(existing, good, what)
        assert.equal(judgeSidePages(existing, parseFamd), state, what)
        // Also when the board started from that very text, which is what every opening did.
        for (const known of [null, existing, good]) assert.throws(() => composeSidePages({ existing, source, known }), isUnreadableSidePages, what)
      }
    }
  })

  test('no file, and a file without pages, are written as before', () => {
    const source = file(page(1, [A]))
    assert.equal(judgeSidePages(null, parseFamd), 'none')
    for (const text of [file(), source, serializeFamd('', parseFamd(source).payload, 'v2')]) assert.equal(judgeSidePages(text, parseFamd), 'ok')
    for (const existing of [null, file()]) for (const known of [null, existing]) assert.equal(names(composeSidePages({ existing, source, known }).text), '1:A')
  })
}

/** A page of the note at `notePath` with the key of its board; `more`: `base`, or fields of `data`. */
const waiting = (notePath, key, stamp, { base = null, ...data } = {}) => {
  const item = ink(notePath, stamp, base)
  return { ...item, key: `${item.key}\0${key}`, data: { ...item.data, ...data } }
}
const [ONE, TWO, THREE] = ['2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z', '2026-02-03T00:00:00.000Z']
/** All batches of the store, put back by `restore` one after the other. Copies get a number, as in the app. */
const putBack = async (store, restore, { vault, io }) => {
  const notes = []
  io.copyName = (stem) => { for (let number = 1; ; number += 1) { const name = `${stem} (${number})`; if (!(`${name}.md` in vault.files) && !(`${name}.pdf` in vault.files)) return name } }
  for (const batch of store.list()) notes.push(...(await restore(batch, io)).notes)
  return notes.map((note) => `${note.path} ${note.outcome}`).sort()
}

test('two pages of one note that belong to two notes both come back: one in place, the one set apart as a copy with the words it was made on', async (t) => {
  const directory = temporary(t)
  createUnsavedStore({ directory }).save({ vaultPath: '/v', items: [
    waiting('a.md', 'k1', ONE, { base: APART }), { kind: 'text', key: 'text\0a.md\0k1', path: 'a.md', data: { content: 'Die alte Notiz' }, context: true },
    drawnOn(waiting('a.md', 'k2', TWO), 'Die neue Notiz\n'),
  ] })
  const place = fakeVault({ 'a.md': 'Die neue Notiz\n' })
  assert.deepEqual(await putBack(createUnsavedStore({ directory }), restoreBatch, place), ['a.md copy', 'a.md restored'])
  assert.deepEqual([place.vault.ink['a.md'].updatedAt, place.vault.ink['a (1).md'].updatedAt], [TWO, ONE])
  assert.match(place.vault.files['a (1).md'], /^Die alte Notiz/u)
  assert.match(place.vault.files['a.md'], /^Die neue Notiz/u)
})

test('several pages set apart under one name are all kept, each in a copy of its own', async (t) => {
  const directory = temporary(t)
  createUnsavedStore({ directory }).save({ vaultPath: '/v', items: [ONE, TWO, THREE].map((stamp, at) => waiting('a.md', `k${at}`, stamp, { base: APART })) })
  const place = fakeVault({ 'a.md': 'Neu\n' })
  assert.deepEqual(await putBack(createUnsavedStore({ directory }), restoreBatch, place), ['a.md copy', 'a.md copy', 'a.md copy'])
  assert.equal(place.vault.ink['a.md'], undefined, 'the note that has the name now gets nothing')
  assert.deepEqual(['a (1).md', 'a (2).md', 'a (3).md'].map((name) => place.vault.ink[name].updatedAt).sort(), [ONE, TWO, THREE])
})

test('strokes for a note without handwriting go back into that note only, not into another blank one', async () => {
  const facts = { file: { target: '/v/a.md', ino: 1, size: 0, mtimeMs: 1 }, blank: true, digest: 'x' }
  const back = async (now) => { const place = fakeVault({ 'a.md': '' }); place.io.noteFacts = async () => now; return (await restoreBatch({ id: 'x', items: [waiting('a.md', 'k', ONE, { madeOn: facts })] }, place.io)).notes[0].outcome }
  assert.equal(await back(facts), 'restored')
  assert.equal(await back({ ...facts, file: { ...facts.file, ino: 2, mtimeMs: 5 } }), 'copy')
})

test('strokes nobody knows the note of never go into a note that is there: they become a copy', async () => {
  for (const [name, base] of [['a.md', undefined], ['a.md', null], ['a.pdf', undefined], ['a.pdf', null]]) {
    const place = fakeVault({ [name]: 'Eine ganz andere Notiz\n' })
    const item = waiting(name, 'k', ONE, { inkBase: '' })
    const { notes, left } = await restoreBatch({ id: 'x', items: [base === undefined ? item : { ...item, base }] }, place.io)
    assert.deepEqual([notes[0].outcome, left], ['copy', []], `${name} ${base}`)
    assert.equal(place.vault.files[name], 'Eine ganz andere Notiz\n')
    assert.equal(place.vault.ink[name], undefined, 'the note there has nothing of it')
    assert.equal(place.vault.ink[notes[0].copyPath].updatedAt, ONE, 'the copy has the strokes')
  }
  // On a page that is still the one they were drawn on, its date says so.
  const own = fakeVault({ 'a.md': 'a' })
  own.vault.ink['a.md'] = { id: 'ink-1', updatedAt: ONE }
  assert.equal((await restoreBatch({ id: 'x', items: [ink('a.md', TWO, ONE)] }, own.io)).notes[0].outcome, 'restored')
})

test('one page is stored while the app goes on, its later state takes its place, and it goes when it is saved', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  const stored = () => createUnsavedStore({ directory }).list().flatMap((batch) => batch.items.map((item) => JSON.parse(item.data.drawingJson).updatedAt)).sort()
  assert.equal(store.keep('k1', { vaultPath: '/v', items: [waiting('a.md', 'k1', ONE)] }), true)
  assert.equal(store.keep('k2', { vaultPath: '/v', items: [waiting('a.md', 'k2', TWO, { base: APART })] }), true)
  assert.deepEqual(stored(), [ONE, TWO], 'both are there after a power cut')
  assert.deepEqual(store.list(), [], 'and not offered by the app that still has them')
  store.keep('k1', { vaultPath: '/v', items: [waiting('a.md', 'k1', THREE)] })
  assert.deepEqual(stored(), [TWO, THREE])
  assert.equal(store.keep('k1', { vaultPath: '/v', items: [] }), false)
  assert.deepEqual(stored(), [TWO])
  // Closed with it: once, in the batch of the close.
  store.save({ vaultPath: '/v', items: [waiting('a.md', 'k2', TWO, { base: APART }), text('b.md', 'b', '')] })
  assert.equal(createUnsavedStore({ directory }).list().flatMap((batch) => batch.items).length, 2)
})

test('a full disk: nothing is said to be stored, no half batch stays, and the state from before is kept', (t) => {
  const directory = temporary(t)
  const store = createUnsavedStore({ directory })
  assert.equal(store.keep('k1', { vaultPath: '/v', items: [waiting('a.md', 'k1', ONE)] }), true)
  const { fsyncSync } = fs
  let room = 1
  fs.fsyncSync = (fd) => { if (room-- <= 0) throw failure('ENOSPC'); fsyncSync(fd) }
  try {
    assert.equal(store.keep('k1', { vaultPath: '/v', items: [waiting('a.md', 'k1', TWO)] }), false)
    room = 3
    assert.equal(store.save({ vaultPath: '/v', items: [waiting('a.md', 'k1', TWO, { base: APART }), waiting('a.md', 'k2', THREE, { base: APART })] }), false, 'the second of two pages did not fit: not all of it is stored')
  } finally { fs.fsyncSync = fsyncSync }
  assert.deepEqual(createUnsavedStore({ directory }).list().flatMap((batch) => batch.items.map((item) => JSON.parse(item.data.drawingJson).updatedAt)), [ONE])
  assert.equal(fs.readdirSync(directory).length, 1, 'nothing half-written is left')
})

test('beta 8 reads what this version stores: every page comes back, and one set apart never in the note of that name', async (t) => {
  const directory = temporary(t)
  createUnsavedStore({ directory }).save({ vaultPath: '/v', items: [
    waiting('a.md', 'k1', ONE, { base: APART }), { kind: 'text', key: 'text\0a.md\0k1', path: 'a.md', data: { content: 'Alt' }, context: true },
    waiting('a.md', 'k2', TWO), waiting('b.md', 'k3', THREE), text('b.md', 'getippt', 'b'),
  ] })
  const place = fakeVault({ 'a.md': 'Neu\n', 'b.md': 'b' })
  assert.deepEqual(await putBack(beta8.createUnsavedStore({ directory }), beta8.restoreBatch, place), ['a.md copy', 'a.md restored', 'b.md restored'])
  assert.deepEqual([place.vault.ink['a.md'].updatedAt, place.vault.ink['a (1).md'].updatedAt, place.vault.ink['b.md'].updatedAt], [TWO, ONE, THREE])
  assert.match(place.vault.files['b.md'], /^getippt/u)
})

test('this version reads what beta 8 has stored', async (t) => {
  const directory = temporary(t)
  beta8.createUnsavedStore({ directory }).save({ vaultPath: '/v', items: [ink('a.md', TWO, ONE), text('a.md', 'a', undefined, { context: true }), ink('b.md', TWO, ONE), text('c.md', 'getippt', 'c')] })
  const place = fakeVault({ 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' })
  place.vault.ink = { 'a.md': { id: 'ink-1', updatedAt: ONE }, 'b.md': { id: 'ink-1', updatedAt: THREE } }
  assert.deepEqual(await putBack(createUnsavedStore({ directory }), restoreBatch, place), ['a.md restored', 'b.md copy', 'c.md restored'])
  assert.deepEqual([place.vault.ink['a.md'].updatedAt, place.vault.ink['b.md'].updatedAt, place.vault.ink['b (1).md'].updatedAt, place.vault.files['c.md']], [TWO, THREE, TWO, 'getippt'])
})
