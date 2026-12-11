// Archive-vault variants of the desktop e2e checks (release review, beta.5). With .fanote on, users open only archives
// after the first start, so the checks that pin the flag off for their legacy fixtures also run once on the converted
// vault: FANOTES_E2E_ARCHIVES=1 converts the synthetic vault with the real converter before the app starts and turns
// the format on. The helpers read a note's files from inside its archive, where the checks read them from disk.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

/** True when the check runs on the converted vault (FANOTES_E2E_ARCHIVES=1). */
export const archivesMode = process.env.FANOTES_E2E_ARCHIVES === '1'

/** The settings value for `experimentalFanoteFormat`: on for the archive variant, off for the legacy fixtures. */
export const fanoteSetting = archivesMode

/** Converts a legacy vault the way the app does at its first start; throws unless every note became an archive. */
export async function convertFixtureVault(vault) {
  const convert = require('../../electron/fanote-convert.cjs')
  const result = await convert.createConverter({ appVersion: 'e2e', deviceName: 'e2e' }).convertVault(vault)
  if (!result.finished || (result.failed ?? []).length) throw new Error(`fixture conversion did not finish: ${JSON.stringify({ finished: result.finished, failed: result.failed })}`)
  return result
}

/** Converts the vault when the archive variant runs; prints which variant runs. */
export async function prepareFixtureVault(vault, label) {
  if (!archivesMode) return null
  const result = await convertFixtureVault(vault)
  console.log(`${label}: archive vault (${result.converted ?? '?'} notes converted before the start)`)
  return result
}

const ENTRY_FOR_EXTENSION = { '.md': 'note.md', '.markdown': 'note.md', '.famd': 'note.famd', '.pdf': 'document.pdf' }

/** The archive of a legacy note path (`Ordner/Name.famd` -> `Ordner/Name.fanote`), or null. */
export function archiveOf(vault, relative) {
  const stem = relative.replace(/\.[^./]+$/u, '')
  const candidate = path.join(vault, ...`${stem}.fanote`.split('/'))
  return fs.existsSync(candidate) ? candidate : null
}

/**
 * Bytes of a note file as the check knows it: the legacy file, or the matching entry of its archive (note.md,
 * note.famd, document.pdf, side-pages.famd for `.fanotes/pdf-side/<x>.pdf.famd`). Null when neither exists.
 */
export async function readNoteBytes(vault, relative) {
  const direct = path.join(vault, ...relative.split('/'))
  if (fs.existsSync(direct)) return fs.readFileSync(direct)
  const store = require('../../electron/fanote-store.cjs')
  const side = /^\.fanotes\/pdf-side\/(.+)\.famd$/u.exec(relative)
  const owner = side ? side[1] : relative
  const archive = archiveOf(vault, owner)
  if (!archive) return null
  const entry = side ? 'side-pages.famd' : ENTRY_FOR_EXTENSION[path.extname(owner).toLowerCase()]
  const { archive: opened } = await store.readFanoteFile(archive)
  if (!entry || !opened.has(entry)) return null
  return Buffer.from(await opened.read(entry))
}

export async function readNoteText(vault, relative) {
  const bytes = await readNoteBytes(vault, relative)
  return bytes === null ? null : bytes.toString('utf8')
}

/** Name of the archive entry that holds a legacy note file (see readNoteBytes), or null. */
const entryOf = (relative) => {
  if (/^\.fanotes\/pdf-side\/.+\.famd$/u.test(relative)) return 'side-pages.famd'
  return ENTRY_FOR_EXTENSION[path.extname(relative).toLowerCase()] ?? null
}
const ownerOf = (relative) => /^\.fanotes\/pdf-side\/(.+)\.famd$/u.exec(relative)?.[1] ?? relative

/**
 * Writes a note file as the check would on disk: the legacy file, or, on the archive vault, that entry of the archive
 * (repacked with the real writer; every other entry and the manifest fields kept, the old preview marked stale), the
 * way an external edit or a sync would change it.
 */
