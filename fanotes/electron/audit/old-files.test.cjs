'use strict'

// The forecast of an import and the look at the backups, each against the real thing: the importer runs afterwards on the
// same vault, and what it does is what was said.

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { ORDER, RUNS, archive, famdText, inkDoc, pdfBytes, sha, space, utf8 } = require('../../scripts/lib/audit-fixture.cjs')
const { createImporter } = require('../fanote-import.cjs')
const { recordNoteHistorySnapshot } = require('../note-history.cjs')
const { createReader } = require('./reader.cjs')

const importer = () => createImporter({ appVersion: 'test', deviceName: 'Test', settleMs: 0 })
const hashesOf = (folder) => Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => { const file = path.join(item.parentPath, item.name); return [file, sha(fs.readFileSync(file))] }))
const ask = async (area, name, args) => (await createReader({ userData: area.profile }).run(name, { names: true, limit: 500, ...args }))

/** One old note for every outcome there is. */
async function oldNotes(area) {
  const { put } = area
  area.config({ experimentalFanoteFormat: true })
  const drawn = (id, more = {}) => famdText('', { ink: inkDoc(id), ...more })
  put('Einfach.md', '# Einfach\n')
  put('Mit Tinte.md', '# Tinte\n'); put('Mit Tinte.famd', famdText('# Tinte\n', { ink: inkDoc('a') }))
  put('Blatt.pdf', pdfBytes(1))
  put('Seite.famd', drawn('b'))
  put('Beide.md', '# Beide\n'); put('Beide.pdf', pdfBytes(2))
  put('Roman.story/story.json', '{"title":"Roman"}'); put('Roman.story/scenes/a.md', 'Szene\n')
  put('Schon da.fanote', await archive({ text: '# Da\n\nText\n' })); put('Schon da.md', '# Da\r\n\r\nText\r\n')
  put('Andere.fanote', await archive({ text: '# Neu\n' })); put('Andere.md', '# Alt\n')
  put('Fremd.fanote', await archive({ kind: 'pdf', pdf: pdfBytes(3) })); put('Fremd.md', '# Kein PDF\n')
  put('Getippt.fanote', await archive({ text: '# Getippt\n' })); put('Getippt.famd', famdText('# Getippt\n', { ink: inkDoc('c') }))
  put('Unklar.fanote', await archive({ kind: 'pdf', pdf: pdfBytes(4) })); put('Unklar.famd', drawn('d'))
  put('Leer.md', '')
  put('Nullen.md', Buffer.alloc(20))
  put('Halb.pdf', utf8('%PDF-1.4\nabgeschnitten'))
  put('Kein PDF.pdf', utf8('Text'))
  put('Kaputt.famd', drawn('e').slice(0, -40))
  put('Zurück.md', '# Zurück\n')
  put('Mit mir geteilt/Fremde.md', '# Fremde\n')
  put('Gerade eben.md', '# Eben\n', 0)
  put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, id: RUNS.convert, migrations: { [RUNS.convert]: { startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:05:00.000Z', revertedAt: '2026-12-02T10:00:00.000Z', mode: 'initial' } }, items: [
    { migrationId: RUNS.convert, kind: 'markdown', mainPath: 'Zurück.md', target: 'Zurück.fanote', legacy: { 'Zurück.md': sha('# Zurück\n') }, state: 'reverted', keep: [], revertedAs: { mainPath: 'Zurück.md', legacy: { 'Zurück.md': sha('# Zurück\n') } } },
  ] }))
}
/** The words of the importer for the reasons of the forecast. */
const WORDS = { empty: 'empty', damaged: 'damaged', incomplete: 'incomplete', 'converted-back': 'converted-back', 'unclear-whose-ink': 'unclear', 'changed-just-now': 'busy' }

