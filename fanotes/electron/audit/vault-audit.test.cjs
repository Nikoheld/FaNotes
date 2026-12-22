'use strict'

// The checks of the vault: planted damage is found and named, and what the app does on purpose (conversion, undo,
// import, handwriting that waits) is told apart from it. The vaults of the conversion tests come from the app's own
// converter, so a change of its records shows here.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const zlib = require('node:zlib')
const { archive, core, famdText, fixtures, inkDoc, pdfBytes, sha, space, syncState, utf8 } = require('../../scripts/lib/audit-fixture.cjs')
const store = require('../fanote-store.cjs')
const { createReader } = require('./reader.cjs')
const { toolOf } = require('./tools.cjs')
const { CHECKS } = require('./vault-audit.cjs')

const readerOf = (area) => createReader({ userData: area.profile })
/** An answer with the names put back, the way somebody with `names: true` reads it. */
const named = async (reader, tool, args) => {
  const { data, ...frame } = await reader.run(tool, { ...(toolOf(tool).params.limit ? { limit: 500 } : {}), names: true, ...args })
  const names = data.userContent?.names ?? {}
  return { ...frame, data: JSON.parse(JSON.stringify(data), (key, value) => (typeof value === 'string' && Object.hasOwn(names, value) ? names[value] : value)) }
}
/** `check(area, id)` -> its findings without the frame. */
const check = async (area, id) => {
  const { data, complete } = await named(readerOf(area), 'vault_audit', { checks: [id] })
  assert.equal(complete, true, id)
  return data.findings.map(({ check: _check, ...item }) => item)
}
const integrity = async (area) => (await named(readerOf(area), 'check_integrity')).data
const codes = (list, key = 'note') => Object.fromEntries(list.map((item) => [item[key], item.code]))

const DAMAGED = {
  'bad-absolute': 'bad-entry-name', 'bad-backslash': 'bad-entry-name', 'bad-bomb': 'size-mismatch', 'bad-case-duplicate': 'duplicate-entry', 'bad-crc': 'crc-mismatch', 'bad-duplicate': 'duplicate-entry', 'bad-encrypted': 'encrypted', 'bad-huge-declared': 'too-large',
  'bad-manifest-float': 'manifest-invalid', 'bad-manifest-json': 'manifest-invalid', 'bad-method': 'unsupported-method', 'bad-mimetype': 'bad-mimetype', 'bad-missing-main': 'missing-entry', 'bad-no-manifest': 'manifest-missing', 'bad-not-zip': 'not-zip', 'bad-overlap': 'overlap',
  'bad-shared-header': 'duplicate-entry', 'bad-symlink': 'symlink', 'bad-trailing-garbage': 'not-zip', 'bad-windows-device': 'bad-entry-name', 'bad-zip-slip': 'bad-entry-name',
}

test('check_integrity names the damage of every damaged archive and leaves the sound ones alone', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const files = fs.readdirSync(fixtures).filter((name) => name.endsWith('.fanote'))
  assert.deepEqual(files.filter((name) => name.startsWith('bad-')).sort(), Object.keys(DAMAGED).map((name) => `${name}.fanote`).sort())
  for (const name of files) area.put(name, fs.readFileSync(path.join(fixtures, name)))
  const { problems, checked } = await integrity(area)
  assert.equal(checked, files.length)
  const worst = problems.filter((item) => item.severity === 'high')
  for (const [name, code] of Object.entries(DAMAGED)) assert.ok(worst.some((item) => item.note === `${name}.fanote` && item.code === code), `${name}: ${JSON.stringify(worst.filter((item) => item.note === `${name}.fanote`))}`)
  assert.deepEqual([...new Set(worst.map((item) => item.note))].filter((name) => !name.startsWith('bad-')), ['hand-edited.fanote'])
  assert.deepEqual(problems.filter((item) => ['famd-sheet.fanote', 'markdown-basic.fanote', 'markdown-legacy-no-preview.fanote', 'pdf-note.fanote'].includes(item.note)), [])
})

