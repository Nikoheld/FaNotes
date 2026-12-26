// Tree round 2 (N1-TR5..TR9): stem-group guard for rename/move, version history following a note
// (rename, move, trash undo, folder duplicate), OCR / page-text sidecars in the trash snapshot and in a
// duplicated folder. Node level, synthetic temp vault only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { entryNameBlocked, companionNameTaken, companionPaths, lowerName, numberedName } = require(path.join(root, 'electron', 'note-companions.cjs'))
const history = require(path.join(root, 'electron', 'note-history.cjs'))
const trashUndo = require(path.join(root, 'electron', 'trash-undo.cjs'))
const sidecars = require(path.join(root, 'electron', 'entry-sidecars.cjs'))
const pdfOcr = require(path.join(root, 'electron', 'pdf-ocr.cjs'))
const pageText = require(path.join(root, 'electron', 'page-text.cjs'))

const vault = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tree-sidecars-'))
try {
  // ---- TR5: rename / move never put a note and a PDF on one .famd ---------------------------------
  const occupied = new Set(['b.pdf'])
  // Old guard: only the .famd name was checked, so b.md next to a famd-less b.pdf was accepted.
  assert.equal(companionNameTaken('b.md', 'b.md', occupied, null), false)
  assert.equal(entryNameBlocked('b.md', 'b.md', occupied, null), true)
  assert.equal(entryNameBlocked('b.pdf', 'b.pdf', new Set(['b.markdown']), null), true)
  assert.equal(entryNameBlocked('b.pdf', 'b.pdf', new Set(['b.famd']), null), true)
  assert.equal(entryNameBlocked('b.md', 'b.md', new Set(['c.md']), null), false)
  assert.equal(entryNameBlocked('x.png', 'b.png', new Set(['b.pdf']), null), false)
  // The numbered fallback the callers use ends on a free name.
  const pick = (current, desired, taken) => {
    for (let n = 1; n < 20; n += 1) {
      const candidate = numberedName(desired, n)
      if (taken.has(lowerName(candidate))) continue
      if (entryNameBlocked(current, candidate, taken, null)) continue
      return candidate
    }
    return ''
  }
  assert.equal(pick('b.md', 'b.md', new Set(['b.pdf'])), 'b 2.md')
  // Rename in place: the note's own .famd moves with it and must not block a prose extension change.
  const own = new Set(companionPaths('a.md').map((item) => lowerName(item)))
  assert.equal(entryNameBlocked('a.md', 'a.markdown', new Set(['a.famd']), own), false)
  assert.equal(entryNameBlocked('a.md', 'c.md', new Set(['a.famd', 'c.pdf']), own), true)
  assert.equal(entryNameBlocked('a.md', 'c.md', new Set(['a.famd', 'd.pdf']), own), false)

  // ---- TR6: history follows rename / move / folder, survives trash + undo ------------------------
  const note = async (rel, text) => history.recordNoteHistorySnapshot(vault, rel, text)
  await note('Fach/a.md', 'one')
  await note('Fach/Sub/b.md', 'two')
  await note('Fach/c.famd', 'three')
  const listed = async (rel) => (await history.listNoteHistory(vault, rel)).length
  assert.equal(await listed('Fach/a.md'), 1)
  await history.relocateNoteHistory(vault, 'Fach/a.md', 'Fach/a2.md')
  assert.equal(await listed('Fach/a2.md'), 1)
  assert.equal(await listed('Fach/a.md'), 0)
  const moved = await history.listNoteHistory(vault, 'Fach/a2.md')
  assert.equal((await history.readNoteHistory(vault, 'Fach/a2.md', moved[0].id)).content, 'one')
  // A folder rename moves the history of every note inside, nested ones included.
  await history.relocateNoteHistory(vault, 'Fach', 'Neu', true)
  assert.equal(await listed('Neu/Sub/b.md'), 1)
  assert.equal(await listed('Neu/c.famd'), 1)
  assert.equal(await listed('Neu/a2.md'), 1)
  assert.equal(await listed('Fach/Sub/b.md'), 0)
  // Never replaces a history that already lives at the destination.
  await note('Neu/x.md', 'x-new')
  await note('Neu/y.md', 'y-old')
  await history.relocateNoteHistory(vault, 'Neu/y.md', 'Neu/x.md')
  const kept = await history.listNoteHistory(vault, 'Neu/x.md')
  assert.equal((await history.readNoteHistory(vault, 'Neu/x.md', kept[0].id)).content, 'y-old', 'the versions follow their note')
  assert.equal(await listed('Neu/y.md'), 0)
  assert.equal((await history.listAllNoteHistories(vault)).filter((item) => item.path === 'Neu/x.md' && item.folder !== history.historyFolderName('Neu/x.md')).length, 1, 'those of the gone note lie in a folder of their own')

  // Trash snapshot keeps the history and the sidecars; removing them and undoing brings them back.
  const pdfRel = 'Neu/Sub/doc.pdf'
  fs.mkdirSync(path.join(vault, 'Neu', 'Sub'), { recursive: true })
  fs.writeFileSync(path.join(vault, pdfRel), '%PDF-1.4 synthetic')
  const ocrDir = path.join(vault, '.fanotes', 'pdf-ocr')
  const textDir = path.join(vault, '.fanotes', pageText.DIRECTORY)
  fs.mkdirSync(ocrDir, { recursive: true }); fs.mkdirSync(textDir, { recursive: true })
  const pdfInfo = fs.statSync(path.join(vault, pdfRel))
  const ocrRecord = { format: pdfOcr.FORMAT ?? 'fanotes-pdf-ocr-v1', path: pdfRel, size: pdfInfo.size, mtimeMs: Math.round(pdfInfo.mtimeMs), stamp: '0123abcd', pages: [{ page: 1, text: 'Hello OCR' }] }
  assert.ok(pdfOcr.sanitize(ocrRecord), 'synthetic OCR record is valid')
  fs.writeFileSync(path.join(ocrDir, pdfOcr.sidecarName(pdfRel)), JSON.stringify(ocrRecord))
  const textRecord = { format: pageText.FORMAT, path: pdfRel, size: pdfInfo.size, stamp: '0123abcd', pageCount: 1, producer: 'test', createdAt: new Date().toISOString(), pages: [{ page: 1, source: 'ocr', status: 'ok', text: 'Page text' }] }
  assert.ok(pageText.sanitize(textRecord), 'synthetic page-text record is valid')
  fs.writeFileSync(path.join(textDir, pageText.sidecarName(pdfRel)), JSON.stringify(textRecord))
  await note('Neu/Sub/doc.md', 'doc history')

  const found = await sidecars.listSidecars(vault, 'pdf-ocr', pdfOcr, 'Neu')
  assert.equal(found.length, 1)
  // N1-PF1: a single-file lookup reads only its own sidecar, however many unrelated ones exist.
  for (let n = 0; n < 40; n += 1) {
    const other = `Other/file${n}.pdf`
    fs.writeFileSync(path.join(ocrDir, pdfOcr.sidecarName(other)), JSON.stringify({ ...ocrRecord, path: other }))
    fs.writeFileSync(path.join(textDir, pageText.sidecarName(other)), JSON.stringify({ ...textRecord, path: other }))
  }
  const fsp = require('node:fs/promises')
  const realRead = fsp.readFile
  let reads = 0
  fsp.readFile = (...args) => { reads += 1; return realRead.apply(fsp, args) }
  try {
    const exactOcr = await sidecars.listSidecars(vault, 'pdf-ocr', pdfOcr, pdfRel, { exact: true })
    const exactText = await sidecars.listSidecars(vault, pageText.DIRECTORY, pageText, pdfRel, { exact: true })
    assert.deepEqual([exactOcr.length, exactText.length], [1, 1])
    assert.equal(exactOcr[0].name, pdfOcr.sidecarName(pdfRel))
    assert.equal(reads, 2, 'single-file lookup reads only its own sidecars')
    assert.equal((await sidecars.listSidecars(vault, 'pdf-ocr', pdfOcr, 'Other/missing.pdf', { exact: true })).length, 0)
    assert.equal((await sidecars.listSidecars(vault, 'pdf-ocr', pdfOcr, 'Neu/Sub', { exact: true })).length, 0, 'exact never matches below a path')
    reads = 0
    assert.equal((await sidecars.listSidecars(vault, 'pdf-ocr', pdfOcr, 'Neu')).length, 1)
    assert.ok(reads > 40, 'folder scan still covers the whole directory')
  } finally {
    fsp.readFile = realRead
  }
  const items = []
  items.push({ relativePath: pdfRel, absolutePath: path.join(vault, pdfRel) })
  for (const folder of await history.historyFoldersFor(vault, 'Neu', true)) items.push({ relativePath: `.fanotes/history/${folder.name}`, absolutePath: folder.directory, internal: true })
  for (const [dir, store] of [['pdf-ocr', pdfOcr], [pageText.DIRECTORY, pageText]]) {
    for (const sc of await sidecars.listSidecars(vault, dir, store, pdfRel, { exact: true })) items.push({ relativePath: `.fanotes/${dir}/${sc.name}`, absolutePath: sc.file, internal: true })
  }
  const undoDir = path.join(vault, '..', `${path.basename(vault)}-undo`)
  const token = await trashUndo.snapshot(undoDir, items, null)
  assert.ok(token, 'snapshot taken')
  // What the trash does to the live data.
  for (const folder of await history.historyFoldersFor(vault, 'Neu', true)) fs.rmSync(folder.directory, { recursive: true })
  fs.rmSync(path.join(vault, pdfRel))
  fs.rmSync(path.join(ocrDir, pdfOcr.sidecarName(pdfRel)))
  fs.rmSync(path.join(textDir, pageText.sidecarName(pdfRel)))
  assert.equal(await listed('Neu/Sub/b.md'), 0)
  const restored = await trashUndo.restore(undoDir, token, async (rel) => path.join(vault, rel))
  assert.deepEqual(restored, [pdfRel])
  assert.equal(await listed('Neu/Sub/b.md'), 1)
  assert.equal(await listed('Neu/Sub/doc.md'), 1)
  assert.ok(fs.existsSync(path.join(ocrDir, pdfOcr.sidecarName(pdfRel))), 'OCR sidecar restored')
  assert.ok(fs.existsSync(path.join(textDir, pageText.sidecarName(pdfRel))), 'page text sidecar restored')

  // ---- TR8: folder duplicate copies per-path companions with the new paths -----------------------
  const restat = async (record) => ({ size: 42, mtimeMs: 7 })
  assert.equal(await sidecars.copySidecars(vault, 'pdf-ocr', pdfOcr, 'Neu', 'Neu Kopie', restat), 1)
  assert.equal(await sidecars.copySidecars(vault, pageText.DIRECTORY, pageText, 'Neu', 'Neu Kopie'), 1)
  const copyPdf = 'Neu Kopie/Sub/doc.pdf'
  const copiedOcr = JSON.parse(fs.readFileSync(path.join(ocrDir, pdfOcr.sidecarName(copyPdf)), 'utf8'))
  assert.equal(copiedOcr.path, copyPdf)
  assert.equal(copiedOcr.size, 42)
  assert.ok(fs.existsSync(path.join(ocrDir, pdfOcr.sidecarName(pdfRel))), 'original OCR untouched')
  // Existing sidecars are never overwritten.
  assert.equal(await sidecars.copySidecars(vault, 'pdf-ocr', pdfOcr, 'Neu', 'Neu Kopie', restat), 0)
  assert.equal(await history.copyNoteHistory(vault, 'Neu', 'Neu Kopie', true) >= 3, true)
  assert.equal(await listed('Neu Kopie/Sub/b.md'), 1)
  assert.equal(await listed('Neu/Sub/b.md'), 1)
  fs.rmSync(undoDir, { recursive: true, force: true })
  console.log('check-tree-sidecars: ok')
} finally {
  fs.rmSync(vault, { recursive: true, force: true })
}
