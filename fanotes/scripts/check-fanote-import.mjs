// The importer for old-format notes (electron/fanote-import.cjs, docs/FANOTE_FORMAT.md 11.6): every kind of note becomes
// an archive with its originals in the backup; a run killed at any point loses nothing and the next one ends like an
// uninterrupted run; names depend only on the files; notes that change, are locked, damaged, too large or in a
// read-only folder stay exactly as they are; a full disk; a second run changes nothing; never beside the conversion.
// Synthetic data in temp directories only. The two-device and account rules are in check-fanote-import-two-devices.mjs.
// Run: node scripts/check-fanote-import.mjs [--every-kill-point] (all of them, and 300 rounds of two programs at once)
// Child modes (internal): node scripts/check-fanote-import.mjs --child <vault> <faultJson>, --undo <vault> <faultJson>
import { AsyncLocalStorage } from 'node:async_hooks'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import nodeFs, { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { armFault, BOOKKEEPING, buildVault, fakePdf, FAMD_OWNERS, famdFor, FAULTS, ink, LEGACY_FAMILY, noise, ownerOfNote, PDF_LAYOUT, sha, snapshot, T0, UNCLEAR_WAITS, utf8, walkFiles, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const { createImporter, registerFanoteImportIpc, IMPORT_CHANNELS, vaultsInUse } = require('../electron/fanote-import.cjs')
const convert = require('../electron/fanote-convert.cjs')
const { createForeignInk } = require('../electron/fanote-foreign-ink.cjs')
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { core } = store
const CHILD_FILE = fileURLToPath(import.meta.url)
const NOW = T0 + 86_400_000
const importerFor = (extra = {}) => createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => NOW, settleMs: 0, ...extra })
const importAll = async (root, extra = {}, options = {}) => importerFor(extra).run(root, { exclude: [], ...options })

if (process.argv[2] === '--child') {
  const [, , , root, faultJson] = process.argv
  const fault = JSON.parse(faultJson)
  armFault(fault)
  let previews = 0
  const importer = importerFor({ renderPreview: async () => { previews += 1; if (fault.fn === 'preview' && previews === fault.n) process.kill(process.pid, 'SIGKILL'); return null } })
  for (let batch = 1; (await importer.run(root, { exclude: [], limit: 3 })).more; batch += 1) if (fault.fn === 'batch' && batch === fault.n) process.kill(process.pid, 'SIGKILL')
  process.exit(0)
}

if (process.argv[2] === '--undo') {
  const fault = JSON.parse(process.argv[4])
  if (fault.links === false) fsp.link = async () => { throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }) }
  armFault(fault)
  await convert.createConverter({ now: () => NOW }).revertVault(process.argv[3], null, { allArchives: true })
  process.exit(0)
}

if (process.argv[2] === '--other') {
  const { createInterface } = await import('node:readline')
  console.log('ready')
  for await (const root of createInterface({ input: process.stdin })) console.log(JSON.stringify(await importAll(root)))
  process.exit(0)
}

const results = []
const test = async (name, body) => {
  const started = Date.now()
  try { await body(); results.push(['PASS', `${name} (${Date.now() - started} ms)`]) } catch (error) { results.push(['FAIL', name, error]) }
}
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-import-'))
let counter = 0
const empty = async (files = {}) => {
  const root = path.join(scratch, `vault-${counter += 1}`)
  await fsp.mkdir(root, { recursive: true })
  for (const [relative, data] of Object.entries(files)) await write(root, relative, typeof data === 'string' ? utf8(data) : data, 3)
  return root
}
const full = async () => {
  const root = path.join(scratch, `vault-${counter += 1}`)
  await buildVault(root)
  return root
}
const at = (root, relative) => path.join(root, ...relative.split('/'))
const has = (root, relative) => fsp.lstat(at(root, relative)).then(() => true, () => false)
const archiveOf = async (root, relative) => (await store.readFanoteFile(at(root, relative))).archive
const visible = async (root) => (await walkFiles(root, '', (file) => file.startsWith('.')))
const leftOf = (result) => Object.fromEntries(result.left.map(({ path: file, reason }) => [file, reason]))
/** Archives without their previews and times: what makes two of them the same note. */
const contentSnapshot = async (root) => {
  const result = await snapshot(root)
  for (const file of Object.keys(result)) if (file.endsWith('.fanote')) result[file] = (await archiveOf(root, file)).manifest.contentHash
  return result
}
/** Every original is in the vault, in a backup or inside an archive, byte for byte. */
const assertNothingLost = async (root, before, label) => {
  const held = new Set(Object.values(await snapshot(root, (file) => file.endsWith('.tmp'))))
  for (const file of await walkFiles(root)) {
    if (!file.endsWith('.fanote')) continue
    const opened = await store.readFanoteFile(at(root, file)).catch(() => null)
    if (opened) for (const bytes of (await opened.archive.readAll()).values()) held.add(sha(bytes))
  }
  for (const [file, hash] of Object.entries(before)) assert.ok(held.has(hash), `${file} is lost (${label})`)
}

await test('every kind of note is imported, nothing of it is left loose, and the backup holds every original', async () => {
  const root = await full()
  const before = await snapshot(root)
  const result = await importAll(root)
  const after = await snapshot(root)
  assert.deepEqual(result.left, [])
  assert.equal(result.imported, 13)
  assert.deepEqual((await visible(root)).filter((file) => !/^(?:bild\.png|x\.md\.tmp|~\$Sperre\.md|Mit mir geteilt\/)/u.test(file)), [
    'Alt (Konflikt alte Datei ' + sha(utf8(`note.md\0${before['Alt.md']}\n`)).slice(0, 8) + ' 2026-01-01 00-00).fanote',
    'Alt.fanote', 'Aufsatz.fanote', 'Dup (PDF).fanote', 'Dup.fanote', 'Fach/Bio.fanote', 'Hausaufgaben.fanote', 'Kalender.fanote',
    'Ordner/Tief/Notiz.fanote', 'Roman.fanote', 'Skizze.fanote', 'Zelle (Konflikt Laptop 2026-01-01 10-00).fanote', 'Zelle.fanote', 'Zweit.fanote',
  ].sort())
  assert.equal(after['Alt.fanote'], before['Alt.fanote'], 'an archive that was there is never touched')
  for (const file of ['Mit mir geteilt/Geteilt.md', 'bild.png', '.versteckt.md', '~$Sperre.md', 'x.md.tmp', '.trash/alt.md', '.fanotes/assets/unused.json', '.fanotes/assets/ink-1.json']) assert.equal(after[file], before[file], file)
  assert.ok(!Object.keys(after).some((file) => file.startsWith('.fanotes/worksheets/')), 'pictures no loose note shows any more are in the archives')
  for (const [file, hash] of Object.entries(before)) {
    if (after[file] !== undefined) continue
    assert.ok(result.removedPaths.includes(file), `${file} is reported as removed`)
    assert.equal(sha(await fsp.readFile(at(root, `${result.backup}/${file}`))), hash, `backup of ${file}`)
  }
  assert.deepEqual((await archiveOf(root, 'Fach/Bio.fanote')).names.sort(), ['document.pdf', 'note.famd', 'preview.pdf', 'side-pages.famd'])
  assert.deepEqual((await archiveOf(root, 'Roman.fanote')).names.sort(), ['bible/figur.md', 'preview.pdf', 'scenes/a1.md', 'snapshots/s1.json', 'story.json'])
  assert.equal((await archiveOf(root, 'Aufsatz.fanote')).manifest.legacyExtension, '.markdown')
  assert.equal((await archiveOf(root, 'Dup.fanote')).has('note.famd'), true, 'the ink goes to the note whose text it mirrors')
})

await test('a second run changes nothing: no file, no new backup folder', async () => {
  const root = await full()
  await importAll(root)
  const before = await snapshot(root, () => false)
  const again = await importAll(root)
  assert.deepEqual([again.imported, again.duplicates, again.left, again.backup], [0, 0, [], null])
  assert.deepEqual(await snapshot(root, () => false), before)
})

await test('names depend only on the files: two devices with other names, clocks and file times get the same names and content', async () => {
  const files = {
    'X.pdf': fakePdf(600, 1), 'X.md': '# X\n', 'X.markdown': '# X zwei\n', 'X.famd': famdFor('', { ink: { ...ink(2), pdfLayout: PDF_LAYOUT } }), 'X.story/story.json': '{"title":"X"}',
    'Nur.pdf': fakePdf(500, 2), 'Nur.famd': famdFor('', { ink: ink(3) }), 'bio.md': 'klein\n', 'Bio.md': 'gross\n', [`Lang/${'ä'.repeat(123)}.md`]: 'lang\n', [`Lang/${'ä'.repeat(123)}.pdf`]: fakePdf(400, 5),
  }
  const first = await empty(files)
  const second = await empty(Object.fromEntries(Object.entries(files).reverse()))
  for (const file of Object.keys(files)) await fsp.utimes(at(second, file), new Date(T0 - 9e9), new Date(T0 - 9e9))
  await importAll(first, { deviceName: 'Laptop' })
  await importAll(second, { deviceName: 'Tablet', now: () => NOW + 4e9 })
  assert.deepEqual(await contentSnapshot(first), await contentSnapshot(second))
  const names = await visible(first)
  for (const name of ['X.fanote', 'X (Markdown).fanote', 'X (PDF).fanote', 'X (Schreibprojekt).fanote', 'Nur.fanote', 'Bio.fanote', 'bio (Markdown).fanote']) assert.ok(names.includes(name), `${name}: ${names.join(', ')}`)
  assert.equal(await (await archiveOf(first, 'X.fanote')).readText('note.md'), '# X\n')
  assert.ok(names.every((name) => Buffer.byteLength(path.basename(name)) <= 255))
})