test('check_integrity finds a changed byte, a cut, a wrong content hash and a cut PDF; an old damaged file too', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const sound = await archive({ text: `# Text\n${'Zeile mit Inhalt 123\n'.repeat(200)}` })
  const flipped = Buffer.from(sound)
  // Inside the packed bytes of the first entry after the manifest.
  const at = flipped.indexOf('note.md', flipped.indexOf('note.md') + 100) + 40
  flipped[at] ^= 0xff
  area.put('gut.fanote', sound)
  area.put('byte.fanote', flipped)
  area.put('kurz.fanote', sound.subarray(0, sound.length - 30))
  area.put('halb.fanote', sound.subarray(0, Math.floor(sound.length / 2)))
  area.put('null.fanote', Buffer.alloc(sound.length))
  area.put('leer.fanote', '')
  area.put('pdf.fanote', await archive({ kind: 'pdf', pdf: pdfBytes(1).subarray(0, 900) }))
  area.put('alt.pdf', pdfBytes(2).subarray(0, 900))
  area.put('kein.pdf', 'Hallo')
  area.put('gut.pdf', pdfBytes(3))
  area.put('nullen.md', Buffer.alloc(50))
  area.put('latin.md', Buffer.from('Gr\xfc\xdfe', 'latin1'))
  area.put('gut.md', 'Grüße\n')
  const found = await integrity(area)
  const of = (name) => found.problems.filter((item) => item.note === name).map((item) => item.code)
  for (const name of ['gut.fanote', 'gut.pdf', 'gut.md']) assert.deepEqual(of(name), [], name)
  assert.ok(of('byte.fanote').some((code) => ['crc-mismatch', 'corrupt', 'size-mismatch'].includes(code)), of('byte.fanote').join())
  for (const name of ['kurz.fanote', 'halb.fanote', 'null.fanote', 'leer.fanote']) assert.equal(of(name).length, 1, `${name}: ${of(name)}`)
  assert.deepEqual([of('pdf.fanote'), of('alt.pdf'), of('kein.pdf')].map((list) => list.length > 0 && list.every((code) => code.startsWith('pdf-'))), [true, true, true], JSON.stringify([of('pdf.fanote'), of('alt.pdf'), of('kein.pdf')]))
  assert.deepEqual([of('nullen.md'), of('latin.md')], [['only-zeros'], ['not-utf8']])
  // The quick check reads only the beginning: it finds what does not open and says that it looked no further.
  const { data } = await readerOf(area).run('vault_audit', { checks: ['damaged'] })
  assert.deepEqual(data.notChecked, [{ check: 'damaged', why: 'only-first-bytes', next: { tool: 'check_integrity' } }])
  assert.deepEqual(Object.keys(codes(await check(area, 'damaged'))).filter((name) => name.endsWith('.fanote')).sort(), ['leer.fanote', 'null.fanote'])
})

/** The same archive with another manifest, everything else in order. */
const withManifest = (bytes, change) => {
  const parts = []
  for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
    const [method, size, name, extra] = [bytes.readUInt16LE(at + 8), bytes.readUInt32LE(at + 18), bytes.readUInt16LE(at + 26), bytes.readUInt16LE(at + 28)]
    const from = at + 30 + name + extra
    const data = bytes.subarray(from, from + size)
    parts.push([bytes.toString('utf8', at + 30, at + 30 + name), method === 8 ? zlib.inflateRawSync(data) : data])
    at = from + size
  }
  const central = []
  const local = []
  let offset = 0
  for (const [name, original] of parts) {
    const data = name === 'manifest.json' ? utf8(JSON.stringify(change(JSON.parse(original.toString('utf8'))))) : original
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(0x21, 8); common.writeUInt32LE(zlib.crc32(data), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(name.length, 22)
    local.push(Buffer.from('PK\u0003\u0004', 'latin1'), common, utf8(name), data)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    central.push(Buffer.from('PK\u0001\u0002\u0014\u0000', 'latin1'), common, tail, utf8(name))
    offset += 30 + name.length + data.length
  }
  const index = Buffer.concat(central)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(parts.length, 4); end.writeUInt16LE(parts.length, 6); end.writeUInt32LE(index.length, 8); end.writeUInt32LE(offset, 12)
  return Buffer.concat([...local, index, Buffer.from('PK\u0005\u0006', 'latin1'), end])
}
test('check_integrity compares the content hash itself, not only the parts', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  const sound = await archive({ text: '# Text\n' })
  area.put('gleich.fanote', withManifest(sound, (manifest) => manifest))
  area.put('anders.fanote', withManifest(sound, (manifest) => ({ ...manifest, contentHash: 'a'.repeat(64) })))
  assert.deepEqual((await integrity(area)).problems.map((item) => [item.note, item.code, item.severity]), [['anders.fanote', 'content-hash-mismatch', 'high']])
})

