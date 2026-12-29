// .fanote conversion (electron/fanote-convert.cjs, docs/FANOTE_FORMAT.md section 11): every note kind converted and
// converted back byte for byte, resume after SIGKILL at many points (result equals an uninterrupted run), idempotent
// re-runs, stragglers, whole-vault revert (unchanged and edited), backup copies, locks/busy/stop hooks, the free
// space precondition, and a 50 MB PDF note (time + memory). Synthetic data in temp directories only.
// Run: node scripts/check-fanote-convert.mjs [--big]
// Child mode (internal): node scripts/check-fanote-convert.mjs --child <vault> <faultJson>
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { armFault, BOOKKEEPING, buildVault, fakePdf, FAMD_OWNERS, famdFor, FAULTS, ink, LEGACY_FAMILY, noise, ownerOfNote, PDF_LAYOUT, sha, snapshot, T0, UNCLEAR_WAITS, utf8, walkFiles, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const convert = require('../electron/fanote-convert.cjs')
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { core } = store

const CHILD_FILE = fileURLToPath(import.meta.url)
const exportRoot = path.join(process.env.TMPDIR || tmpdir())
const converterFor = (extra = {}) => convert.createConverter({ appVersion: 'test', deviceName: 'Testgerät', now: () => T0 + 86_400_000, ...extra })

// ── child process (killed by SIGKILL at a chosen point) ─────────────────────────────────────────────────────────
if (process.argv[2] === '--child') {
  const [, , , root, faultJson] = process.argv
  const fault = JSON.parse(faultJson)
  const counters = armFault(fault)
  let previews = 0
  const converter = converterFor({
    batchSize: 3,
    renderPreview: async () => { previews += 1; if (fault.fn === 'preview' && previews === fault.n) process.kill(process.pid, 'SIGKILL'); return null },
    onBatch: async () => { counters.batch = (counters.batch || 0) + 1; if (fault.fn === 'batch' && counters.batch === fault.n) process.kill(process.pid, 'SIGKILL') },
  })
  await converter.convertVault(root)
  process.exit(0)
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────────────────────────
const results = []
const test = async (name, body) => {
  const started = Date.now()
  try { await body(); results.push(['PASS', `${name} (${Date.now() - started} ms)`]) } catch (error) { results.push(['FAIL', name, error]) }
}
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-convert-'))
let counter = 0
const fresh = async (options) => {
  counter += 1
  const root = path.join(scratch, `vault-${counter}`)
  const info = await buildVault(root, options)
  return { root, ...info }
}
const big = process.argv.includes('--big')

await test('every note kind converts: archives written, legacy files gone, backup holds every original', async () => {
  const { root } = await fresh()
  const before = await snapshot(root)
  const converter = converterFor()
  const result = await converter.convertVault(root)
  assert.equal(result.finished, true)
  assert.equal(result.failed, 0)
  const after = await snapshot(root)
  const archives = Object.keys(after).filter((file) => file.endsWith('.fanote')).sort()
  assert.deepEqual(archives, [
    'Alt (2).fanote', 'Alt.fanote', 'Aufsatz.fanote', 'Dup (2).fanote', 'Dup.fanote', 'Fach/Bio.fanote', 'Hausaufgaben.fanote', 'Kalender.fanote',
    'Ordner/Tief/Notiz.fanote', 'Roman.fanote', 'Skizze.fanote', 'Zelle (Konflikt Laptop 2026-01-01 10-00).fanote', 'Zelle.fanote', 'Zweit.fanote',
  ])
  // Nothing of the legacy families is left; attachments, hidden, temp, trash and orphans are untouched.
  assert.deepEqual(Object.keys(after).filter((file) => LEGACY_FAMILY(file) && !/(^|\/)(\.|~\$)/u.test(file.replace(/^\.fanotes\//u, '')) && !file.startsWith('.fanotes/worksheets/aaaa') && !file.includes('worksheets/bbbb') && !file.startsWith('.trash') && !file.startsWith('Mit mir geteilt/')), [])
  // Received shares stay in the legacy format (review 1, blocker 3).
  for (const untouched of ['Mit mir geteilt/Geteilt.md', 'bild.png', '.versteckt.md', '~$Sperre.md', 'x.md.tmp', '.trash/alt.md', '.fanotes/assets/unused.json', '.fanotes/assets/ink-1.json']) assert.equal(after[untouched], before[untouched], untouched)
  // Referenced worksheets are gone from the vault (both notes were converted), orphans stay.
  assert.equal(after['.fanotes/worksheets/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.png'], undefined)
  // Backup: every removed file, byte for byte.
  const status = await converter.listBackups(root)
  assert.equal(status.length, 1)
  for (const [file, hash] of Object.entries(before)) {
    if (after[file] !== undefined || file.endsWith('.fanote')) continue
    const backup = path.join(root, '.fanotes/legacy-backup', status[0].id, ...file.split('/'))
    assert.equal(sha(await fsp.readFile(backup)), hash, `backup of ${file}`)
  }
  // The pre-existing archive was not touched and every converted note is in the alias map.
  assert.equal(after['Alt.fanote'], before['Alt.fanote'])
  const aliases = JSON.parse(await fsp.readFile(path.join(root, '.fanotes/fanote-aliases.json'), 'utf8'))
  assert.equal(aliases.v, 1)
  assert.deepEqual([aliases.aliases['Alt.md'], aliases.aliases['Dup.pdf'], aliases.aliases['Fach/Bio.pdf']], ['Alt (2).fanote', 'Dup (2).fanote', 'Fach/Bio.fanote'])
  assert.deepEqual(Object.values(aliases.aliases).sort(), archives.filter((file) => file !== 'Alt.fanote'))
  // Kinds, entries and the placeholder preview.
  const read = async (file) => (await store.readFanoteFile(path.join(root, file))).archive
  const zelle = await read('Zelle.fanote')
  assert.equal(zelle.kind, 'markdown')
  assert.deepEqual(zelle.names.sort(), ['note.famd', 'note.md', 'preview.pdf'])
  assert.equal(zelle.manifest.preview.stale, true)
  assert.equal(zelle.manifest.created, new Date(T0 - 9 * 86_400_000 - ('Zelle.md'.length % 7) * 1000).toISOString())
  const aufsatz = await read('Aufsatz.fanote')
  assert.equal(aufsatz.manifest.legacyExtension, '.markdown')
  assert.deepEqual(aufsatz.names.sort(), ['assets/ink-1.json', 'assets/ink-1.png', 'note.md', 'pictures/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.json', 'pictures/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.png', 'preview.pdf'])
  assert.equal((await read('Zweit.fanote')).has('pictures/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.png'), true)
  assert.equal((await read('Skizze.fanote')).kind, 'famd')
  assert.equal((await read('Skizze.fanote')).has('pictures/bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.png'), true)
  const bio = await read('Fach/Bio.fanote')
  assert.equal(bio.kind, 'pdf')
  assert.deepEqual(bio.names.sort(), ['document.pdf', 'note.famd', 'preview.pdf', 'side-pages.famd'])
  const story = await read('Roman.fanote')
  assert.equal(story.kind, 'story')
  assert.deepEqual(story.names.sort(), ['bible/figur.md', 'preview.pdf', 'scenes/a1.md', 'snapshots/s1.json', 'story.json'])
  assert.equal((await read('Dup.fanote')).kind, 'markdown')
  assert.equal((await read('Dup.fanote')).has('note.famd'), true)
  assert.equal((await read('Dup (2).fanote')).kind, 'pdf')
  assert.equal((await read('Dup (2).fanote')).has('note.famd'), false)
  assert.equal((await read('Alt (2).fanote')).kind, 'markdown')
})

await test('convert back: exportLegacy gives every original file byte for byte (per note, no vault involved)', async () => {
  const { root } = await fresh()
  const before = await snapshot(root)
  await converterFor().convertVault(root)
  const converter = converterFor()
  const out = path.join(scratch, `export-${++counter}`)
  const families = {
    'Zelle.fanote': ['Zelle.md', 'Zelle.famd'],
    'Aufsatz.fanote': ['Aufsatz.markdown', '.fanotes/worksheets/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.png', '.fanotes/worksheets/aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa.json', '.fanotes/assets/ink-1.json', '.fanotes/assets/ink-1.png'],
    'Skizze.fanote': ['Skizze.famd', '.fanotes/worksheets/bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb.png'],
    'Fach/Bio.fanote': ['Fach/Bio.pdf', 'Fach/Bio.famd', '.fanotes/pdf-side/Fach/Bio.pdf.famd'],
    'Roman.fanote': ['Roman.story/story.json', 'Roman.story/scenes/a1.md', 'Roman.story/bible/figur.md', 'Roman.story/snapshots/s1.json'],
    'Hausaufgaben.fanote': ['Hausaufgaben.md'],
    'Kalender.fanote': ['Kalender.md'],
    'Zelle (Konflikt Laptop 2026-01-01 10-00).fanote': ['Zelle (Konflikt Laptop 2026-01-01 10-00).md'],
    'Dup.fanote': ['Dup.md', 'Dup.famd'],
    'Dup (2).fanote': ['Dup.pdf'],
    'Ordner/Tief/Notiz.fanote': ['Ordner/Tief/Notiz.md'],
  }
  for (const [archive, files] of Object.entries(families)) {
    const target = path.join(out, archive.replace(/[/ ()]/gu, '_'))
    const written = await converter.exportLegacy(path.join(root, archive), target)
    assert.ok(written.written.length >= files.length, archive)
    for (const file of files) {
      // Notes of a collision or a folder export under the archive's file name (the name is the stem of the archive).
      const base = path.basename(archive, '.fanote')
      const exported = file.includes('.story/') ? file : file.startsWith('.fanotes/pdf-side/') ? `.fanotes/pdf-side/${path.basename(file)}` : file.startsWith('.fanotes/') ? file : file.replace(/^(?:.*\/)?[^/]*?(\.[A-Za-z]+|\.story\/.*)$/u, (_whole, tail) => `${base}${tail}`)
      assert.equal(sha(await fsp.readFile(path.join(target, exported))), before[file], `${archive} -> ${exported}`)
    }
    // Never overwrites: a second export lands under a numbered name.
    const again = await converter.exportLegacy(path.join(root, archive), target)
    assert.ok(again.written.filter((file) => !file.startsWith('.fanotes/')).every((file) => !written.written.includes(file)), archive)
  }
})

await test('convert back: revertVault restores the vault byte for byte (unchanged notes)', async () => {
  const { root } = await fresh()
  const before = await snapshot(root)
  const converter = converterFor()
  const converted = await converter.convertVault(root)
  const result = await converter.revertVault(root, converted.migrationId)
  assert.deepEqual(result.failed, [])
  assert.equal(result.restored, result.total)
  assert.deepEqual(await snapshot(root), before)
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(root, '.fanotes/fanote-aliases.json'), 'utf8')), { v: 1, aliases: {} })
  assert.equal((await converter.status(root)).phase, 'reverted')
  // An automatic run does not convert the restored notes again right away (review 1); the user's own request does.
  const automatic = await converter.convertVault(root)
  assert.equal(automatic.converted, 0)
  assert.deepEqual(await snapshot(root), before)
  const again = await converter.convertVault(root, { explicit: true })
  assert.equal(again.finished, true)
  assert.notEqual(again.migrationId, converted.migrationId)
})

await test('revertVault: a note edited since the conversion is written from the archive, the archive goes into the backup', async () => {
  const { root } = await fresh()
  const before = await snapshot(root)
  const converter = converterFor()
  const converted = await converter.convertVault(root)
  const file = path.join(root, 'Zelle.fanote')
  const { archive } = await store.readFanoteFile(file)
  const entries = await archive.readAll()
  entries.set('note.md', utf8('# Zelle\n\nNEU bearbeitet\n'))
  const edited = await core.writeFanote({ kind: 'markdown', title: 'Zelle', created: archive.manifest.created, modified: '2026-04-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'y', platform: 'linux' }, entries, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  await fsp.writeFile(file, edited.bytes)
  const result = await converter.revertVault(root, converted.migrationId)
  assert.deepEqual(result.failed, [])
  assert.equal(result.rewritten, 1)
  const after = await snapshot(root)
  assert.equal((await fsp.readFile(path.join(root, 'Zelle.md'), 'utf8')), '# Zelle\n\nNEU bearbeitet\n')
  assert.equal(after['Zelle.famd'], before['Zelle.famd'])
  assert.equal(await fsp.stat(file).then(() => true, () => false), false)
  assert.equal(await fsp.stat(path.join(root, '.fanotes/legacy-backup', converted.migrationId, 'edited-archives/Zelle.fanote')).then(() => true, () => false), true)
  const backedUp = await fsp.readFile(path.join(root, '.fanotes/legacy-backup', converted.migrationId, 'Zelle.md'), 'utf8')
  assert.equal(backedUp, '# Zelle\n\nMembran und Kern.\n')
  for (const [name, hash] of Object.entries(before)) if (name !== 'Zelle.md') assert.equal(after[name], hash, name)
})

await test('revertVault: handwriting that a PDF beside a text got later stays with the PDF, never with the text', async () => {
  for (const finished of [true, false]) {
    const root = path.join(scratch, `later-ink-${finished}`)
    const pdf = Buffer.from('%PDF-1.4\nx\n%%EOF\n')
    await write(root, 'X.md', '# X\n')
    await write(root, 'X.pdf', pdf)
    const converter = converterFor()
    const { migrationId } = await converter.convertVault(root)
    const file = path.join(root, 'X (2).fanote')
    const { archive } = await store.readFanoteFile(file)
    const { bytes } = await core.writeFanote({ kind: 'pdf', title: 'X', created: archive.manifest.created, modified: '2026-04-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'y', platform: 'linux' }, entries: new Map([...await archive.readAll(), ['note.famd', utf8('ink\n')]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    await fsp.writeFile(file, bytes)
    if (!finished) {
      // Killed before the old files were removed.
      const journalFile = path.join(root, '.fanotes/fanote-migration.json')
      const journal = JSON.parse(await fsp.readFile(journalFile, 'utf8'))
      journal.items.find((item) => item.mainPath === 'X.pdf').state = 'verified'
      await fsp.writeFile(journalFile, JSON.stringify(journal))
      await write(root, 'X.pdf', pdf)
    }
    assert.deepEqual((await converter.revertVault(root, migrationId)).failed, [])
    const files = Object.keys(await snapshot(root)).filter((name) => !name.startsWith('.fanotes')).sort()
    assert.deepEqual(files, finished ? ['X (2).famd', 'X (2).pdf', 'X.md'] : ['X.famd', 'X.md', 'X.pdf'])
  }
})

await test('the backup is a copy, never a hard link to a file of the vault, flushed before it counts; also on a drive without hard links', async () => {
  const { root } = await fresh()
  const copyFile = fsp.copyFile
  let copies = 0
  fsp.copyFile = async (...args) => { copies += 1; return copyFile(...args) }
  try {
    const converter = converterFor()
    const linked = []
    const link = fsp.link
    fsp.link = async (...args) => { if (String(args[1]).includes('legacy-backup') && !String(args[0]).includes('legacy-backup')) linked.push(args[0]); return link(...args) }
    try { await converter.convertVault(root) } finally { fsp.link = link }
    assert.deepEqual(linked, [])
    assert.ok(copies >= 20, `copies ${copies}`)
    copies = 0
    const id = (await converter.listBackups(root))[0].id
    const info = await fsp.stat(path.join(root, '.fanotes/legacy-backup', id, 'Zelle.md'))
    assert.equal(info.nlink, 1)
    // No hard links (another volume, FAT, some network shares): a verified copy.
    const second = await fresh()
    const before = await snapshot(second.root)
    fsp.link = async (from, to) => { if (String(to).includes('legacy-backup')) throw Object.assign(new Error('x'), { code: 'EXDEV' }); return link(from, to) }
    try { await converterFor().convertVault(second.root) } finally { fsp.link = link }
    assert.ok(copies >= 20, `copies ${copies}`)
    const secondConverter = converterFor()
    const revert = await secondConverter.revertVault(second.root)
    assert.deepEqual(revert.failed, [])
    assert.deepEqual(await snapshot(second.root), before)
  } finally {
    fsp.copyFile = copyFile
  }
})

await test('idempotent: a second run changes nothing; a lost journal plus restored files re-adopts the archives with identical bytes', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  const first = await converter.convertVault(root)
  const done = await snapshot(root)
  const again = await converter.convertVault(root)
  assert.equal(again.converted, 0)
  assert.deepEqual(await snapshot(root), done)
  // The journal is lost and the legacy files come back from the backup: the archives are accepted, not rewritten.
  await fsp.rm(path.join(root, '.fanotes/fanote-migration.json'))
  for (const file of await walkFiles(path.join(root, '.fanotes/legacy-backup', first.migrationId))) {
    if (file.startsWith('.backup-info') || file.startsWith('edited-archives')) continue
    const target = path.join(root, ...file.split('/'))
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.copyFile(path.join(root, '.fanotes/legacy-backup', first.migrationId, ...file.split('/')), target)
  }
  const rerun = await converterFor().convertVault(root)
  assert.equal(rerun.failed, 0)
  const rerunSnapshot = await snapshot(root)
  const differing = [...new Set([...Object.keys(done), ...Object.keys(rerunSnapshot)])].filter((file) => done[file] !== rerunSnapshot[file])
  assert.deepEqual(differing, [])
})

await test('stragglers: a duplicate is removed (backup first), a different legacy note becomes a Konflikt archive, new notes convert', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  await converter.convertVault(root)
  const before = await snapshot(root)
  // 1. the old content comes back (a device re-uploaded the legacy file)
  await write(root, 'Hausaufgaben.md', utf8('# Hausaufgaben\n```json\n{"items":[]}\n```\n'), 3)
  // 2. an old device edited Kalender.md
  await write(root, 'Kalender.md', utf8('# Kalender\n\nvon altem Gerät\n'), 0)
  // 3. a note that only exists as a legacy file
  await write(root, 'Neu.md', utf8('# Neu\n'), 0)
  // The app found that these bytes cannot be united with the calendar; without that they wait (check-list-names.mjs).
  const listCopies = { 'Kalender.md': createHash('sha256').update('# Kalender\n\nvon altem Gerät\n').digest('hex') }
  const result = await converter.convertStragglers(root, { listCopies })
  assert.equal(result.finished, true)
  assert.equal(result.converted, 3)
  assert.equal(result.duplicates, 1, 'the returning copy (Hausaufgaben.md) is reported as a duplicate, not as a new conversion')
  const after = await snapshot(root)
  assert.equal(after['Hausaufgaben.md'], undefined)
  assert.equal(after['Hausaufgaben.fanote'], before['Hausaufgaben.fanote'])
  assert.equal(after['Kalender.md'], undefined)
  assert.equal(after['Kalender.fanote'], before['Kalender.fanote'])
  const konflikt = Object.keys(after).filter((file) => /^Kalender \(Konflikt Testgerät .*\)\.fanote$/u.test(file))
  assert.equal(konflikt.length, 1)
  const archive = (await store.readFanoteFile(path.join(root, konflikt[0]))).archive
  assert.equal(await archive.readText('note.md'), '# Kalender\n\nvon altem Gerät\n')
  assert.ok(after['Neu.fanote'])
  assert.equal(after['Neu.md'], undefined)
  const ids = (await converter.listBackups(root)).map((entry) => entry.id)
  assert.equal(ids.length, 2)
  // Backups of the straggler run hold the removed legacy files.
  const contents = []
  for (const id of ids) contents.push(await fsp.readFile(path.join(root, '.fanotes/legacy-backup', id, 'Kalender.md'), 'utf8').catch(() => null))
  assert.ok(contents.includes('# Kalender\n\nvon altem Gerät\n'))
  // Nothing to do the second time.
  assert.equal((await converter.convertStragglers(root)).converted, 0)
})

await test('hooks: a busy note is deferred and converts later; shouldStop stops between notes; onBatch runs between batches; withNoteLock wraps every note', async () => {
  const { root } = await fresh()
  let busy = true
  const locks = []
  let batches = 0
  const converter = converterFor({
    batchSize: 4,
    isBusy: async (relative) => busy && relative === 'Zelle.md',
    withNoteLock: async (paths, operation) => { locks.push(paths[0]); return operation() },
    onBatch: async () => { batches += 1 },
  })
  const first = await converter.convertVault(root)
  assert.equal(first.finished, false)
  assert.equal(first.pending, 1)
  assert.ok(batches >= 2, `batches ${batches}`)
  assert.ok(locks.includes('Dup.md') && !locks.includes('Zelle.md'))
  assert.equal(await fsp.readFile(path.join(root, 'Zelle.md'), 'utf8'), '# Zelle\n\nMembran und Kern.\n')
  busy = false
  const second = await converter.convertVault(root)
  assert.equal(second.finished, true)
  assert.ok(await fsp.stat(path.join(root, 'Zelle.fanote')))
  // shouldStop
  const other = await fresh()
  let calls = 0
  const stopping = converterFor({ shouldStop: () => { calls += 1; return calls > 3 } })
  const part = await stopping.runBatch(other.root, { limit: 100 })
  assert.equal(part.stopped, true)
  assert.equal(part.converted, 3)
  assert.equal((await converterFor().convertVault(other.root)).finished, true)
})

await test('free space: refuses before anything is touched; a legacy file edited after planning is converted with its new content', async () => {
  const { root } = await fresh()
  const before = await snapshot(root)
  await assert.rejects(converterFor({ freeBytes: async () => 1000 }).convertVault(root), (error) => error.code === 'no-space')
  assert.deepEqual(await snapshot(root), before)
  // Edit after the journal was planned (the user keeps typing): the run re-plans that note.
  const converter = converterFor()
  await converter.prepare(root)
  await write(root, 'Zelle.md', utf8('# Zelle\n\nGeändert nach dem Plan\n'), 0)
  const result = await converter.convertVault(root)
  assert.equal(result.finished, true)
  const archive = (await store.readFanoteFile(path.join(root, 'Zelle.fanote'))).archive
  assert.equal(await archive.readText('note.md'), '# Zelle\n\nGeändert nach dem Plan\n')
  assert.equal(await fsp.stat(path.join(root, 'Zelle.md')).then(() => true, () => false), false)
})

await test('an edit between write and removal: nothing is removed, the stale archive goes into the backup, the edit converts under the name (nothing lost)', async () => {
  const { root } = await fresh()
  let edited = false
  const converter = converterFor({
    renderPreview: async (family) => {
      if (!edited && family.logicalPath === 'Zelle.md') {
        edited = true
        await write(root, 'Zelle.md', utf8('# Zelle\n\nWährend der Umwandlung\n'), 0)
      }
      return null
    },
  })
  const result = await converter.convertVault(root)
  assert.equal(result.finished, true)
  const files = await walkFiles(root, '', BOOKKEEPING)
  assert.deepEqual(files.filter((file) => /^Zelle \(/u.test(file)).filter((file) => file.includes('Konflikt Testgerät')), [], 'no stale twin next to the note')
  assert.equal(await (await store.readFanoteFile(path.join(root, 'Zelle.fanote'))).archive.readText('note.md'), '# Zelle\n\nWährend der Umwandlung\n')
  // The content before the edit is in the backup: the archive written from it (verified against the legacy hashes).
  // The legacy backup file is a hard link, so an edit in place reached it too; the archive keeps the old bytes.
  const [backup] = await converter.listBackups(root)
  const backupDir = path.join(root, '.fanotes/legacy-backup', backup.id)
  assert.equal(await (await store.readFanoteFile(path.join(backupDir, 'edited-archives', 'Zelle.fanote'))).archive.readText('note.md'), '# Zelle\n\nMembran und Kern.\n')
})

await test('preview hook: a rendered preview is used and current; a failing or slow hook gives the placeholder', async () => {
  const { root } = await fresh()
  const rendered = Buffer.from('%PDF-1.4\nrendered\n%%EOF\n')
  const converter = converterFor({
    previewBudgetMs: 200,
    renderPreview: async (family) => {
      if (family.logicalPath === 'Zelle.md') return rendered
      if (family.logicalPath === 'Kalender.md') throw new Error('boom')
      if (family.logicalPath === 'Hausaufgaben.md') return new Promise(() => {})
      return null
    },
  })
  assert.equal((await converter.convertVault(root)).finished, true)
  const read = async (file) => (await store.readFanoteFile(path.join(root, file))).archive
  const zelle = await read('Zelle.fanote')
  assert.equal(zelle.manifest.preview.stale, false)
  assert.equal(sha(await zelle.read('preview.pdf')), sha(rendered))
  for (const file of ['Kalender.fanote', 'Hausaufgaben.fanote']) {
    const archive = await read(file)
    assert.equal(archive.manifest.preview.stale, true)
    assert.equal(sha(await archive.read('preview.pdf')), sha(store.placeholderPreviewPdf()))
  }
})

// Review 1 (2026-12-03) ------------------------------------------------------------------------------------------------
const exists = (root, relative) => fsp.lstat(path.join(root, ...relative.split('/'))).then(() => true, () => false)
const journalOf = async (root) => JSON.parse(await fsp.readFile(path.join(root, '.fanotes/fanote-migration.json'), 'utf8'))
/** `fsp.unlink` refuses `name` (EBUSY, a Windows lock) `times` times (Infinity: always). */
const lockedUnlink = (name, times = Infinity) => {
  const original = fsp.unlink
  let left = times
  fsp.unlink = async (target, ...rest) => {
    if (path.basename(String(target)) === name && left > 0) { left -= 1; throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${name}'`), { code: 'EBUSY' }) }
    return original(target, ...rest)
  }
  return () => { fsp.unlink = original }
}

await test('blocker 6: a legacy file that cannot be removed ends the run (bounded tries), leaves no duplicate archive, and later starts add no runs or backups', async () => {
  const { root } = await fresh()
  const restore = lockedUnlink('Kalender.md')
  try {
    const converter = converterFor()
    const first = await converter.convertVault(root)
    assert.equal(first.finished, true)
    assert.equal(first.failed, 1)
    const journal = await journalOf(root)
    const kalender = journal.items.filter((item) => item.mainPath === 'Kalender.md')
    assert.equal(kalender.length, 1)
    assert.equal(kalender[0].attempts, 3, 'three tries, then it stays legacy')
    // It stays a legacy note: its archive (a duplicate of the file that could not go) is in the backup, not the vault.
    assert.equal(await exists(root, 'Kalender.md'), true)
    assert.deepEqual((await walkFiles(root, '', BOOKKEEPING)).filter((file) => file.startsWith('Kalender')), ['Kalender.md'])
    assert.ok(first.removedPaths.includes('Kalender.fanote'), 'the archive moved into the backup is reported for sync')
    // The app starts again three times (straggler runs): nothing new is planned, no backup folder, no Konflikt archive.
    for (let start = 0; start < 3; start += 1) await converterFor().convertStragglers(root)
    assert.equal((await converter.listBackups(root)).length, 1)
    assert.equal((await journalOf(root)).items.length, journal.items.length)
    assert.deepEqual((await walkFiles(root, '', BOOKKEEPING)).filter((file) => /Konflikt Testgerät/u.test(file)), [])
    // "Erneut prüfen" (explicit) tries again; with the lock gone it converts.
    restore()
    const retried = await converterFor().convertStragglers(root, { explicit: true })
    assert.equal(retried.converted, 1)
    assert.equal(await exists(root, 'Kalender.md'), false)
    assert.equal(await exists(root, 'Kalender.fanote'), true)
  } finally { restore() }
})

await test('blocker 6: a delete that fails once is retried in the same run', async () => {
  const { root } = await fresh()
  const restore = lockedUnlink('Hausaufgaben.md', 1)
  try {
    const result = await converterFor().convertVault(root)
    assert.equal(result.finished, true)
    assert.equal(result.failed, 0)
    assert.equal(await exists(root, 'Hausaufgaben.md'), false)
    assert.equal((await journalOf(root)).items.find((item) => item.mainPath === 'Hausaufgaben.md').state, 'removed')
  } finally { restore() }
})

await test('blocker 6: every legacy hash is checked before the first delete (an edit of the second file removes nothing)', async () => {
  const { root } = await fresh()
  let edited = false
  const converter = converterFor({
    renderPreview: async (family) => {
      if (!edited && family.logicalPath === 'Zelle.md') {
        edited = true
        // Not in place (a new inode): the backup link keeps the bytes the archive was verified against.
        await fsp.rm(path.join(root, 'Zelle.famd'))
        await write(root, 'Zelle.famd', famdFor('# Zelle\n\nMembran und Kern.\n', { ink: ink(42) }), 0)
      }
      return null
    },
  })
  const unlinked = []
  const original = fsp.unlink
  fsp.unlink = async (target, ...rest) => { unlinked.push(path.relative(root, String(target)).split(path.sep).join('/')); return original(target, ...rest) }
  let result
  try { result = await converter.convertVault(root) } finally { fsp.unlink = original }
  assert.equal(result.finished, true)
  // The first try removed nothing of the family (before: Zelle.md went, then the famd mismatch was found).
  assert.equal(unlinked.filter((file) => file === 'Zelle.md').length, 1, 'Zelle.md removed once, by the re-planned item')
  const archive = (await store.readFanoteFile(path.join(root, 'Zelle.fanote'))).archive
  assert.equal(await archive.readText('note.md'), '# Zelle\n\nMembran und Kern.\n')
  assert.match(await archive.readText('note.famd'), /s42/u, 'the edited ink is in the archive')
  assert.deepEqual((await walkFiles(root, '', BOOKKEEPING)).filter((file) => file.startsWith('Zelle') && file.includes('Konflikt Testgerät')), [])
})

await test('blocker 3: shared roots (and received shares) are never converted', async () => {
  const { root } = await fresh()
  const result = await converterFor().convertVault(root, { exclude: ['Fach', 'Zelle.md'] })
  assert.equal(result.finished, true)
  for (const file of ['Fach/Bio.pdf', 'Fach/Bio.famd', 'Zelle.md', 'Zelle.famd', 'Mit mir geteilt/Geteilt.md']) assert.equal(await exists(root, file), true, file)
  for (const file of ['Fach/Bio.fanote', 'Zelle.fanote', 'Mit mir geteilt/Geteilt.fanote']) assert.equal(await exists(root, file), false, file)
  assert.equal(await exists(root, 'Kalender.fanote'), true)
  // A share made after the plan: the planned note is left alone by the next batch.
  const other = await fresh()
  const converter = converterFor()
  await converter.runBatch(other.root, { limit: 0 })
  await converter.convertVault(other.root, { exclude: ['Ordner'] })
  assert.equal(await exists(other.root, 'Ordner/Tief/Notiz.md'), true)
  assert.equal((await journalOf(other.root)).items.find((item) => item.mainPath === 'Ordner/Tief/Notiz.md').state, 'excluded')
})

await test('a worksheet a note that stays legacy still shows is not removed with the converted note', async () => {
  // Worksheets are stored by id: a duplicated folder's notes show the same files. One copy is moved into a shared
  // root (never converted), the other is converted. The picture and its ink must stay for the legacy note, and no
  // delete may be reported for them (the renderer marks `removedPaths` deleted for sync, on every device).
  counter += 1
  const root = path.join(scratch, `vault-${counter}`)
  const shared = 'cccccccc-3333-4333-8333-cccccccccccc'
  const own = 'dddddddd-4444-4444-8444-dddddddddddd'
  await write(root, 'Bio/Zelle.md', utf8(`# Zelle\n\n<!-- fanotes-worksheet:${shared} -->\n\n<!-- fanotes-worksheet:${own} -->\n`), 5)
  await write(root, 'Geteilt/Bio Kopie/Zelle.md', utf8(`# Zelle\n\n<!-- fanotes-worksheet:${shared} -->\n`), 4)
  await write(root, 'Gross.md', utf8(`# Gross\n\n<!-- fanotes-worksheet:${shared} -->\n\n${'x'.repeat(40_000)}\n`), 4)
  await write(root, `.fanotes/worksheets/${shared}.png`, noise(3000, 5), 9)
  await write(root, `.fanotes/worksheets/${shared}.json`, utf8('{"strokes":[1,2,3]}'), 9)
  await write(root, `.fanotes/worksheets/${own}.png`, noise(700, 6), 9)
  const converter = converterFor()
  const result = await converter.convertVault(root, { exclude: ['Geteilt'], maxArchiveBytes: 30_000 })
  assert.equal(result.finished, true)
  assert.equal(await exists(root, 'Bio/Zelle.fanote'), true)
  assert.equal(await exists(root, 'Bio/Zelle.md'), false)
  for (const file of ['Geteilt/Bio Kopie/Zelle.md', 'Gross.md']) assert.equal(await exists(root, file), true, `${file} stays legacy`)
  for (const file of [`.fanotes/worksheets/${shared}.png`, `.fanotes/worksheets/${shared}.json`]) {
    assert.equal(await exists(root, file), true, `${file} is still shown by a legacy note and stays`)
    assert.equal(result.removedPaths.includes(file), false, `${file} is not reported as removed`)
  }
  // The converted note has its own copy; a worksheet only it shows moves into the archive as before.
  const { archive } = await store.readFanoteFile(path.join(root, 'Bio/Zelle.fanote'))
  const names = [...(await archive.readAll()).keys()]
  assert.ok(names.includes(`pictures/${shared}.png`) && names.includes(`pictures/${shared}.json`) && names.includes(`pictures/${own}.png`), names.join(','))
  assert.equal(await exists(root, `.fanotes/worksheets/${own}.png`), false)
  assert.equal(result.removedPaths.includes(`.fanotes/worksheets/${own}.png`), true)
  // Converted back: the vault is as it was (the kept files are not in the way).
  const revert = await converter.revertVault(root)
  assert.deepEqual(revert.failed, [])
  for (const file of ['Bio/Zelle.md', `.fanotes/worksheets/${shared}.png`, `.fanotes/worksheets/${shared}.json`, `.fanotes/worksheets/${own}.png`]) assert.equal(await exists(root, file), true, file)

  // A note whose linked folder turned read-only after the plan (excluded in the run) keeps its worksheet too.
  counter += 1
  const second = path.join(scratch, `vault-${counter}`)
  await write(second, 'A.md', utf8(`# A\n\n<!-- fanotes-worksheet:${shared} -->\n`), 5)
  await write(second, 'Ordner/B.md', utf8(`# B\n\n<!-- fanotes-worksheet:${shared} -->\n`), 5)
  await write(second, `.fanotes/worksheets/${shared}.png`, noise(3000, 5), 9)
  const late = converterFor()
  await late.runBatch(second, { limit: 0 })
  await late.convertVault(second, { exclude: ['Ordner'] })
  assert.equal(await exists(second, 'A.fanote'), true)
  assert.equal(await exists(second, 'Ordner/B.md'), true)
  assert.equal(await exists(second, `.fanotes/worksheets/${shared}.png`), true, 'the excluded note still shows it')
})

await test('size check: a note bigger than the server limit stays legacy', async () => {
  const { root } = await fresh()
  const result = await converterFor().convertVault(root, { maxArchiveBytes: 15_000 })
  assert.equal(await exists(root, 'Fach/Bio.pdf'), true)
  assert.equal(await exists(root, 'Fach/Bio.fanote'), false)
  assert.ok(result.converted > 5)
  const preflight = await converterFor().preflight((await fresh()).root, { maxArchiveBytes: 15_000 })
  assert.deepEqual(preflight.tooLarge.map((item) => item.path), ['Fach/Bio.pdf'])
})

await test('preflight: no space is found before anything is written (no journal, no backup)', async () => {
  const { root } = await fresh()
  const before = await snapshot(root, () => false)
  await assert.rejects(converterFor({ freeBytes: async () => 1000 }).preflight(root), (error) => error.code === 'no-space')
  assert.deepEqual(await snapshot(root, () => false), before)
  const ok = await converterFor().preflight(root)
  assert.ok(ok.total >= 12 && ok.bytes > 0)
  assert.deepEqual(await snapshot(root, () => false), before)
})

await test('blocker 1: a batch reports the legacy paths it removed; the journal confirms leftovers of a killed run', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  const result = await converter.convertVault(root)
  for (const file of ['Zelle.md', 'Zelle.famd', 'Fach/Bio.pdf', 'Roman.story/story.json', '.fanotes/pdf-side/Fach/Bio.pdf.famd']) assert.ok(result.removedPaths.includes(file), file)
  assert.ok(!result.removedPaths.some((file) => file.endsWith('.fanote')), 'no archive removed')
  assert.deepEqual((await converter.removedByConversion(root, ['Zelle.md', 'bild.png', 'Neu.md'])), ['Zelle.md'])
})

await test('undo reverts every run (not only the last), and an automatic run does not convert the restored notes again', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  await converter.convertVault(root)
  await write(root, 'Später.md', utf8('# Später\n'), 0)
  const later = await converter.convertStragglers(root)
  assert.equal(later.converted, 1)
  const result = await converter.revertVault(root)
  assert.deepEqual(result.failed, [])
  assert.equal(result.migrations.length, 2)
  assert.equal(await exists(root, 'Später.md'), true)
  assert.equal(await exists(root, 'Zelle.md'), true)
  assert.deepEqual((await walkFiles(root, '', BOOKKEEPING)).filter((file) => file.endsWith('.fanote')), ['Alt.fanote'], 'only the archive that was there before')
  const status = await converter.status(root)
  assert.equal(status.runsToRevert, 0)
  assert.equal(status.revertPending, false)
  assert.ok(result.removedPaths.includes('Später.fanote') && result.removedPaths.includes('Zelle.fanote'))
  const automatic = await converter.convertStragglers(root)
  assert.equal(automatic.converted ?? 0, 0)
  assert.equal(await exists(root, 'Zelle.md'), true)
})

await test('undo after a rename or a delete does not bring the old note back next to the renamed one', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  await converter.convertVault(root)
  await fsp.rename(path.join(root, 'Kalender.fanote'), path.join(root, 'Termine.fanote'))
  await fsp.rm(path.join(root, 'Hausaufgaben.fanote'))
  const result = await converter.revertVault(root)
  assert.deepEqual(result.failed, [])
  assert.deepEqual(result.gone.sort(), ['Hausaufgaben.md', 'Kalender.md'])
  assert.equal(await exists(root, 'Kalender.md'), false, 'no duplicate of the renamed note')
  assert.equal(await exists(root, 'Hausaufgaben.md'), false, 'the deleted note stays deleted')
  assert.equal(await exists(root, 'Termine.fanote'), true)
  assert.equal(await exists(root, 'Zelle.md'), true)
  // The backup still holds them.
  const [backup] = await converter.listBackups(root)
  assert.equal(await exists(root, `.fanotes/legacy-backup/${backup.id}/Kalender.md`), true)
})

await test('convert back: strokes that are only in the copy an archive took along (the note was drawn in since, the vault has another record) stay in the archive, which is kept', async () => {
  const root = path.join(scratch, `inner-ink-${counter += 1}`)
  const text = '# A\n\n<!-- fanotes-ink:ink-9 -->\n'
  const inner = utf8(JSON.stringify(ink(3)))
  const famdBytes = Buffer.from(famdFor(text, { ink: ink(1) }))
  const { bytes } = await core.writeFanote({ kind: 'markdown', title: 'A', created: '2026-04-01T00:00:00.000Z', modified: '2026-04-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'y', platform: 'linux' }, entries: new Map([['note.md', utf8(text)], ['note.famd', famdBytes], ['assets/ink-9.json', inner], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  await write(root, 'A.fanote', bytes, 3)
  await write(root, '.fanotes/assets/ink-9.json', utf8(JSON.stringify(ink(1))), 3)
  const result = await converterFor().revertVault(root, null, { allArchives: true })
  assert.deepEqual(result.failed, [])
  assert.ok(await exists(root, 'A.md'))
  const kept = []
  for (const file of await walkFiles(root)) if (file.endsWith('.fanote')) kept.push((await (await store.readFanoteFile(path.join(root, file))).archive.readAll()).get('assets/ink-9.json'))
  assert.ok(kept.some((data) => data && Buffer.from(data).equals(Buffer.from(inner))), 'the only copy of the strokes is still in an archive')
})

await test('account-level undo (allArchives): every archive goes back, also renamed, new and pre-existing ones; nothing is overwritten (review 2, H2)', async () => {
  const { root } = await fresh()
  const converter = converterFor()
  await converter.convertVault(root)
  await fsp.rename(path.join(root, 'Kalender.fanote'), path.join(root, 'Termine.fanote'))
  const nativ = await core.writeFanote({
    kind: 'markdown', title: 'Nativ', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    generator: { app: 'FaNotes', version: 'x', platform: 'linux' }, entries: new Map([['note.md', utf8('# Nativ\n')]]),
  })
  await write(root, 'Ordner/Nativ.fanote', nativ.bytes, 0)
  // The journal alone leaves the archives no run of this device wrote.
  const result = await converter.revertVault(root, null, { allArchives: true })
  assert.deepEqual(result.failed, [])
  assert.deepEqual(result.remainingArchives, [])
  assert.deepEqual((await walkFiles(root, '', BOOKKEEPING)).filter((file) => file.endsWith('.fanote')), [], 'no archive is left')
  assert.equal(await exists(root, 'Kalender.md'), false, 'the renamed note is not duplicated under its old name')
  assert.equal(await fsp.readFile(path.join(root, 'Termine.md'), 'utf8').then((text) => text.length > 0), true, 'the renamed note comes back under its new name')
  assert.equal(await fsp.readFile(path.join(root, 'Ordner/Nativ.md'), 'utf8'), '# Nativ\n')
  // Alt.md (restored) holds other text than the archive that was there before: the archive gets a free name.
  assert.equal(await fsp.readFile(path.join(root, 'Alt.md'), 'utf8'), '# Alt (legacy)\n')
  assert.equal(await fsp.readFile(path.join(root, 'Alt (2).md'), 'utf8'), '# Alt (archive)\n')
  for (const file of ['Termine.fanote', 'Ordner/Nativ.fanote', 'Alt.fanote']) assert.ok(result.removedPaths.includes(file), file)
  // The archives themselves are kept in a backup.
  const backups = await converter.listBackups(root)
  let kept = 0
  for (const backup of backups) kept += (await walkFiles(path.join(root, '.fanotes/legacy-backup', backup.id))).filter((file) => file.endsWith('.fanote')).length
  assert.ok(kept >= 3, `archives in the backup: ${kept}`)
  // A device that never converted (its archives came by sync): the account-level undo works without a journal.
  const other = await fsp.mkdtemp(path.join(exportRoot, 'fanote-undo-other-'))
  await write(other, 'Von A.fanote', nativ.bytes, 0)
  await assert.rejects(() => converterFor().revertVault(other), /keine Umwandlung/u, 'a local undo needs a journal')
  const remote = await converterFor().revertVault(other, null, { allArchives: true })
  assert.deepEqual(remote.remainingArchives, [])
  assert.equal(await fsp.readFile(path.join(other, 'Von A.md'), 'utf8'), '# Nativ\n')
  await fsp.rm(other, { recursive: true, force: true })
})

await test('a retried conversion (verify failed once, state back to planned) keeps an archive the user edited meanwhile; the legacy bytes go to a Konflikt archive', async () => {
  const { root } = await fresh()
  const file = path.join(root, 'Zelle.fanote')
  const original = store.readFanoteFile
  let hits = 0
  store.readFanoteFile = async (target, ...rest) => {
    if (path.basename(String(target)) === 'Zelle.fanote' && hits === 0) {
      hits += 1
      // The verify read of the first try: the user edits the live note in this window, then the verify fails transiently.
      const { archive } = await original(target, ...rest)
      const entries = await archive.readAll()
      entries.set('note.md', utf8('# Zelle\n\nNEU bearbeitet im Fenster\n'))
      const edited = await core.writeFanote({ kind: 'markdown', title: 'Zelle', created: archive.manifest.created, modified: '2026-04-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'y', platform: 'linux' }, entries, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
      await fsp.writeFile(target, edited.bytes)
      throw Object.assign(new Error('transient read failure'), { code: 'EIO' })
    }
    return original(target, ...rest)
  }
  let result
  const converter = converterFor()
  try { result = await converter.convertVault(root) } finally { store.readFanoteFile = original }
  assert.equal(hits, 1)
  assert.equal(result.finished, true)
  assert.equal(await (await store.readFanoteFile(file)).archive.readText('note.md'), '# Zelle\n\nNEU bearbeitet im Fenster\n', 'the edited archive stays the live note')
  const files = await walkFiles(root, '', BOOKKEEPING)
  const konflikt = files.filter((name) => /^Zelle \(Konflikt Testgerät .*\)\.fanote$/u.test(name))
  assert.equal(konflikt.length, 1, `legacy version kept as a Konflikt archive: ${files.join(', ')}`)
  assert.equal(await (await store.readFanoteFile(path.join(root, konflikt[0]))).archive.readText('note.md'), '# Zelle\n\nMembran und Kern.\n')
  const [backup] = await converter.listBackups(root)
  assert.equal(await exists(root, `.fanotes/legacy-backup/${backup.id}/edited-archives/Zelle.fanote`), false, 'the newer archive is never moved into the backup')
})

// Files made between two starts, or while the conversion runs -----------------------------------------------------------
// A note left for later (busy, or the app was closed) is converted from the files it has then, not from the list the
// first start wrote down: nothing of it becomes a note of its own, and nothing stays behind.
const HANDWRITING = famdFor('', { ink: ink(21) })
const SIDE = '.fanotes/pdf-side/Skript.pdf.famd'
const smallVault = async (files) => {
  counter += 1
  const root = path.join(scratch, `vault-${counter}`)
  for (const [relative, data] of Object.entries({ 'Andere.md': utf8('# Andere\n'), ...files })) await write(root, relative, data, 3)
  return root
}
/** The first start: `held` (its whole name) is busy, everything else converts. */
const firstStart = async (root, held, during = async () => {}) => {
  let called = false
  const result = await converterFor({
    isBusy: async (relative) => relative.includes(held),
    renderPreview: async () => { if (!called) { called = true; await during() } return null },
  }).convertVault(root)
  assert.equal(result.finished, false)
  assert.equal(result.pending, 1)
}
/** The next starts, and the archives of the vault with their entries. No old file of a note is left. */
const nextStarts = async (root, waiting = []) => {
  for (let start = 0; start < 2; start += 1) assert.equal((await converterFor().convertVault(root)).failed, 0)
  const files = await walkFiles(root, '', BOOKKEEPING)
  assert.deepEqual(files.filter((file) => LEGACY_FAMILY(file)), waiting, 'no old file is left')
  const notes = {}
  for (const file of files) if (file.endsWith('.fanote') && file !== 'Andere.fanote') notes[file] = (await store.readFanoteFile(path.join(root, file))).archive
  return notes
}
const entriesOf = (archive) => archive.names.filter((name) => name !== 'preview.pdf').sort()
const only = (notes, name) => { assert.deepEqual(Object.keys(notes), [name]); return notes[name] }
const skript = () => ({ 'Skript.pdf': fakePdf(900, 31) })

/** Runs `body` while every look at and into the files `isBad(path)` fails, as on a network drive. */
const unreadable = async (isBad, body, code = 'EIO') => {
  const originals = {}
  for (const fn of ['lstat', 'stat', 'readFile', 'open', 'readdir']) {
    originals[fn] = fsp[fn]
    fsp[fn] = (target, ...rest) => (isBad(path.basename(String(target))) ? Promise.reject(Object.assign(new Error(code), { code })) : originals[fn].call(fsp, target, ...rest))
  }
  try { return await body() } finally { Object.assign(fsp, originals) }
}

await test('handwriting on a PDF that is not here waits beside its text: the conversion ends without it, keeps its picture, and the PDF takes it in', async () => {
  const id = '0f9a1c2e-1111-4222-8333-944455556699'
  const marker = `<!-- fanotes-worksheet:${id} -->\n`
  const onPdf = famdFor('', { ink: ink(8), pdfFrame: 2, worksheets: [id] })
  const picture = `.fanotes/worksheets/${id}.png`
  const make = async (name, files) => { const root = path.join(scratch, `waits-${name}`); for (const [file, data] of Object.entries(files)) await write(root, file, data); return root }
  const notes = async (root) => Object.keys(await snapshot(root)).filter((file) => !file.startsWith('.')).sort()
  const entriesOf = async (root, file) => (await store.readFanoteFile(path.join(root, file))).archive.names.filter((name) => name !== 'preview.pdf').sort()
  const root = await make('alone', { 'S/A.md': `# A\n${marker}`, 'S/A.famd': onPdf, [picture]: noise(300, 1), 'B.md': '# B\n' })
  const result = await converterFor().convertVault(root)
  assert.deepEqual([result.finished, result.failed, result.pending], [true, 0, 0], 'a PDF that never comes holds up nothing')
  assert.deepEqual(await notes(root), ['B.fanote', 'S/A.famd', 'S/A.fanote'])
  assert.ok(!(await entriesOf(root, 'S/A.fanote')).includes('note.famd'))
  assert.ok((await snapshot(root))[picture], 'the picture it shows stays with it')
  assert.equal((await converterFor().convertStragglers(root)).converted, 0, 'and it does not become a page of its own later')
  await write(root, 'S/A.pdf', fakePdf(900, 5))
  await converterFor().convertStragglers(root)
  const pdf = (await notes(root)).find((file) => file !== 'B.fanote' && file !== 'S/A.fanote')
  assert.deepEqual(await entriesOf(root, pdf), ['document.pdf', 'note.famd', `pictures/${id}.png`])
  assert.deepEqual(await notes(root), ['B.fanote', 'S/A.fanote', pdf].sort())
  // Drawn on the text itself, or the PDF is here: as before.
  const mirrored = await make('mirrored', { 'A.md': '# A\n', 'A.famd': famdFor('# A\n', { ink: ink(8), pdfFrame: 2 }) })
  await converterFor().convertVault(mirrored)
  assert.deepEqual([await notes(mirrored), await entriesOf(mirrored, 'A.fanote')], [['A.fanote'], ['note.famd', 'note.md']])
})

await test('a note is planned again while its backup cannot be reached: its archive, the only one with all of it, stays in the vault', async () => {
  const make = async (name) => { const root = path.join(scratch, `backup-away-${name}`); await write(root, 'S/A.pdf', fakePdf(900, 5)); await write(root, 'S/A.famd', famdFor('', { ink: ink(8) })); await write(root, '.fanotes/pdf-side/S/A.pdf.famd', famdFor('', { ink: ink(9) })); return root }
  const functions = ['lstat', 'stat', 'readFile', 'readdir', 'open', 'rename', 'unlink', 'link', 'mkdir', 'rm']
  const awayAt = async (root, at, act) => {
    const internal = path.join(root, '.fanotes')
    const originals = Object.fromEntries(functions.map((fn) => [fn, fsp[fn]]))
    let calls = 0
    let away = false
    const back = () => { if (!away) return; away = false; rmSync(internal, { recursive: true, force: true }); renameSync(`${internal}.weg`, internal) }
    for (const fn of functions) fsp[fn] = (...args) => {
      calls += 1
      if (calls === at && existsSync(internal)) { renameSync(internal, `${internal}.weg`); away = true } else if (calls === at + 12) back()
      return originals[fn].apply(fsp, args)
    }
    try { await act().catch(() => {}) } finally { Object.assign(fsp, originals); back() }
    return calls
  }
  const total = await awayAt(await make('count'), Infinity, async () => converterFor().convertVault(path.join(scratch, 'backup-away-count')))
  assert.ok(total > 50)
  for (let at = 1; at <= total; at += 1) {
    const root = await make(at)
    await awayAt(root, at, () => converterFor().convertVault(root))
    await converterFor().convertVault(root, { explicit: true })
    const held = new Set()
    for (const file of (await walkFiles(root)).filter((name) => name.endsWith('.fanote') && !name.startsWith('.'))) for (const [name] of await (await store.readFanoteFile(path.join(root, file))).archive.readAll()) held.add(name)
    assert.ok(held.has('document.pdf') && held.has('note.famd'), `call ${at} of ${total}: ${[...held]}`)
  }
})

await test('an old file that stays locked after its archive was verified is deleted by a later run, and gets no archive of its own', async () => {
  const notes = async (root) => Object.keys(await snapshot(root)).filter((file) => !file.startsWith('.')).sort()
  for (const later of ['same', 'edited', 'archive deleted']) {
    const root = path.join(scratch, `locked-leftover-${later}`)
    await write(root, 'A.pdf', fakePdf(900, 5))
    await write(root, 'A.famd', famdFor('', { ink: ink(8) }))
    await write(root, 'B.md', '# B\n')
    const { unlink } = fsp
    fsp.unlink = async (file) => { if (String(file).endsWith('/A.famd')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return unlink.call(fsp, file) }
    try {
      await converterFor().convertVault(root)
      for (const run of ['convertStragglers', 'convertVault']) await converterFor()[run](root)
      assert.deepEqual(await notes(root), ['A.famd', 'A.fanote', 'B.fanote'], `${later}: while it is locked`)
    } finally { fsp.unlink = unlink }
    if (later === 'edited') await write(root, 'A.famd', famdFor('', { ink: ink(3) }))
    if (later === 'archive deleted') await fsp.unlink(path.join(root, 'A.fanote'))
    const result = await converterFor().convertStragglers(root)
    const after = await notes(root)
    if (later === 'same') {
      assert.deepEqual(after, ['A.fanote', 'B.fanote'])
      assert.deepEqual(result.removedPaths, ['A.famd'], 'the sync is told')
    } else {
      // Without the archive it is a page of its own. Beside it, the importer knows whether it goes in there (11.3).
      assert.deepEqual(after, later === 'edited' ? ['A.famd', 'A.fanote', 'B.fanote'] : ['A.fanote', 'B.fanote'], later)
    }
    await converterFor().convertVault(root, { explicit: true })
    assert.deepEqual(await notes(root), after, `${later}: nothing new`)
    const undone = await converterFor().revertVault(root)
    assert.deepEqual(undone.failed, [])
    const back = await notes(root)
    // The edited one is a note of its own, so the PDF comes back beside it under another name, with its own handwriting.
    assert.deepEqual(back, { same: ['A.famd', 'A.pdf', 'B.md'], edited: ['A (2).famd', 'A (2).pdf', 'A.famd', 'B.md'], 'archive deleted': ['A.famd', 'B.md'] }[later], later)
  }
})

await test('a file that cannot be read holds up its own note only, in the conversion and in the undo; nothing is decided without it', async () => {
  for (const code of ['EIO', 'EBUSY', 'EACCES']) {
    const root = path.join(scratch, `unreadable-${code}`)
    const files = { 'A.md': '# A\n', 'A.famd': famdFor('# A\n', { ink: ink(1) }), 'B.pdf': fakePdf(900, 1), 'B.famd': famdFor('', { ink: ink(2), pdfFrame: 2 }), 'C.md': '# C\n' }
    for (const [file, data] of Object.entries(files)) await write(root, file, data)
    const before = await snapshot(root)
    const notes = async () => Object.keys(await snapshot(root)).filter((file) => !file.startsWith('.')).sort()
    await unreadable((name) => name === 'B.famd', () => converterFor().convertVault(root), code)
    assert.deepEqual(await notes(), ['A.fanote', 'B.famd', 'B.pdf', 'C.fanote'], `${code}: the PDF does not go without its handwriting`)
    await converterFor().convertVault(root)
    assert.deepEqual(await notes(), ['A.fanote', 'B.fanote', 'C.fanote'], code)
    // The way back: whether an A.md is there cannot be told, and what is in B.fanote neither.
    for (const [bad, stays] of [['A.md', 'A.fanote'], ['B.fanote', 'B.fanote']]) {
      const copy = `${root}-${bad}`
      await fsp.cp(root, copy, { recursive: true, preserveTimestamps: true })
      const undone = await unreadable((name) => name === bad, () => converterFor().revertVault(copy, null, { allArchives: true }), code)
      const left = Object.keys(await snapshot(copy)).filter((file) => file.endsWith('.fanote') && !file.startsWith('.'))
      assert.deepEqual([undone.gone, undone.failed.length, undone.restored, left], [[], 1, 2, [stays]], `${code}, ${bad}: not taken for deleted, and the others go back`)
      assert.deepEqual((await converterFor().revertVault(copy, null, { allArchives: true })).failed, [], `${code}, ${bad}: asked again`)
      const now = await snapshot(copy)
      for (const file of Object.keys(files)) assert.equal(now[file], before[file], `${code}, ${bad}: ${file}`)
    }
    assert.deepEqual((await converterFor().revertVault(root, null, { allArchives: true })).failed, [])
    const after = await snapshot(root)
    for (const file of Object.keys(files)) assert.equal(after[file], before[file], `${code}: ${file}`)
  }
})

await test('convert back: a read-only original is written and is read-only again', async () => {
  const root = path.join(scratch, 'read-only-original')
  await write(root, 'A.md', '# A\n')
  await write(root, 'A.famd', famdFor('# A\n', { ink: ink(1) }))
  await fsp.chmod(path.join(root, 'A.md'), 0o444)
  const before = await snapshot(root)
  await converterFor().convertVault(root)
  assert.deepEqual((await converterFor().revertVault(root)).failed, [])
  const after = await snapshot(root)
  assert.deepEqual([after['A.md'], after['A.famd'], (await fsp.stat(path.join(root, 'A.md'))).mode & 0o777], [before['A.md'], before['A.famd'], 0o444])
})

await test('between two starts: handwriting and side pages made for a PDF stay with it', async () => {
  const root = await smallVault(skript())
  await firstStart(root, 'Skript')
  await write(root, 'Skript.famd', HANDWRITING)
  await write(root, SIDE, famdFor('', { ink: ink(22) }))
  const note = only(await nextStarts(root), 'Skript.fanote')
  assert.deepEqual(entriesOf(note), ['document.pdf', 'note.famd', 'side-pages.famd'])
  assert.equal(await note.readText('note.famd'), HANDWRITING.toString())
})

await test('between two starts: text, handwriting and a picture stay with their note', async () => {
  const root = await smallVault({ 'Blatt.md': utf8('# Blatt\n') })
  await firstStart(root, 'Blatt')
  const id = 'cccccccc-3333-4333-8333-cccccccccccc'
  const text = `# Blatt\n\nNeu\n\n<!-- fanotes-worksheet:${id} -->\n`
  await write(root, 'Blatt.md', utf8(text))
  await write(root, 'Blatt.famd', famdFor(text, { ink: ink(23) }))
  await write(root, `.fanotes/worksheets/${id}.png`, noise(300, 24))
  const note = only(await nextStarts(root), 'Blatt.fanote')
  assert.deepEqual(entriesOf(note), ['note.famd', 'note.md', `pictures/${id}.png`])
  assert.equal(await note.readText('note.md'), text)
})

await test('between two starts: the handwriting changed, was deleted, or was renamed', async () => {
  const before = { ...skript(), 'Skript.famd': famdFor('', { ink: ink(25) }) }
  const changed = await smallVault(before)
  await firstStart(changed, 'Skript')
  await write(changed, 'Skript.famd', HANDWRITING)
  assert.equal(await only(await nextStarts(changed), 'Skript.fanote').readText('note.famd'), HANDWRITING.toString())
  const deleted = await smallVault(before)
  await firstStart(deleted, 'Skript')
  await fsp.unlink(path.join(deleted, 'Skript.famd'))
  assert.deepEqual(entriesOf(only(await nextStarts(deleted), 'Skript.fanote')), ['document.pdf'])
  const renamed = await smallVault(before)
  await firstStart(renamed, 'Skript')
  for (const kind of ['pdf', 'famd']) await fsp.rename(path.join(renamed, `Skript.${kind}`), path.join(renamed, `Neu.${kind}`))
  assert.deepEqual(entriesOf(only(await nextStarts(renamed), 'Neu.fanote')), ['document.pdf', 'note.famd'])
})

await test('between two starts: the PDF the sync brings after its handwriting joins it', async () => {
  const root = await smallVault({ 'Skript.famd': HANDWRITING })
  await firstStart(root, 'Skript')
  await write(root, 'Skript.pdf', fakePdf(900, 31))
  const note = only(await nextStarts(root), 'Skript.fanote')
  assert.equal(note.kind, 'pdf')
  assert.deepEqual(entriesOf(note), ['document.pdf', 'note.famd'])
})

await test('handwriting of a text note never goes to the PDF of the same name', async () => {
  const root = await smallVault({ 'Mix.md': utf8('# Mix Text\n'), 'Mix.pdf': fakePdf(900, 32) })
  await converterFor({ isBusy: async (relative) => relative.startsWith('Mix') }).convertVault(root)
  await write(root, 'Mix.famd', famdFor('# Mix Text\n', { ink: ink(26) }))
  const notes = Object.values(await nextStarts(root))
  assert.deepEqual(notes.map((note) => [note.kind, entriesOf(note)]).sort(), [['markdown', ['note.famd', 'note.md']], ['pdf', ['document.pdf']]])
})

await test('who gets the .famd of several notes of one name: docs/FANOTE_FORMAT.md 11.3; where nobody can say, all files of the name stay', async () => {
  for (const [files, text, owner, inkMore = {}, more = {}] of FAMD_OWNERS) for (const late of [false, true]) {
    const drawn = famdFor(text, { ink: { ...ink(33), ...inkMore }, ...more })
    const root = await smallVault({ ...files, ...(late ? {} : { 'Mix.famd': drawn }) })
    if (late) {
      await converterFor({ isBusy: async (relative) => relative.startsWith('Mix') }).convertVault(root)
      await write(root, 'Mix.famd', drawn)
    }
    const before = await snapshot(root)
    const label = `${Object.keys(files)} ${JSON.stringify(text)} ${Object.keys(inkMore)} ${late ? 'later' : 'at once'}`
    const notes = Object.values(await nextStarts(root, owner ? [] : [...Object.keys(files), 'Mix.famd'].sort())).filter((note) => note.has('note.famd'))
    assert.deepEqual(notes.map(ownerOfNote), owner ? [owner] : [], label)
    const after = await snapshot(root)
    if (!owner) for (const file of UNCLEAR_WAITS) assert.equal(after[file], before[file], `${label}: ${file} stays`)
    else assert.equal(after['Mix.famd'], undefined, label)
  }
})

await test('loose handwriting of a typed note that is an archive goes there, also when a PDF of the name waits', async () => {
  for (const [text, inkMore, owner] of [['# Mix\n', {}, 'left for the importer'], ['', { pdfLayout: PDF_LAYOUT }, '.pdf'], ['', {}, 'nobody can say']]) {
    const root = await smallVault({ 'Mix.md': utf8('# Mix\n') })
    await converterFor().convertVault(root)
    await write(root, 'Mix.pdf', fakePdf(900, 36))
    await write(root, 'Mix.famd', famdFor(text, { ink: { ...ink(36), ...inkMore } }))
    const before = await snapshot(root)
    await converterFor().convertStragglers(root)
    await converterFor().convertStragglers(root)
    const notes = []
    for (const file of (await fsp.readdir(root)).filter((name) => /^Mix.*\.fanote$/u.test(name))) notes.push((await store.readFanoteFile(path.join(root, file))).archive)
    const kinds = notes.map((note) => note.kind).sort()
    assert.deepEqual(kinds, owner === 'nobody can say' ? ['markdown'] : ['markdown', 'pdf'])
    for (const note of notes.splice(0)) if (note.has('note.famd')) notes.push(note)
    assert.deepEqual(notes.map(ownerOfNote), owner === '.pdf' ? ['.pdf'] : [], `${JSON.stringify(text)} ${owner}`)
    assert.equal((await snapshot(root))['Mix.famd'], owner === '.pdf' ? undefined : before['Mix.famd'])
    assert.equal((await snapshot(root))['Mix.pdf'], owner === 'nobody can say' ? before['Mix.pdf'] : undefined)
  }
})

await test('in the same run: handwriting made while its PDF waits is not taken for a page of its own, also by a list that says so', async () => {
  const root = await smallVault(skript())
  let waits = true
  await converterFor({
    isBusy: async (relative) => waits && relative === 'Skript.pdf',
    renderPreview: async (family) => { if (family.logicalPath === 'Andere.md') await write(root, 'Skript.famd', HANDWRITING); return null },
  }).convertVault(root)
  assert.deepEqual(await walkFiles(root, '', BOOKKEEPING), ['Andere.fanote', 'Skript.famd', 'Skript.pdf'])
  // The list of an earlier version: the .famd as an item of its own, before or after the PDF.
  const journalFile = path.join(root, '.fanotes/fanote-migration.json')
  const listed = JSON.parse(await fsp.readFile(journalFile, 'utf8'))
  const page = { ...listed.items.find((item) => item.mainPath === 'Skript.pdf'), kind: 'famd', mainPath: 'Skript.famd', target: 'Skript (2).fanote', legacy: { 'Skript.famd': sha(HANDWRITING) }, sizes: {}, entries: { 'note.famd': 'Skript.famd' } }
  for (const items of [[...listed.items, page], [page, ...listed.items]]) {
    const copy = await smallVault({ ...skript(), 'Skript.famd': HANDWRITING })
    await fsp.rename(path.join(copy, 'Andere.md'), path.join(copy, 'Andere.fanote')).catch(() => {})
    await fsp.copyFile(path.join(root, 'Andere.fanote'), path.join(copy, 'Andere.fanote'))
    await write(copy, '.fanotes/fanote-migration.json', utf8(JSON.stringify({ ...listed, items })))
    assert.deepEqual(entriesOf(only(await nextStarts(copy), 'Skript.fanote')), ['document.pdf', 'note.famd'])
  }
  waits = false
  assert.deepEqual(entriesOf(only(await nextStarts(root), 'Skript.fanote')), ['document.pdf', 'note.famd'])
})

await test('while a note is converted: handwriting and side pages saved then are in the archive, not beside it', async () => {
  for (const [file, entry] of [['Skript.famd', 'note.famd'], [SIDE, 'side-pages.famd']]) {
    const root = await smallVault(skript())
    let made = false
    const result = await converterFor({ renderPreview: async (family) => { if (!made && family.logicalPath === 'Skript.pdf') { made = true; await write(root, file, HANDWRITING) } return null } }).convertVault(root)
    assert.ok(made && result.finished)
    const note = only(await nextStarts(root), 'Skript.fanote')
    assert.deepEqual(entriesOf(note), ['document.pdf', entry])
  }
})

await test('a PDF that a killed run removed already comes back for handwriting the next start finds', async () => {
  const root = await smallVault(skript())
  await converterFor().convertVault(root)
  // The state after a kill between the delete and the next write of the list.
  const journalFile = path.join(root, '.fanotes/fanote-migration.json')
  const journal = JSON.parse(await fsp.readFile(journalFile, 'utf8'))
  delete journal.migrations[journal.id].finishedAt
  for (const item of journal.items) if (item.mainPath === 'Skript.pdf') item.state = 'verified'
  await fsp.writeFile(journalFile, JSON.stringify(journal))
  await write(root, 'Skript.famd', HANDWRITING)
  const note = only(await nextStarts(root), 'Skript.fanote')
  assert.deepEqual(entriesOf(note), ['document.pdf', 'note.famd'])
  assert.equal(sha(Buffer.from(await note.read('document.pdf'))), sha(fakePdf(900, 31)))
})

// Killed anywhere, then a file of the note arrives before the next start: `planned` in the journal says nothing about
// the archive, which may be written and its old files half removed.
const KILLED_KINDS = [
  { name: 'Skript', files: skript, arrives: 'Skript.famd', data: HANDWRITING, entries: ['document.pdf', 'note.famd'] },
  { name: 'Blatt', files: () => ({ 'Blatt.md': utf8('# Blatt\n') }), arrives: 'Blatt.famd', data: famdFor('# Blatt\n', { ink: ink(27) }), entries: ['note.famd', 'note.md'] },
  { name: 'Roman', files: () => ({ 'Roman.story/story.json': utf8('{"title":"Roman"}'), 'Roman.story/scenes/a.md': utf8('A\n') }), arrives: 'Roman.story/scenes/neu.md', data: utf8('Neue Szene\n'), entries: ['scenes/a.md', 'scenes/neu.md', 'story.json'] },
]
const killAt = (root, fault) => spawnSync(process.execPath, [CHILD_FILE, '--child', root, JSON.stringify(fault)], { encoding: 'utf8', timeout: 60_000 }).signal === 'SIGKILL'
const itemOf = async (root, name) => JSON.parse(await fsp.readFile(path.join(root, '.fanotes/fanote-migration.json'), 'utf8').catch(() => '{"items":[]}')).items.filter((item) => item.mainPath.startsWith(name)).at(-1)
for (const kind of KILLED_KINDS) {
  await test(`${kind.name}: killed at every file operation, then ${kind.arrives} arrives: one note that has it`, async () => {
    let kills = 0
    for (const fn of ['open', 'link', 'rename', 'unlink', 'writeFile', 'copyFile', 'rmdir']) for (const when of ['before', 'after']) for (let n = 1; ; n += 1) {
      const root = await smallVault(kind.files())
      if (!killAt(root, { fn, when, n })) break
      kills += 1
      if ((await itemOf(root, kind.name))?.state === 'removed') continue // done and written down: a file that comes later is the importer's business
      await write(root, kind.arrives, kind.data)
      const label = `${when} ${fn} ${n}`
      const notes = await nextStarts(root)
      assert.deepEqual(Object.keys(notes), [`${kind.name}.fanote`], label)
      assert.deepEqual(entriesOf(notes[`${kind.name}.fanote`]), kind.entries, label)
    }
    assert.ok(kills > 20, `${kills} kills`)
  })
}

await test('text and PDF of one name, killed at every file operation: handwriting made for the PDF afterwards goes to the PDF', async () => {
  const text = famdFor('# Mix\n', { ink: ink(34) })
  const drawn = famdFor('', { ink: { ...ink(35), pdfLayout: PDF_LAYOUT } })
  let kills = 0
  let after = 0
  const wrong = []
  for (const fn of ['open', 'link', 'rename', 'unlink', 'writeFile', 'copyFile', 'rmdir']) for (const when of ['before', 'after']) for (let n = 1; ; n += 1) {
    const root = await smallVault({ 'Mix.md': utf8('# Mix\n'), 'Mix.pdf': fakePdf(900, 34), 'Mix.famd': text })
    if (!killAt(root, { fn, when, n })) break
    kills += 1
    // The app gives the PDF a .famd of its own only once that of the text is gone.
    const draws = await exists(root, 'Mix.pdf') && !await exists(root, 'Mix.famd') && !await exists(root, 'Mix.md')
    if (draws) { after += 1; await write(root, 'Mix.famd', drawn) }
    const notes = Object.values(await nextStarts(root)).filter((note) => note.kind !== undefined)
    const inkOf = async (kind) => { const note = notes.find((one) => one.kind === kind); return note?.has('note.famd') ? note.readText('note.famd') : null }
    const got = [notes.map((note) => note.kind).sort().join(), (await inkOf('markdown')) === text, await inkOf('pdf') === (draws ? drawn : null)]
    if (JSON.stringify(got) !== '["markdown,pdf",true,true]') wrong.push(`${when} ${fn} ${n} ${draws ? 'drawn' : ''}: ${got}`)
  }
  assert.ok(kills > 20 && after > 0, `${kills} kills, ${after} drawn`)
  assert.deepEqual(wrong, [])
})

await test('after a kill: an archive that was edited since, or that is not of this run, is never moved', async () => {
  const other = async (entries) => Buffer.from((await core.writeFanote({
    kind: 'pdf', title: 'Skript', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: store.generatorFor('test'),
    entries: new Map([...entries, ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })).bytes)
  const edited = await smallVault(skript())
  // The first delete of an old file: the archive is written, the journal does not say so yet.
  let n = 1
  for (; ; n += 1) {
    await fsp.rm(edited, { recursive: true, force: true })
    for (const [relative, data] of Object.entries({ 'Andere.md': utf8('# Andere\n'), ...skript() })) await write(edited, relative, data, 3)
    assert.ok(killAt(edited, { fn: 'unlink', when: 'before', n }), 'killed')
    const [run] = await fsp.readdir(path.join(edited, '.fanotes/legacy-backup')).catch(() => [])
    const log = await fsp.readFile(path.join(edited, '.fanotes/legacy-backup', run ?? '-', '.written.jsonl'), 'utf8').catch(() => '')
    if (log.split('\n').some((line) => line.includes('"Skript.pdf"') && line.includes('"done":true'))) break
  }
  assert.equal((await itemOf(edited, 'Skript')).state, 'planned')
  const users = await other([['document.pdf', fakePdf(900, 31)], ['note.famd', Buffer.from(famdFor('', { ink: ink(28) }))]])
  await write(edited, 'Skript.fanote', users)
  await write(edited, 'Skript.famd', HANDWRITING)
  const notes = await nextStarts(edited)
  assert.equal(sha(await fsp.readFile(path.join(edited, 'Skript.fanote'))), sha(users), 'the edited note is where it was')
  assert.equal(Object.keys(notes).length, 2)
  assert.ok(Object.keys(notes).some((name) => name.startsWith('Skript (Konflikt ')), Object.keys(notes).join())
  // The same PDF as a note of the user, there before anything was written: no line of the run names it.
  const foreign = await smallVault(skript())
  await firstStart(foreign, 'Skript')
  const theirs = await other([['document.pdf', fakePdf(900, 31)]])
  await write(foreign, 'Skript.fanote', theirs)
  await write(foreign, 'Skript.famd', HANDWRITING)
  await nextStarts(foreign)
  assert.equal(sha(await fsp.readFile(path.join(foreign, 'Skript.fanote'))), sha(theirs))
})

await test('a save that lands right before the PDF is deleted goes into the archive, not beside it', async () => {
  for (const [file, entry] of [['Skript.famd', 'note.famd'], [SIDE, 'side-pages.famd']]) {
    const root = await smallVault(skript())
    const unlink = fsp.unlink
    let saved = false
    fsp.unlink = async (target) => { if (!saved && target === path.join(root, 'Skript.pdf')) { saved = true; await write(root, file, HANDWRITING) } return unlink(target) }
    try { await converterFor().convertVault(root) } finally { fsp.unlink = unlink }
    assert.ok(saved)
    assert.deepEqual(entriesOf(only(await nextStarts(root), 'Skript.fanote')), ['document.pdf', entry])
  }
})

await test('the last looks at a note do not go through the pictures of all the others', async () => {
  const files = {}
  for (let index = 0; index < 40; index += 1) files[`n${index}.md`] = utf8(`# n${index}\n\n<!-- fanotes-worksheet:worksheet-${1000 + index} -->\n`)
  for (let index = 0; index < 600; index += 1) files[`.fanotes/worksheets/worksheet-${1000 + index}.png`] = noise(50, index)
  const root = path.join(scratch, `many-pictures-${Date.now()}`)
  for (const [relative, data] of Object.entries(files)) await write(root, relative, data, 3)
  const { lstat, readdir } = fsp
  let looks = 0
  const counts = (target) => { if (String(target).includes(`${path.sep}worksheets`)) looks += 1 }
  fsp.lstat = async (target, ...more) => { counts(target); return lstat(target, ...more) }
  fsp.readdir = async (target, ...more) => { const names = await readdir(target, ...more); if (String(target).endsWith('worksheets')) looks += names.length; return names }
  try { assert.equal((await converterFor().convertVault(root)).converted, 40) } finally { Object.assign(fsp, { lstat, readdir }) }
  assert.ok(looks < 6_000, `${looks} files looked at`)
})

await test('every save of handwriting, side pages, text boxes, links and marks waits for the conversion of its note', async () => {
  const main = await fsp.readFile(fileURLToPath(new URL('../electron/main.cjs', import.meta.url)), 'utf8')
  const part = (from, to) => main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)))
  assert.match(main, /const holdingNote = \(relativePath, save\) => queueLogicalFileWrite\(currentVaultPath, currentVaultGeneration, relativePath, save\)/u)
  // Several at once: a `.famd` saved by itself writes the text file beside it too, so it holds both.
  assert.match(main, /const holdingNotes = \(relativePaths, save\) => queueLogicalFileWrites\(currentVaultPath, currentVaultGeneration, relativePaths, save\)/u)
  assert.match(main, /const writtenWith = \(relativePath\) => \(.* === '\.famd' \? \[\.\.\.companionPaths\(relativePath\), relativePath\] : \[relativePath\]\)/u)
  assert.match(main, /withNoteLock: \(paths, operation\) => queueLogicalFileWrites\(currentVaultPath, currentVaultGeneration, paths, operation\)/u)
  // The path is looked up under the lock: it may be an entry of the new archive by then.
  assert.match(part('handle(IPC.saveDrawing', 'handle(IPC.listDrawings'), /holdingNotes\(notePath === famdRelativePath \? writtenWith\(notePath\) : \[famdRelativePath\], async \(\) => \{\s+const \{ target: famdTarget \} = await writableNoteInkFile/u)
  assert.match(part('handle(IPC.writePdfSidePages', 'handle(IPC.readFamdInk'), /holdingNote\(notePath, async \(\) => \{\s+const root = .*\s+await resolveVaultPath/u)
  assert.match(part('async function mutateFamdCompanion(', 'async function mutateFamdCompanionNow('), /holdingNote\(companionNotePath\(notePath, '\.famd'\)/u)
  assert.equal(main.split('mutateFamdCompanionNow(').length, 3, 'nobody goes around it')
  for (const append of ['handle(IPC.appendPdfNoteBytes', 'handle(IPC.restorePdfNoteBytes']) assert.match(part(append, '\n  })\n'), /holdingNote\(logical, async \(\) => \{\s+const \{ root, target \} = await resolveVaultPath/u, append)
})

await test('a scene written between two starts stays in its story', async () => {
  const root = await smallVault({ 'Roman.story/story.json': utf8('{"title":"Roman"}') })
  await firstStart(root, 'Roman')
  await write(root, 'Roman.story/scenes/neu.md', utf8('Neue Szene\n'))
  assert.deepEqual(entriesOf(only(await nextStarts(root), 'Roman.fanote')), ['scenes/neu.md', 'story.json'])
})

await test('handwriting saved moments ago lets its PDF wait', async () => {
  const root = await smallVault(skript())
  await firstStart(root, 'Skript')
  await write(root, 'Skript.famd', HANDWRITING)
  const waiting = await converterFor({ isBusy: async (relative) => relative === 'Skript.famd' }).convertVault(root)
  assert.equal(waiting.finished, false)
  assert.deepEqual(await walkFiles(root, '', BOOKKEEPING), ['Andere.fanote', 'Skript.famd', 'Skript.pdf'])
  assert.deepEqual(entriesOf(only(await nextStarts(root), 'Skript.fanote')), ['document.pdf', 'note.famd'])
})

// Resume after SIGKILL ------------------------------------------------------------------------------------------------
const reference = await fresh()
await converterFor().convertVault(reference.root)
const referenceSnapshot = await snapshot(reference.root)
let killed = 0
for (const fault of FAULTS) {
  await test(`SIGKILL at ${JSON.stringify(fault)}: resume loses nothing and equals an uninterrupted run`, async () => {
    const { root } = await fresh()
    const before = await snapshot(root)
    const child = spawnSync(process.execPath, [CHILD_FILE, '--child', root, JSON.stringify(fault)], { encoding: 'utf8', timeout: 60_000, env: { ...process.env } })
    if (child.signal === 'SIGKILL') killed += 1
    else {
      // The fault point was never reached for this vault (fewer calls than n): the run simply completed.
      assert.equal(child.status, 0, child.stderr)
    }
    // Nothing is lost at the kill point: every original file is either still there or in the backup, and archives are valid.
    const backupRoot = path.join(root, '.fanotes/legacy-backup')
    const backups = await fsp.readdir(backupRoot).catch(() => [])
    for (const [file, hash] of Object.entries(before)) {
      if (file.endsWith('.fanote') || !LEGACY_FAMILY(file)) continue
      const present = await fsp.readFile(path.join(root, ...file.split('/'))).then((bytes) => sha(bytes) === hash, () => false)
      let backedUp = false
      for (const id of backups) backedUp = backedUp || await fsp.readFile(path.join(backupRoot, id, ...file.split('/'))).then((bytes) => sha(bytes) === hash, () => false)
      let archived = false
      for (const archiveFile of (await walkFiles(root, '', BOOKKEEPING)).filter((name) => name.endsWith('.fanote'))) {
        const opened = await store.readFanoteFile(path.join(root, archiveFile)).catch(() => null)
        if (!opened) continue
        for (const [, bytes] of await opened.archive.readAll()) archived = archived || sha(bytes) === hash
        if (archived) break
      }
      assert.ok(present || backedUp || archived, `${file} lost at ${JSON.stringify(fault)}`)
    }
    const resumed = await converterFor().convertVault(root)
    assert.equal(resumed.finished, true, JSON.stringify(resumed))
    assert.equal(resumed.failed, 0)
    assert.deepEqual(await snapshot(root), referenceSnapshot)
    // A second resume is a no-op.
    assert.equal((await converterFor().convertVault(root)).converted, 0)
    // Every original is in a backup of this vault.
    const ids = await fsp.readdir(backupRoot)
    for (const [file, hash] of Object.entries(before)) {
      if (file.endsWith('.fanote') || !LEGACY_FAMILY(file) || file.startsWith('.trash')) continue
      if (referenceSnapshot[file] !== undefined) continue
      let found = false
      for (const id of ids) found = found || await fsp.readFile(path.join(backupRoot, id, ...file.split('/'))).then((bytes) => sha(bytes) === hash, () => false)
      assert.ok(found, `backup of ${file} after ${JSON.stringify(fault)}`)
    }
    // And the whole thing can still be undone byte for byte.
    const revert = await converterFor().revertVault(root)
    assert.deepEqual(revert.failed, [])
    assert.deepEqual(await snapshot(root), before)
  })
}

await test('the kill points were really reached (the child died by SIGKILL)', async () => { assert.ok(killed >= FAULTS.length - 2, `killed ${killed} of ${FAULTS.length}`) })

if (big) {
  await test('50 MB PDF note: convert, verify, revert (time and memory)', async () => {
    const { root } = await fresh({ big: 50 * 1024 * 1024 })
    const before = await snapshot(root)
    let peak = process.memoryUsage().rss
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 20)
    const started = Date.now()
    const converter = converterFor()
    const result = await converter.convertVault(root)
    const convertMs = Date.now() - started
    const revertStarted = Date.now()
    const revert = await converter.revertVault(root)
    const revertMs = Date.now() - revertStarted
    clearInterval(timer)
    assert.equal(result.finished, true)
    assert.deepEqual(revert.failed, [])
    assert.deepEqual(await snapshot(root), before)
    console.log(`  big note: convert ${convertMs} ms (whole vault incl. a 50 MB PDF), revert ${revertMs} ms, peak RSS ${Math.round(peak / 1048576)} MB`)
  })
}

rmSync(scratch, { recursive: true, force: true })
for (const [status, name, error] of results) console.log(`${status} ${name}${error ? `\n    ${String(error.stack || error).split('\n').slice(0, 6).join('\n    ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