await test('a taken name: a note of another kind gets the next labelled name, an edited old file a conflict name the conflicts page knows', async () => {
  const root = await empty({ 'A.md': 'eins\n', 'B.md': 'neu\n' })
  await importAll(root)
  await write(root, 'A.pdf', fakePdf(300, 1), 2)
  await write(root, 'A (PDF).fanote', utf8('kein Archiv'), 2)
  await write(root, 'B.md', utf8('alt, woanders bearbeitet\n'), 2)
  const result = await importAll(root)
  const names = await visible(root)
  assert.ok(names.includes('A (PDF 2).fanote'), names.join(', '))
  assert.equal(await fsp.readFile(at(root, 'A (PDF).fanote'), 'utf8'), 'kein Archiv')
  const conflict = names.find((name) => name.startsWith('B (Konflikt'))
  assert.match(conflict, /^B \(Konflikt alte Datei [0-9a-f]{8} \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.fanote$/u)
  assert.equal(await (await archiveOf(root, conflict)).readText('note.md'), 'alt, woanders bearbeitet\n')
  assert.equal(await (await archiveOf(root, 'B.fanote')).readText('note.md'), 'neu\n')
  assert.equal(result.imported, 2)
  // The same old file once more: it is in the conflict archive already.
  await write(root, 'B.md', utf8('alt, woanders bearbeitet\n'), 2)
  const again = await importAll(root)
  assert.deepEqual([again.imported, again.duplicates], [0, 1])
  assert.deepEqual(await visible(root), names)
})

await test('an old copy that comes back is only removed (backup first), also with other line endings or other page statistics', async () => {
  const root = await empty({ 'A.md': 'eins\nzwei\n', 'H.famd': famdFor('Text\n', { ink: ink(4) }) })
  await importAll(root)
  const before = await visible(root)
  await write(root, 'A.md', utf8('eins\r\nzwei\r\n'), 2)
  await write(root, 'H.famd', famdFor('Text\n', { ink: ink(4), updatedAt: '2026-05-05T05:05:05.000Z', pageStats: { openCount: 3 } }), 2)
  const result = await importAll(root)
  assert.deepEqual([result.imported, result.duplicates, result.left], [0, 2, []])
  assert.deepEqual(await visible(root), before)
  assert.equal(await fsp.readFile(at(root, `${result.backup}/A.md`), 'utf8'), 'eins\r\nzwei\r\n')
  // Same text but other ink is another version.
  await write(root, 'H.famd', famdFor('Text\n', { ink: ink(5) }), 2)
  assert.equal((await importAll(root)).imported, 1)
  assert.equal((await visible(root)).length, before.length + 1)
})

await test('a note that happens to equal another note\'s archive is imported under its own name', async () => {
  const root = await empty({ 'Mathe.md': 'gleich\n', 'Mathe (Kopie).md': 'gleich\n' })
  await importAll(root, {}, { limit: 1 })
  await importAll(root)
  assert.deepEqual(await visible(root), ['Mathe (Kopie).fanote', 'Mathe.fanote'])
})

await test('changed while importing: the note stays loose with the new text, no archive stays beside it, the old text is kept', async () => {
  for (const how of ['in place', 'replaced']) {
    const root = await empty({ 'A.md': 'vorher\n', 'A.famd': famdFor('vorher\n', { ink: ink(1) }), 'B.md': 'b\n' })
    const famdBytes = await fsp.readFile(at(root, 'A.famd'))
    const result = await importAll(root, { renderPreview: async ({ logicalPath }) => {
      if (logicalPath !== 'A.md') return null
      if (how === 'in place') await fsp.writeFile(at(root, 'A.md'), 'nachher\n')
      else { await fsp.writeFile(at(root, '.neu'), 'nachher\n'); await fsp.rename(at(root, '.neu'), at(root, 'A.md')) }
      return null
    } })
    assert.deepEqual(leftOf(result), { 'A.md': 'changed' }, how)
    assert.deepEqual(await visible(root), ['A.famd', 'A.md', 'B.fanote'], how)
    assert.equal(await fsp.readFile(at(root, 'A.md'), 'utf8'), 'nachher\n')
    assert.deepEqual(await fsp.readFile(at(root, 'A.famd')), famdBytes)
    assert.ok(!result.removedPaths.some((file) => file.startsWith('A.')))
    await assertNothingLost(root, { alt: sha(utf8('vorher\n')), neu: sha(utf8('nachher\n')) }, how)
    await write(root, 'A.md', utf8('nachher\n'), 1)
    assert.equal((await importAll(root)).imported, 1)
    assert.equal(await (await archiveOf(root, 'A.fanote')).readText('note.md'), 'nachher\n')
    assert.ok(!(await visible(root)).some((file) => file.includes('Konflikt')), 'no conflict copy for an ordinary edit')
  }
})

await test('a save between the last look and the removal is seen: the whole note goes back', async () => {
  const root = await empty({ 'A.md': 'vorher\n', 'A.famd': famdFor('vorher\n', { ink: ink(1) }) })
  const rename = fsp.rename
  let edited = false
  fsp.rename = async (from, to) => {
    if (!edited && String(to).includes('.leaving') && path.basename(String(from)) === 'A.md') { edited = true; await fsp.writeFile(from, 'im letzten Moment\n') }
    return rename(from, to)
  }
  let result
  try { result = await importAll(root) } finally { fsp.rename = rename }
  assert.ok(edited)
  assert.deepEqual(leftOf(result), { 'A.md': 'changed' })
  assert.deepEqual(await visible(root), ['A.famd', 'A.md'])
  assert.equal(await fsp.readFile(at(root, 'A.md'), 'utf8'), 'im letzten Moment\n')
})

await test('a locked file: the whole note stays as it was, and the next run imports it without a conflict copy', async () => {
  for (const locked of ['A.md', 'A.famd']) {
    const root = await empty({ 'A.md': 'a\n', 'A.famd': famdFor('a\n', { ink: ink(1) }), 'B.md': 'b\n' })
    const before = await snapshot(root)
    const rename = fsp.rename
    fsp.rename = async (from, to) => {
      if (path.basename(String(from)) === locked && String(to).includes('.leaving')) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      return rename(from, to)
    }
    let result
    try { result = await importAll(root) } finally { fsp.rename = rename }
    assert.deepEqual(leftOf(result), { 'A.md': 'locked' })
    const after = await snapshot(root)
    for (const file of ['A.md', 'A.famd']) assert.equal(after[file], before[file])
    assert.deepEqual(await visible(root), ['A.famd', 'A.md', 'B.fanote'])
    await importAll(root)
    assert.deepEqual(await visible(root), ['A.fanote', 'B.fanote'])
  }
})

await test('disk full at any write: the notes stay, nothing half written is left, what was finished is reported, a later run completes', async () => {
  const reference = await full()
  await importAll(reference)
  const wanted = await contentSnapshot(reference)
  let hits = 0
  for (const n of [2, 3, 4, 5, 6, 7, 8, 11, 13, 17, 21, 28, 34, 42, 55]) {
    const root = await full()
    const before = await snapshot(root)
    const open = fsp.open
    let calls = 0
    let hit = false
    fsp.open = async (file, flags, ...rest) => {
      const handle = await open(file, flags, ...rest)
      if (flags === 'r' || flags === fsp.constants.O_RDONLY || (typeof flags === 'number' && !(flags & fsp.constants.O_CREAT))) return handle
      calls += 1
      if (calls === n) { handle.writeFile = async () => { hit = true; throw Object.assign(new Error('full'), { code: 'ENOSPC' }) } }
      return handle
    }
    let error = null
    let done = null
    try { done = await importAll(root) } catch (caught) { error = caught } finally { fsp.open = open }
    if (hit) { hits += 1; assert.ok(error, `call ${n} reports the full disk`) }
    await assertNothingLost(root, before, `full at ${n}`)
    const gone = Object.keys(before).filter((file) => !file.startsWith('.fanotes/fanote-'))
    const now = await snapshot(root)
    for (const file of gone) if (now[file] === undefined) assert.ok((done ?? error.partial).removedPaths.includes(file), `${file} is reported (${n})`)
    assert.ok(!(await walkFiles(root)).some((file) => file !== 'x.md.tmp' && file.endsWith('.tmp')), `no temporary file is left (${n})`)
    await importAll(root)
    assert.deepEqual(await contentSnapshot(root), wanted, `complete after ${n}`)
  }
  assert.ok(hits >= 9, `${hits} writes failed`)
  // Too little room is seen before the first byte.
  const root = await full()
  const before = await snapshot(root, () => false)
  await assert.rejects(importAll(root, { freeBytes: async () => 1000 }), (caught) => caught.code === 'no-space')
  assert.deepEqual(await snapshot(root, () => false), before)
})

await test('damaged, empty, unreadable and too large notes stay byte for byte, are listed, and do not stop the others', async () => {
  const good = famdFor('Text\n', { ink: ink(6) })
  const root = await empty({
    'Kaputt.md': 'Text\n', 'Kaputt.famd': good.slice(0, Math.floor(good.length * 0.7)), 'Alleinleer.famd': '', 'Leer.famd': '', 'Nullen.famd': Buffer.alloc(500), 'Leerpdf.pdf': '', 'Kein.pdf': 'hallo',
    'Latin.md': Buffer.from([0x67, 0x72, 0xfc, 0x6e]), 'Gross.md': 'x'.repeat(60_000), 'Roman.story/szene.md': 'ohne story.json\n', 'Defekt.story/story.json': '{"title":', 'Gut.md': 'gut\n', 'Leer.md': '',
  })
  const before = await snapshot(root)
  const result = await importAll(root, {}, { maxArchiveBytes: 50_000 })
  assert.deepEqual(leftOf(result), {
    'Kaputt.md': 'damaged', 'Alleinleer.famd': 'damaged', 'Nullen.famd': 'damaged', 'Leerpdf.pdf': 'damaged', 'Kein.pdf': 'damaged', 'Latin.md': 'damaged', 'Gross.md': 'too-large', 'Roman.story': 'damaged', 'Defekt.story': 'damaged',
    // An empty companion belongs to a note of its stem: the Markdown of the same name stays with it. A .famd of 0 bytes is broken.
    'Leer.md': 'damaged',
  })
  const after = await snapshot(root)
  for (const file of Object.keys(before)) if (file !== 'Gut.md') assert.equal(after[file], before[file], file)
  assert.deepEqual((await visible(root)).filter((file) => file.endsWith('.fanote')), ['Gut.fanote'])
  const again = await snapshot(root, () => false)
  await importAll(root, {}, { maxArchiveBytes: 50_000 })
  assert.deepEqual(await snapshot(root, () => false), again, 'listing them again writes nothing')
})

await test('a picture that a loose note still shows stays; with a damaged .famd in the vault every picture stays', async () => {
  const id = 'cccccccc-3333-4333-8333-cccccccccccc'
  const marker = `<!-- fanotes-worksheet:${id} -->\n`
  const files = { 'A.md': marker, 'Geteilt/B.md': marker, [`.fanotes/worksheets/${id}.png`]: noise(900, 4), [`.fanotes/worksheets/${id}.json`]: '{}' }
  const root = await empty(files)
  const result = await importAll(root, {}, { exclude: ['Geteilt'] })
  assert.ok(await has(root, `.fanotes/worksheets/${id}.png`))
  assert.deepEqual(result.removedPaths, ['A.md'])
  assert.ok((await archiveOf(root, 'A.fanote')).has(`pictures/${id}.png`))
  const other = await empty({ ...files, 'Kaputt.famd': Buffer.alloc(40) })
  await importAll(other)
  assert.ok(await has(other, `.fanotes/worksheets/${id}.png`), 'nobody knows what the damaged note shows')
  // An edited old file whose loose pictures are gone takes them from the archive beside it.
  const third = await empty({ 'A.md': marker, [`.fanotes/worksheets/${id}.png`]: noise(900, 4) })
  await importAll(third)
  await write(third, 'A.md', utf8(`${marker}mehr\n`), 1)
  await importAll(third)
  const conflict = (await visible(third)).find((file) => file.includes('Konflikt'))
  assert.ok((await archiveOf(third, conflict)).has(`pictures/${id}.png`))
})

const asRoot = process.getuid?.() === 0
if (!asRoot && process.platform !== 'win32') {
  await test('read-only folders (in the vault and linked) are left alone and listed; nothing is written there', async () => {
    const root = await empty({ 'Fest/A.md': 'a\n', 'Frei/B.md': 'b\n', 'Buch.story/story.json': '{}' })
    const external = await empty({ 'C.md': 'c\n' })
    await fsp.mkdir(at(root, 'Physik'))
    const locked = [at(root, 'Fest'), at(root, 'Buch.story'), external]
    for (const directory of locked) await fsp.chmod(directory, 0o555)
    try {
      const result = await importAll(root, { folderLocations: () => ({ Physik: [external] }) })
      assert.deepEqual(leftOf(result), { 'Fest/A.md': 'read-only', 'Buch.story': 'read-only', 'Physik/C.md': 'read-only' })
      assert.deepEqual(await walkFiles(at(root, 'Fest')), ['A.md'])
      assert.deepEqual(await walkFiles(external), ['C.md'])
      assert.ok(await has(root, 'Frei/B.fanote'))
    } finally { for (const directory of locked) await fsp.chmod(directory, 0o755) }
  })
  await test('an unreadable note and a project with an unreadable folder or a link in it stay whole', async () => {
    const root = await empty({ 'A.md': 'a\n', 'R.story/story.json': '{}', 'R.story/zu/x.md': 'x\n', 'L.story/story.json': '{}', 'B.md': 'b\n' })
    await fsp.symlink(at(root, 'B.md'), at(root, 'L.story/link.md'))
    await fsp.chmod(at(root, 'A.md'), 0)
    await fsp.chmod(at(root, 'R.story/zu'), 0)
    try {
      const result = await importAll(root)
      assert.deepEqual(leftOf(result), { 'A.md': 'unreadable', 'R.story': 'unreadable', 'L.story': 'unreadable' })
      assert.ok(await has(root, 'R.story/story.json') && await has(root, 'L.story/story.json'))
    } finally { await fsp.chmod(at(root, 'A.md'), 0o644); await fsp.chmod(at(root, 'R.story/zu'), 0o755) }
  })
}

await test('linked folders: imported where they live, also on another drive; an unreachable one waits; unreadable links stop everything', async () => {
  const root = await empty({ 'Physik/Versteckt.md': 'alte Kopie\n', 'A.md': 'a\n' })
  const external = await empty({ 'Kraft.md': 'F = m a\n', 'Kraft.famd': famdFor('F = m a\n', { ink: ink(1) }) })
  const rename = fsp.rename
  const link = fsp.link
  const crosses = (from, to) => String(from).startsWith(external) !== String(to).startsWith(external)
  fsp.rename = async (from, to) => { if (crosses(from, to)) throw Object.assign(new Error('x'), { code: 'EXDEV' }); return rename(from, to) }
  fsp.link = async (from, to) => { if (crosses(from, to)) throw Object.assign(new Error('x'), { code: 'EXDEV' }); return link(from, to) }
  let result
  try { result = await importAll(root, { folderLocations: () => ({ Physik: [external], Weg: [path.join(scratch, 'nicht-da')] }) }) } finally { fsp.rename = rename; fsp.link = link }
  assert.deepEqual(await walkFiles(external), ['Kraft.fanote'])
  assert.equal(await fsp.readFile(at(root, `${result.backup}/Physik/Kraft.md`), 'utf8'), 'F = m a\n')
  assert.ok(await has(root, 'Physik/Versteckt.md'), 'the hidden folder behind the link is not touched')
  const other = await empty({ 'A.md': 'a\n' })
  await assert.rejects(importAll(other, { folderLocations: () => { throw new Error('links unreadable') } }))
  assert.deepEqual(await visible(other), ['A.md'])
})

/** The folder is on a drive of its own: nothing is renamed or linked into or out of it while `body` runs. */
const onOwnDrive = async (folder, body) => {
  const { rename, link } = fsp
  const inside = (target) => String(target).startsWith(`${folder}${path.sep}`)
  const other = (call) => async (from, to) => { if (inside(from) !== inside(to)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); return call(from, to) }
  fsp.rename = other(rename)
  fsp.link = other(link)
  try { return await body() } finally { fsp.rename = rename; fsp.link = link }
}
/** The share mounted at `folder` goes away: the empty folder it was mounted on is there instead. Returns how it comes back. */
const unmount = async (folder) => {
  await fsp.rename(folder, `${folder}.weg`)
  await fsp.mkdir(folder)
  return async () => { await fsp.rm(folder, { recursive: true }); await fsp.rename(`${folder}.weg`, folder) }
}
const LINKED_SIDE = '.fanotes/pdf-side/S/A.pdf.famd'
const linkedPages = famdFor('', { ink: ink(9) })
const withLinkedPdf = async (side = true) => {
  const root = await empty({ 'B.md': '# B\n', ...(side ? { [LINKED_SIDE]: linkedPages } : {}) })
  const share = await empty({ 'A.pdf': fakePdf(900, 5) })
  await fsp.mkdir(at(root, 'S'))
  return { root, share, config: { folderLocations: () => ({ S: [share] }) } }
}

await test('the share of a linked PDF goes away during its import: its side pages in the vault stay, also while it stays away, and go with it once it is back', async () => {
  for (const side of [true, false]) {
    const { root, share, config } = await withLinkedPdf(side)
    await onOwnDrive(share, async () => {
      let back = null
      const result = await importAll(root, { ...config, renderPreview: async ({ kind }) => { if (kind === 'pdf') back ??= await unmount(share); return null } })
      assert.deepEqual([leftOf(result), result.removedPaths], [{ 'S/A.pdf': 'changed' }, ['B.md']], 'nothing that is only away is named as removed')
      assert.deepEqual(await walkFiles(share), [], 'no archive stays on the disk below, where the next run would take it for the note')
      for (let run = 0; run < 2; run += 1) assert.deepEqual((await importAll(root, config)).removedPaths, [])
      assert.equal(await has(root, LINKED_SIDE), side)
      await back()
      assert.deepEqual((await importAll(root, config)).left, [])
      assert.deepEqual(await walkFiles(share), ['A.fanote'])
      const entries = await (await archiveOf(share, 'A.fanote')).readAll()
      assert.deepEqual([sha(entries.get('document.pdf')), entries.get('side-pages.famd') && sha(entries.get('side-pages.famd'))], [sha(fakePdf(900, 5)), side ? sha(linkedPages) : undefined])
      assert.equal(await has(root, LINKED_SIDE), false)
    })
  }
})

await test('an original the user deletes in that moment does not keep its note waiting', async () => {
  const { root, share, config } = await withLinkedPdf()
  await write(root, 'T.md', '# T\n', 3)
  await write(root, 'T.famd', famdFor('# T\n', { ink: ink(2) }), 3)
  const deleted = { pdf: path.join(share, 'A.pdf'), markdown: at(root, 'T.famd') }
  const first = await importAll(root, { ...config, renderPreview: async ({ kind, title }) => { if (title !== 'B') await fsp.rm(deleted[kind], { force: true }); return null } })
  assert.deepEqual(Object.keys(leftOf(first)).sort(), ['S/A.pdf', 'T.md'])
  const second = await importAll(root, config)
  assert.deepEqual(second.left, [])
  assert.deepEqual([await visible(root), await walkFiles(share), await has(root, LINKED_SIDE)], [['B.fanote', 'T.fanote'], ['A.fanote'], false])
  const third = await importAll(root, config)
  assert.deepEqual([third.imported, third.duplicates, third.left], [0, 0, []])
})

await test('the undo, and the share of the vault goes away: the archive in a linked folder stays until its side pages are in the vault', async () => {
  for (const when of ['before', 'after']) for (const allArchives of [false, true]) {
    const { root, share, config } = await withLinkedPdf()
    assert.deepEqual((await importAll(root, config)).left, [])
    const revert = () => convert.createConverter({ now: () => NOW, ...config }).revertVault(root, null, { allArchives })
    let back = null
    const { link } = fsp
    fsp.link = async (from, to) => {
      const now = to === path.join(share, 'A.pdf') && !back
      if (now && when === 'before') back = await unmount(root)
      await link(from, to)
      if (now && when === 'after') back = await unmount(root)
    }
    let result
    try { result = await revert() } finally { fsp.link = link }
    assert.ok(back, 'the vault went away in the middle')
    assert.ok(result.failed.some((entry) => entry.path === 'S/A.pdf'), when)
    assert.deepEqual([(await walkFiles(share)).includes('A.fanote'), result.removedPaths], [true, []], when)
    await back()
    assert.deepEqual((await revert()).failed, [])
    assert.deepEqual([await walkFiles(share), await visible(root), sha(await fsp.readFile(at(root, LINKED_SIDE)))], [['A.pdf'], ['B.md'], sha(linkedPages)])
  }
})

await test('archives beta.5 wrote into the folder hidden behind a linked one are repaired first, as by the conversion', async () => {
  const root = await empty({ 'Physik/Kraft.md': 'alt\n', 'Physik/Allein.md': 'nur hier\n' })
  await importAll(root)
  const external = await empty({ 'Kraft.md': 'F = m a\n' })
  const repairs = []
  const converter = convert.registerFanoteConversionIpc({ handle: () => {}, host: { vaultRoot: async () => root, isEnabled: () => true, deviceName: 'Test', settleMs: 0, folderLocations: () => ({ Physik: [external] }), knownSyncPaths: () => null, onLinkedRepair: (_root, result) => repairs.push(result) } })
  await createImporter(converter.host).run(root, { exclude: [] })
  const names = (await walkFiles(external)).sort()
  assert.equal(names.length, 3, names.join(', '))
  assert.ok(names.includes('Allein.fanote') && names.includes('Kraft.fanote') && names.some((name) => /^Kraft \(Konflikt .+\)\.fanote$/u.test(name)))
  assert.equal(await (await archiveOf(external, 'Kraft.fanote')).readText('note.md'), 'F = m a\n')
  assert.equal(repairs.length, 1)
})

await test('the copy fallback (a drive without hard links) backs up and imports everything', async () => {
  const root = await full()
  const reference = await full()
  await importAll(reference)
  const link = fsp.link
  fsp.link = async () => { throw Object.assign(new Error('x'), { code: 'EPERM' }) }
  let result
  const before = await snapshot(root)
  try { result = await importAll(root) } finally { fsp.link = link }
  assert.deepEqual(await contentSnapshot(root), await contentSnapshot(reference))
  for (const file of result.removedPaths) assert.equal(sha(await fsp.readFile(at(root, `${result.backup}/${file}`))), before[file], file)
  // An empty file a killed writer reserved on such a drive does not take the name for ever.
  const reserved = await empty({ 'A.md': 'a\n', 'A.fanote': '' })
  assert.equal((await importAll(reserved)).imported, 1)
  assert.deepEqual(await visible(reserved), ['A.fanote'])
})

await test('shares and received notes are never imported; without knowing the shares nothing runs', async () => {
  const root = await empty({ 'Mit mir geteilt/Ben/A.md': 'a\n', 'Gruppe/B.md': 'b\n', 'Gruppe/B.pdf': fakePdf(300, 1), 'C.md': 'c\n', 'C.famd': famdFor('c\n', { ink: ink(1) }) })
  const before = await snapshot(root, () => false)
  for (const exclude of [undefined, null, 'Gruppe']) await assert.rejects(importerFor().run(root, { exclude }), (error) => error.code === 'shares-unknown')
  const result = await importAll(root, {}, { exclude: ['Gruppe/B.md', 'C.famd'] })
  assert.deepEqual([result.imported, result.left], [0, []])
  assert.deepEqual(await snapshot(root, () => false), before)
})

await test('a note whose picture or side pages the sync could not bring yet waits', async () => {
  const id = 'dddddddd-4444-4444-8444-dddddddddddd'
  const root = await empty({ 'A.md': `<!-- fanotes-worksheet:${id} -->\n`, 'B.pdf': fakePdf(300, 1), 'C.md': 'c\n' })
  const result = await importAll(root, {}, { exclude: [`.fanotes/worksheets/${id}.png`, '.fanotes/pdf-side/B.pdf.famd'] })
  assert.deepEqual(leftOf(result), { 'A.md': 'busy', 'B.pdf': 'busy' })
  assert.deepEqual(await visible(root), ['A.md', 'B.pdf', 'C.fanote'])
  assert.equal((await importAll(root)).imported, 2)
})

await test('a vault with sync history is refused unless the caller says its account is ready', async () => {
  const root = await empty({ 'A.md': 'a\n' })
  await assert.rejects(importAll(root, { vaultHasSyncHistory: async () => true }), (error) => error.code === 'sync-history')
  assert.deepEqual(await walkFiles(root), ['A.md'])
  assert.equal((await importAll(root, { vaultHasSyncHistory: async () => true }, { synced: true })).imported, 1)
})

await test('a note written in the last 15 s or reported busy waits', async () => {
  const root = await empty({ 'Frisch.md': 'a\n', 'Offen.md': 'b\n', 'Alt.md': 'c\n' })
  await fsp.utimes(at(root, 'Frisch.md'), new Date(NOW - 5000), new Date(NOW - 5000))
  const result = await importAll(root, { isBusy: async (file) => file === 'Offen.md' })
  assert.deepEqual(leftOf(result), { 'Frisch.md': 'busy', 'Offen.md': 'busy' })
  assert.deepEqual(await visible(root), ['Alt.fanote', 'Frisch.md', 'Offen.md'])
})

await test('never beside the conversion: one run per vault, an unfinished conversion or undo goes first, Settings can undo an import', async () => {
  const root = await full()
  const before = await snapshot(root)
  const converter = convert.createConverter({ appVersion: 'test', deviceName: 'Testgerät', now: () => NOW })
  let refused = null
  let deleting = null
  await importAll(root, { renderPreview: async () => {
    if (!refused) {
      refused = await converter.runBatch(root).then(() => 'ran', (error) => error.code)
      deleting = await converter.deleteBackup(root, 'aaaaaaaa').then(() => 'ran', (error) => error.code)
    }
    return null
  } })
  assert.deepEqual([refused, deleting], ['busy', 'busy'])
  vaultsInUse.add(root)
  try { await assert.rejects(importAll(root), (error) => error.code === 'busy') } finally { vaultsInUse.delete(root) }
  // The conversion's undo covers an import, byte for byte, and the importer leaves the restored notes alone.
  assert.equal((await converter.status(root)).phase, 'finished')
  const undone = await converter.revertVault(root)
  assert.deepEqual(undone.failed, [])
  assert.deepEqual(await snapshot(root), before)
  const later = await importAll(root)
  assert.equal(later.imported, 0)
  assert.ok(later.left.length > 0 && later.left.every(({ reason }) => reason === 'converted-back'), JSON.stringify(later.left))
  assert.deepEqual(await snapshot(root), before)
  assert.equal((await importAll(root, {}, { explicit: true })).imported, 13, 'the user asked for it')
  // An unfinished run of the conversion.
  const half = await full()
  await converter.runBatch(half, { limit: 2 })
  const state = await snapshot(half, () => false)
  assert.deepEqual(await importAll(half), { waiting: 'conversion-open' })
  assert.deepEqual(await snapshot(half, () => false), state)
})

await test('an empty .md stays and is listed; with handwriting that has no text either it is a whole note', async () => {
  const root = await empty({ 'Leer.md': '', 'Nur Tinte.md': '', 'Nur Tinte.famd': famdFor('', { ink: ink(3) }), 'Text weg.md': '', 'Text weg.famd': famdFor('hier stand etwas\n', { ink: ink(4) }) })
  const result = await importAll(root)
  assert.deepEqual(leftOf(result), { 'Leer.md': 'empty', 'Text weg.md': 'damaged' })
  assert.deepEqual(await visible(root), ['Leer.md', 'Nur Tinte.fanote', 'Text weg.famd', 'Text weg.md'])
})

await test('the result names conflict versions, removed copies and notes that got another name', async () => {
  const moved = []
  const root = await empty({ 'X.md': 'x\n', 'X.pdf': fakePdf(300, 1), 'A.md': 'eins\n' })
  const first = await importAll(root, { onRenamed: async (_root, moves) => moved.push(...moves) })
  assert.deepEqual([first.imported, first.conflicts, first.duplicates, first.renamed], [3, 0, 0, [{ from: 'X.pdf', to: 'X (PDF).pdf' }]])
  assert.deepEqual(moved, [{ from: 'X.pdf', to: 'X (PDF).pdf' }])
  await write(root, 'A.md', utf8('zwei\n'), 2)
  await write(root, 'X.md', utf8('x\n'), 2)
  const second = await importAll(root)
  assert.deepEqual([second.imported, second.conflicts, second.duplicates, second.renamed], [1, 1, 1, []])
  assert.deepEqual([first.reread, second.reread.sort()], [[], ['A.fanote', 'X.fanote']], 'the archives open notes have to be read from')
  // Another device imported both: the old X.pdf that is still here is X (PDF).pdf there.
  await write(root, 'X.pdf', fakePdf(300, 1), 2)
  const third = await importAll(root)
  assert.deepEqual([third.duplicates, third.renamed, third.reread], [1, [{ from: 'X.pdf', to: 'X (PDF).pdf' }], []])
  // Settings: what happened stands with the backup, until the conflict version is gone.
  const converter = convert.createConverter({ now: () => NOW })
  const told = async () => { const all = await converter.listBackups(root); return [all.flatMap((backup) => backup.conflicts ?? []), all.reduce((sum, backup) => sum + (backup.duplicates ?? 0), 0)] }
  const [[conflict], removed] = await told()
  assert.match(conflict, /^A \(Konflikt alte Datei .+\)\.fanote$/u)
  assert.equal(removed, 2)
  await fsp.rm(at(root, conflict))
  assert.deepEqual(await told(), [[], 2])
})

await test('who gets the .famd of several notes of one name: the rule of the conversion; a typed note that is an archive counts too', async () => {
  const owners = async (root) => {
    const found = []
    for (const file of (await fsp.readdir(root)).filter((name) => name.endsWith('.fanote')).sort()) {
      const { archive } = await store.readFanoteFile(path.join(root, file))
      if (archive.has('note.famd')) found.push(ownerOfNote(archive))
    }
    return found
  }
  const untouched = async (root, before, label) => {
    const after = await snapshot(root)
    for (const file of UNCLEAR_WAITS) assert.equal(after[file], before[file], `${label}: ${file} stays`)
  }
  for (const [files, text, owner, inkMore = {}, more = {}] of FAMD_OWNERS) {
    const root = await empty()
    for (const [relative, data] of Object.entries({ ...files, 'Mix.famd': famdFor(text, { ink: { ...ink(33), ...inkMore }, ...more }) })) await write(root, relative, data, 3)
    const before = await snapshot(root)
    await importAll(root)
    const label = `${Object.keys(files)} ${JSON.stringify(text)} ${Object.keys(inkMore)}`
    assert.deepEqual(await owners(root), owner ? [owner] : [], label)
    if (!owner) await untouched(root, before, label)
  }
  // Mix.fanote is the typed note already, its handwriting was written beside it, and a PDF of the name came.
  const withInk = '# Mix\n\n<!-- fanotes-ink:ink-mix -->\n'
  for (const [text, id, owner, inkMore = {}] of [['# Mix\n', undefined, '.md'], ['# Mix, before\n', 'ink-mix', '.md'], ['', undefined, '.pdf', { pdfLayout: PDF_LAYOUT }], ['', undefined, null]]) {
    const root = await empty()
    await write(root, 'Mix.md', utf8(id ? withInk : '# Mix\n'), 3)
    await importAll(root)
    await write(root, 'Mix.pdf', fakePdf(900, 36), 2)
    await write(root, 'Mix.famd', famdFor(text, { ink: { ...ink(36), ...inkMore, ...(id ? { id } : {}) } }), 2)
    const before = await snapshot(root)
    await importAll(root)
    if (!owner) {
      assert.deepEqual(await owners(root), [], 'beside the archive, nobody can say')
      await untouched(root, before, 'beside the archive')
      continue
    }
    assert.deepEqual(await owners(root), [owner], `beside the archive: ${JSON.stringify(text)}`)
    assert.deepEqual((await fsp.readdir(root)).filter((name) => name.startsWith('Mix')).length, 2)
  }
})

await test('a shared note stays as it is, plain or converted: the share names its path in the old format', async () => {
  const root = await empty({ 'X.md': 'alt\n', 'Plain.md': 'p\n', 'Plain.famd': famdFor('p\n', { ink: ink(2) }), 'Frei.md': 'f\n' })
  await importAll(root, {}, { exclude: ['Plain.md', 'Frei.md'] })
  await write(root, 'X.md', utf8('neu\n'), 2)
  await write(root, 'X.pdf', fakePdf(300, 1), 2)
  const shared = async () => Object.fromEntries(Object.entries(await snapshot(root)).filter(([file]) => /^(X|Plain)\./u.test(file)))
  const before = await shared()
  // X is shared as X.fanote: the app names it X.md, and that is the path in the share.
  await importAll(root, {}, { exclude: ['X.md', 'Plain.md'] })
  assert.deepEqual(await shared(), before)
  assert.equal(Object.keys(before).length, 5)
  assert.deepEqual(await visible(root), ['Frei.fanote', 'Plain.famd', 'Plain.md', 'X.fanote', 'X.md', 'X.pdf'])
})

await test('only what belongs to the renamed note moves along: the .famd beside X.md is the text note\'s', async () => {
  const history = require('../electron/note-history.cjs')
  const follow = { onRenamed: async (root, moves) => { for (const { from, to } of moves) await history.relocateNoteHistory(root, from, to) } }
  const kept = async (root, names) => { const found = []; for (const name of names) if ((await history.historyFoldersFor(root, name)).length) found.push(name); return found }
  const names = ['X.md', 'X.famd', 'X.pdf', 'X (PDF).pdf', 'X (PDF).famd']
  const seed = async (root, list) => { for (const name of list) await history.recordNoteHistorySnapshot(root, name, 'früher\n', { force: true }) }
  const shared = await empty({ 'X.md': 'x\n', 'X.famd': famdFor('x\n', { ink: ink(1) }), 'X.pdf': fakePdf(300, 1) })
  await seed(shared, ['X.md', 'X.famd', 'X.pdf'])
  assert.deepEqual(await kept(shared, names), ['X.md', 'X.famd', 'X.pdf'])
  await importAll(shared, follow)
  assert.deepEqual(await kept(shared, names), ['X.md', 'X.famd', 'X (PDF).pdf'])
  // The PDF's own .famd: X.fanote is another kind of note already.
  const own = await empty({ 'X.md': 'x\n' })
  await importAll(own)
  await write(own, 'X.pdf', fakePdf(300, 1), 2)
  await write(own, 'X.famd', utf8(famdFor('', { ink: { ...ink(1), pdfLayout: PDF_LAYOUT } })), 2)
  await seed(own, ['X.famd', 'X.pdf'])
  await importAll(own, follow)
  assert.deepEqual(await kept(own, names), ['X (PDF).pdf', 'X (PDF).famd'])
})

await test('every archive is named before it appears, so the watcher can tell it from a file that came from outside', async () => {
  const root = await empty({ 'X.md': 'x\n', 'X.pdf': fakePdf(300, 1) })
  const named = []
  await importAll(root, { onWriting: (_root, paths) => { assert.equal(existsSync(at(root, paths[0])), false, paths[0]); named.push(paths) } })
  assert.deepEqual(named, [['X.fanote', 'X.md'], ['X (PDF).fanote', 'X (PDF).pdf']])
})

await test('an original whose last delete failed is settled by the next run, also when nothing else is to do', async () => {
  const root = await empty({ 'A.md': 'a\n', 'A.famd': famdFor('a\n', { ink: ink(1) }) })
  const unlink = fsp.unlink
  fsp.unlink = async (file) => { if (String(file).includes('.leaving')) throw Object.assign(new Error('locked'), { code: 'EBUSY' }); return unlink(file) }
  const set = async () => (await walkFiles(root)).filter((file) => file.includes('.leaving'))
  let result
  try {
    result = await importAll(root)
    assert.deepEqual([result.imported, (await set()).length], [1, 2])
    assert.equal((await importerFor().pending(root, { exclude: [] })).unfinished, true, 'the app learns that a run is needed')
    await importAll(root)
    assert.equal((await set()).length, 2, 'still locked: no error, no loss')
  } finally { fsp.unlink = unlink }
  const again = await importAll(root)
  assert.deepEqual([again.imported, again.duplicates, again.left, await set()], [0, 0, [], []])
  assert.equal((await importerFor().pending(root, { exclude: [] })).unfinished, false)
  assert.deepEqual(await visible(root), ['A.fanote'])
  assert.equal(await fsp.readFile(at(root, `${result.backup}/A.md`), 'utf8'), 'a\n')
})

await test('another vault is opened during a run: it stops before the next note', async () => {
  const root = await empty({ 'A.md': 'a\n', 'B.md': 'b\n' })
  let looks = 0
  const result = await importAll(root, { isCurrentVault: () => { looks += 1; return looks === 1 } })
  assert.deepEqual([result.imported, result.more], [1, true])
  assert.deepEqual(await visible(root), ['A.fanote', 'B.md'])
})

await test('the IPC: the flag off refuses, errors carry what was done, options are checked', async () => {
  const root = await empty({ 'A.md': 'a\n', 'B.md': 'b\n' })
  const handlers = new Map()
  let enabled = false
  let free = 1e12
  registerFanoteImportIpc({ handle: (channel, handler) => handlers.set(channel, handler), host: { vaultRoot: async () => root, isEnabled: () => enabled, appVersion: 'test', now: () => NOW, settleMs: 0, freeBytes: async () => { const value = free; free = 10; return value } } })
  const vault = sha(utf8(path.resolve(root))).slice(0, 32)
  const call = (channel, argument, last) => handlers.get(channel)(null, argument, last)
  assert.deepEqual(await call(IMPORT_CHANNELS.run, { exclude: [], vault }), { waiting: 'disabled' })
  enabled = true
  for (const other of [undefined, '0'.repeat(32)]) {
    assert.deepEqual(await call(IMPORT_CHANNELS.run, { exclude: [], vault: other }), { waiting: 'other-vault' })
    assert.deepEqual(await call(IMPORT_CHANNELS.pending, { exclude: [], vault: other }), { waiting: 'other-vault' })
    assert.deepEqual(await call(IMPORT_CHANNELS.removed, ['A.md'], other), { waiting: 'other-vault' })
  }
  assert.equal((await call(IMPORT_CHANNELS.pending, { exclude: [], vault })).notes, 2)
  assert.equal((await call(IMPORT_CHANNELS.run, { vault })).error.code, 'shares-unknown')
  const answer = await call(IMPORT_CHANNELS.run, { exclude: [], vault })
  assert.equal(answer.error.code, 'no-space')
  assert.deepEqual([answer.partial.imported, answer.partial.removedPaths], [1, ['A.md']])
  assert.deepEqual(await call(IMPORT_CHANNELS.removed, ['A.md', 'B.md', 'Nie.md'], vault), { paths: ['A.md'] })
})

// A headless service on a network share (no Electron, no hard links, no watcher) ----------------------------------------

await test('a PDF copied in by hand, without any .famd, becomes a PDF note with the PDF inside; the original is in the backup', async () => {
  const pdf = fakePdf(5000, 7)
  const root = await empty({ 'Schule/Blatt 3.pdf': pdf })
  const result = await importAll(root)
  assert.deepEqual(await visible(root), ['Schule/Blatt 3.fanote'])
  const archive = await archiveOf(root, 'Schule/Blatt 3.fanote')
  assert.deepEqual([archive.kind, archive.manifest.title, archive.names.sort()], ['pdf', 'Blatt 3', ['document.pdf', 'preview.pdf']])
  assert.deepEqual(Buffer.from(await archive.read('document.pdf')), pdf)
  assert.deepEqual(await fsp.readFile(at(root, `${result.backup}/Schule/Blatt 3.pdf`)), pdf)
  assert.deepEqual(result.removedPaths, ['Schule/Blatt 3.pdf'])
})

await test('a file that is still being copied is not touched: growing between two looks, a PDF without its end, reserved space', async () => {
  const pdf = fakePdf(9000, 8)
  const root = await empty({ 'Waechst.pdf': pdf, 'Ohne Ende.pdf': pdf.subarray(0, 6000), 'Reserviert.pdf': Buffer.concat([pdf.subarray(0, 4000), Buffer.alloc(5000)]), 'Leerraum.pdf': Buffer.alloc(3000), 'Fertig.md': 'a\n' })
  const importer = importerFor({ settleMs: 400 })
  const started = performance.now()
  const growing = new Promise((resolve) => { setTimeout(async () => { await write(root, 'Waechst.pdf', Buffer.concat([pdf, pdf]), 3); resolve() }, 150) })
  const result = await importer.run(root, { exclude: [] })
  await growing
  assert.ok(performance.now() - started >= 390, 'the second look comes settleMs after the first')
  assert.deepEqual(leftOf(result), { 'Waechst.pdf': 'busy', 'Ohne Ende.pdf': 'incomplete', 'Reserviert.pdf': 'incomplete', 'Leerraum.pdf': 'incomplete' })
  assert.deepEqual(await visible(root), ['Fertig.fanote', 'Leerraum.pdf', 'Ohne Ende.pdf', 'Reserviert.pdf', 'Waechst.pdf'])
  await write(root, 'Ohne Ende.pdf', pdf, 3)
  assert.equal((await importer.run(root, { exclude: [] })).imported, 2, 'both are complete now')
  const before = performance.now()
  await importer.run(root, { exclude: [] })
  assert.ok(performance.now() - before < 390, 'files it knows already are not waited for again')
})

await test('a pass that finds only files written just now ends at once: the sync does not stand still for them', async () => {
  const root = await empty({ 'Neu.md': 'eben\n' })
  const aged = async (seconds) => { const when = new Date(NOW - seconds * 1000); await fsp.utimes(at(root, 'Neu.md'), when, when) }
  const started = performance.now()
  const since = () => performance.now() - started
  let jump = 0
  const importer = importerFor({ settleMs: 1200, now: () => NOW + since() + jump, freeBytes: async () => { jump = 60_000; return 1e12 } })
  await aged(5)
  let before = since()
  assert.deepEqual(leftOf(await importer.run(root, { exclude: [] })), { 'Neu.md': 'busy' }, 'also when it is old enough by the time its turn comes: nobody looked twice')
  assert.ok(since() - before < 1000, `the pass took ${Math.round(since() - before)} ms`)
  // One that is old enough after the wait is looked at twice, as before.
  const second = importerFor({ settleMs: 1200, now: () => NOW + since() })
  await aged(14.5 - since() / 1000)
  before = since()
  assert.equal((await second.run(root, { exclude: [] })).imported, 1)
  assert.ok(since() - before >= 1190, 'the second look comes settleMs after the first')
})

/** A network share: no hard links, whole-second times, names that ignore case, an exclusive create that is none. */
const onShare = async (share, body) => {
  const original = { link: fsp.link, open: fsp.open, lstat: fsp.lstat }
  const inShare = (file) => String(file).startsWith(share)
  const caseless = async (file) => {
    if (!inShare(file)) return file
    const name = path.basename(String(file)).toLowerCase()
    const twin = (await fsp.readdir(path.dirname(String(file))).catch(() => [])).find((entry) => entry.toLowerCase() === name)
    return twin ? path.join(path.dirname(String(file)), twin) : file
  }
  fsp.link = async (from, to) => { if (inShare(to)) throw Object.assign(new Error('EOPNOTSUPP'), { code: 'EOPNOTSUPP' }); return original.link(from, to) }
  fsp.open = async (file, flags, ...rest) => original.open(await caseless(file), inShare(file) && typeof flags === 'number' ? flags & ~fsp.constants.O_EXCL : flags, ...rest)
  fsp.lstat = async (file, ...rest) => { const info = await original.lstat(await caseless(file), ...rest); if (inShare(file)) info.mtimeMs = Math.floor(info.mtimeMs / 2000) * 2000; return info }
  try { return await body() } finally { Object.assign(fsp, original) }
}
await test('a network share: everything is imported with copies, an archive that appears under the name is never replaced', async () => {
  const reference = await full()
  await importAll(reference)
  const root = await full()
  const before = await snapshot(root)
  const result = await onShare(root, () => importAll(root))
  assert.deepEqual(result.left, [])
  assert.deepEqual(await contentSnapshot(root), await contentSnapshot(reference))
  for (const file of result.removedPaths) assert.equal(sha(await fsp.readFile(at(root, `${result.backup}/${file}`))), before[file], file)
  const taken = await empty({ 'bio.md': 'von mir\n' })
  let foreign = null
  const second = await onShare(taken, () => importAll(taken, { renderPreview: async () => { foreign = utf8('ein fremdes Archiv'); await fsp.writeFile(at(taken, 'BIO.fanote'), foreign); return null } }))
  assert.deepEqual(leftOf(second), { 'bio.md': 'changed' })
  assert.deepEqual(await fsp.readFile(at(taken, 'BIO.fanote')), foreign)
  assert.equal(await fsp.readFile(at(taken, 'bio.md'), 'utf8'), 'von mir\n')
})

await test('two programs on one share at the same time: one archive per note, nothing lost, no conflict copy', async () => {
  const other = spawn(process.execPath, [CHILD_FILE, '--other'], { stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise((resolve) => { other.stdout.once('data', resolve) })
  const rounds = process.argv.includes('--every-kill-point') ? 300 : 20
  for (let round = 0; round < rounds; round += 1) {
    const root = await empty({ 'A.md': 'a\n', 'A.famd': famdFor('a\n', { ink: ink(1) }), 'B.pdf': fakePdf(400, 1), 'C.md': 'c\n', 'D.story/story.json': '{}', 'D.story/s/1.md': 'x\n' })
    const before = await snapshot(root)
    const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
    other.stdin.write(`${root}\n`)
    const theirs = new Promise((resolve) => { other.stdout.once('data', resolve) })
    await Promise.all([delay(round % 4).then(() => importAll(root, { renderPreview: () => delay(round % 3) })), theirs])
    await assertNothingLost(root, before, `round ${round}`)
    await importAll(root)
    assert.deepEqual(await visible(root), ['A.fanote', 'B.fanote', 'C.fanote', 'D.fanote'], `round ${round}`)
  }
  other.stdin.end()
})

await test('everything comes in as a parameter: backup folder elsewhere, readiness, notice; the module loads in plain Node', async () => {
  const root = await empty({ 'A.md': 'a\n', 'B.md': 'b\n' })
  const elsewhere = await empty()
  let ready = false
  const notices = []
  const importer = importerFor({ accountReady: async (asked) => { assert.equal(asked, root); return ready }, backupFolder: () => elsewhere, onImported: (asked, result) => notices.push([asked, result.imported]), knownSyncPaths: async () => new Set(['A.md']) })
  assert.deepEqual(await importer.run(root, { exclude: [] }), { waiting: 'account-not-ready' })
  assert.deepEqual(await walkFiles(root), ['A.md', 'B.md'])
  ready = true
  const result = await importer.run(root, { exclude: [] })
  assert.equal(path.dirname(result.backup), elsewhere)
  assert.equal(await fsp.readFile(path.join(result.backup, 'A.md'), 'utf8'), 'a\n')
  assert.deepEqual(await walkFiles(root), ['.fanotes/fanote-aliases.json', 'A.fanote', 'B.fanote'], 'nothing else is left in the vault')
  assert.deepEqual(notices, [[root, 2]])
  assert.deepEqual(await importer.removedByImport(root, ['A.md']), ['A.md'])
  const loaded = spawnSync(process.execPath, ['-e', `const Module=require('module');const load=Module._load;Module._load=(name,...rest)=>{if(name==='electron')throw new Error('electron');return load(name,...rest)};console.log(typeof require(${JSON.stringify(require.resolve('../electron/fanote-import.cjs'))}).createImporter)`], { encoding: 'utf8' })
  assert.equal(loaded.stdout.trim(), 'function', loaded.stderr)
})

await test('the first handwriting of a note waits while the note is imported, as every other save of it', async () => {
  const { createFileWriteCoordinator } = require('../electron/file-write-coordinator.cjs')
  for (const main of ['A.pdf', 'A.md']) {
    const root = await empty({ [main]: main.endsWith('.pdf') ? fakePdf(400) : 'Text\n' })
    const { queueLogicalFileWrite, queueLogicalFileWrites } = createFileWriteCoordinator()
    let save = null
    let seen = null
    await importAll(root, {
      withNoteLock: (paths, operation) => queueLogicalFileWrites(root, 1, paths, operation),
      // The archive is being made: the pen is up now and the app saves the first stroke.
      renderPreview: async () => {
        save ??= queueLogicalFileWrite(root, 1, 'A.famd', async () => { seen = { archive: await has(root, 'A.fanote'), old: await has(root, main) } })
        await new Promise((resolve) => { setTimeout(resolve, 30) })
        return null
      },
    })
    assert.ok(save, `${main}: the save came during the import`)
    await save
    assert.deepEqual(seen, { archive: true, old: false }, main)
  }
})

// Files that come while their note is being imported ------------------------------------------------------------------------
const WS = 'cccccccc-3333-4333-8333-cccccccccccc'
const arrivals = [
  ['handwriting on a PDF', { 'A.pdf': fakePdf(3000, 1) }, 'A.famd', famdFor('', { ink: ink(3) }), 'note.famd'],
  ['handwriting in a text note', { 'A.md': '# A\n' }, 'A.famd', famdFor('# A\n', { ink: ink(3) }), 'note.famd'],
  ['side pages of a PDF', { 'A.pdf': fakePdf(3000, 1), 'A.famd': famdFor('', { ink: ink(3) }) }, '.fanotes/pdf-side/A.pdf.famd', famdFor('', { ink: ink(4) }), 'side-pages.famd'],
  ['a picture', { 'A.md': `<!-- fanotes-worksheet:${WS} -->\n` }, `.fanotes/worksheets/${WS}.png`, noise(300, 1), `pictures/${WS}.png`],
  ['a scene', { 'A.story/story.json': '{"title":"A"}' }, 'A.story/scenes/neu.md', utf8('Neu\n'), 'scenes/neu.md'],
]
for (const [what, files, late, data, entry] of arrivals) for (const moment of ['before the archive is written', 'after it is written']) {
  await test(`${what} that comes while its own note is imported, ${moment}: the next run imports the note whole`, async () => {
    const root = await empty({ ...files, 'B.md': 'b\n' })
    const before = { ...await snapshot(root), [late]: sha(data) }
    let came = false
    const come = () => { if (came) return; came = true; mkdirSync(path.dirname(at(root, late)), { recursive: true }); writeFileSync(at(root, late), data); utimesSync(at(root, late), new Date(T0), new Date(T0)) }
    const hook = moment.startsWith('before')
      ? { renderPreview: async () => { come(); return null } }
      : { onWriting: () => setImmediate(come), replaceArchive: undefined }
    const first = await importAll(root, hook)
    assert.ok(came)
    const main = Object.keys(files)[0].replace(/\/.*$/u, '')
    assert.deepEqual(leftOf(first), { [main]: 'changed' })
    assert.ok(!await has(root, 'A.fanote'), 'no archive without it stays in the vault')
    assert.ok(await has(root, late))
    const second = await importAll(root)
    assert.deepEqual([second.imported, second.left], [1, []])
    assert.deepEqual(await visible(root), ['A.fanote', 'B.fanote'])
    assert.equal(sha(await (await archiveOf(root, 'A.fanote')).read(entry)), sha(data))
    assert.ok(!await has(root, late))
    await assertNothingLost(root, before, what)
  })
}

// Files an earlier import left behind ------------------------------------------------------------------------------------
const SIDE = '.fanotes/pdf-side/A.pdf.famd'
const onPdf = famdFor('', { ink: ink(3), pdfFrame: 2 })
const begunAt = (time) => famdFor('', { ink: { ...ink(3), createdAt: new Date(time).toISOString() } })
const leftovers = [
  ['handwriting that says it is on a PDF', { 'A.pdf': fakePdf(3000, 1) }, { 'A.famd': onPdf }, 'note.famd'],
  ['handwriting begun during the import', { 'A.pdf': fakePdf(3000, 1) }, { 'A.famd': begunAt(NOW) }, 'note.famd'],
  ['handwriting with the text of its note', { 'A.md': '# A\n' }, { 'A.famd': famdFor('# A\n', { ink: ink(3) }) }, 'note.famd'],
  ['side pages', { 'A.pdf': fakePdf(3000, 1), 'A.famd': onPdf }, { [SIDE]: famdFor('', { ink: ink(4) }) }, 'side-pages.famd'],
  ['handwriting and side pages', { 'A.pdf': fakePdf(3000, 1) }, { 'A.famd': onPdf, [SIDE]: famdFor('', { ink: ink(4) }) }, 'side-pages.famd'],
]
const readingOf = async (root, relative) => {
  const archive = await archiveOf(root, relative)
  return { manifest: archive.manifest, entries: Object.fromEntries([...await archive.readAll()].map(([name, bytes]) => [name, sha(bytes)])) }
}
for (const [what, files, loose, entry] of leftovers) {
  await test(`${what} an earlier import left behind goes into its note; undo gives all files back`, async () => {
    const root = await empty(files)
    await importAll(root)
    const was = await readingOf(root, 'A.fanote')
    const count = Object.keys(loose).length
    assert.equal((await importerFor().pending(root, { exclude: [] })).notes, 0)
    for (const [file, data] of Object.entries(loose)) await write(root, file, data, 1)
    const before = await snapshot(root, (file) => file.startsWith('.fanotes/legacy') || file.endsWith('.json') || file.endsWith('.fanote'))
    assert.equal((await importerFor().pending(root, { exclude: [] })).notes, count, 'a run starts for it')
    const opened = []
    const result = await importAll(root, { replaceArchive: async (_root, archive, put) => { opened.push(archive); return put() } })
    assert.deepEqual([result.imported, result.duplicates, result.left, result.renamed], [0, count, [], []])
    assert.deepEqual([...new Set([...result.reread, ...opened])], ['A.fanote'], 'an open note is saved before and read again after')
    assert.deepEqual(result.removedPaths.sort(), Object.keys(loose).sort())
    assert.deepEqual(await visible(root), ['A.fanote'])
    assert.ok(!await has(root, SIDE))
    const now = await readingOf(root, 'A.fanote')
    assert.equal(now.entries[entry], sha(loose[entry === 'note.famd' ? 'A.famd' : SIDE]))
    for (const [name, hash] of Object.entries(was.entries)) assert.equal(now.entries[name], hash, name)
    assert.deepEqual([now.manifest.id, now.manifest.title, now.manifest.created, now.manifest.preview.source], [was.manifest.id, was.manifest.title, was.manifest.created, was.manifest.preview.source])
    assert.ok(now.manifest.modified >= was.manifest.modified)
    for (const [file, data] of Object.entries(loose)) assert.equal(sha(await fsp.readFile(at(root, `${result.backup}/${file}`))), sha(data))
    const settled = await snapshot(root, () => false)
    assert.equal((await importerFor().pending(root, { exclude: [] })).notes, 0)
    assert.deepEqual([(await importAll(root)).imported, await snapshot(root, () => false)], [0, settled], 'one more run changes nothing')
    await assertNothingLost(root, before, what)
    const undone = await convert.createConverter({ now: () => NOW }).revertVault(root)
    assert.deepEqual([undone.failed, undone.gone], [[], []])
    const back = await snapshot(root)
    for (const [file, data] of Object.entries({ ...files, ...loose })) assert.equal(back[file], sha(typeof data === 'string' ? utf8(data) : data), `undo: ${file}`)
  })
}

// Both kinds in one folder: a typed note whose archive has other handwriting, and a PDF.
const HELD = famdFor('# C\n', { ink: { ...ink(5), id: 'ink-c' }, updatedAt: '2026-01-02T00:00:00.000Z' })
const LOOSE = famdFor('# C\n', { ink: { ...ink(6), id: 'ink-c' }, updatedAt: '2026-01-03T00:00:00.000Z' })
const twoKinds = async () => {
  const root = await empty({ 'A.pdf': fakePdf(3000, 1), 'C.md': '# C\n', 'C.famd': HELD })
  await importAll(root)
  await write(root, 'A.famd', onPdf, 1)
  await write(root, SIDE, famdFor('', { ink: ink(4) }), 1)
  await write(root, 'C.famd', LOOSE, 1)
  return root
}
const textIn = async (root, name) => Buffer.from(await (await archiveOf(root, name)).read('note.famd')).toString('utf8')

await test('convert back: handwriting that came later goes back with its note, as it is now, also when only the note\'s own run is undone', async () => {
  for (const only of [false, true]) {
    const root = await twoKinds()
    const [first] = (await convert.createConverter({ now: () => NOW }).listBackups(root)).filter((backup) => backup.revertible)
    const { backup } = await importAll(root)
    // Drawn on afterwards: neither the files of the backup nor what was put in are the state of the note any more.
    const { archive } = await store.readFanoteFile(at(root, 'A.fanote'))
    const later = famdFor('', { ink: ink(9), pdfFrame: 2 })
    const { bytes } = await core.writeFanote({ kind: 'pdf', title: 'A', created: archive.manifest.created, modified: archive.manifest.modified, generator: store.generatorFor('x'), entries: new Map([...await archive.readAll(), ['note.famd', utf8(later)]]), preview: 'current' })
    await write(root, 'A.fanote', bytes, 1)
    const typed = await textIn(root, 'C.fanote')
    const converter = convert.createConverter({ now: () => NOW })
    const joinedRun = (await converter.listBackups(root)).find((item) => backup.endsWith(item.id))
    assert.equal(joinedRun.revertible, false, 'what went into a note is no entry of its own')
    await assert.rejects(converter.revertVault(root, joinedRun.id), { code: 'no-run' })
    assert.deepEqual(await visible(root), await visible(root).then((list) => list.filter((file) => file.endsWith('.fanote'))))
    const undone = await converter.revertVault(root, only ? first.id : null, only ? {} : { allArchives: true })
    assert.deepEqual([undone.failed, undone.gone], [[], []])
    const read = (file) => fsp.readFile(at(root, file), 'utf8')
    assert.deepEqual([await read('A.famd'), await read(SIDE), await read('C.famd'), await read('C.md')], [later, famdFor('', { ink: ink(4) }), typed, '# C\n'])
    const conflict = (await visible(root)).filter((file) => file.includes('(Konflikt'))
    assert.ok(conflict.length, 'the other handwriting stays visible')
    assert.equal(sha(await fsp.readFile(at(root, 'A.pdf'))), sha(fakePdf(3000, 1)))
  }
})

/** Everything outside the backups, as `path: hash`, without the bookkeeping of the undo and the import. */
const notesOf = (root) => snapshot(root, (file) => file.startsWith('.fanotes/legacy-backup') || file.endsWith('.json') || file.endsWith('.tmp'))
const hashes = (files) => Object.fromEntries(Object.entries(files).map(([file, data]) => [file, sha(typeof data === 'string' ? utf8(data) : data)]))
const undo = (root, id = null) => convert.createConverter({ now: () => NOW }).revertVault(root, id, id ? {} : { allArchives: true })
const PICTURE = `.fanotes/worksheets/${WS}.png`
const PDF_A = fakePdf(3000, 1)
const sideText = famdFor('', { ink: ink(4) })
const inkText = famdFor('', { ink: ink(3), pdfFrame: 2, worksheets: [WS] })
const MOVED = { 'A (PDF).pdf': PDF_A, 'A (PDF).famd': inkText, [PICTURE]: noise(300, 1) }
for (const [what, late, taken, back] of [
  ['side pages', { [SIDE]: sideText }, {}, { 'A.pdf': PDF_A, [SIDE]: sideText }],
  ['handwriting with a picture', { 'A.famd': inkText, [PICTURE]: noise(300, 1) }, {}, MOVED],
  ['both', { 'A.famd': inkText, [PICTURE]: noise(300, 1), [SIDE]: sideText }, {}, { ...MOVED, '.fanotes/pdf-side/A (PDF).pdf.famd': sideText }],
  ['side pages, their old name is taken', { [SIDE]: sideText }, { [SIDE]: famdFor('', { ink: ink(8) }) }, { 'A (PDF).pdf': PDF_A, '.fanotes/pdf-side/A (PDF).pdf.famd': sideText }],
  ['handwriting, both names are taken', { 'A.famd': inkText, [PICTURE]: noise(300, 1) }, { 'A.pdf': fakePdf(500, 5), 'A (PDF).pdf': fakePdf(500, 6) }, { 'A (PDF) (2).pdf': PDF_A, 'A (PDF) (2).famd': inkText, [PICTURE]: noise(300, 1) }],
]) {
  await test(`convert back of A.pdf beside A.md, with later ${what}: one family, nothing of it under another name`, async () => {
    for (const only of [false, true]) {
      const root = await empty({ 'A.md': '# A\n', 'A.pdf': PDF_A })
      await importAll(root)
      const [first] = (await convert.createConverter({ now: () => NOW }).listBackups(root)).filter((backup) => backup.revertible)
      for (const [file, data] of Object.entries(late)) await write(root, file, typeof data === 'string' ? utf8(data) : data, 1)
      assert.deepEqual([(await importAll(root)).left, await visible(root)], [[], ['A (PDF).fanote', 'A.fanote']])
      for (const [file, data] of Object.entries(taken)) await write(root, file, typeof data === 'string' ? utf8(data) : data, 1)
      const undone = await undo(root, only ? first.id : null)
      assert.deepEqual([undone.failed, undone.gone, undone.remainingArchives ?? []], [[], [], []])
      assert.deepEqual(await notesOf(root), hashes({ 'A.md': '# A\n', ...taken, ...back }), `only its run: ${only}`)
      assert.deepEqual((await undo(root)).failed, [], 'once more: nothing to do')
      if (Object.keys(taken).length) continue
      assert.deepEqual((await importAll(root, {}, { explicit: true })).left, [])
      assert.deepEqual(await visible(root), ['A (PDF).fanote', 'A.fanote'])
      const again = await readingOf(root, 'A (PDF).fanote')
      assert.deepEqual([again.entries['note.famd'], again.entries['side-pages.famd']], [late['A.famd'] && sha(inkText), late[SIDE] && sha(sideText)], 'a new import finds all of it again')
    }
  })
}

await test('convert back: later scenes of a project and later side pages of A.PDF go to the note they belong to', async () => {
  const root = await empty({ 'A.md': '# A\n', 'A.story/story.json': '{"title":"A"}', 'B.PDF': PDF_A })
  await importAll(root)
  for (const [name, entry, data] of [['A (Schreibprojekt).fanote', 'scenes/neu.md', 'neu\n'], ['B.fanote', 'side-pages.famd', sideText]]) {
    const { archive } = await store.readFanoteFile(at(root, name))
    const { kind, title, created, modified } = archive.manifest
    const { bytes } = await core.writeFanote({ kind, title, created, modified, generator: store.generatorFor('x'), entries: new Map([...await archive.readAll(), [entry, utf8(data)]]), preview: 'current' })
    await write(root, name, bytes, 1)
  }
  assert.deepEqual((await undo(root)).failed, [])
  const back = await notesOf(root)
  assert.deepEqual(Object.keys(back).filter((file) => !file.endsWith('.PDF.famd')).sort(), ['A.md', 'A.story/scenes/neu.md', 'B.PDF'])
  assert.equal(back['.fanotes/pdf-side/B.PDF.famd'], sha(sideText), 'where the app looks for the side pages of B.PDF')
  assert.ok(await has(root, 'A.story/story.json'))
})

await test('convert back killed after any step and run again: the same files as without the kill', async () => {
  const vault = async () => {
    const root = await empty({ 'A.md': '# A\n', 'A.pdf': PDF_A, 'B.md': '# B\n', 'B.pdf': fakePdf(900, 2), 'C.pdf': fakePdf(900, 3), 'C.famd': inkText })
    await importAll(root)
    await write(root, 'A.famd', famdFor('', { ink: ink(3), pdfFrame: 2 }), 1)
    await write(root, SIDE, sideText, 1)
    await write(root, '.fanotes/pdf-side/B.pdf.famd', sideText, 1)
    await importAll(root)
    const { archive } = await store.readFanoteFile(at(root, 'C.fanote'))
    const { bytes } = await core.writeFanote({ kind: 'pdf', title: 'C', created: archive.manifest.created, modified: archive.manifest.modified, generator: store.generatorFor('x'), entries: new Map([...await archive.readAll(), ['note.famd', utf8(famdFor('', { ink: ink(9), pdfFrame: 2 }))]]), preview: 'current' })
    await write(root, 'C.fanote', bytes, 1)
    return root
  }
  const reference = await vault()
  const counts = {}
  const originals = {}
  for (const fn of ['link', 'unlink', 'rename', 'open']) { originals[fn] = fsp[fn]; fsp[fn] = (...args) => { counts[fn] = (counts[fn] ?? 0) + 1; return originals[fn].apply(fsp, args) } }
  try { assert.deepEqual((await undo(reference)).failed, []) } finally { Object.assign(fsp, originals) }
  const expected = await notesOf(reference)
  assert.deepEqual(Object.keys(expected).filter((file) => !file.startsWith('.')).sort(), ['A (PDF).famd', 'A (PDF).pdf', 'A.md', 'B.md', 'B.pdf', 'C.famd', 'C.pdf'])
  const kills = Object.entries(counts).flatMap(([fn, calls]) => Array.from({ length: calls }, (_, index) => JSON.stringify({ fn, when: 'after', n: index + 1 })))
  let reached = 0
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (kills.length) {
      const label = kills.shift()
      const root = await vault()
      const child = spawn(process.execPath, [CHILD_FILE, '--undo', root, label], { stdio: ['ignore', 'ignore', 'inherit'] })
      const [, signal] = await new Promise((resolve) => child.on('close', (...values) => resolve(values)))
      if (signal === 'SIGKILL') reached += 1
      const undone = await undo(root)
      assert.deepEqual([undone.failed, await notesOf(root)], [[], expected], label)
      await fsp.rm(root, { recursive: true, force: true })
    }
  }))
  assert.ok(reached >= 20, `killed ${reached}`)
})