test('check_integrity goes on with its cursor, also when one archive alone has many broken entries', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`files/teil-${index}.txt`, `Inhalt ${index} `.repeat(20)]))
  const bytes = Buffer.from(await archive({ extra: many }))
  // Breaks every packed entry from the first of them to the central directory.
  for (let at = bytes.indexOf('files/teil-0.txt', bytes.indexOf('note.md') + 5000 > 0 ? bytes.lastIndexOf('files/teil-0.txt', bytes.indexOf('PK\u0001\u0002', 0, 'latin1')) : 0) + 20; at < bytes.indexOf('PK\u0001\u0002', 0, 'latin1') - 600; at += 60) bytes[at] ^= 0x55
  area.put('b viele.fanote', bytes)
  for (const name of ['a', 'c', 'd', 'e']) area.put(`${name}.pdf`, `${name} kein PDF`)
  const reader = readerOf(area)
  const seen = []
  let cursor
  for (let round = 0; round < 10; round += 1) {
    const { data, next, complete } = await named(reader, 'check_integrity', { limit: 2, ...(cursor ? { cursor } : {}) })
    seen.push(...data.problems.map((item) => item.note))
    if (complete) { cursor = null; break }
    assert.ok(next)
    cursor = next
  }
  assert.equal(cursor, null)
  assert.deepEqual([...new Set(seen)], ['a.pdf', 'b viele.fanote', 'c.pdf', 'd.pdf', 'e.pdf'])
  assert.ok(seen.filter((name) => name.startsWith('b')).length <= 21)
  await assert.rejects(reader.run('check_integrity', { cursor: 'n-000000000000' }), { code: 'not-found' })
})

test('old names: chains, loops, lost targets, two notes for one, a damaged list', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  for (const name of ['A', 'B', 'Ziel']) area.put(`${name}.fanote`, await archive({ text: `# ${name}\n` }))
  area.put('Wieder.md', '# Wieder da\n')
  const list = (aliases) => area.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases }))
  list({ 'alt.md': 'A.fanote' })
  assert.deepEqual(await check(area, 'aliases'), [])
  list({ 'k1.md': 'k2.md', 'k2.md': 'A.fanote', 'r1.md': 'r2.md', 'r2.md': 'r1.md', 'weg.md': 'Weg.fanote', 'Wieder.md': 'B.fanote', '../aus.md': 'A.fanote', 'x.md': 'Ziel.fanote', 'y.pdf': 'Ziel.fanote', 'z/x.md': 'Ziel.fanote' })
  const found = await check(area, 'aliases')
  const by = codes(found, 'alias')
  assert.deepEqual([by['k1.md'], by['r1.md'], by['r2.md'], by['weg.md'], by['Wieder.md']], ['chain', 'loop', 'loop', 'target-missing', 'old-name-in-use'])
  assert.deepEqual(found.find((item) => item.code === 'several-old-names'), { severity: 'medium', aliases: ['x.md', 'y.pdf', 'z/x.md'], target: 'Ziel.fanote', code: 'several-old-names' })
  assert.equal(found.find((item) => item.code === 'path-outside-vault').count, 1)
  area.put('.fanotes/fanote-aliases.json', '{"v":1,"aliases":{')
  assert.deepEqual((await check(area, 'aliases')).map((item) => item.code), ['list-damaged'])
  // Reported, not put aside.
  assert.equal(fs.readFileSync(path.join(area.vault, '.fanotes/fanote-aliases.json'), 'utf8'), '{"v":1,"aliases":{')
})

