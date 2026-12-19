// "Insert a note into this note": the main-process side (electron/note-insert/host.cjs + worker.mjs) on real files in a
// temporary folder: damaged, encrypted, newer and story archives, size limits, undo/redo, and a disk that fails halfway.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { createFileWriteCoordinator } = require('../electron/file-write-coordinator.cjs')
const { createWorksheetValidation } = require('../electron/worksheet-document.cjs')
const { stripBom, toLf } = require('../electron/line-endings.cjs')
const { composeMarkdownSave } = require('../electron/markdown-save.cjs')
const { createNoteInsert } = require('../electron/note-insert/host.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-note-insert-'))
const vault = path.join(root, 'vault')
const outside = path.join(root, 'outside')
fs.mkdirSync(vault); fs.mkdirSync(outside)
let count = 0
const check = async (name, run) => { await run(); count += 1; console.log(`ok - ${name}`) }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PDF = (text) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`)
const formats = new Map([['.png', { kind: 'image', mimeType: 'image/png', maxBytes: 1 << 20 }], ['.pdf', { kind: 'pdf', mimeType: 'application/pdf', maxBytes: 1 << 20 }], ['.html', { kind: 'html', mimeType: 'text/html', maxBytes: 1 << 20 }]])
const { validateWorksheetBytes, validateWorksheetDocument } = createWorksheetValidation({ formats, internalDirectory: '.fanotes', legacyInternalDirectory: '.old' })
const { queueFileWrite, queueLogicalFileWrite } = createFileWriteCoordinator()
const at = (...parts) => path.join(vault, ...parts)
const worksheetsDirectory = at('.fanotes', 'worksheets')
fs.mkdirSync(worksheetsDirectory, { recursive: true })
fs.mkdirSync(at('.fanotes', 'assets'))
/** The n-th write from now on that fails (a full disk). */
let failIn = 0
const journal = new Map()
const atomicWrite = async (target, data) => {
  if (failIn && (failIn -= 1) === 0) throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, data)
}
const host = {
  ready: async () => {}, internalDirectory: '.fanotes', worksheetFormats: formats, pickFile: async () => null, vaultNoteFor: async () => null,
  vaultRoot: async () => vault,
  assertNotePath: (value) => { if (typeof value !== 'string' || value.split('/').includes('..') || path.isAbsolute(value)) throw new Error('bad path'); return value },
  resolveVaultPath: async (relative, { allowMissing } = {}) => { const target = at(relative); if (!allowMissing) fs.lstatSync(target); return { root: vault, target } },
  companionNotePath: famd.companionNotePath, worksheetIdsFromMarkdown: famd.worksheetIdsFromMarkdown, stripFamdPayload: famd.stripFamdPayload,
  pdfSideFileFor: async (_root, notePath) => ({ target: at('.fanotes', 'pdf-side', `${notePath}.famd`), archived: false }),
  ensurePdfSideDirectory: async () => {}, worksheetsDirectoryFor: async () => ({ worksheetsDirectory }),
  validateWorksheetBytes, validateWorksheetDocument, atomicWrite, queueFileWrite, toLf, stripBom, composeMarkdownSave,
  queueLogicalFileWrite: (notePath, operation) => queueLogicalFileWrite(vault, 1, notePath, operation),
  readRegularFile: async (target) => fs.readFileSync(target),
  snapshotNoteHistory: async () => {}, invalidateFamdCompanion: () => {}, rememberNoteWrite: () => {},
  emptyCompanion: (text) => famd.serializeFamd(text, famd.emptyFamdPayload(), 'v1'),
  ensureInternalAssetsDirectory: async () => ({ root: vault, assetsDirectory: at('.fanotes', 'assets') }),
  writeNewWorksheet: async ({ document, extension, source }) => {
    const now = new Date().toISOString()
    const format = formats.get(extension)
    const checked = validateWorksheetDocument({ ...document, schemaVersion: 1, kind: format.kind, mimeType: format.mimeType, createdAt: now, updatedAt: now, sourceRelativePath: `.fanotes/worksheets/${document.id}${extension}`, dataRelativePath: `.fanotes/worksheets/${document.id}.json` }, document.id)
    await atomicWrite(path.join(worksheetsDirectory, `${document.id}${extension}`), source)
    await atomicWrite(path.join(worksheetsDirectory, `${document.id}.json`), JSON.stringify(checked))
  },
  deleteWorksheetFiles: async (id) => { for (const name of fs.readdirSync(worksheetsDirectory)) if (name.startsWith(`${id}.`)) fs.rmSync(path.join(worksheetsDirectory, name)) },
  journalWorksheet: async (op, id) => { if (op === 'add') journal.set(id, true); else journal.delete(id) },
}
const inserts = createNoteInsert(host)
const sender = { isDestroyed: () => false, send: () => {} }
const codeOf = async (promise) => promise.then(() => null, (error) => error.insertCode ?? `unexpected: ${error.stack}`)

const ink = (points) => ({ schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, searchTranscript: '', strokes: [{ baseWidth: 4, color: '#112233', points: points.map(([x, y], t) => ({ x: x / 900, y: y / 1273, pressure: 0.5, t })) }] })
const companion = (body, payload) => famd.serializeFamd(body, { ...famd.emptyFamdPayload(), ...payload }, 'v1')
const worksheetJson = (id, extension = '.png') => JSON.stringify({ schemaVersion: 1, id, title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}${extension}`, dataRelativePath: `.fanotes/worksheets/${id}.json`, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', textBoxes: [], highlights: [], placement: { x: 0.1, y: 0.3, width: 0.3 }, aspect: 1 })
const encode = (value) => new TextEncoder().encode(value)
const archive = async (name, kind, entries, extra = {}) => {
  const { bytes } = await store.core.writeFanote({ kind, title: name, created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: store.generatorFor('1.0.0', 'linux'), entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, ...extra })
  const file = path.join(outside, `${name}.fanote`)
  fs.writeFileSync(file, bytes)
  return file
}
const SOURCE_BODY = '# Quelle\n\n![Bild](assets/skizze.png)\n\n<!-- fanotes-worksheet:pic -->\n'
const sourceEntries = () => ({ 'note.md': encode(SOURCE_BODY), 'note.famd': encode(companion(SOURCE_BODY, { ink: ink([[100, 100], [200, 180]]), worksheets: ['pic'] })), 'pictures/pic.json': encode(worksheetJson('pic')), 'pictures/pic.png': new Uint8Array(PNG), 'assets/skizze.png': new Uint8Array(PNG) })
const geometry = { pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 106, contentBottom: 500 }
const TARGET = 'Ziel\r\n\r\nText\r\n'
const writeTarget = () => {
  fs.writeFileSync(at('Ziel.md'), TARGET)
  fs.writeFileSync(at('Ziel.famd'), companion('Ziel\n\nText\n', { ink: ink([[50, 50], [60, 480]]) }))
}
/** Every file of the vault with its content, except the history and the shared pictures. */
const snapshot = () => {
  const found = {}
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const file = path.join(directory, entry.name); if (entry.isDirectory()) { if (!['history', 'assets'].includes(entry.name)) walk(file) } else found[path.relative(vault, file)] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } }
  walk(vault)
  return found
}
const insert = async (file, extra = {}) => {
  const source = await inserts.open(typeof file === 'string' ? { file } : file)
  try { return { source, ...await inserts.apply({ sessionId: source.sessionId, notePath: 'Ziel.md', text: 'Ziel\n\nText\n', options: { mode: 'note', geometry }, ...extra }, sender) } } finally { inserts.close(source.sessionId) }
}