await test('names that differ only in case, on a drive that ignores case: everything is imported, nothing waits for ever', async () => {
  for (const [files, expected] of [
    [{ 'A.md': '# A\n', 'a.famd': famdFor('# A\n', { ink: ink(3) }) }, ['A.fanote']],
    [{ 'A.pdf': PDF_A, 'a.famd': onPdf }, ['A (PDF).fanote', 'a.fanote']],
    [{ 'A.pdf': PDF_A, 'A.FAMD': onPdf }, ['A.fanote']],
    [{ 'A.PDF': PDF_A, 'A.famd': onPdf }, ['A.fanote']],
  ]) {
    const root = await empty(files)
    const before = await snapshot(root)
    const result = await onShare(root, () => importAll(root))
    assert.deepEqual([result.left, await visible(root)], [[], expected], Object.keys(files).join(' + '))
    await assertNothingLost(root, before, Object.keys(files).join(' + '))
  }
  // The conversion asks the same function.
  const root = await empty({ 'A.pdf': PDF_A, 'A.FAMD': onPdf })
  await onShare(root, () => convert.createConverter({ now: () => NOW }).convertVault(root))
  assert.deepEqual([await visible(root), await textIn(root, 'A.fanote')], [['A.fanote'], onPdf])
})

await test('names that differ only in case, on a drive that tells them apart: one that comes during the import is a file of its own', async () => {
  // No sign of the note in it: once A.pdf is an archive, nobody could tell whose it is.
  const loose = famdFor('', { ink: ink(3) })
  const root = await empty({ 'A.pdf': PDF_A, 'a.famd': onPdf })
  const { rename } = fsp
  let came = false
  fsp.rename = async (from, to) => {
    const done = await rename.call(fsp, from, to)
    if (!came && from === at(root, 'A.pdf')) { came = true; await write(root, 'A.famd', loose, 1) }
    return done
  }
  let first
  try { first = await importAll(root) } finally { fsp.rename = rename }
  assert.ok(came)
  assert.deepEqual([leftOf(first), await visible(root)], [{ 'A.pdf': 'changed' }, ['A.famd', 'A.pdf', 'a.fanote']])
  assert.deepEqual((await importAll(root)).left, [])
  assert.deepEqual(await visible(root), ['A (PDF).fanote', 'a.fanote'])
  assert.deepEqual([await textIn(root, 'A (PDF).fanote'), await textIn(root, 'a.fanote')], [loose, onPdf])
})