test('handwriting beside archives: whose it is, or that nobody can say', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  const drawn = (name, text, more = {}) => famdText(text, { ink: inkDoc(name, more) })
  const note = async (name, options) => area.put(`${name}.fanote`, await archive(options))
  await note('Text', { text: '# Text\n' }); area.put('Text.famd', drawn('i1', '# Text\n'))
  await note('Anker', { text: '# A\n\n<!-- fanotes-ink:i2 -->\n' }); area.put('Anker.famd', drawn('i2', 'anderes'))
  await note('Allein', { text: '# Allein\n' }); area.put('Allein.famd', drawn('i3', 'anderer Text'))
  await note('Beide', { text: '# Beide\n' }); await note('Beide (PDF)', { kind: 'pdf' }); area.put('Beide.famd', drawn('i4', 'keiner der beiden'))
  await note('Beide2', { text: '# Beide2\n' }); await note('Beide2 (2)', { kind: 'pdf' }); area.put('Beide2.famd', drawn('i5', 'keiner'))
  await note('Skript', { kind: 'pdf' }); area.put('Skript.famd', drawn('i6', ''))
  await note('Blatt', { text: '# Blatt\n' }); area.put('Blatt.famd', drawn('i7', 'x', { pdfFrame: { width: 100, height: 100 } }))
  await note('Kaputt', { text: '# Kaputt\n' }); area.put('Kaputt.famd', '# x\n\n```fanotes-famd\nnicht lesbar')
  await note('Seite', { kind: 'famd', text: 'Seite' }); area.put('Seite.famd', drawn('i8', 'Seite'))
  // Beside old files it is part of the note, no question at all.
  area.put('Alt.md', '# Alt\n'); area.put('Alt.famd', drawn('i9', '# Alt\n'))
  const found = await check(area, 'ink')
  const by = codes(found)
  assert.deepEqual([by['Text.famd'], by['Anker.famd'], by['Allein.famd'], by['Beide.famd'], by['Beide2.famd'], by['Skript.famd'], by['Blatt.famd'], by['Seite.famd'], by['Alt.md']], ['belongs', 'belongs', 'belongs', 'unclear', 'unclear', 'beside-pdf', 'pdf-missing', undefined, undefined], JSON.stringify(by))
  assert.deepEqual(found.filter((item) => item.code === 'unclear').map((item) => item.severity), ['medium', 'medium'])
  assert.equal(found.find((item) => item.note === 'Text.famd').beside, 'Text.fanote')
  // An old file beside the archive is another matter than handwriting that waits.
  assert.deepEqual(codes(await check(area, 'same-stem')), { 'Seite.famd': 'not-imported' })
})

