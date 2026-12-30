// Night round "backups": note backups never truncate or restore truncated text (BK4), restore confirms and stores
// the current text first (BK6), a failed companion read never lets a write drop stored backups (BK7), and the
// Office link follows renames and leaves no orphan PDF (IP1, IP2). Synthetic data only.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const app = read('src/App.tsx')
const main = read('electron/main.cjs')
const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')

const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const lib = await server.ssrLoadModule('/src/lib/noteBackup.ts')
  const { officeSourceMatches, retargetOfficeSource } = await import('../electron/officeSource.mjs')

  // BK4
  const big = 'x'.repeat(lib.NOTE_BACKUP_MAX_CHARS + 1)
  assert.throws(() => lib.createNoteBackup([], { notePath: 'A.md', content: big }), /zu groß/u, 'oversized note is refused, not truncated')
  const exact = 'y'.repeat(lib.NOTE_BACKUP_MAX_CHARS)
  const { list } = lib.createNoteBackup([], { notePath: 'A.md', content: exact, id: 'nb-cap' })
  assert.equal(list[0].content.length, exact.length, 'a note at the cap is stored whole')
  // A backup an older version cut at the cap never replaces a longer note.
  assert.deepEqual(lib.checkNoteBackupRestore(list, 'nb-cap', 'A.md', exact + 'tail'), { ok: false, reason: 'truncated' })
  assert.equal(lib.checkNoteBackupRestore(list, 'nb-cap', 'A.md', 'short').ok, true)
  const small = lib.createNoteBackup([], { notePath: 'A.md', content: 'abc', id: 'nb-s' }).list
  assert.equal(lib.checkNoteBackupRestore(small, 'nb-s', 'A.md', 'much longer current text').ok, true, 'ordinary backups restore over longer text')
  assert.equal(lib.checkNoteBackupRestore(small, 'nb-nope', 'A.md', '').ok, false)
  // BK6 label survives the stored format (renderer and main process sanitizers).
  const labelled = lib.createNoteBackup([], { notePath: 'A.md', content: 'v', id: 'nb-l', label: lib.NOTE_BACKUP_BEFORE_RESTORE_LABEL }).list
  assert.equal(lib.serializeNoteBackups(labelled)[0].label, 'Vor Wiederherstellung')
  const payload = famd.parseFamd(famd.serializeFamd('body', { ...famd.emptyFamdPayload(), noteBackups: labelled })).payload
  assert.equal(payload.noteBackups[0].label, 'Vor Wiederherstellung')
  assert.equal(lib.listNoteBackups(small, 'A.md')[0].label, undefined, 'no label key when unlabelled')

  // BK6: check the backup first (the backup browser confirmed inline), store the current text second, replace third.
  const restore = app.slice(app.indexOf('const restoreBackupEntry'), app.indexOf('const deleteBackupEntry'))
  const order = ['checkNoteBackupRestore(', 'NOTE_BACKUP_BEFORE_RESTORE_LABEL', 'await writeStoredBackups(', 'updateContentFor(path, backupText)', 'await saveContent(path, restored)']
  let at = -1
  for (const needle of order) { const next = restore.indexOf(needle); assert.ok(next > at, `restore step in order: ${needle}`); at = next }
  assert.match(restore, /checkNoteBackupRestore\(/u)

  // BK7: a write needs a list that was really read (or a fresh read merged in).
  assert.match(app, /noteBackupsReadyPathRef/u)
  const persist = app.slice(app.indexOf('const persistNoteBackups'), app.indexOf('const persistSubjectBooks'))
  // Without a list that was read the window says it knows none, and the write drops nothing then (check-list-merge.mjs).
  assert.match(persist, /noteBackupsReadyPathRef\.current === path \? noteBackupsRef\.current : \[\]/u)
  assert.match(persist, /writeNoteBackups\(path, listNoteBackups\(backups, path\), base\)/u)
  const { mergeListById } = await import('../electron/listMerge.mjs')
  assert.deepEqual(mergeListById([], [{ id: 'neu' }], [{ id: 'alt' }]).map(({ id }) => id), ['alt', 'neu'])
  for (const file of ['electron/main.cjs', 'src/lib/browserApi.ts']) assert.match(read(file), /own\(mergeListById\(own\(rawBase\), backups, own\(\[\.\.\.(?:\(payload\.noteBackups \?\? \[\]\)|parseNoteBackups\(payload\?\.noteBackups\)), \.\.\.kept/u, file)
  // Beside the handwriting of a PDF they are on this device: merged into a fresh read there too (check-famd-owner-electron.mjs clicks through it).
  assert.match(read('electron/main.cjs'), /own\(mergeListById\(own\(rawBase\), backups, own\(await backupsWith\(notePath, loaded\?\.noteBackups\)\)\)\)/u)
  assert.match(read('src/lib/browserApi.ts'), /own\(mergeListById\(own\(rawBase\), backups, own\(\[\.\.\.shown, \.\.\.kept\]\)\)\)/u)
  assert.match(app, /if \(!fields\) \{\s*noteBackupsReadyPathRef\.current = null\s*return\s*\}/u, 'a failed read is not an empty list')

  // IP1: names, rename and move retarget the link; lookup falls back to the recorded source.
  const source = { path: 'Klasse/Aufsatz.docx', size: 1, mtimeMs: 1, engine: 'builtin' }
  assert.equal(officeSourceMatches(source, 'Klasse/Aufsatz.docx', true), true)
  assert.equal(officeSourceMatches(source, 'Klasse2/Aufsatz.docx', false), true, 'folder renamed: stale folder part, recorded file gone')
  assert.equal(officeSourceMatches(source, 'Klasse2/Aufsatz.docx', true), false, 'recorded file still exists elsewhere: another document')
  assert.equal(officeSourceMatches(source, 'Klasse/Anderes.docx', false), false)
  assert.deepEqual(retargetOfficeSource(source, 'Klasse/Aufsatz.docx', 'Klasse/Essay.docx'), { ...source, path: 'Klasse/Essay.docx' })
  assert.equal(retargetOfficeSource(source, 'Klasse/Anderes.docx', 'x.docx'), null)
  assert.equal(retargetOfficeSource(source, 'a.docx', 'a.docx'), null)
  assert.match(main, /async function retargetOfficeLinks\(/u)
  assert.equal((main.match(/await retargetOfficeLinks\(oldRelativePath, nextRelativePath, false\)/gu) ?? []).length, 2, 'rename and move both retarget')
  const find = main.slice(main.indexOf('async function findLinkedOfficePdf('), main.indexOf('async function retargetOfficeLinks('))
  assert.match(find, /officeSourceMatches\(/u)
  assert.match(find, /readdir\(target\)/u)

  // IP2: a failed link write removes the PDF it just made.
  const importBlock = main.slice(main.indexOf('async function importOfficeDocument('), main.indexOf('handle(IPC.importOfficeDocument'))
  assert.match(importBlock, /catch \(error\) \{\s*await discardOfficePdf\(entry\.relativePath, \{ archive: createdAsArchive \}\)\s*throw error/u)
  const write = main.slice(main.indexOf('async function writeOfficePdf('), main.indexOf('async function importOfficeDocument('))
  assert.match(write, /await discardOfficePdf\(entry\.relativePath\)/u)
  console.log('night-backups ok')
} finally {
  await server.close()
}