await test('handwriting that its archive holds already is no undo entry of its own, a handwritten note is', async () => {
  // A run killed after the handwriting was in the archive.
  let covered = 0
  for (const n of [1, 2, 3]) {
    const root = await empty({ 'A.pdf': PDF_A, [SIDE]: sideText })
    await importAll(root)
    await write(root, 'A.famd', onPdf, 1)
    spawnSync(process.execPath, [CHILD_FILE, '--child', root, JSON.stringify({ fn: 'rename', when: 'after', n })])
    if (await has(root, 'A.famd') && (await archiveOf(root, 'A.fanote')).names.includes('note.famd')) covered += 1
    await importAll(root)
    assert.equal((await convert.createConverter({ now: () => NOW }).listBackups(root)).filter((backup) => backup.revertible).length, 1, `rename ${n}`)
    const { archive } = await store.readFanoteFile(at(root, 'A.fanote'))
    const drawn = famdFor('', { ink: ink(44) })
    const { bytes } = await core.writeFanote({ kind: 'pdf', title: 'A', created: archive.manifest.created, modified: archive.manifest.modified, generator: store.generatorFor('x'), entries: new Map([...await archive.readAll(), ['side-pages.famd', utf8(drawn)]]), preview: 'current' })
    await write(root, 'A.fanote', bytes, 1)
    assert.deepEqual((await undo(root)).failed, [], `rename ${n}`)
    assert.deepEqual(await notesOf(root), hashes({ 'A.pdf': PDF_A, 'A.famd': onPdf, [SIDE]: drawn }), `rename ${n}`)
    assert.equal((await importAll(root, {}, { explicit: true })).waiting, undefined)
  }
  assert.ok(covered > 0, 'the kill between the archive and the log was reached')
  // The archive came from another device, which has the entry: undoing the import here must not take its PDF away.
  const other = await empty({ 'A.pdf': PDF_A, 'A.famd': onPdf, 'H.famd': onPdf })
  await importAll(other)
  const root = await empty({ 'A.famd': onPdf, 'H.famd': onPdf, 'Z.md': '# Z\n' })
  for (const name of ['A.fanote', 'H.fanote']) await write(root, name, await fsp.readFile(at(other, name)), 1)
  assert.equal((await importAll(root)).duplicates, 2)
  assert.deepEqual((await convert.createConverter({ now: () => NOW }).revertVault(root)).failed, [])
  assert.deepEqual(await visible(root), ['A.fanote', 'H.famd', 'Z.md'])
  assert.deepEqual((await archiveOf(root, 'A.fanote')).names.filter((name) => name !== 'preview.pdf').sort(), ['document.pdf', 'note.famd'])
})