test('after a real conversion, its undo and an import nothing sound is called damaged', { timeout: 40_000 }, async (context) => {
  const { buildVault } = await import('../../scripts/lib/old-format-vault.mjs')
  const convert = require('../fanote-convert.cjs')
  const { createImporter } = require('../fanote-import.cjs')
  const converter = convert.createConverter({ appVersion: 'test', deviceName: 'Testgerät' })
  const area = space(context)
  await buildVault(area.vault)
  const before = await named(readerOf(area), 'vault_audit')
  assert.equal(before.data.checks.some((item) => item.severity === 'high'), false, JSON.stringify(before.data.findings.filter((item) => item.severity === 'high')))

  const { migrationId } = await converter.convertVault(area.vault)
  const after = await named(readerOf(area), 'vault_audit')
  const bad = after.data.findings.filter((item) => ['high', 'medium'].includes(item.severity))
  assert.deepEqual(bad.map((item) => [item.check, item.code, item.note ?? item.target]), [['conflict-copies', 'open', 'Zelle (Konflikt Laptop 2026-01-01 10-00).fanote']])
  assert.deepEqual(after.data.findings.filter((item) => item.check === 'renamed').map((item) => [item.note, item.code, item.was]).sort(), [['Alt (2).fanote', 'by-conversion', 'Alt.md'], ['Dup (2).fanote', 'by-conversion', 'Dup.pdf']])
  assert.deepEqual((await integrity(area)).problems, [])
  const runs = (await named(readerOf(area), 'conversions', { state: 'removed' })).data
  assert.ok(runs.total >= 13 && runs.runs[0].finishedAt && !runs.runs[0].undoneAt)
  // The old name leads to the archive.
  assert.equal((await named(readerOf(area), 'note_info', { note: 'Fach/Bio.pdf' })).data.note, 'Fach/Bio.fanote')

  // A new note took the old name meanwhile. The undo either puts the old one beside it, or cannot end and says so.
  area.put('Kalender.md', '# Neu\n')
  const undo = await converter.revertVault(area.vault, migrationId)
  const undone = (await named(readerOf(area), 'conversions', { state: 'reverted' })).data
  assert.ok(undone.total >= 12)
  const moved = undone.notes.filter((item) => item.undoneAs && item.undoneAs !== item.from)
  const last = (await named(readerOf(area), 'vault_audit')).data.findings
  if (undo.failed.length) assert.ok(last.some((item) => item.code === 'undo-unfinished'))
  else {
    assert.ok(undone.runs[0].undoneAt)
    assert.deepEqual(moved.map((item) => item.from), ['Kalender.md'])
    assert.deepEqual(last.filter((item) => item.code === 'by-undo').map((item) => [item.note, item.was]), [[moved[0].undoneAs, 'Kalender.md']])
  }
  assert.deepEqual(last.filter((item) => item.severity === 'high'), [])
  assert.deepEqual((await integrity(area)).problems.filter((item) => item.severity === 'high'), [])

  // The importer instead of the converter: "X (PDF)" beside "X".
  const other = space(context)
  await buildVault(other.vault)
  await createImporter({ appVersion: 'test', deviceName: 'Testgerät', settleMs: 0 }).run(other.vault, { exclude: [] })
  const imported = await named(readerOf(other), 'vault_audit')
  assert.deepEqual(imported.data.findings.filter((item) => item.severity === 'high'), [])
  assert.ok(imported.data.findings.some((item) => item.check === 'renamed' && item.note === 'Dup (PDF).fanote' && item.code === 'by-import' && item.was === 'Dup.pdf'), JSON.stringify(imported.data.findings.filter((item) => item.check === 'renamed')))
  assert.equal(imported.data.findings.some((item) => item.check === 'ink' && item.code === 'unclear'), false)
  const { backups } = (await named(readerOf(other), 'conversions')).data
  assert.ok(backups.some((run) => run.kind === 'import' && run.imported > 10))
})