try {
  const good = await archive('Quelle', 'markdown', sourceEntries())
  await check('an archive goes into a note; the source file is not touched, its picture gets a file of its own', async () => {
    writeTarget()
    const before = fs.readFileSync(good)
    const info = fs.statSync(good)
    const { text, info: placed } = await insert(good)
    assert.deepEqual(fs.readFileSync(good), before)
    assert.equal(fs.statSync(good).mtimeMs, info.mtimeMs)
    const written = fs.readFileSync(at('Ziel.md'), 'utf8')
    assert.ok(written.startsWith('Ziel\r\n\r\nText\r\n'), 'the line endings of the note stay')
    assert.equal(toLf(written).trimEnd(), text.trimEnd())
    assert.match(text, /!\[Bild\]\(\/\.fanotes\/assets\/inserted\/[a-f0-9]{64}\.png\)/u)
    const payload = famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload
    assert.equal(payload.ink.strokes.length, 2)
    assert.equal(placed.worksheetIds.length, 1)
    assert.deepEqual(fs.readFileSync(path.join(worksheetsDirectory, `${placed.worksheetIds[0]}.png`)), PNG)
    const marker = /fanotes-ink:([a-z0-9-]+)/u.exec(text)[1]
    assert.equal(JSON.parse(fs.readFileSync(at('.fanotes', 'assets', `${marker}.json`), 'utf8')).strokes.length, 2, 'the drawing library has the page too')
  })
  await check('undo and redo; the same linked picture is stored once', async () => {
    fs.rmSync(worksheetsDirectory, { recursive: true }); fs.mkdirSync(worksheetsDirectory)
    writeTarget()
    const first = await insert(good)
    const after = fs.readFileSync(at('Ziel.md'), 'utf8')
    await inserts.change(first.stepId, 'undo')
    assert.equal(fs.readFileSync(at('Ziel.md'), 'utf8'), TARGET)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 1)
    assert.equal(journal.size, 1, 'the picture is deleted at the next start if this one crashes')
    assert.equal(fs.readdirSync(worksheetsDirectory).length, 2, 'but stays for the redo')
    await inserts.change(first.stepId, 'redo')
    assert.equal(fs.readFileSync(at('Ziel.md'), 'utf8').replace(/fanotes-ink:[a-z0-9-]+/u, ''), after.replace(/fanotes-ink:[a-z0-9-]+/u, ''))
    assert.equal(journal.size, 0)
    assert.equal(await codeOf(inserts.change(first.stepId, 'redo')), 'step-gone')
    await inserts.change(first.stepId, 'undo')
    await inserts.forget([first.stepId])
    assert.equal(fs.readdirSync(worksheetsDirectory).length, 0)
    writeTarget()
    await insert(good)
    assert.equal(fs.readdirSync(at('.fanotes', 'assets', 'inserted')).length, 1)
  })
  await check('a disk that fails at any point leaves the note exactly as it was', async () => {
    let failures = 0
    for (let nth = 1; nth < 20; nth += 1) {
      fs.rmSync(worksheetsDirectory, { recursive: true }); fs.mkdirSync(worksheetsDirectory)
      writeTarget()
      const before = snapshot()
      failIn = nth
      const result = await insert(good).then(() => 'done', () => 'failed')
      const reached = failIn === 0
      failIn = 0
      if (!reached) break
      // The drawing record is a copy for other readers; the note itself is complete then.
      if (result === 'done') continue
      failures += 1
      assert.deepEqual(snapshot(), before, `write ${nth}`)
    }
    assert.ok(failures >= 4, `${failures} failing writes tried`)
  })
  await check('damaged, encrypted, newer, story and foreign files: a clear reason and no change', async () => {
    writeTarget()
    const before = snapshot()
    const bytes = fs.readFileSync(good)
    const broken = (name, change) => { const copy = Buffer.from(bytes); change(copy); const file = path.join(outside, `${name}.fanote`); fs.writeFileSync(file, copy); return file }
    const cut = path.join(outside, 'cut.fanote'); fs.writeFileSync(cut, bytes.subarray(0, bytes.length / 2))
    assert.equal(await codeOf(insert(cut)), 'damaged')
    const text = bytes.indexOf('note.md')
    assert.equal(await codeOf(insert(broken('flip', (copy) => { copy[text + 60] ^= 0xff }))), 'damaged')
    const locked = broken('locked', (copy) => { for (let index = 0; index + 4 < copy.length; index += 1) { if (copy.readUInt32LE(index) === 0x04034b50) copy[index + 6] |= 1; if (copy.readUInt32LE(index) === 0x02014b50) copy[index + 8] |= 1 } })
    assert.equal(await codeOf(insert(locked)), 'encrypted')
    const text2 = path.join(outside, 'text.fanote'); fs.writeFileSync(text2, 'no archive')
    assert.equal(await codeOf(insert(text2)), 'damaged')
    // Written the way a future writer would (as in check-fanote-web.mjs).
    const now = store.core.openFanote(new Uint8Array(bytes))
    const future = path.join(outside, 'Neuer.fanote')
    fs.writeFileSync(future, store.core.writeZip([
      { name: 'mimetype', data: encode(store.core.FANOTE_MIME_TYPE), method: store.core.METHOD_STORED },
      { name: 'manifest.json', data: encode(store.core.canonicalJson({ ...now.manifest, minReaderVersion: 99 })), method: store.core.METHOD_DEFLATED },
      ...[...await now.readAll()].map(([name, data]) => ({ name, data, method: store.core.METHOD_STORED })),
    ]))
    assert.equal(await codeOf(insert(future)), 'newer')
    assert.equal(await codeOf(insert(await archive('Geschichte', 'story', { 'story.json': encode('{}') }))), 'story')
    assert.equal(await codeOf(insert(path.join(outside, 'weg.fanote'))), 'source-gone')
    assert.equal(await codeOf(insert(path.join(outside, 'x.exe'))), 'not-a-note')
    const link = path.join(outside, 'link.fanote'); fs.symlinkSync(good, link)
    assert.equal(await codeOf(insert(link)), 'damaged')
    const noPicture = sourceEntries(); delete noPicture['pictures/pic.png']; delete noPicture['pictures/pic.json']
    assert.equal(await codeOf(insert(await archive('OhneBild', 'markdown', noPicture))), 'missing-picture')
    const program = sourceEntries(); program['assets/lauf.exe'] = encode('MZ'); program['note.md'] = encode('[x](assets/lauf.exe)')
    assert.equal(await codeOf(insert(await archive('Programm', 'markdown', program))), 'attachment')
    const fake = sourceEntries(); fake['pictures/pic.png'] = encode('<script>')
    assert.notEqual(await codeOf(insert(await archive('FalschesBild', 'markdown', fake))), null)
    assert.deepEqual(snapshot(), before)
  })
  await check('too large for the account: one reason, nothing written', async () => {
    writeTarget()
    const before = snapshot()
    assert.equal(await codeOf(insert(good, { maxBytes: 100 })), 'too-large')
    assert.deepEqual(snapshot(), before)
  })
  await check('a note that changed since it was measured is not written; ink that arrived meanwhile stays', async () => {
    writeTarget()
    fs.writeFileSync(at('Ziel.md'), 'anders\n')
    assert.equal(await codeOf(insert(good)), 'note-changed')
    writeTarget()
    const two = ink([[50, 50], [60, 480]]); two.strokes.push({ ...two.strokes[0], color: '#00ff00', points: [{ x: 0.5, y: 0.7, pressure: 0.5, t: 0 }] })
    fs.writeFileSync(at('Ziel.famd'), companion('Ziel\n\nText\n', { ink: two }))
    await insert(good)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 3)
  })
  await check('a note into itself, and an older loose note as the source', async () => {
    writeTarget()
    const result = await insert({ notePath: 'Ziel.md' })
    assert.equal((result.text.match(/Ziel/gu) ?? []).length, 2)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 2)
  })
  await check('cancelling before the write leaves the note untouched', async () => {
    writeTarget()
    const before = snapshot()
    const source = await inserts.open({ file: good })
    const running = codeOf(inserts.apply({ sessionId: source.sessionId, notePath: 'Ziel.md', text: 'Ziel\n\nText\n', options: { mode: 'note', geometry } }, sender))
    assert.equal(inserts.close(source.sessionId), true)
    assert.equal(await running, 'cancelled')
    assert.deepEqual(snapshot(), before)
  })
  await check('pages into a PDF note: the PDF and what is written on it change together, undo and redo swap both', async () => {
    const old = PDF('alt'); const merged = PDF('zusammen')
    fs.writeFileSync(at('Skript.pdf'), old)
    const pages = await archive('Seiten', 'pdf', { 'document.pdf': new Uint8Array(PDF('quelle')), 'note.famd': encode(companion('', { textFields: [{ id: 'a', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'Kasten', color: '#111111' }] })) })
    const source = await inserts.open({ file: pages })
    assert.equal(source.kind, 'pdf')
    const request = { sessionId: source.sessionId, notePath: 'Skript.pdf', text: '', options: { mode: 'pages', sourceRatios: [1.4], targetRatios: [1.4, 1.4], after: 1, frame: 2 }, pdf: { bytes: merged, expectedSha256: crypto.createHash('sha256').update(old).digest('hex') } }
    assert.equal(await codeOf(inserts.apply({ ...request, pdf: { ...request.pdf, expectedSha256: 'a'.repeat(64) } }, sender)), 'note-changed')
    const { stepId } = await inserts.apply(request, sender)
    inserts.close(source.sessionId)
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), merged)
    assert.deepEqual(famd.parseFamd(fs.readFileSync(at('Skript.famd'), 'utf8')).payload.textFields.map((box) => [box.page, box.text]), [[2, 'Kasten']])
    await inserts.change(stepId, 'undo')
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), old)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Skript.famd'), 'utf8')).payload.textFields, undefined)
    await inserts.change(stepId, 'redo')
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), merged)
    fs.writeFileSync(at('Skript.pdf'), PDF('noch mehr Seiten'))
    assert.equal(await codeOf(inserts.change(stepId, 'undo')), 'undo-changed')
  })
  console.log(`note insert host ok: ${count} checks`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