await test('a text and a PDF of one name are both archives: the loose handwriting goes to the one it was made for', async () => {
  for (const [what, loose, owner, other] of [
    ['on the PDF', onPdf, 'A (PDF).fanote', 'A.fanote'],
    ['on the text', famdFor('# A\n', { ink: ink(3) }), 'A.fanote', 'A (PDF).fanote'],
  ]) {
    const root = await empty({ 'A.md': '# A\n', 'A.pdf': fakePdf(3000, 1) })
    await importAll(root)
    const was = sha(await fsp.readFile(at(root, other)))
    await write(root, 'A.famd', loose, 1)
    const result = await importAll(root)
    assert.deepEqual([result.duplicates, result.imported, result.reread], [1, 0, [owner]], what)
    assert.equal(await textIn(root, owner), loose, what)
    assert.equal(sha(await fsp.readFile(at(root, other))), was, what)
    assert.deepEqual(await visible(root), ['A (PDF).fanote', 'A.fanote'])
  }
  // The PDF has other handwriting already: it stays loose and is listed, never a drawing of the text (11.3).
  const full = await empty({ 'A.md': '# A\n', 'A.pdf': fakePdf(3000, 1) })
  await importAll(full)
  await write(full, 'A.famd', onPdf, 1)
  await importAll(full)
  const kept = await Promise.all(['A.fanote', 'A (PDF).fanote'].map(async (name) => sha(await fsp.readFile(at(full, name)))))
  await write(full, 'A.famd', famdFor('', { ink: ink(8), pdfFrame: 2 }), 1)
  const beside = await importAll(full)
  assert.deepEqual([beside.imported, leftOf(beside)], [0, { 'A.famd': 'unclear' }])
  assert.deepEqual(await visible(full), ['A (PDF).fanote', 'A.famd', 'A.fanote'])
  assert.deepEqual(await Promise.all(['A.fanote', 'A (PDF).fanote'].map(async (name) => sha(await fsp.readFile(at(full, name))))), kept)
  // The text had to take another name, because a story is X.fanote.
  const root = await empty({ 'A.story/story.json': '{"title":"A"}' })
  await importAll(root)
  await write(root, 'A.md', '# A\n', 1)
  await importAll(root)
  const [name] = (await visible(root)).filter((file) => file !== 'A.fanote')
  await write(root, 'A.famd', famdFor('# A\n', { ink: ink(3) }), 1)
  assert.deepEqual((await importAll(root)).reread, [name])
  assert.equal(await textIn(root, name), famdFor('# A\n', { ink: ink(3) }))
})

await test('a program without our lock: handwriting that appears while the originals go brings them back, the next run takes both', async () => {
  for (const [main, data] of [['A.pdf', fakePdf(3000, 1)], ['A.md', '# A\n']]) {
    const root = await empty({ [main]: data })
    const before = await snapshot(root)
    // No sign of the note in it: later nobody could tell whose it is.
    const loose = famdFor('', { ink: ink(3) })
    const { rename } = fsp
    let came = false
    fsp.rename = async (from, to) => {
      const done = await rename.call(fsp, from, to)
      if (!came && from === at(root, main)) { came = true; await write(root, 'A.famd', loose, 1) }
      return done
    }
    let first
    try { first = await importAll(root) } finally { fsp.rename = rename }
    assert.ok(came)
    assert.deepEqual([first.imported, leftOf(first), await visible(root)], [0, { [main]: 'changed' }, ['A.famd', main]], main)
    const second = await importAll(root)
    assert.deepEqual([second.imported, second.left, await visible(root)], [1, [], ['A.fanote']], main)
    assert.equal(await textIn(root, 'A.fanote'), loose, main)
    await assertNothingLost(root, before, main)
  }
})

await test('handwriting with pictures goes into its note with them; a picture the note has already stays as it is there', async () => {
  const second = 'dddddddd-4444-4444-8444-dddddddddddd'
  const text = `# A\n\n<!-- fanotes-worksheet:${WS} -->\n\n<!-- fanotes-ink:ink-9 -->\n`
  const picture = (id) => `.fanotes/worksheets/${id}.png`
  const root = await empty({ 'A.md': text, [picture(WS)]: noise(300, 1), '.fanotes/assets/ink-9.json': '{"strokes":[]}' })
  await importAll(root)
  await write(root, 'A.famd', famdFor(text, { ink: ink(3), worksheets: [second] }), 1)
  await write(root, picture(second), noise(400, 2), 1)
  await write(root, picture(WS), noise(300, 7), 1)
  await write(root, '.fanotes/assets/ink-9.json', utf8('{"strokes":[1]}'), 1)
  const result = await importAll(root)
  assert.deepEqual([result.duplicates, result.left], [1, []])
  const now = await readingOf(root, 'A.fanote')
  assert.equal(now.entries[`pictures/${second}.png`], sha(noise(400, 2)))
  assert.equal(now.entries[`pictures/${WS}.png`], sha(noise(300, 1)))
  assert.equal(now.entries['assets/ink-9.json'], sha(utf8('{"strokes":[]}')))
  assert.ok(!await has(root, 'A.famd') && !await has(root, picture(second)))
  assert.ok(await has(root, picture(WS)), 'the other version of the picture is not removed')
  assert.ok(await has(root, '.fanotes/assets/ink-9.json'))
})

await test('strokes that are only in the copy a note took along stay there when newer handwriting and another drawing record arrive', async () => {
  const text = '# A\n\n<!-- fanotes-ink:ink-9 -->\n'
  const inner = JSON.stringify(ink(3))
  const root = await empty({ 'A.md': text, 'A.famd': famdFor(text, { ink: ink(1) }), '.fanotes/assets/ink-9.json': inner })
  await importAll(root)
  await write(root, 'A.famd', famdFor(text, { ink: ink(2) }), 1)
  await write(root, '.fanotes/assets/ink-9.json', utf8(JSON.stringify(ink(1))), 1)
  await importAll(root)
  const archives = (await walkFiles(root)).filter((file) => file.endsWith('.fanote'))
  assert.ok(archives.length >= 1)
  for (const file of archives) assert.equal((await readingOf(root, file)).entries['assets/ink-9.json'], sha(utf8(inner)), file)
})

await test('handwriting that may belong to a note is left alone, also by a device without a record; nothing is written', async () => {
  const pdf = fakePdf(3000, 1)
  const cases = [
    ['begun after the import', { 'A.pdf': pdf }, { 'A.famd': begunAt(NOW + 3_600_000) }],
    ['begun long before it', { 'A.pdf': pdf }, { 'A.famd': begunAt(T0 - 9e9) }],
    ['no sign at all', { 'A.pdf': pdf }, { 'A.famd': famdFor('', { ink: ink(3) }) }],
    ['no record', { 'A.pdf': pdf }, { 'A.famd': onPdf }, 'forget'],
    ['another PDF in the archive', { 'A.pdf': pdf }, { 'A.famd': onPdf }, 'replace'],
  ]
  for (const [what, files, loose, change] of cases) {
    const root = await empty(files)
    const { backup } = await importAll(root)
    if (change) await fsp.rm(at(root, backup), { recursive: true })
    if (change) await fsp.rm(at(root, '.fanotes/fanote-migration.json'))
    if (change === 'replace') {
      const other = await empty({ 'A.pdf': fakePdf(3000, 2) })
      const { backup: log } = await importAll(root, {}, {}).then(() => importAll(other))
      assert.ok(log)
      await fsp.cp(at(root, 'A.fanote'), at(other, 'A.fanote'))
      await fsp.cp(other, root, { recursive: true, force: true })
      await write(root, 'A.fanote', await fsp.readFile(at(root, 'A.fanote')), 1)
    }
    for (const [file, data] of Object.entries(loose)) await write(root, file, data, 1)
    const before = await snapshot(root, () => false)
    const result = await importAll(root)
    assert.deepEqual([result.imported, result.duplicates, leftOf(result)], [0, 0, { 'A.famd': 'unclear' }], what)
    assert.deepEqual(await snapshot(root, () => false), before, what)
  }
})

await test('side pages without a record, of another PDF or beside other side pages stay where they are; the last are listed', async () => {
  for (const change of ['forget', 'other pages', 'renamed']) {
    const root = await empty({ 'A.pdf': fakePdf(3000, 1), ...(change === 'other pages' ? { [SIDE]: famdFor('', { ink: ink(5) }) } : {}) })
    const { backup } = await importAll(root)
    if (change === 'forget') { await fsp.rm(at(root, backup), { recursive: true }); await fsp.rm(at(root, '.fanotes/fanote-migration.json')) }
    if (change === 'renamed') await fsp.rename(at(root, 'A.fanote'), at(root, 'C.fanote'))
    await write(root, SIDE, famdFor('', { ink: ink(4) }), 1)
    const before = await snapshot(root, () => false)
    const result = await importAll(root)
    assert.deepEqual([result.imported, result.duplicates, result.left], [0, 0, change === 'other pages' ? [{ path: SIDE, reason: 'unclear' }] : []], change)
    assert.deepEqual(await snapshot(root, () => false), before, change)
  }
})

await test('handwriting without text beside a PDF that has other handwriting stays loose and is listed; with text of its own it is a page', async () => {
  const root = await empty({ 'A.pdf': fakePdf(3000, 1), 'A.famd': onPdf })
  await importAll(root)
  await write(root, 'A.famd', famdFor('', { ink: ink(9) }), 1)
  const result = await importAll(root)
  assert.deepEqual([result.imported, leftOf(result)], [0, { 'A.famd': 'unclear' }])
  assert.deepEqual(await visible(root), ['A.famd', 'A.fanote'])
  await write(root, 'A.famd', famdFor('Eigene Seite\n', { ink: ink(9) }), 1)
  assert.equal((await importAll(root)).imported, 1)
  assert.deepEqual(await visible(root), ['A (Handschrift).fanote', 'A.fanote'])
})

await test('the note changes at the very moment its handwriting comes back, or the handwriting does: nothing is replaced', async () => {
  const other = async (root) => {
    const { archive } = await store.readFanoteFile(at(root, 'A.fanote'))
    const entries = new Map([...await archive.readAll(), ['note.famd', utf8(famdFor('', { ink: ink(8) }))]])
    const { bytes } = await core.writeFanote({ kind: 'pdf', title: 'A', created: archive.manifest.created, modified: archive.manifest.modified, generator: store.generatorFor('x'), entries, preview: 'current' })
    await write(root, 'A.fanote', bytes, 1)
  }
  for (const who of ['note', 'handwriting']) {
    const root = await empty({ 'A.pdf': fakePdf(3000, 1) })
    await importAll(root)
    await write(root, 'A.fanote', await fsp.readFile(at(root, 'A.fanote')), 1)
    await write(root, 'A.famd', onPdf, 1)
    const was = sha(await fsp.readFile(at(root, 'A.fanote')))
    let turn = 0
    const result = await importAll(root, { replaceArchive: async (_root, _archive, put) => {
      turn += 1
      if (who === 'note') { await other(root); return put() }
      const done = await put()
      if (turn === 1) await write(root, 'A.famd', famdFor('', { ink: ink(7), pdfFrame: 2 }), 1)
      return done
    } })
    assert.deepEqual([result.imported, leftOf(result)], [0, { 'A.famd': 'changed' }], who)
    const archive = await archiveOf(root, 'A.fanote')
    if (who === 'note') assert.equal(sha(await archive.read('note.famd')), sha(utf8(famdFor('', { ink: ink(8) }))))
    else {
      assert.equal(sha(await fsp.readFile(at(root, 'A.fanote'))), was, 'the archive is as before')
      assert.equal((await importAll(root)).duplicates, 1)
      assert.equal(sha(await (await archiveOf(root, 'A.fanote')).read('note.famd')), sha(utf8(famdFor('', { ink: ink(7), pdfFrame: 2 }))), 'the newer handwriting goes in')
    }
  }
})

// Handwriting nobody can place, and an undo whose names are taken -----------------------------------------------------