test('names after an undo and an import: with a record, and "X (2)" that is only a title', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  for (const name of ['Plan.md', 'Plan (2).md', 'Kapitel (2).md', 'Lose.md', 'Lose (2).md']) area.put(name, `# ${name}\n`)
  area.put('Buch.fanote', await archive({ text: '# Buch\n' }))
  area.put('Buch (PDF).fanote', await archive({ kind: 'pdf' }))
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, id: 'run-000001', migrations: { 'run-000001': { startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:05:00.000Z', revertStartedAt: '2026-12-02T10:00:00.000Z', revertedAt: '2026-12-02T10:01:00.000Z', mode: 'local' } }, items: [
    { migrationId: 'run-000001', kind: 'markdown', mainPath: 'Plan.md', desired: 'Plan.fanote', target: 'Plan.fanote', naming: 'numbered', legacy: {}, state: 'reverted', revertedAs: { mainPath: 'Plan (2).md' } },
  ] }))
  area.put('.fanotes/legacy-backup/import-0001/.backup-info.json', JSON.stringify({ kind: 'import', createdAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:01:00.000Z' }))
  area.put('.fanotes/legacy-backup/import-0001/.import-log.jsonl', `${JSON.stringify({ mainPath: 'Buch.pdf', target: 'Buch (PDF).fanote' })}\n`)
  const found = await check(area, 'renamed')
  assert.deepEqual(found.map((item) => [item.note, item.code, item.was]).sort(), [['Buch (PDF).fanote', 'by-import', 'Buch.pdf'], ['Lose (2).md', 'no-record', 'Lose.md'], ['Plan (2).md', 'by-undo', 'Plan.md']])
  assert.ok(found.every((item) => item.severity === 'info'))
})

test('unfinished and failed conversions and imports, damaged records', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  area.put('A.md', '# A\n')
  const item = (state, name = 'A', more = {}) => ({ migrationId: 'run-000001', kind: 'markdown', mainPath: `${name}.md`, desired: `${name}.fanote`, target: `${name}.fanote`, naming: 'numbered', legacy: {}, state, ...more })
  const record = (items, run = {}) => area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, id: 'run-000001', migrations: { 'run-000001': { startedAt: '2026-12-01T10:00:00.000Z', mode: 'local', ...run } }, items }))
  const found = async () => (await check(area, 'leftovers')).map((entry) => entry.code).sort()
  record([item('removed')], { finishedAt: '2026-12-01T11:00:00.000Z' })
  assert.deepEqual(await found(), [])
  record([item('planned'), item('written', 'B'), item('verified', 'C'), item('failed', 'D', { attempts: 3 }), item('neu-erfunden', 'E'), { mainPath: '../aus.md', state: 'failed' }])
  assert.deepEqual(await found(), ['conversion-failed', 'conversion-unfinished', 'notes-in-conversion'])
  const { data } = await named(readerOf(area), 'conversions')
  assert.deepEqual(data.states, { planned: 1, written: 1, verified: 1, failed: 1, other: 1 })
  assert.deepEqual(data.notes.map((entry) => entry.from).sort(), ['A.md', 'B.md', 'C.md', 'D.md'])
  record([item('removed')], { finishedAt: '2026-12-01T11:00:00.000Z', revertStartedAt: '2026-12-02T11:00:00.000Z' })
  assert.deepEqual(await found(), ['undo-unfinished'])
  area.put('.fanotes/fanote-migration.json', '{"v":1,')
  area.put('.fanotes/fanote-migration.json.damaged-20261201', 'x')
  area.put('.fanotes/legacy-backup/import-0002/.backup-info.json', JSON.stringify({ kind: 'import', createdAt: '2026-12-01T10:00:00.000Z' }))
  area.put('.fanotes/legacy-backup/import-0002/.leaving/x.md', 'x')
  assert.deepEqual(await found(), ['conversion-record-copies', 'conversion-record-damaged', 'import-unfinished'])
})

test('side pages, worksheets and drawings no note uses', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  const [used, inBoth, unused] = ['aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', 'bbbbbbbb-1111-4111-8111-aaaaaaaaaaaa', 'cccccccc-1111-4111-8111-aaaaaaaaaaaa']
  area.put('Note.md', `# N\n<!-- fanotes-worksheet:${used} -->\n<!-- fanotes-ink:ink-1 -->\n`)
  area.put('Seite.famd', famdText('', { ink: inkDoc('s'), worksheets: [inBoth] }))
  for (const id of [used, inBoth, unused]) area.put(`.fanotes/worksheets/${id}.png`, 'x')
  area.put('.fanotes/assets/ink-1.json', '{}'); area.put('.fanotes/assets/ink-9.json', '{}')
  area.put('Da.pdf', pdfBytes(1)); area.put('.fanotes/pdf-side/Da.pdf.famd', famdText('', { ink: inkDoc('a') }))
  area.put('.fanotes/pdf-side/Weg.pdf.famd', famdText('', { ink: inkDoc('b') }))
  area.put('Neu.fanote', await archive({ kind: 'pdf' })); area.put('.fanotes/pdf-side/Neu.pdf.famd', famdText('', { ink: inkDoc('c') }))
  const found = codes((await check(area, 'loose-files')).filter((item) => item.code !== 'old-format'), 'file')
  assert.deepEqual(found, { [`.fanotes/worksheets/${unused}.png`]: 'worksheet-unused', '.fanotes/assets/ink-9.json': 'drawing-unused', '.fanotes/pdf-side/Weg.pdf.famd': 'side-pages-without-pdf', '.fanotes/pdf-side/Neu.pdf.famd': 'side-pages-beside-archive' })
  // One note cannot be read: it might be the one that uses them.
  area.put('Zu.fanote', 'kein Archiv')
  assert.deepEqual((await check(area, 'loose-files')).filter((item) => /unused/u.test(item.code)), [])
})