export async function writeNoteText(vault, relative, text) {
  const direct = path.join(vault, ...relative.split('/'))
  const archive = archivesMode ? archiveOf(vault, ownerOf(relative)) : null
  if (!archive) { fs.writeFileSync(direct, text); return }
  const store = require('../../electron/fanote-store.cjs')
  const { archive: opened } = await store.readFanoteFile(archive)
  const entries = new Map()
  for (const name of opened.names) entries.set(name, await opened.read(name))
  entries.set(entryOf(relative), new TextEncoder().encode(text))
  const { manifest } = opened
  const { bytes } = await store.core.writeFanote({
    kind: manifest.kind,
    title: manifest.title,
    created: manifest.created,
    modified: new Date().toISOString(),
    generator: manifest.generator,
    entries,
    preview: entries.has('preview.pdf') ? { source: manifest.preview?.source ?? store.PLACEHOLDER_PREVIEW_SOURCE } : null,
    ...(manifest.legacyExtension ? { legacyExtension: manifest.legacyExtension } : {}),
    unknownKeys: opened.unknownKeys,
  })
  const temporary = `${archive}.e2e-${process.pid}`
  fs.writeFileSync(temporary, bytes)
  fs.renameSync(temporary, archive)
}

/** True when the note file exists (on disk, or as its entry in the archive). */
export async function noteFileExists(vault, relative) {
  return (await readNoteBytes(vault, relative)) !== null
}

// ---- synchronous reads (checks that poll the disk with plain functions) ----------------------------------------

/** One entry of a .fanote (a plain ZIP: stored or deflated, no ZIP64) read synchronously, or null. */
function zipEntrySync(file, wanted) {
  const zlib = require('node:zlib')
  const bytes = fs.readFileSync(file)
  let eocd = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at -= 1) if (bytes.readUInt32LE(at) === 0x06054b50) { eocd = at; break }
  if (eocd < 0) throw new Error(`${file}: not a ZIP`)
  let at = bytes.readUInt32LE(eocd + 16)
  const count = bytes.readUInt16LE(eocd + 10)
  for (let index = 0; index < count; index += 1) {
    const method = bytes.readUInt16LE(at + 10)
    const size = bytes.readUInt32LE(at + 20)
    const nameLength = bytes.readUInt16LE(at + 28)
    const extraLength = bytes.readUInt16LE(at + 30)
    const commentLength = bytes.readUInt16LE(at + 32)
    const local = bytes.readUInt32LE(at + 42)
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength)
    if (name === wanted) {
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
      const data = bytes.subarray(start, start + size)
      return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data)
    }
    at += 46 + nameLength + extraLength + commentLength
  }
  return null
}

/** The working copy of an open archive (`<userData>/fanote-work/<vault>/<session>/`), or null. */
export function workingCopyOf(userData, archive) {
  const work = path.join(userData, 'fanote-work')
  if (!userData || !fs.existsSync(work)) return null
  for (const vaultKey of fs.readdirSync(work)) {
    const vaultDirectory = path.join(work, vaultKey)
    if (vaultKey.startsWith('.') || vaultKey === 'kept' || !fs.statSync(vaultDirectory).isDirectory()) continue
    for (const session of fs.readdirSync(vaultDirectory)) {
      const record = path.join(vaultDirectory, session, 'session.json')
      if (session.startsWith('.') || !fs.existsSync(record)) continue
      try {
        if (path.resolve(JSON.parse(fs.readFileSync(record, 'utf8')).archivePath) === path.resolve(archive)) return path.join(vaultDirectory, session, 'entries')
      } catch { /* being rewritten */ }
    }
  }
  return null
}

/**
 * A note file as the app has saved it, synchronously: the legacy file; on the archive vault the entry of the note's
 * open working copy (what the app writes at once; packed into the archive after an idle pause), else of the archive.
 */
export function readNoteBytesSync(vault, relative, { userData = null } = {}) {
  const direct = path.join(vault, ...relative.split('/'))
  if (!archivesMode) return fs.existsSync(direct) ? fs.readFileSync(direct) : null
  const archive = archiveOf(vault, ownerOf(relative))
  const entry = entryOf(relative)
  if (!archive || !entry) return fs.existsSync(direct) ? fs.readFileSync(direct) : null
  const working = workingCopyOf(userData, archive)
  if (working) {
    const file = path.join(working, ...entry.split('/'))
    return fs.existsSync(file) ? fs.readFileSync(file) : null
  }
  return zipEntrySync(archive, entry)
}

export const readNoteTextSync = (vault, relative, options) => readNoteBytesSync(vault, relative, options)?.toString('utf8') ?? null
export const noteFileExistsSync = (vault, relative, options) => readNoteBytesSync(vault, relative, options) !== null