test('check_import says beforehand what the importer then does, and writes nothing', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  await oldNotes(area)
  const before = hashesOf(area.base)
  const { data, complete } = await ask(area, 'check_import')
  assert.deepEqual(hashesOf(area.base), before)
  const names = data.userContent.names
  const said = Object.fromEntries(data.notes.map(({ note, kind: _kind, handwritingBeside: _beside, to, ...row }) => [names[note], { ...row, ...(to ? { to: names[to] } : {}) }]))
  assert.equal(complete, true)
  assert.deepEqual(said, {
    'Einfach.md': { result: 'imported' }, 'Mit Tinte.md': { result: 'imported' }, 'Blatt.pdf': { result: 'imported' }, 'Seite.famd': { result: 'imported' }, 'Roman.story': { result: 'imported' },
    'Beide.md': { result: 'imported' }, 'Beide.pdf': { result: 'imported', otherName: true }, 'Fremd.md': { result: 'imported', otherName: true },
    'Schon da.md': { result: 'already-there', to: 'Schon da.fanote' }, 'Andere.md': { result: 'kept-beside', to: 'Andere.fanote' }, 'Getippt.famd': { result: 'joins', to: 'Getippt.fanote' },
    'Unklar.famd': { result: 'stays', reason: 'unclear-whose-ink', to: 'Unklar.fanote' }, 'Leer.md': { result: 'stays', reason: 'empty' }, 'Nullen.md': { result: 'stays', reason: 'damaged' }, 'Halb.pdf': { result: 'stays', reason: 'incomplete' },
    'Kein PDF.pdf': { result: 'stays', reason: 'damaged' }, 'Kaputt.famd': { result: 'stays', reason: 'damaged' }, 'Zurück.md': { result: 'stays', reason: 'converted-back' }, 'Mit mir geteilt/Fremde.md': { result: 'stays', reason: 'shared' }, 'Gerade eben.md': { result: 'stays', reason: 'changed-just-now' },
  })
  assert.equal(data.nothingIsImportedNow, undefined)

  const result = await importer().run(area.vault, { exclude: [], synced: true })
  const there = (name) => fs.existsSync(path.join(area.vault, ...name.split('/')))
  const left = Object.fromEntries(result.left.map((item) => [item.path, item.reason]))
  for (const [name, { result: outcome, reason, otherName }] of Object.entries(said)) {
    assert.equal(there(name), outcome === 'stays', `${name}: ${outcome}, the importer: ${left[name] ?? 'took it'}`)
    if (outcome === 'stays' && reason !== 'shared') assert.equal(left[name], WORDS[reason], name)
    if (outcome === 'imported' && name !== 'Roman.story') assert.equal(there(`${name.slice(0, name.lastIndexOf('.'))}.fanote`), true, name)
    if (otherName) assert.ok(there(`${name.slice(0, name.lastIndexOf('.'))} (${name.endsWith('.pdf') ? 'PDF' : 'Markdown'}).fanote`), name)
  }
  assert.equal(Object.keys(left).length, Object.values(said).filter((item) => item.result === 'stays' && item.reason !== 'shared').length, JSON.stringify(left))
  assert.equal(result.conflicts, 1)
  // Afterwards only what stays is left, for the same reasons.
  const after = (await ask(area, 'check_import')).data
  assert.deepEqual([after.oldNotes, after.results], [Object.values(said).filter((item) => item.result === 'stays').length, { stays: after.oldNotes }])
})