test('links, orphans, duplicates, empty notes, names and versions kept beside a note', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  area.put('Start.md', '[[Ziel]] [[Fehlt]] [[Alt]] [x](Ordner/Ziel.md) [y](https://example.org/) ![](bild.png) ![](weg.png)\n`[[Im Code]]`\n```\n[[Auch Code]]\n```\n')
  area.put('Ziel.fanote', await archive({ text: '# Ziel\n[[Start]]\n' }))
  area.put('Ordner/Ziel.md', '# Anderes Ziel\n')
  area.put('Neu.fanote', await archive({ text: '# Neu\n' }))
  area.put('bild.png', 'x')
  area.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases: { 'Alt.md': 'Neu.fanote' } }))
  area.put('Gleich 1.md', 'Gleicher Text\n'); area.put('Gleich 2.md', 'Gleicher Text\n')
  area.put('Leer.md', ''); area.put('Leer.pdf', '')
  area.put('Leer Archiv.fanote', await archive({ text: '' }))
  area.put('Gleich 1 (Konflikt Laptop 2026-12-01 10-00).md', 'Alter Text\n')
  area.put('Weg (Konflikt Laptop 2026-12-01 10-00).md', 'Text\n')
  // Windows itself does not take the first and holds the next two for one.
  if (process.platform === 'linux') for (const name of ['con.md', 'Groß.md', 'GROß.md', 'a\u0308.md', '\u00e4.md']) area.put(name, name)
  assert.deepEqual((await check(area, 'links')).filter((item) => item.severity !== 'info').map((item) => [item.note, item.code, item.target]).sort(), [['Start.md', 'missing', 'Fehlt'], ['Start.md', 'old-name', 'Neu.fanote'], ['Start.md', 'picture-missing', 'weg.png']])
  assert.ok((await check(area, 'links')).some((item) => item.code === 'several-notes' && item.others === 1))
  const lonely = (await check(area, 'orphans')).map((item) => item.note)
  assert.deepEqual([lonely.includes('Start.md'), lonely.includes('Ziel.fanote'), lonely.includes('Ordner/Ziel.md'), lonely.includes('Leer.md')], [false, false, false, true])
  assert.deepEqual((await check(area, 'duplicate')).map((item) => [item.notes.sort(), item.code]), [[['Gleich 1.md', 'Gleich 2.md'], 'same-content']])
  assert.deepEqual((await check(area, 'empty')).map((item) => item.note).sort(), ['Leer Archiv.fanote', 'Leer.md', 'Leer.pdf'])
  assert.deepEqual(codes(await check(area, 'conflict-copies')), { 'Gleich 1 (Konflikt Laptop 2026-12-01 10-00).md': 'open', 'Weg (Konflikt Laptop 2026-12-01 10-00).md': 'original-missing' })
  const names = await check(area, 'names')
  if (process.platform === 'linux') {
    assert.ok(names.some((item) => item.file === 'con.md' && item.code === 'not-on-windows'))
    assert.deepEqual(names.filter((item) => item.files).map((item) => item.code).sort(), ['only-case-differs', 'only-letter-form-differs'])
  }
})

test('gaps of the sync: only files it should know and does not', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  for (const name of ['Alt.md', 'Bekannt.md', 'Privat/P.md', 'Mit mir geteilt/G.md', 'Bild.png']) area.put(name, name)
  area.put('Eben.md', 'x', 0)
  // The copying above gave every file a new change time; the sync took place after it.
  const state = (change) => syncState(area, ['Bekannt.md'], (value) => { value.lastSyncAt = new Date(Date.now() + 2 * 3_600_000).toISOString(); change?.(value) })
  state((value) => { value.files['Weg.md'] = { id: 'remote-000009', revision: 1, size: 1, mtimeMs: 1 }; value.files['Geht.md'] = { id: 'remote-000010', revision: 1, size: 1, mtimeMs: 1 }; value.pendingDeletes = ['Geht.md'] })
  area.config({ syncExcludedFolders: 'Privat' })
  assert.deepEqual(codes(await check(area, 'sync-gap'), 'file'), { 'Alt.md': 'unknown-to-sync', 'Eben.md': 'unknown-to-sync', 'Weg.md': 'gone-here' })
  state((value) => { value.lastSyncAt = new Date(Date.now() - 60_000).toISOString() })
  assert.deepEqual(await check(area, 'sync-gap'), [])
  fs.rmSync(path.join(area.profile, 'sync'), { recursive: true })
  const { data } = await readerOf(area).run('vault_audit', { checks: ['sync-gap'] })
  assert.deepEqual(data.notChecked, [{ check: 'sync-gap', why: 'no-sync-record' }])
  await assert.rejects(readerOf(area).run('sync_files', {}), { code: 'not-found' })
})