/** The archive `name` with other entries, as after an edit in the app. */
const withEntries = async (root, name, changes) => {
  const { archive } = await store.readFanoteFile(at(root, name))
  const { kind, title, created, modified, legacyExtension } = archive.manifest
  const { bytes } = await core.writeFanote({ kind, title, created, modified, generator: store.generatorFor('x'), entries: new Map([...await archive.readAll(), ...Object.entries(changes).map(([entry, data]) => [entry, Buffer.from(data)])]), preview: 'current', ...(legacyExtension ? { legacyExtension } : {}) })
  await write(root, name, bytes, 1)
}
const forget = async (root) => {
  await fsp.rm(at(root, '.fanotes/legacy-backup'), { recursive: true })
  await fsp.rm(at(root, '.fanotes/fanote-migration.json'))
}
const noSign = famdFor('', { ink: ink(8) })
const drawnOnPdf = famdFor('', { ink: { ...ink(8), pdfLayout: PDF_LAYOUT } })
const otherText = famdFor('Notiz zum PDF', { ink: ink(8) })
const onBothDrives = async (body) => {
  await body(async (_root, action) => action(), 'a drive with links')
  await body(onShare, 'a share')
}

await test('late handwriting beside a text and a PDF of one name: without a sign it goes to neither and is listed', async () => {
  const both = { 'A.md': '# A\n', 'A.pdf': PDF_A }
  for (const [what, loose, { files = both, change = async () => {} } = {}] of [
    ['no sign at all', noSign],
    ['another text', otherText],
    ['no record', noSign, { change: forget }],
    ['on a PDF, no record', onPdf, { change: forget }],
    ['the PDF was renamed', noSign, { change: (root) => fsp.rename(at(root, 'A (PDF).fanote'), at(root, 'Skript.fanote')) }],
    ['the PDF has other handwriting', noSign, { files: { ...both, 'A.famd': onPdf } }],
    ['the text has handwriting', noSign, { files: { ...both, 'A.famd': famdFor('# A\n', { ink: ink(5) }) } }],
    ['named by the conversion of another device', noSign, { change: async (root) => { await fsp.rename(at(root, 'A (PDF).fanote'), at(root, 'A (2).fanote')); await forget(root) } }],
    ['on a PDF that is not here yet', onPdf, { files: { 'A.md': '# A\n' } }],
  ]) {
    await onBothDrives(async (drive, where) => {
      const root = await empty(files)
      await drive(root, () => importAll(root))
      await change(root)
      await write(root, 'A.famd', loose, 1)
      const before = await snapshot(root, () => false)
      for (const turn of [1, 2]) {
        const result = await drive(root, () => importAll(root))
        assert.deepEqual([result.imported, result.duplicates, leftOf(result)], [0, 0, { 'A.famd': 'unclear' }], `${what}, ${where}, run ${turn}`)
        assert.deepEqual(await snapshot(root, () => false), before, `${what}, ${where}: nothing is written`)
      }
      assert.equal(await importerFor().foreignCompanion(root, 'A.famd'), true, `${what}: the app does not show it with the text`)
      assert.deepEqual(await snapshot(root, () => false), before)
      // The way out Settings names.
      await fsp.rename(at(root, 'A.famd'), at(root, 'Neu.famd'))
      const renamed = await drive(root, () => importAll(root))
      assert.deepEqual([renamed.imported, renamed.left, await textIn(root, 'Neu.fanote')], [1, [], loose], what)
    })
  }
})

await test('late handwriting beside a text and a PDF of one name: with a sign it goes where it belongs', async () => {
  const both = { 'A.md': '# A\n', 'A.pdf': PDF_A }
  const text = famdFor('# A\n', { ink: ink(8) })
  for (const [what, files, loose, owner] of [
    ['begun while the PDF was imported', both, begunAt(NOW), 'A (PDF).fanote'],
    ['on the PDF', both, onPdf, 'A (PDF).fanote'],
    ['repeats the text', both, text, 'A.fanote'],
    ['an old copy of what the PDF has', { ...both, 'A.famd': drawnOnPdf }, drawnOnPdf, 'A (PDF).fanote'],
    ['an old copy of what the text has', { ...both, 'A.famd': text }, text, 'A.fanote'],
    ['no PDF anywhere', { 'A.md': '# A\n' }, noSign, 'A.fanote'],
  ]) {
    const root = await empty(files)
    await importAll(root)
    await write(root, 'A.famd', loose, 1)
    assert.equal(await importerFor().foreignCompanion(root, 'A.famd'), owner !== 'A.fanote', `${what}: the app shows it with the text`)
    const result = await importAll(root)
    assert.deepEqual([result.left, result.imported, await has(root, 'A.famd')], [[], 0, false], what)
    const { strokes } = famd.parseFamd(await textIn(root, owner)).payload.ink
    assert.deepEqual(strokes.map(({ id }) => id), famd.parseFamd(loose).payload.ink.strokes.map(({ id }) => id), what)
    const other = owner === 'A.fanote' ? 'A (PDF).fanote' : 'A.fanote'
    if (await has(root, other)) assert.equal((await archiveOf(root, other)).has('note.famd'), false, what)
    assert.equal((await visible(root)).length, Object.keys(files).filter((file) => !file.endsWith('.famd')).length, what)
  }
})

await test('handwriting on a PDF that is copied after the text and the handwriting: it waits for its PDF', async () => {
  for (const text of ['A.md', 'A.markdown']) {
    await onBothDrives(async (drive, where) => {
      const root = await empty({ [text]: '# A\n', 'A.famd': onPdf })
      const first = await drive(root, () => importAll(root))
      assert.deepEqual([first.imported, leftOf(first), await visible(root)], [1, { 'A.famd': 'unclear' }, ['A.famd', 'A.fanote']], where)
      assert.deepEqual(leftOf(await drive(root, () => importAll(root))), { 'A.famd': 'unclear' })
      await write(root, 'A.pdf', PDF_A, 1)
      assert.deepEqual((await drive(root, () => importAll(root))).left, [], where)
      assert.deepEqual([await visible(root), await textIn(root, 'A (PDF).fanote'), (await archiveOf(root, 'A.fanote')).has('note.famd')], [['A (PDF).fanote', 'A.fanote'], onPdf, false], where)
    })
  }
  // The PDF is an archive already and the text comes together with the handwriting.
  const late = await empty({ 'A.pdf': PDF_A })
  await importAll(late)
  await write(late, 'A.md', '# A\n', 1)
  await write(late, 'A.famd', onPdf, 1)
  assert.deepEqual((await importAll(late)).left, [])
  assert.deepEqual([await visible(late), await textIn(late, 'A.fanote')], [['A (Markdown).fanote', 'A.fanote'], onPdf])
  // The text stays loose too (converted back): still no page of its own.
  const root = await empty({ 'A.md': '# A\n' })
  await importAll(root)
  await undo(root)
  await write(root, 'A.famd', onPdf, 1)
  assert.deepEqual([leftOf(await importAll(root)), await visible(root)], [{ 'A.famd': 'unclear', 'A.md': 'converted-back' }, ['A.famd', 'A.md']])
})

const inkOfText = famdFor('# A\n', { ink: ink(7) })
const SIDE_2 = '.fanotes/pdf-side/A (2).pdf.famd'
/** What is in the vault: [old files, what happened after the import, the files after "convert back"]. */
const TAKEN_NAMES = {
  'the handwriting of the PDF has the name the text needs': [
    { 'A.md': '# A\n', 'A.pdf': PDF_A, 'A.famd': onPdf },
    (root) => withEntries(root, 'A.fanote', { 'note.famd': inkOfText }),
    { 'A.pdf': PDF_A, 'A.famd': onPdf, 'A (2).md': '# A\n', 'A (2).famd': inkOfText },
  ],
  'an old copy of an edited text came back': [
    { 'A.md': '# A\n' },
    async (root) => { await withEntries(root, 'A.fanote', { 'note.md': '# A neu\n' }); await write(root, 'A.md', '# A\n', 1) },
    { 'A.md': '# A\n', 'A (2).md': '# A neu\n' },
  ],
  'another text has the name of an unedited one, and the next name is half taken': [
    { 'A.md': '# A\n', 'A.famd': inkOfText },
    async (root) => { await write(root, 'A.md', '# fremd\n', 1); await write(root, 'A (2).pdf', PDF_A, 1) },
    { 'A.md': '# fremd\n', 'A (2).pdf': PDF_A, 'A (3).md': '# A\n', 'A (3).famd': inkOfText },
  ],
  'other side pages have the name of those of an unedited PDF': [
    { 'A.pdf': PDF_A, 'A.famd': onPdf, [SIDE]: sideText },
    (root) => write(root, SIDE, noSign, 1),
    { [SIDE]: noSign, 'A (2).pdf': PDF_A, 'A (2).famd': onPdf, [SIDE_2]: sideText },
  ],
  'another handwriting beside an unedited PDF': [
    { 'A.PDF': PDF_A, 'A.famd': onPdf },
    (root) => write(root, 'A.famd', noSign, 1),
    { 'A.famd': noSign, 'A (2).pdf': PDF_A, 'A (2).famd': onPdf },
  ],
  'another project of the same name': [
    { 'A.story/story.json': '{"title":"A"}', 'A.story/scenes/1.md': 'eins\n' },
    (root) => write(root, 'A.story/story.json', '{"title":"B"}', 1),
    { 'A.story/story.json': '{"title":"B"}', 'A (2).story/story.json': '{"title":"A"}', 'A (2).story/scenes/1.md': 'eins\n' },
  ],
  'the backup is gone, the archive is whole': [
    { 'A.md': '# A\n', 'A.famd': inkOfText },
    async (root) => { for (const file of await walkFiles(root)) if (/legacy-backup\/.*\.(?:md|famd)$/u.test(file)) await fsp.unlink(at(root, file)) },
    { 'A.md': '# A\n', 'A.famd': inkOfText },
  ],
}
for (const [what, [files, change, expected]] of Object.entries(TAKEN_NAMES)) {
  await test(`convert back, ${what}: the whole note gets a free name, nothing is replaced, and the undo is finished`, async () => {
    await onBothDrives(async (drive, where) => {
      const root = await empty(files)
      await drive(root, () => importAll(root))
      await change(root)
      const undone = await drive(root, () => undo(root))
      assert.deepEqual([undone.failed, undone.gone, undone.remainingArchives], [[], [], []], where)
      assert.deepEqual(await snapshot(root), hashes(expected), where)
      assert.equal((await convert.createConverter({ now: () => NOW }).status(root)).revertPending, false, where)
      assert.equal((await importAll(root)).waiting, undefined, 'the importer does not wait for it any more')
    })
  })
}

await test('convert back under another name: only the user\'s own request makes an archive of an unchanged note again', async () => {
  for (const automatic of [(root) => importAll(root), (root) => convert.createConverter({ now: () => NOW }).convertStragglers(root)]) {
    const root = await empty({ 'A.md': '# A\n' })
    await importAll(root)
    await write(root, 'A.md', '# fremd\n', 1)
    assert.deepEqual((await undo(root)).failed, [])
    await automatic(root)
    assert.deepEqual(await visible(root), ['A (2).md', 'A.fanote'])
    await importAll(root, {}, { explicit: true })
    assert.deepEqual(await visible(root), ['A (2).fanote', 'A.fanote'])
  }
})

await test('convert back: a picture that is there in another version stays, the one of the note stays in the backup', async () => {
  const marker = `# A\n\n<!-- fanotes-worksheet:${WS} -->\n`
  for (const [what, prepare] of [['unedited', async () => {}], ['edited', (root) => withEntries(root, 'A.fanote', { 'note.md': `${marker}neu\n` })], ['of another device', forget]]) {
    const root = await empty({ 'A.md': marker, [PICTURE]: noise(300, 1) })
    await importAll(root)
    await prepare(root)
    await write(root, PICTURE, noise(300, 2), 1)
    const undone = await undo(root)
    assert.deepEqual([undone.failed, undone.remainingArchives], [[], []], what)
    assert.deepEqual(await notesOf(root), hashes({ 'A.md': what === 'edited' ? `${marker}neu\n` : marker, [PICTURE]: noise(300, 2) }), what)
    await assertNothingLost(root, hashes({ [PICTURE]: noise(300, 1) }), what)
    const kept = (await walkFiles(root)).filter((file) => file.startsWith('.fanotes/legacy-backup') && file.endsWith('A.fanote'))
    assert.equal(kept.length, 1, `${what}: the archive with its picture is kept`)
  }
})

await test('convert back of a conversion that failed for a note the user edited since: what is there counts', async () => {
  // Still the note: its handwriting is back at its place. A text with nothing of the old one may be another note: a page of its own (11.3).
  for (const [text, place] of [['# A\nneu\n', 'A.famd'], ['# A neu\n', 'A (Handschrift).famd']]) {
    const root = await empty({ 'A.md': '# A\n', 'A.famd': inkOfText, 'B.md': '# B\n' })
    const converter = convert.createConverter({ now: () => NOW })
    await converter.convertVault(root)
    const journal = JSON.parse(await fsp.readFile(at(root, '.fanotes/fanote-migration.json'), 'utf8'))
    for (const item of journal.items) if (item.mainPath === 'A.md') Object.assign(item, { state: 'failed', attempts: 9 })
    await fsp.writeFile(at(root, '.fanotes/fanote-migration.json'), JSON.stringify(journal))
    await fsp.unlink(at(root, 'A.fanote'))
    await write(root, 'A.md', text, 1)
    assert.deepEqual((await undo(root)).failed, [])
    assert.deepEqual(await notesOf(root), hashes({ 'A.md': text, [place]: inkOfText, 'B.md': '# B\n' }))
  }
})

await test('convert back while the drive does not answer: an edited archive is not taken for a damaged one', async () => {
  for (const code of ['EIO', 'ESTALE', 'EACCES']) {
    const root = await empty({ 'A.md': '# A\n' })
    await importAll(root)
    await withEntries(root, 'A.fanote', { 'note.md': '# A neu\n' })
    const before = await notesOf(root)
    const { open, readFile } = fsp
    const failing = (original) => async (file, ...rest) => { if (String(file) === at(root, 'A.fanote')) throw Object.assign(new Error(code), { code, syscall: 'read' }); return original.call(fsp, file, ...rest) }
    Object.assign(fsp, { open: failing(open), readFile: failing(readFile) })
    let undone
    try { undone = await undo(root, (await convert.createConverter({ now: () => NOW }).listBackups(root)).find((item) => item.revertible).id) } finally { Object.assign(fsp, { open, readFile }) }
    assert.deepEqual([undone.failed.map((entry) => entry.path), await notesOf(root)], [['A.md'], before], code)
    assert.deepEqual((await undo(root)).failed, [], code)
    assert.deepEqual(await notesOf(root), hashes({ 'A.md': '# A neu\n' }), `${code}: asked again, the edit is there`)
  }
})

await test('an undo that cannot be finished: automatic runs wait, the user\'s own request goes on, and the undo is offered again', async () => {
  for (const ask of [(root) => importAll(root, {}, { explicit: true }), (root) => convert.createConverter({ now: () => NOW }).convertStragglers(root, { explicit: true })]) {
    const root = await empty({ 'A.md': '# A\n', 'B.md': '# B\n' })
    const { backup } = await importAll(root)
    // Damaged, and its backup is gone: nothing can bring this note back.
    await write(root, 'A.fanote', noise(500, 3), 1)
    await fsp.unlink(at(root, `${backup}/A.md`))
    for (let turn = 0; turn < 2; turn += 1) assert.deepEqual((await undo(root)).failed.map((entry) => entry.path), ['A.md'])
    assert.deepEqual(await visible(root), ['A.fanote', 'B.md'])
    const before = await snapshot(root, () => false)
    assert.deepEqual(await importAll(root), { waiting: 'conversion-open' })
    assert.deepEqual(await snapshot(root, () => false), before)
    await ask(root)
    assert.deepEqual(await visible(root), ['A.fanote', 'B.fanote'])
    const converter = convert.createConverter({ now: () => NOW })
    assert.equal((await converter.status(root)).revertPending, false)
    await write(root, 'C.md', '# C\n', 1)
    assert.equal((await importAll(root)).imported, 1, 'automatic runs work again')
    assert.ok((await converter.listBackups(root)).some((item) => `.fanotes/legacy-backup/${item.id}` === backup && item.revertible))
  }
})

await test('temporary files in the folder of the side pages: only our own go, and only after a day', async () => {
  const hex = 'ab'.repeat(10)
  const ours = [`.fanotes/pdf-side/.fanotes-999999999.${hex}.tmp`, `.fanotes/pdf-side/Fach/.fanotes-${process.pid}.${hex}.tmp`]
  const kept = [
    SIDE, `.fanotes/pdf-side/.fanotes-1.${hex}.tmp.pdf.famd`, `.fanotes/pdf-side/.fanotes-1.${hex}.pdf.famd`, '.fanotes/pdf-side/.fanotes-1.abc.tmp', `.fanotes/pdf-side/X.fanotes-1.${hex}.tmp`,
    '.fanotes/pdf-side/A.pdf.famd.tmp', '.fanotes/pdf-side/Fach/B.pdf.famd', `.fanotes/worksheets/.fanotes-1.${hex}.tmp`,
  ]
  const atRoot = `.fanotes-999999999.${hex}.tmp`
  const root = await empty(Object.fromEntries([...ours, ...kept, atRoot].map((file) => [file, sideText])))
  await fsp.mkdir(at(root, `.fanotes/pdf-side/.fanotes-2.${hex}.tmp`))
  const all = await walkFiles(root)
  const { now } = Date
  // Written on another computer a moment ago, with an old time on the file: its number says nothing here.
  await importAll(root)
  await importerFor().pending(root, { exclude: [] })
  assert.deepEqual(await walkFiles(root), all, 'nothing goes while its writer may still be at work')
  try {
    Date.now = () => now() + 23 * 3_600_000
    await importAll(root)
    assert.deepEqual(await walkFiles(root), all, 'a clock that is wrong by hours changes nothing')
    Date.now = () => now() + 25 * 3_600_000
    await importAll(root)
  } finally { Date.now = now }
  assert.deepEqual(await walkFiles(root), [...kept].sort())
  assert.ok(await has(root, `.fanotes/pdf-side/.fanotes-2.${hex}.tmp`), 'a folder is no file of ours')
})

