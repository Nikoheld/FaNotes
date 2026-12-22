// The main process around "insert a note" for the checks: a vault in a folder, loose notes or .fanote archives with their
// real working copies, and every write through `gate`, which can fail it (a full disk) or end the app in the middle.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
export const store = require('../../electron/fanote-store.cjs')
export const famd = require('../../electron/famd.cjs')
export const { stripBom, toLf } = require('../../electron/line-endings.cjs')
const { FanoteVault } = require('../../electron/fanote-mount.cjs')
const { createFileWriteCoordinator } = require('../../electron/file-write-coordinator.cjs')
const { createWorksheetValidation } = require('../../electron/worksheet-document.cjs')
const { composeMarkdownSave } = require('../../electron/markdown-save.cjs')
const { createWorksheetJournal } = require('../../electron/worksheet-journal.cjs')
const { createPendingInserts } = require('../../electron/note-insert/pending.cjs')
const { createPictureCleanup } = require('../../electron/note-insert/picture-use.cjs')

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
export const PDF = (text) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`)
export const encode = (value) => new TextEncoder().encode(value)
export const ink = (points) => ({ schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, searchTranscript: '', strokes: [{ baseWidth: 4, color: '#112233', points: points.map(([x, y], t) => ({ x: x / 900, y: y / 1273, pressure: 0.5, t })) }] })
export const companion = (body, payload) => famd.serializeFamd(body, { ...famd.emptyFamdPayload(), ...payload }, 'v1')
export const worksheetJson = (id, extension = '.png', more = {}) => JSON.stringify({ schemaVersion: 1, id, title: 'Bild', kind: 'image', mimeType: 'image/png', sourceRelativePath: `.fanotes/worksheets/${id}${extension}`, dataRelativePath: `.fanotes/worksheets/${id}.json`, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', textBoxes: [], highlights: [], placement: { x: 0.1, y: 0.3, width: 0.3 }, aspect: 1, ...more })
export const writeArchive = async (file, kind, entries, extra = {}) => {
  const { bytes } = await store.core.writeFanote({ kind, title: path.basename(file, '.fanote'), created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: store.generatorFor('1.0.0', 'linux'), entries: { ...entries, 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, ...extra })
  fs.writeFileSync(file, bytes)
  return file
}

const formats = new Map([['.png', { kind: 'image', mimeType: 'image/png', maxBytes: 1 << 20 }], ['.pdf', { kind: 'pdf', mimeType: 'application/pdf', maxBytes: 1 << 20 }], ['.html', { kind: 'html', mimeType: 'text/html', maxBytes: 1 << 20 }]])
const { validateWorksheetBytes, validateWorksheetDocument } = createWorksheetValidation({ formats, internalDirectory: '.fanotes', legacyInternalDirectory: '.old' })

/**
 * `gate(target, operation)` runs around every write and delete. `inkInside`: X.famd of a typed archive leads to its
 * note.famd; without it, to a file beside the archive. The app has had both.
 */
export const createTestHost = ({ vault, profile, inkInside = false, gate = (_target, operation) => operation() }) => {
  const at = (...parts) => path.join(vault, ...parts)
  const worksheetsDirectory = at('.fanotes', 'worksheets')
  for (const directory of [worksheetsDirectory, at('.fanotes', 'assets'), profile]) fs.mkdirSync(directory, { recursive: true })
  const { queueFileWrite, queueLogicalFileWrite } = createFileWriteCoordinator()
  const archives = new FanoteVault({ userDataDir: profile, appVersion: '1.0.0', deviceName: () => 'Test', log: () => {} })
  const atomicWrite = (target, data) => archives.guardWrite(target, () => gate(target, async () => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data) }))
  const remove = (target) => archives.guardRemove(target, () => gate(target, async () => { fs.rmSync(target, { force: true }) }))
  const journal = createWorksheetJournal({ filePath: () => path.join(profile, 'pending-worksheet-deletes.json'), atomicWrite })
  const journalAdd = (id, notePath) => journal.mutate((entries) => [...entries.filter((entry) => entry.id !== id), { vault, id, notePath }])
  const problems = []
  const pending = createPendingInserts({ directory: () => path.join(profile, 'pending-note-inserts'), write: atomicWrite, remove, forgetPicture: (id, _vault, notePath) => journalAdd(id, notePath), log: (message, error) => problems.push(`${message}: ${error?.message}`) })

  const archiveFile = async (relative) => { const target = at(relative); if (!fs.lstatSync(target).isFile()) throw new Error('no file'); return { root: vault, target, relativePath: relative } }
  const mounted = async (logical) => {
    // Both ways are played here, so these checks say the same whichever one the app has.
    const typed = /\.famd$/u.test(logical) ? await archives.resolve(logical.replace(/\.famd$/u, '.md'), archiveFile) : null
    if (typed) return inkInside ? { ...typed, target: path.join(path.dirname(typed.target), 'note.famd') } : null
    return archives.resolve(logical, archiveFile)
  }
  const resolveVaultPath = async (relative, { allowMissing } = {}) => {
    const target = at(relative)
    if (fs.existsSync(target)) return { root: vault, target }
    const inArchive = await mounted(relative)
    if (inArchive && (allowMissing || fs.existsSync(inArchive.target))) return inArchive
    if (!allowMissing) fs.lstatSync(target)
    return { root: vault, target }
  }
  const noteInkFile = async (notePath) => resolveVaultPath(famd.companionNotePath(notePath, '.famd'), { allowMissing: true })
  const worksheetsDirectoryFor = async (id) => ({ worksheetsDirectory: await archives.worksheetDirectory(vault, id) ?? worksheetsDirectory })
  const deleteWorksheetFiles = async (id) => {
    const directory = (await worksheetsDirectoryFor(id)).worksheetsDirectory
    for (const name of fs.readdirSync(directory)) if (name.startsWith(`${id}.`)) await remove(path.join(directory, name))
  }
  const noteShows = async (notePath, id) => {
    const texts = []
    for (const name of new Set([notePath, famd.companionNotePath(notePath, '.famd')])) { const { target } = await resolveVaultPath(name, { allowMissing: true }); if (fs.existsSync(target)) texts.push(famd.stripFamdPayload(fs.readFileSync(target, 'utf8'))) }
    return texts.length ? texts.some((text) => famd.worksheetIdsFromMarkdown(text).includes(id)) : null
  }
  const cleanup = createPictureCleanup({ places: async () => ({ root: vault, linked: {}, workRoot: path.join(profile, 'fanote-work'), trash: null }), noteShows, deleteFiles: deleteWorksheetFiles })
  const host = {
    clearPictures: (entries) => cleanup.clear(entries),
    ready: async () => {}, internalDirectory: '.fanotes', worksheetFormats: formats, pickFile: async () => null, vaultNoteFor: async () => null,
    vaultRoot: async () => vault, pending,
    assertNotePath: (value) => { if (typeof value !== 'string' || value.split('/').includes('..') || path.isAbsolute(value)) throw new Error('bad path'); return value },
    resolveVaultPath, noteInkFile, writableNoteInkFile: noteInkFile, worksheetsDirectoryFor,
    companionNotePath: famd.companionNotePath, worksheetIdsFromMarkdown: famd.worksheetIdsFromMarkdown, stripFamdPayload: famd.stripFamdPayload,
    pdfSideFileFor: async (_root, notePath) => {
      const inArchive = fs.existsSync(at(notePath)) ? null : await mounted(`.fanotes/pdf-side/${notePath}.famd`)
      return inArchive ? { target: inArchive.target, archived: true } : { target: at('.fanotes', 'pdf-side', `${notePath}.famd`), archived: false }
    },
    ensurePdfSideDirectory: async () => {},
    validateWorksheetBytes, validateWorksheetDocument, atomicWrite, queueFileWrite, toLf, stripBom, composeMarkdownSave,
    queueLogicalFileWrite: (notePath, operation) => queueLogicalFileWrite(vault, 1, notePath, operation),
    readRegularFile: async (target) => fs.readFileSync(target),
    snapshotNoteHistory: async () => {}, invalidateFamdCompanion: () => {}, rememberNoteWrite: () => {},
    ensureInternalAssetsDirectory: async () => ({ root: vault, assetsDirectory: at('.fanotes', 'assets') }),
    writeNewWorksheet: async ({ document, extension, source }) => {
      const now = new Date().toISOString()
      const format = formats.get(extension)
      const checked = validateWorksheetDocument({ ...document, schemaVersion: 1, kind: format.kind, mimeType: format.mimeType, createdAt: now, updatedAt: now, sourceRelativePath: `.fanotes/worksheets/${document.id}${extension}`, dataRelativePath: `.fanotes/worksheets/${document.id}.json` }, document.id)
      await atomicWrite(path.join(worksheetsDirectory, `${document.id}${extension}`), source)
      await atomicWrite(path.join(worksheetsDirectory, `${document.id}.json`), JSON.stringify(checked))
    },
    journalWorksheet: (op, id, notePath) => (op === 'add' ? journalAdd(id, notePath) : journal.mutate((entries) => entries.filter((entry) => entry.id !== id))),
  }

  /** What the app does at its start, in its order: repair, then the working copies, then the journal of pictures. */
  const start = async () => {
    const repaired = await pending.repair(vault)
    await archives.recover(vault)
    const { retry } = await cleanup.clear(await journal.read())
    await journal.mutate((entries) => entries.filter((entry) => retry.includes(entry.id)))
    await archives.packAll({ reason: 'quit' })
    return { repaired, problems }
  }
  return { archives, at, host, journal, pending, start, worksheetsDirectory }
}