test('linked folders: read at their place, and named when they cannot be reached', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  const outside = path.join(area.base, 'Netzlaufwerk')
  fs.mkdirSync(path.join(outside, 'Tief'), { recursive: true })
  fs.writeFileSync(path.join(outside, 'Tief', 'N.md'), '# N\n')
  for (const name of ['Bio', 'Weit']) fs.mkdirSync(path.join(area.vault, name))
  area.put('Start.md', '[[Weit/Fern]] [[Bio/Tief/N]]\n')
  const locations = { version: 1, vaults: { [area.vault]: { Bio: [outside], Weit: [path.join(area.base, 'nicht-da')] } } }
  area.own('folder-locations.json', JSON.stringify(locations))
  const list = (await named(readerOf(area), 'vault_list')).data.notes.map((item) => item.note).sort()
  assert.deepEqual(list, ['Bio/Tief/N.md', 'Start.md'], 'format of folder-locations.json')
  assert.deepEqual(await check(area, 'linked-folders'), [{ severity: 'medium', folder: 'Weit', code: 'offline' }])
  fs.rmdirSync(path.join(area.vault, 'Bio'))
  assert.deepEqual((await check(area, 'linked-folders')).map((item) => [item.folder, item.code]), [['Weit', 'offline'], ['Bio', 'no-folder-in-vault']])
  fs.mkdirSync(path.join(area.vault, 'Bio'))
  // A link into it is not called broken: nobody can say.
  assert.deepEqual(await check(area, 'links'), [])
  area.own('folder-locations.json', '{')
  assert.deepEqual((await check(area, 'linked-folders')).map((item) => item.code), ['list-damaged'])
})

test('a symbolic link, a pipe or a folder with the name of a note is never followed or waited for', { timeout: 10_000, skip: process.platform === 'win32' }, async (context) => {
  const area = space(context)
  fs.writeFileSync(path.join(area.base, 'geheim.md'), 'AUSSERHALB\n')
  fs.symlinkSync(path.join(area.base, 'geheim.md'), path.join(area.vault, 'Link.md'))
  fs.symlinkSync(area.base, path.join(area.vault, 'Schleife'))
  fs.mkdirSync(path.join(area.vault, 'Ordner.md'))
  require('node:child_process').execFileSync('mkfifo', [path.join(area.vault, 'Rohr.md')])
  area.put('Echt.md', '# Echt\n')
  const reader = readerOf(area)
  assert.deepEqual((await named(reader, 'vault_list')).data.notes.map((item) => item.note), ['Echt.md'])
  assert.equal((await reader.run('vault_overview', {})).data.symbolicLinksSkipped, 2)
  assert.equal((await reader.run('vault_search', { query: 'AUSSERHALB', names: true })).data.matches.length, 0)
  await assert.rejects(reader.run('note_content', { note: '../geheim.md' }), { code: 'not-found' })
  // Swapped between the list and the reading.
  fs.rmSync(path.join(area.vault, 'Echt.md'))
  fs.symlinkSync(path.join(area.base, 'geheim.md'), path.join(area.vault, 'Echt.md'))
  await assert.rejects(reader.run('note_content', { note: 'Echt.md' }), { code: 'failed' })
})

test('the list of checks: each has a severity, says what it needs, and runs on an empty vault', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  for (const [id, entry] of Object.entries(CHECKS)) {
    assert.ok(['high', 'medium', 'low', 'info'].includes(entry.severity) && ['names', 'heads', 'texts'].includes(entry.needs) && entry.about, id)
    assert.deepEqual(id === 'sync-gap' ? [] : await check(area, id), [], id)
  }
  assert.ok(core && store && sha && utf8)
})