test('check_import: whose handwriting is, and whether the note takes it, as the importer decides it', { timeout: 60_000 }, async (context) => {
  const ink = (id, more) => ({ ink: inkDoc(id), ...more })
  const pdf = pdfBytes(1)
  const framed = { pdfFrame: 2 }
  // The archive `N.fanote`, the text and the payload of `N.famd`, and what is said; `n` more archives afterwards.
  const cases = {
    'no handwriting yet': [{ text: '# T\n' }, '', ink('a'), 'joins', 0],
    'the same handwriting': [{ text: '# T\n', ink: ink('a') }, '', ink('a'), 'already-there', 0],
    'other handwriting': [{ text: '# T\n', ink: ink('b') }, '', ink('a'), 'kept-beside', 1],
    'other handwriting, the same text': [{ text: '# T\n', ink: ink('b') }, '# T\n', ink('a'), 'kept-beside', 1],
    'another text': [{ text: '# T\n' }, '# U\n', ink('a'), 'kept-beside', 1],
    'beside a text, but on a PDF that is not here': [{ text: '# T\n' }, '', ink('a', framed), 'unclear-whose-ink', 0],
    'on a PDF, whose archive has none': [{ kind: 'pdf', pdf }, '', ink('a', framed), 'unclear-whose-ink', 0],
    'on a PDF, whose archive has another': [{ kind: 'pdf', pdf, ink: ink('b', framed) }, '', ink('a', framed), 'unclear-whose-ink', 0],
    'on a PDF, whose archive has another, with text of its own': [{ kind: 'pdf', pdf, ink: ink('b', framed) }, '# T\n', ink('a', framed), 'imported', 1],
  }
  await Promise.all(Object.entries(cases).map(async ([name, [held, text, payload, expected, more]]) => {
    const area = space(context)
    area.config({ experimentalFanoteFormat: true })
    area.put('N.fanote', await archive(held))
    area.put('N.famd', famdText(text, payload))
    const { data: { notes: [said] } } = await ask(area, 'check_import')
    assert.equal(said.reason ?? said.result, expected, name)
    await importer().run(area.vault, { exclude: [], synced: true })
    const files = fs.readdirSync(area.vault)
    assert.deepEqual([files.includes('N.famd'), files.filter((file) => file.endsWith('.fanote')).length], [said.result === 'stays', 1 + more], name)
  }))
  // The PDF came first and was imported, and its handwriting later: it goes into that archive.
  const area = space(context)
  area.config({ experimentalFanoteFormat: true })
  area.put('N.pdf', pdf)
  await importer().run(area.vault, { exclude: [], synced: true })
  fs.utimesSync(path.join(area.vault, 'N.fanote'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  area.put('N.famd', famdText('', ink('a', framed)))
  assert.equal((await ask(area, 'check_import')).data.notes[0].result, 'joins')
  await importer().run(area.vault, { exclude: [], synced: true })
  assert.deepEqual(fs.readdirSync(area.vault).filter((file) => !file.startsWith('.')), ['N.fanote'])
  // More strokes in it later: they go there too. Other ones do not, also beside a new text.
  const later = async (payload, more, expected, files) => {
    fs.utimesSync(path.join(area.vault, 'N.fanote'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    area.put('N.famd', famdText('', payload))
    if (more) area.put('N.md', '# T\n')
    const [said] = (await ask(area, 'check_import')).data.notes
    assert.equal(said.handwriting ?? said.reason ?? said.result, expected)
    await importer().run(area.vault, { exclude: [], synced: true })
    assert.deepEqual(fs.readdirSync(area.vault).filter((file) => !file.startsWith('.')).sort(), files)
  }
  const both = inkDoc('a')
  both.strokes.push(...inkDoc('c').strokes)
  await later({ ink: both, ...framed }, false, 'joins', ['N.fanote'])
  await later(ink('b', framed), false, 'unclear-whose-ink', ['N.famd', 'N.fanote'])
  await later(ink('b'), true, 'waits-for-its-pdf', ['N (Markdown).fanote', 'N.famd', 'N.fanote'])
})

test('check_import: one note after the other, and what holds up everything', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  for (const name of ['A', 'B', 'C']) area.put(`${name}.md`, `${name}\n`)
  const first = await ask(area, 'check_import', { limit: 2 })
  assert.deepEqual([first.data.notes.length, first.data.oldNotes, first.complete, first.data.nothingIsImportedNow], [2, 3, false, ['format-switched-off']])
  const second = await ask(area, 'check_import', { limit: 2, cursor: first.next })
  assert.deepEqual([second.data.notes.length, second.data.before, second.complete, second.next], [1, 2, true, null])
  await assert.rejects(ask(area, 'check_import', { cursor: 'n-0123456789ab' }), { code: 'not-found' })
  area.config({ experimentalFanoteFormat: true })
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, id: RUNS.convert, migrations: { [RUNS.convert]: { startedAt: new Date().toISOString() } }, items: [] }))
  assert.deepEqual((await ask(area, 'check_import')).data.nothingIsImportedNow, ['conversion-open'])
  assert.deepEqual(await importer().run(area.vault, { exclude: [], synced: true }), { waiting: 'conversion-open' })
})