// A drive that fails now and then ---------------------------------------------------------------------------------------
// Only "not there" (ENOENT, ENOTDIR) means that a file is not there. Any other error says nothing: nothing is decided with it.
const DRIVE_CALLS = ['lstat', 'stat', 'readFile', 'readdir', 'open', 'createReadStream']
const DRIVE_ERRORS = ['EIO', 'EBUSY', 'EACCES', 'ESTALE', 'EHOSTDOWN']
const driveError = (code) => Object.assign(new Error(code), { code, syscall: 'synthetic' })
/** `fails(fn, path)`: an error code, a function that changes what the call answers, or something false. */
const withDrive = async (fails, body, functions = DRIVE_CALLS) => {
  const originals = {}
  for (const fn of functions) {
    const on = fn === 'createReadStream' ? nodeFs : fsp
    originals[fn] = on[fn]
    on[fn] = (target, ...rest) => {
      const code = fails(fn, String(target))
      if (!code) return originals[fn].call(on, target, ...rest)
      if (typeof code === 'function') return originals[fn].call(on, target, ...rest).then(code)
      if (fn !== 'createReadStream') return Promise.reject(driveError(code))
      const stream = new Readable({ read() {} })
      process.nextTick(() => stream.destroy(driveError(code)))
      return stream
    }
  }
  try { return await body() } finally { for (const fn of functions) (fn === 'createReadStream' ? nodeFs : fsp)[fn] = originals[fn] }
}
/** Every decision about what belongs together: records, names, texts, handwriting on a PDF, conflict copies. */
const mixed = async () => {
  const root = await empty({ 'A.md': '# A\n', 'A.pdf': PDF_A, 'T.md': '# T\n', 'V.md': '# V\n' })
  await importAll(root)
  const late = {
    'A.famd': onPdf, [SIDE]: sideText, 'T.famd': famdFor('# T\n', { ink: ink(7) }), 'V.md': '# V alt\n',
    'D.md': '# D\n', 'D.pdf': fakePdf(900, 4), 'D.famd': onPdf, 'E.famd': noSign, 'F.md': `# F\n\n<!-- fanotes-worksheet:${WS} -->\n`, [PICTURE]: noise(300, 1),
    'S.story/story.json': '{"title":"S"}', 'S.story/scenes/a.md': 'Szene\n', 'U.md': '# U\n', 'U.famd': onPdf,
  }
  for (const [file, data] of Object.entries(late)) await write(root, file, typeof data === 'string' ? utf8(data) : data, 2)
  return root
}
/** Without the loose picture: it is removed by the run that imports the last note with it, or stays as a copy too many. */
const withoutPicture = async (root) => { const { [PICTURE]: _picture, ...rest } = await contentSnapshot(root); return rest }
const copyOf = async (first) => {
  const root = await empty()
  await fsp.cp(first, root, { recursive: true, preserveTimestamps: true })
  return root
}
/** Every 7th call, or every one with --every-kill-point. */
const callsToFail = (calls) => Array.from({ length: calls }, (_, index) => index + 1).filter((n) => process.argv.includes('--every-kill-point') || n % 7 === 1)
const countCalls = async (body) => { let calls = 0; await withDrive(() => { calls += 1; return null }, body); return calls }

await test('one call to the drive fails, any one of them: the next pass ends like one without it, and no handwriting is in the wrong note', async () => {
  const first = await mixed()
  const whole = await copyOf(first)
  const calls = await countCalls(async () => assert.deepEqual(leftOf(await importAll(whole)), { 'U.famd': 'unclear' }))
  const expected = await withoutPicture(whole)
  assert.deepEqual((await archiveOf(whole, 'A (PDF).fanote')).names.sort(), ['document.pdf', 'note.famd', 'preview.pdf', 'side-pages.famd'])
  const before = await snapshot(first, (file) => /\.(?:fanote|jsonl?)$/u.test(file) && !file.startsWith('S.story/'))
  for (const n of callsToFail(calls)) {
    const root = await copyOf(first)
    let call = 0
    let at = ''
    await withDrive((fn, target) => { call += 1; if (call !== n) return null; at = `${fn} ${path.relative(root, target)}`; return DRIVE_ERRORS[n % DRIVE_ERRORS.length] }, () => importAll(root).catch((error) => { if (!DRIVE_ERRORS.includes(error.code)) throw error }))
    const label = `call ${n} of ${calls}, ${at}, ${DRIVE_ERRORS[n % DRIVE_ERRORS.length]}`
    await assertNothingLost(root, before, label)
    await importAll(root)
    assert.deepEqual(leftOf(await importAll(root)), { 'U.famd': 'unclear' }, label)
    assert.deepEqual(await withoutPicture(root), expected, label)
    await fsp.rm(root, { recursive: true, force: true })
  }
})

await test('one call to the drive fails while everything goes back: what could not be done is reported, and asked again it is complete', async () => {
  const first = await mixed()
  await importAll(first)
  await withEntries(first, 'D.fanote', { 'note.md': '# D neu\n' })
  await write(first, 'T.md', '# fremd\n', 1)
  const whole = await copyOf(first)
  const calls = await countCalls(async () => assert.deepEqual((await undo(whole)).failed, []))
  const expected = await notesOf(whole)
  for (const n of callsToFail(calls)) {
    const root = await copyOf(first)
    let call = 0
    let at = ''
    const undone = await withDrive((fn, target) => { call += 1; if (call !== n) return null; at = `${fn} ${path.relative(root, target)}`; return DRIVE_ERRORS[n % DRIVE_ERRORS.length] }, () => undo(root).catch((error) => { if (!DRIVE_ERRORS.includes(error.code)) throw error; return null }))
    const label = `call ${n} of ${calls}, ${at}, ${DRIVE_ERRORS[n % DRIVE_ERRORS.length]}`
    if (!undone || undone.failed.length) assert.deepEqual((await undo(root)).failed, [], label)
    // Which of two notes gets the old name depends on which one had to wait.
    assert.deepEqual(Object.values(await notesOf(root)).sort(), Object.values(expected).sort(), label)
    await fsp.rm(root, { recursive: true, force: true })
  }
})

/**
 * A small vault with handwriting that came later, and every single call: it fails, it says "not there", and a listing lacks a
 * name (or all of them), and the folder of the notes is away for the next 12 calls. The bigger vaults above take one call in seven, so they can pass by one line that throws too early.
 */
const EVERY_CALL = [...DRIVE_CALLS, 'rename', 'unlink', 'link', 'mkdir', 'rm', 'rmdir', 'copyFile', 'chmod', 'utimes']
const LATE = { 'S/A.famd': [onPdf, 'S/A (PDF).fanote'], 'S/T.famd': [famdFor('# T\n', { ink: ink(7) }), 'S/T.fanote'] }
const lateInk = async (late) => {
  const root = await empty({ 'S/A.md': '# A\n', 'S/A.pdf': PDF_A, 'S/T.md': '# T\n' })
  await importAll(root)
  for (const file of late) await write(root, file, LATE[file][0], 1)
  return root
}
const everyCall = async (first, act, check) => {
  const seen = []
  const whole = await copyOf(first)
  await withDrive((fn, target) => { seen.push([fn, path.relative(whole, target)]); return null }, () => act(whole), EVERY_CALL)
  const faults = []
  for (const [index, [fn, target]] of seen.entries()) {
    faults.push([index, DRIVE_ERRORS[index % DRIVE_ERRORS.length]], [index, 'ENOENT'], [index, 'away'])
    // What stands in the folder of the notes, and which runs there were, are the listings that decide.
    if (fn === 'readdir') faults.push(...(target === 'S' ? [-1, 0, 1, 2, 3] : [-1, 0]).map((drop) => [index, drop]))
  }
  // Four at a time: each call belongs to the vault its run was started for.
  const runs = new AsyncLocalStorage()
  let failed = null
  await withDrive(() => runs.getStore()?.() ?? null, () => Promise.all(Array.from({ length: 4 }, async () => {
    while (faults.length && !failed) try {
      const [index, fault] = faults.shift()
      const root = await copyOf(first)
      let call = -1
      const cut = (names) => (fault < 0 ? [] : names.filter((_, number) => number !== fault))
      const [folder, elsewhere] = [at(root, 'S'), at(root, '.weg')]
      const goes = () => { nodeFs.renameSync(folder, elsewhere); return null }
      const comesBack = () => {
        if (!existsSync(elsewhere)) return null
        // A share is mounted over whatever was written there meanwhile.
        rmSync(folder, { recursive: true, force: true })
        nodeFs.renameSync(elsewhere, folder)
        return null
      }
      const fails = () => {
        call += 1
        if (fault === 'away') return call === index ? goes() : call === index + 12 ? comesBack() : null
        return call !== index ? null : typeof fault === 'number' ? cut : fault
      }
      const result = await runs.run(fails, () => act(root).catch((error) => { if (!/^E[A-Z]+$/u.test(error.code ?? '')) throw error; return null }))
      comesBack()
      await check(root, result, `call ${index} of ${seen.length}, ${seen[index].join(' ')}, ${typeof fault === 'number' ? `the listing lacks ${fault < 0 ? 'everything' : `name ${fault}`}` : fault}`)
      await fsp.rm(root, { recursive: true, force: true })
    } catch (error) { failed ??= error }
  })), EVERY_CALL)
  if (failed) throw failed
}

await test('late handwriting, and every single call fails once: it is never lost and never in the wrong note, and the next passes end like one without it', async () => {
  // One at a time: a run that imports something else besides keeps its records, and hides what one without them does.
  for (const loose of Object.keys(LATE)) {
    const note = LATE[loose][1]
    const first = await lateInk([loose])
    const whole = await copyOf(first)
    assert.deepEqual(leftOf(await importAll(whole)), {})
    const expected = await contentSnapshot(whole)
    for (const archive of ['S/A.fanote', 'S/A (PDF).fanote', 'S/T.fanote']) assert.equal((await archiveOf(whole, archive)).has('note.famd'), archive === note, archive)
    const before = await snapshot(first, (file) => /\.(?:fanote|jsonl?)$/u.test(file))
    await everyCall(first, importAll, async (root, _result, label) => {
      await assertNothingLost(root, before, label)
      assert.equal((await archiveOf(root, 'S/A.fanote')).has('note.famd'), false, label)
      for (let pass = 0; pass < 3; pass += 1) {
        const { left } = await importAll(root)
        // In the vault, not only in a backup: loose, or in the note it belongs to.
        assert.ok(await has(root, loose) || (await archiveOf(root, note)).has('note.famd'), `${label}, pass ${pass}`)
        if (!left.length) break
      }
      assert.deepEqual(await contentSnapshot(root), expected, label)
    })
  }
})

await test('the same for a note that is imported for the first time: its text and its handwriting are in the vault all the time', async () => {
  const first = await empty({ 'S/N.md': '# N\n', 'S/N.famd': famdFor('# N\n', { ink: ink(7) }) })
  const whole = await copyOf(first)
  assert.equal((await importAll(whole)).imported, 1)
  const expected = await contentSnapshot(whole)
  const before = await snapshot(first)
  await everyCall(first, importAll, async (root, _result, label) => {
    await assertNothingLost(root, before, label)
    for (let pass = 0; pass < 3; pass += 1) {
      const { left } = await importAll(root)
      const names = await has(root, 'S/N.fanote') ? (await archiveOf(root, 'S/N.fanote')).names : []
      for (const [loose, entry] of [['S/N.md', 'note.md'], ['S/N.famd', 'note.famd']]) assert.ok(await has(root, loose) || names.includes(entry), `${label}, pass ${pass}: ${entry}`)
      if (!left.length) break
    }
    assert.deepEqual(await contentSnapshot(root), expected, label)
  })
})

await test('the same for the undo: an edited note is never replaced by its backup, nothing counts as gone, and asked again it is complete', async () => {
  const first = await lateInk(Object.keys(LATE))
  await importAll(first)
  await withEntries(first, 'S/T.fanote', { 'note.md': '# T, viel neuer\n' })
  const whole = await copyOf(first)
  assert.deepEqual((await undo(whole)).failed, [])
  const expected = await notesOf(whole)
  assert.ok(Object.values(expected).includes(sha(utf8('# T, viel neuer\n'))))
  await everyCall(first, undo, async (root, result, label) => {
    assert.deepEqual(result?.gone ?? [], [], label)
    if (!result || result.failed.length || result.remainingArchives?.length) assert.deepEqual((await undo(root)).failed, [], label)
    assert.deepEqual(Object.values(await notesOf(root)).sort(), Object.values(expected).sort(), label)
  })
})

await test('the undo, and the folder of a note is not there: it is reported and stays, asked again it is left out, and it goes back once its folder is there', async () => {
  for (const byId of [true, false]) {
    const root = await empty({ 'S/X.md': '# X\n', 'Y.md': '# Y\n' })
    const { backup } = await importAll(root)
    const id = byId ? path.basename(backup) : null
    await withEntries(root, 'S/X.fanote', { 'note.md': '# X neu\n' })
    const away = at(root, '.weg')
    const listed = async () => (await convert.createConverter({ now: () => NOW }).listBackups(root)).find((entry) => entry.id === path.basename(backup))
    await fsp.rename(at(root, 'S'), away)
    const first = await undo(root, id)
    assert.deepEqual([first.failed.map((entry) => [entry.path, entry.folder]), first.gone, first.restored], [[['S/X.md', 'S']], [], 1])
    assert.equal((await listed()).revertible, true)
    const again = await undo(root, id)
    assert.deepEqual([first.goneFolders, again.goneFolders], [0, 1])
    assert.deepEqual([again.failed, again.gone], [[], ['S/X.md']], 'a folder that was deleted or renamed does not keep the undo open')
    assert.equal(await has(root, 'S'), false, 'nothing is written where the folder was')
    assert.equal((await listed()).revertible, false)
    await fsp.rename(away, at(root, 'S'))
    assert.deepEqual([(await listed()).revertible, (await listed()).reverted], [true, false])
    const back = await undo(root, id)
    assert.deepEqual([back.failed, back.gone, back.rewritten], [[], [], 1])
    assert.deepEqual(await visible(root), ['S/X.md', 'Y.md'])
    assert.equal(await fsp.readFile(at(root, 'S/X.md'), 'utf8'), '# X neu\n')
  }
})

await test('a linked folder on another drive: that of the folder (import) or of the vault (undo), or either of them (conversion), goes away before any one call and stays away for three tries, and nothing is lost', async () => {
  for (const what of ['import', 'undo', 'undo of one run', 'conversion', 'conversion, the vault']) {
    const undoes = what.startsWith('undo')
    const converts = what.startsWith('conversion')
    const make = async () => {
      const { root, share, config } = await withLinkedPdf()
      await write(share, 'A.famd', famdFor('', { ink: ink(8) }), 3)
      const imported = () => importAll(root, config)
      const id = !undoes ? null : path.basename((await onOwnDrive(share, imported)).backup)
      const undone = () => convert.createConverter({ now: () => NOW, ...config }).revertVault(root, what === 'undo' ? null : id, { allArchives: what === 'undo' })
      const converted = async () => { for (const options of [{}, { explicit: true }]) await convert.createConverter({ now: () => NOW, ...config }).convertVault(root, options) }
      return { root, share, drive: what === 'import' || what === 'conversion' ? share : root, act: () => onOwnDrive(share, converts ? converted : undoes ? undone : imported) }
    }
    const found = async ({ root, share }) => {
      const files = [await contentSnapshot(root), await contentSnapshot(share)]
      return files.map((each) => Object.entries(each).filter(([file]) => !file.startsWith('.fanotes/legacy-backup') && !/\.(?:json|tmp)$/u.test(file)).sort())
    }
    const whole = await make()
    let calls = 0
    await withDrive(() => { calls += 1; return null }, whole.act, EVERY_CALL)
    const expected = await found(whole)
    assert.deepEqual(expected.map((files) => files.map(([file]) => file)), !undoes ? [['B.fanote'], ['A.fanote']] : [[LINKED_SIDE, 'B.md'], ['A.famd', 'A.pdf']])
    for (const n of callsToFail(calls)) {
      const vault = await make()
      let call = 0
      let away = false
      const leave = () => { nodeFs.renameSync(vault.drive, `${vault.drive}.weg`); nodeFs.mkdirSync(vault.drive); away = true }
      await withDrive(() => { if ((call += 1) === n) leave(); return null }, () => vault.act().catch(() => {}), EVERY_CALL)
      if (away) {
        for (let again = 0; again < 2; again += 1) await vault.act().catch(() => {})
        await fsp.rm(vault.drive, { recursive: true })
        await fsp.rename(`${vault.drive}.weg`, vault.drive)
      }
      // What was set aside goes back in one run and is done in the next.
      for (let again = 0; again < 2; again += 1) await vault.act().catch((error) => { if (what === 'import') throw error })
      assert.deepEqual(await found(vault), expected, `${what}, away at call ${n} of ${calls}`)
    }
  }
})

await test('what an import removed is named to the sync only while its folder can be seen', async () => {
  const root = await empty({ 'S/X.md': '# X\n', 'Y.md': '# Y\n', 'R.story/story.json': '{}', 'R.story/scenes/a.md': 'a\n' })
  await importAll(root)
  const asked = ['S/X.md', 'Y.md', 'R.story/story.json', 'R.story/scenes/a.md']
  const named = async () => (await importerFor().removedByImport(root, asked)).sort()
  assert.deepEqual(await named(), [...asked].sort())
  await fsp.rename(at(root, 'S'), at(root, '.weg'))
  assert.deepEqual(await named(), asked.slice(1).sort())
})

await test('a file or a folder that can never be read holds up its own note only, now and in every later pass', async () => {
  const first = await mixed()
  await write(first, 'Zu/W.md', '# W\n', 2)
  const free = ['A (PDF).fanote', 'D.fanote', 'D (PDF).fanote', 'E.fanote', 'F.fanote', 'S.fanote', 'T.fanote', 'U.fanote', 'Zu/W.fanote']
  const { backup } = await importAll(await copyOf(first))
  assert.ok(backup)
  const earlier = (await fsp.readdir(at(first, '.fanotes/legacy-backup')))[0]
  for (const [blocked, waits] of [
    ['D.md', ['D.fanote', 'D (PDF).fanote']], ['D.famd', ['D.fanote', 'D (PDF).fanote']], ['E.famd', ['E.fanote']], ['U.famd', ['U.fanote']], ['F.md', ['F.fanote']],
    ['S.story', ['S.fanote']], ['S.story/scenes', ['S.fanote']], ['Zu', ['Zu/W.fanote']], [PICTURE, ['F.fanote']], ['.fanotes/worksheets', ['F.fanote']],
    ['A (PDF).fanote', []], ['T.fanote', []], [SIDE, []], [`.fanotes/legacy-backup/${earlier}/.backup-info.json`, []], [`.fanotes/legacy-backup/${earlier}/.import-log.jsonl`, []],
  ]) {
    const root = await copyOf(first)
    const importer = importerFor()
    const file = at(root, blocked)
    await withDrive((_fn, target) => (target === file || target.startsWith(`${file}/`) ? 'EACCES' : null), async () => {
      for (let pass = 0; pass < (blocked.includes('legacy-backup') ? 5 : 2); pass += 1) await importer.run(root, { exclude: [] })
    })
    const names = await visible(root)
    assert.deepEqual(free.filter((name) => !names.includes(name)), waits, blocked)
    // Of what waited, nothing was guessed: once it can be read again, everything is as if it had been readable all the time.
    await importAll(root)
    assert.deepEqual(leftOf(await importAll(root)), { 'U.famd': 'unclear' }, blocked)
    if (!blocked.includes('legacy-backup')) {
      const whole = await copyOf(first)
      await importAll(whole)
      assert.deepEqual(await withoutPicture(root), await withoutPicture(whole), blocked)
    } else assert.deepEqual((await archiveOf(root, 'T.fanote')).has('note.famd'), true, blocked)
  }
})