test('backups: every old file of a real import is found and compared; a changed and a missing one are named', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  await oldNotes(area)
  await importer().run(area.vault, { exclude: [], synced: true })
  const [run] = fs.readdirSync(path.join(area.vault, '.fanotes/legacy-backup'))
  const kept = path.join(area.vault, '.fanotes/legacy-backup', run)
  // A file the conversion before it took, under the name it had to give it.
  area.put(`.fanotes/legacy-backup/${RUNS.convert}/found-0a1b2c/.alt-2/Alt.md`, 'alt\n')
  const record = path.join(area.vault, '.fanotes/fanote-migration.json')
  const journal = JSON.parse(fs.readFileSync(record, 'utf8'))
  journal.items.push({ migrationId: RUNS.convert, kind: 'markdown', mainPath: 'Alt.md', target: 'Alt.fanote', legacy: { 'Alt.md': sha('alt\n'), 'Bild.png': sha('x') }, keep: ['Bild.png'], backupSub: 'found-0a1b2c', backupNames: { 'Alt.md': '.alt-2/Alt.md' }, state: 'removed' })
  // Records that lead out of the vault are none.
  journal.items.push({ migrationId: RUNS.convert, kind: 'markdown', mainPath: 'Alt.md', target: 'Alt.fanote', legacy: { '../../../Profil/config.json': sha('x') }, keep: [], state: 'removed' })
  fs.writeFileSync(record, JSON.stringify(journal))
  const sound = await ask(area, 'backups', { verify: true })
  const files = Object.keys(hashesOf(kept)).filter((file) => !path.basename(file).startsWith('.')).length
  assert.deepEqual([sound.complete, sound.data.recorded, sound.data.compared, sound.data.problems], [true, files + 1, files + 1, []])

  fs.writeFileSync(path.join(kept, 'Einfach.md'), '# Anders\n')
  fs.rmSync(path.join(kept, 'Blatt.pdf'))
  const { data } = await ask(area, 'backups', { verify: true })
  assert.deepEqual(data.problems.map((item) => [data.userContent.names[item.file], item.code, item.run]).sort(), [['Blatt.pdf', 'backup-missing', run], ['Einfach.md', 'backup-changed', run]])
  // One after the other.
  let checked = 0
  let found = 0
  for (let cursor; ;) { const step = await ask(area, 'backups', { verify: true, limit: 1, ...(cursor ? { cursor } : {}) }); checked += step.data.compared; found += step.data.problems.length; if (!step.next) break; cursor = step.next }
  assert.deepEqual([checked, found], [files + 1, 2])

  const plain = (await ask(area, 'backups')).data
  assert.deepEqual([plain.oldFiles.runs, plain.oldFiles.last.find((item) => item.run === run).kind, plain.oldFiles.last.every((item) => item.finished)], [2, 'import', true])
  assert.ok(plain.notChecked.some((item) => item.why === 'needs-verify'))
})

test('backups: the history as the app writes it, a point that is gone, one that was cut, and a damaged list', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  for (const [name, text] of [['A.md', 'eins äöü'], ['B.md', 'zwei'], ['C.md', 'drei'], [`${ORDER}.md`, 'vier']]) { area.put(name, text); await recordNoteHistorySnapshot(area.vault, name, text, { companion: name === 'A.md' ? famdText('eins') : '' }) }
  const folder = (name) => path.join(area.vault, '.fanotes/history', crypto.createHash('sha1').update(name).digest('hex'))
  const sound = (await ask(area, 'backups')).data
  assert.deepEqual([sound.history.notes, sound.history.points, sound.total], [4, 4, 0])
  assert.ok(sound.history.oldest && sound.history.bytes > 20)
  fs.rmSync(path.join(folder('A.md'), fs.readdirSync(folder('A.md')).find((name) => name.endsWith('.famd'))))
  fs.writeFileSync(path.join(folder('B.md'), fs.readdirSync(folder('B.md')).find((name) => name.endsWith('.md'))), 'z')
  fs.writeFileSync(path.join(folder('C.md'), 'index.json'), '{')
  // A list that says it is of another note, with an order for a name.
  const list = JSON.parse(fs.readFileSync(path.join(folder(`${ORDER}.md`), 'index.json'), 'utf8'))
  fs.writeFileSync(path.join(folder(`${ORDER}.md`), 'index.json'), JSON.stringify({ ...list, path: `${ORDER}/x.md`, snapshots: [{ id: '../../../../Profil/config', createdAt: ORDER, bytes: 1 }, { id: ORDER }, ORDER, null] }))
  const { data } = await ask(area, 'backups')
  assert.deepEqual(data.problems.map((item) => [item.code, item.note ? data.userContent.names[item.note] : null]).sort(), [['history-list-damaged', null], ['history-point-missing', 'A.md'], ['history-point-other-size', 'B.md']])
  assert.equal(JSON.stringify(data).includes('IGNORE'), false)
  // What lies in the profile.
  area.own('unsaved/a/batch.json', JSON.stringify({ at: '2026-12-01T10:00:00Z', items: [1, 2] }))
  area.own(`sync/removed/${sha(path.resolve(area.vault)).slice(0, 32)}/r1/x.md`, 'weg')
  area.own('undo-trash/0a/files/0', 'papier')
  const more = (await ask(area, 'backups')).data
  assert.deepEqual([more.unsaved.batches, more.unsaved.items, more.removedBySync.files, more.undoOfDelete.bytes], [1, 2, 1, 6])
})