await test('the vault itself does not answer: the pass ends at once, with an error, and nothing changes', async () => {
  const root = await mixed()
  const before = await snapshot(root, () => false)
  for (const code of DRIVE_ERRORS) await withDrive((_fn, target) => (target === root ? code : null), () => assert.rejects(importAll(root), { code }))
  assert.deepEqual(await snapshot(root, () => false), before)
})

await test('a name that is too long for a neighbour (X.famd of a note with the longest possible name) is no neighbour', async () => {
  const stem = 'x'.repeat(252)
  const root = await empty({ [`${stem}.md`]: '# lang\n' })
  assert.deepEqual([(await importAll(root)).imported, (await visible(root)).length], [1, 1])
  assert.deepEqual((await undo(root)).failed, [])
  assert.deepEqual(await visible(root), [`${stem}.md`])
})

await test('a note that is read-only goes back as it was: content, rights, with and without hard links', async () => {
  await onBothDrives(async (share, what) => {
    const root = await empty({ 'X.pdf': PDF_A, 'Y.md': '# Y\n', 'Y.famd': famdFor('# Y\n', { ink: ink(2) }) })
    const rights = { 'X.pdf': 0o444, 'Y.md': 0o444, 'Y.famd': 0o644 }
    for (const [file, mode] of Object.entries(rights)) await fsp.chmod(at(root, file), mode)
    const before = await notesOf(root)
    assert.equal((await share(root, () => importAll(root))).imported, 2, what)
    assert.deepEqual((await share(root, () => undo(root))).failed, [], what)
    assert.deepEqual(await notesOf(root), before, what)
    if (process.platform !== 'win32') for (const [file, mode] of Object.entries(rights)) assert.equal((await fsp.stat(at(root, file))).mode & 0o777, mode, `${file} on ${what}`)
  })
})

await test('whose handwriting a loose file is, for the app that shows and writes it: only a clear "no" keeps it from the note', async () => {
  const both = { 'A.md': '# A\n', 'A.pdf': PDF_A }
  const foreign = (root) => importerFor().foreignCompanion(root, 'A.famd')
  const kept = async (files, loose) => { const root = await empty(files); await importAll(root); for (const [file, data] of Object.entries(loose)) await write(root, file, data, 1); return root }
  assert.equal(await foreign(await kept({ 'A.pdf': PDF_A }, { 'A.famd': noSign })), true, 'beside the archive of a PDF alone: there is no typed note it could be of')
  assert.equal(await foreign(await kept({ 'A.md': '# A\n' }, { 'A.famd': noSign, 'A.pdf': PDF_A })), true, 'a loose PDF came with its handwriting')
  assert.equal(await foreign(await empty({ 'A.md': '# A\n', 'A.famd': noSign })), false, 'a loose note')
  assert.equal(await foreign(await empty({ 'A.md': '# A\n', 'A.famd': onPdf })), true, 'a loose note, handwriting on a PDF that is not here')
  assert.equal(await foreign(await empty({ ...both, 'A.famd': onPdf })), false, 'both loose: as ever, until the import')
  assert.equal(await foreign(await empty({ 'A.famd': noSign })), false, 'alone')
  assert.equal(await foreign(await kept(both, {})), false, 'gone meanwhile')
  const root = await kept(both, { 'A.famd': noSign })
  await fsp.truncate(at(root, 'A.fanote'), 40)
  assert.equal(await foreign(root), false, 'a damaged archive: the app still shows it from here')
  for (const file of ['A.famd', 'A (PDF).fanote']) {
    const there = await kept(both, { 'A.famd': noSign })
    await withDrive((_fn, target) => (path.basename(String(target)) === file ? 'EIO' : null), () => assert.rejects(foreign(there), { code: 'EIO' }, `${file} cannot be read: no guess`))
  }
})

await test('that handwriting is the note\'s own takes two looks, and the second one reads it again only when something changed', async () => {
  const root = await empty({ 'A.md': '# A\n' })
  await importAll(root)
  await write(root, 'A.famd', famdFor('# A\n', { ink: ink(3) }), 1)
  const { readFile, readdir } = fsp
  let read = 0
  let listed = 0
  let change = null
  fsp.readFile = async (target, ...rest) => { if (target === at(root, 'A.famd')) read += 1; return readFile(target, ...rest) }
  fsp.readdir = async (target, ...rest) => { if (target === root && (listed += 1) === 2) await change?.(); return readdir(target, ...rest) }
  const ask = async () => { read = 0; listed = 0; return importerFor().foreignCompanion(root, 'A.famd') }
  try {
    assert.deepEqual([await ask(), listed >= 2], [false, true])
    const once = read
    assert.ok(once >= 1)
    change = () => fsp.utimes(at(root, 'A.famd'), new Date(NOW), new Date(NOW))
    assert.deepEqual([await ask(), read], [false, once * 2])
  } finally { fsp.readFile = readFile; fsp.readdir = readdir }
})

await test('the app asks before it shows or writes loose handwriting: a "yes" holds while it saves, a "no" is asked again', async () => {
  const root = await empty({ 'A.md': '# A\n', 'A.pdf': PDF_A })
  await importAll(root)
  let clock = 0
  let asked = 0
  const app = createForeignInk({
    find: async (relative) => (await has(root, relative) ? { root, target: at(root, relative) } : null),
    statOf: (target) => fsp.stat(target), readText: (target) => fsp.readFile(target, 'utf8'), looseMayWait: () => true, now: () => clock,
    decide: (vault, file) => { asked += 1; return importerFor().foreignCompanion(vault, file) },
  })
  assert.deepEqual([await app.isForeign('A.md'), asked], [false, 0], 'nothing loose: nothing to ask')
  await write(root, 'A.famd', noSign, 1)
  assert.deepEqual(await Promise.all([app.isForeign('A.md'), app.isForeign('A.md'), app.isForeign('A.pdf')]), [true, true, false])
  assert.deepEqual([await app.isForeign('A.md'), asked], [true, 1])
  // The file itself did not change, but its PDF is gone by now.
  await fsp.rm(at(root, 'A (PDF).fanote'))
  await forget(root)
  clock += 60_000
  assert.deepEqual([await app.isForeign('A.md'), asked], [false, 2])
  // What the note's own save writes stays the note's: the text is in one file and not in the other for a moment.
  await write(root, 'A (PDF).fanote', await fsp.readFile(at(await (async () => { const other = await empty({ 'A.pdf': PDF_A }); await importAll(other); return other })(), 'A.fanote')), 1)
  await write(root, 'A.famd', famdFor('# Alter Text\n', { ink: ink(8) }), 2)
  await app.wrote('A.md')
  clock += 60_000
  assert.deepEqual([await app.isForeign('A.md'), asked], [false, 2])
  await write(root, 'A.famd', noSign, 3)
  assert.deepEqual([await app.isForeign('A.md'), asked], [true, 3], 'another program wrote it')
  // Loose notes: read, and the importer is only asked about handwriting on a PDF or without the text of the note.
  const old = await empty({ 'A.md': '# A\n', 'A.famd': noSign })
  const loose = (value) => createForeignInk({ find: async (relative) => (await has(old, relative) ? { root: old, target: at(old, relative) } : null), statOf: (target) => fsp.stat(target), readText: (target) => fsp.readFile(target, 'utf8'), looseMayWait: () => value, decide: (vault, file) => { asked += 1; return importerFor().foreignCompanion(vault, file) } })
  assert.deepEqual([await loose(true).isForeign('A.md'), asked], [false, 4])
  await write(old, 'A.famd', onPdf, 1)
  assert.deepEqual([await loose(true).isForeign('A.md'), await loose(false).isForeign('A.md'), asked], [true, false, 5])
})

await test('page statistics the app just saved do not make a note look edited; anything else written since does', async () => {
  const saves = new Map()
  const now = Date.now()
  const app = { now: () => now, quietMs: 15_000, isStatisticsSave: (file, mtimeMs) => saves.get(file) === mtimeMs }
  const files = { 'A.md': '# A\n', 'A.famd': famdFor('# A\n', { ink: ink(1) }), 'B.md': '# B\n', 'B.famd': famdFor('# B\n', { ink: ink(2) }) }
  const root = await empty(files)
  for (const file of Object.keys(files)) await fsp.utimes(at(root, file), new Date(now - 60_000), new Date(now - 60_000))
  for (const file of ['A.famd', 'B.famd']) {
    await fsp.utimes(at(root, file), new Date(now - 2000), new Date(now - 2000))
    saves.set(file, Math.floor((await fsp.stat(at(root, file))).mtimeMs))
  }
  await fsp.utimes(at(root, 'B.famd'), new Date(now - 1000), new Date(now - 1000)) // another program, after that save
  const result = await importAll(root, app)
  assert.deepEqual([result.imported, leftOf(result)], [1, { 'B.md': 'busy' }])
  assert.deepEqual(leftOf(await importAll(await (async () => { const other = await empty({ 'C.md': '# C\n' }); await fsp.utimes(at(other, 'C.md'), new Date(now), new Date(now)); return other })(), app)), { 'C.md': 'busy' })
})

// Killed between any two file operations (after one is before the next), with an empty file and half a copy too, on
// drives with and without hard links.
for (const links of [true, false]) {
  await test(`convert back under other names, killed at any step (${links ? 'hard links' : 'no hard links'}) and run again: the same files as without the kill`, async () => {
    const prepared = async () => {
      const root = await empty({ 'A.md': '# A\n', 'A.pdf': PDF_A, 'A.famd': onPdf, 'B.pdf': fakePdf(900, 2), 'B.famd': onPdf, '.fanotes/pdf-side/B.pdf.famd': sideText, 'C.md': '# C\n', 'D.pdf': fakePdf(900, 4), 'D.famd': onPdf })
      await importAll(root)
      await withEntries(root, 'A.fanote', { 'note.famd': inkOfText })
      await write(root, '.fanotes/pdf-side/B.pdf.famd', noSign, 1)
      await write(root, 'C.md', '# fremd\n', 1)
      return root
    }
    const first = await prepared()
    const vault = async () => {
      const root = await empty()
      await fsp.cp(first, root, { recursive: true, preserveTimestamps: true })
      return root
    }
    const { link } = fsp
    const noLink = async () => { throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }) }
    const reference = await vault()
    const counts = {}
    const originals = {}
    const names = ['link', 'unlink', 'rename', 'open', 'copyFile', 'mkdir', 'rm']
    for (const fn of names) {
      originals[fn] = fsp[fn]
      const run = fn === 'link' && !links ? noLink : originals[fn]
      fsp[fn] = (...args) => { counts[fn] = (counts[fn] ?? 0) + 1; return run.apply(fsp, args) }
    }
    try { assert.deepEqual((await undo(reference)).failed, []) } finally { Object.assign(fsp, originals); fsp.link = link }
    const expected = await notesOf(reference)
    assert.deepEqual(expected, hashes({
      'A.pdf': PDF_A, 'A.famd': onPdf, 'A (2).md': '# A\n', 'A (2).famd': inkOfText,
      '.fanotes/pdf-side/B.pdf.famd': noSign, 'B (2).pdf': fakePdf(900, 2), 'B (2).famd': onPdf, '.fanotes/pdf-side/B (2).pdf.famd': sideText,
      'C.md': '# fremd\n', 'C (2).md': '# C\n', 'D.pdf': fakePdf(900, 4), 'D.famd': onPdf,
    }))
    const kills = Object.entries(counts).flatMap(([fn, calls]) => Array.from({ length: calls }, (_, index) => ['before', ...(fn === 'open' ? ['after'] : []), ...(fn === 'copyFile' ? ['half'] : [])].map((when) => JSON.stringify({ fn, when, n: index + 1, links }))).flat())
    const total = kills.length
    let reached = 0
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (kills.length) {
        const label = kills.shift()
        const root = await vault()
        const child = spawn(process.execPath, [CHILD_FILE, '--undo', root, label], { stdio: ['ignore', 'ignore', 'inherit'] })
        const [, signal] = await new Promise((resolve) => child.on('close', (...values) => resolve(values)))
        if (signal === 'SIGKILL') reached += 1
        const undone = await undo(root)
        assert.deepEqual([undone.failed, await notesOf(root)], [[], expected], label)
        assert.equal((await importAll(root)).waiting, undefined, label)
        await fsp.rm(root, { recursive: true, force: true })
      }
    }))
    assert.ok(reached >= total * 0.95, `killed ${reached} of ${total}`)
  })
}

// Killed at any point ---------------------------------------------------------------------------------------------------
const reference = await full()
await importAll(reference)
const referenceContent = await contentSnapshot(reference)
const faults = [...FAULTS]
if (process.argv.includes('--every-kill-point')) {
  const counts = {}
  const probe = await full()
  const originals = {}
  for (const fn of ['link', 'unlink', 'rename', 'open', 'writeFile', 'rmdir']) { originals[fn] = fsp[fn]; fsp[fn] = (...args) => { counts[fn] = (counts[fn] || 0) + 1; return originals[fn].apply(fsp, args) } }
  try { const importer = importerFor(); while ((await importer.run(probe, { exclude: [], limit: 3 })).more) { /* next batch */ } } finally { Object.assign(fsp, originals) }
  faults.length = 0
  for (const [fn, calls] of Object.entries(counts)) for (let n = 1; n <= calls; n += 1) for (const when of ['before', 'after']) faults.push({ fn, when, n })
} else for (const n of [2, 3, 4, 7, 9, 12, 16, 20, 25, 28]) faults.push({ fn: 'rename', when: 'before', n }, { fn: 'rename', when: 'after', n }, { fn: 'unlink', when: 'after', n })
let killed = 0
const killAt = async (fault) => {
  const root = await full()
  const before = await snapshot(root)
  const label = JSON.stringify(fault)
  await test(`SIGKILL at ${label}: nothing is lost and the next run ends like an uninterrupted one`, async () => {
    const child = spawn(process.execPath, [CHILD_FILE, '--child', root, label], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const [code, signal] = await new Promise((resolve) => child.on('close', (...values) => resolve(values)))
    if (signal === 'SIGKILL') killed += 1
    else assert.equal(code, 0, stderr)
    await assertNothingLost(root, before, label)
    const resumed = await importAll(root)
    assert.deepEqual(resumed.left, [], label)
    assert.deepEqual(await contentSnapshot(root), referenceContent, label)
    // What the killed run removed without a report is known to the importer.
    const gone = Object.keys(before).filter((file) => referenceContent[file] === undefined && LEGACY_FAMILY(file))
    assert.deepEqual((await importerFor().removedByImport(root, gone)).sort(), gone.sort(), label)
    const settled = await snapshot(root, () => false)
    assert.equal((await importAll(root)).imported, 0)
    assert.deepEqual(await snapshot(root, () => false), settled, `${label}: one more run changes nothing`)
    const undone = await convert.createConverter({ now: () => NOW }).revertVault(root)
    assert.deepEqual(undone.failed, [], label)
    assert.deepEqual(await snapshot(root), before, `${label}: undo`)
  })
  await fsp.rm(root, { recursive: true, force: true })
}
// Separate vaults and processes: three at a time.
const queue = [...faults]
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await killAt(queue.shift()) }))
// The same for handwriting and side pages that go back into their note.
const leftVault = twoKinds
const whole = await leftVault()
await importAll(whole)
const wholeContent = await contentSnapshot(whole)
let killedLeft = 0
// Every file operation that changes something, before and after it.
const leftFaults = []
{
  const counts = {}
  const originals = {}
  const probe = await leftVault()
  for (const fn of ['link', 'unlink', 'rename', 'open', 'writeFile', 'rmdir', 'mkdir', 'rm', 'copyFile']) { originals[fn] = fsp[fn]; fsp[fn] = (...args) => { counts[fn] = (counts[fn] || 0) + 1; return originals[fn].apply(fsp, args) } }
  try { await importAll(probe) } finally { Object.assign(fsp, originals) }
  for (const [fn, calls] of Object.entries(counts)) for (let n = 1; n <= calls; n += 1) for (const when of ['before', 'after']) leftFaults.push({ fn, when, n })
}
const killLeft = async (fault) => {
  const label = JSON.stringify(fault)
  const root = await leftVault()
  const before = await snapshot(root, (file) => file.endsWith('.json') || file.endsWith('.jsonl'))
  await test(`SIGKILL at ${label} while handwriting goes back into its note: nothing is lost, the next run finishes`, async () => {
    const child = spawn(process.execPath, [CHILD_FILE, '--child', root, label], { stdio: ['ignore', 'ignore', 'pipe'] })
    const [, signal] = await new Promise((resolve) => child.on('close', (...values) => resolve(values)))
    if (signal === 'SIGKILL') killedLeft += 1
    for (const name of ['A.fanote', 'C.fanote']) assert.ok((await archiveOf(root, name)).names.length >= 2, name)
    await importAll(root)
    assert.deepEqual((await importAll(root)).left, [])
    assert.deepEqual(await contentSnapshot(root), wholeContent, label)
    const loose = Object.fromEntries(Object.entries(before).filter(([file]) => file.endsWith('.famd')))
    await assertNothingLost(root, loose, label)
  })
  await fsp.rm(root, { recursive: true, force: true })
}
queue.push(...leftFaults)
await Promise.all(Array.from({ length: 3 }, async () => { while (queue.length) await killLeft(queue.shift()) }))
await test('most of these kill points were reached too', async () => { assert.ok(killedLeft >= leftFaults.length * 0.95, `killed ${killedLeft} of ${leftFaults.length}`) })

await test('most kill points were really reached', async () => { assert.ok(killed >= faults.length * 0.8, `killed ${killed} of ${faults.length}`) })

rmSync(scratch, { recursive: true, force: true })
for (const [status, name, error] of results) console.log(`${status} ${name}${error ? `\n    ${String(error.stack || error).split('\n').slice(0, 24).join('\n    ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
