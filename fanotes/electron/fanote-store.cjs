'use strict'

// Reading and writing .fanote files on disk for the main process (docs/FANOTE_FORMAT.md 5 and 7.4):
// - peekFanote: kind, title and hashes from the first bytes, cached by size + mtime (tree listing, search);
// - readFanoteFile: the whole archive, validated by the format core (every edit path uses this);
// - writeFanoteFile: temp file in the same folder (O_EXCL|O_NOFOLLOW), fsync, read back from disk and verified with
//   openFanote + CRC of every entry, then rename over the target (or exclusive publish) and fsync of the folder.
// The format core itself is the TypeScript library bundled to fanote-core.bundle.cjs.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const core = require('./fanote-core.bundle.cjs')
const { renameWithRetry, retryWhileBusy } = require('./fs-retry.cjs')
const { publishNewFile } = require('./exclusive-publish.cjs')

/** Largest archive the desktop opens (the core refuses more than 1 GiB anyway). */
const MAX_ARCHIVE_BYTES = core.DEFAULT_FANOTE_LIMITS.maxArchiveBytes
const PEEK_PREFIX_BYTES = 16 * 1024
const PEEK_CACHE_LIMIT = 20_000

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

const fileIdentity = (info) => `${info.size}:${Math.trunc(info.mtimeMs)}:${info.ino ?? 0}`

/** Opens a regular file without following a final symlink. */
const openRegular = async (target, flags = fs.constants.O_RDONLY) => {
  const handle = await fsp.open(target, flags | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw Object.assign(new Error('Die Notiz ist keine reguläre Datei.'), { code: 'EISDIR' })
    return { handle, info }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

const readU16 = (bytes, at) => bytes[at] | (bytes[at + 1] << 8)
const readU32 = (bytes, at) => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0

/**
 * The manifest from the archive's first local entries (mimetype, then manifest.json, as every FaNotes writer puts
 * them). Null when the archive is laid out differently (repacked by a tool): callers then read the whole file.
 * Only used for listing; anything that edits validates the whole archive.
 */
const manifestFromPrefix = (prefix) => {
  let at = 0
  for (let index = 0; index < 2; index += 1) {
    if (prefix.length < at + 30 || readU32(prefix, at) !== 0x04034b50) return null
    const flags = readU16(prefix, at + 6)
    const method = readU16(prefix, at + 8)
    const compressedSize = readU32(prefix, at + 18)
    const size = readU32(prefix, at + 22)
    const nameLength = readU16(prefix, at + 26)
    const extraLength = readU16(prefix, at + 28)
    if (flags & 0x0008 || flags & 0x0001) return null
    const name = Buffer.from(prefix.subarray(at + 30, at + 30 + nameLength)).toString('utf8')
    const dataStart = at + 30 + nameLength + extraLength
    const dataEnd = dataStart + compressedSize
    if (name === 'manifest.json') {
      if (dataEnd > prefix.length || size > core.DEFAULT_FANOTE_LIMITS.maxManifestBytes) return { needMore: dataEnd }
      const data = prefix.subarray(dataStart, dataEnd)
      const raw = method === 0 ? data : method === 8 ? core.inflateRaw(data, size) : null
      if (!raw || raw.length !== size || core.crc32(raw) !== readU32(prefix, at + 14)) return null
      return { manifest: core.parseManifest(raw) }
    }
    if (index === 0 && name !== 'mimetype') return null
    at = dataEnd
  }
  return null
}

const peekCache = new Map()

/**
 * Manifest key of an archive the app wrote although its file was gone, or as a conflict copy: a new random value each time. Its
 * `created` is still the note's, but that it lies in a folder says nothing about the folder: shared folders know such an archive only
 * once they remember this very value (share-source.cjs). In the archive itself, so nothing can come between the two, and it goes
 * along with the sync. Every version keeps keys it does not know.
 */
const WRITTEN_BACK = 'writtenBack'
const writtenBackKey = () => ({ [WRITTEN_BACK]: crypto.randomBytes(8).toString('hex') })

const summaryOf = (manifest, readOnly) => {
  const kind = core.isFanoteKind(manifest.kind) ? manifest.kind : null
  return {
    kind,
    readOnly: readOnly || kind === null || manifest.minReaderVersion > core.FANOTE_READER_VERSION,
    title: manifest.title,
    created: typeof manifest.created === 'string' ? manifest.created : null,
    legacyExtension: typeof manifest.legacyExtension === 'string' ? manifest.legacyExtension : undefined,
    writtenBack: typeof manifest[WRITTEN_BACK] === 'string' ? manifest[WRITTEN_BACK] : undefined,
    contentHash: manifest.contentHash,
    previewSource: manifest.preview?.source ?? null,
    modified: manifest.modified,
    entries: Object.keys(manifest.entries),
    documentSha256: manifest.entries['document.pdf']?.sha256 ?? null,
    documentSize: manifest.entries['document.pdf']?.size ?? null,
  }
}

/**
 * Kind and summary of an archive, from its first bytes when possible. Cached per path by size, mtime and inode.
 * Returns `{ error }` for a file that is not a readable .fanote (the tree shows it, editing refuses it).
 */
const peekFanote = async (absolutePath, knownInfo = null) => {
  let opened
  try {
    opened = await openRegular(absolutePath)
  } catch (error) {
    return { error: error?.code || 'unreadable' }
  }
  const { handle, info } = opened
  try {
    const identity = fileIdentity(knownInfo && knownInfo.size === info.size && knownInfo.mtimeMs === info.mtimeMs ? knownInfo : info)
    const cached = peekCache.get(absolutePath)
    if (cached && cached.identity === identity) return cached.summary
    let summary
    try {
      if (info.size > MAX_ARCHIVE_BYTES) throw new core.FanoteError('too-large', 'archive too large')
      let length = Math.min(info.size, PEEK_PREFIX_BYTES)
      let prefix = Buffer.alloc(length)
      await handle.read(prefix, 0, length, 0)
      let found = manifestFromPrefix(prefix)
      if (found?.needMore && found.needMore <= Math.min(info.size, core.DEFAULT_FANOTE_LIMITS.maxManifestBytes + 4096)) {
        length = found.needMore
        prefix = Buffer.alloc(length)
        await handle.read(prefix, 0, length, 0)
        found = manifestFromPrefix(prefix)
      }
      if (found?.manifest) summary = summaryOf(found.manifest, false)
      else {
        const bytes = Buffer.alloc(info.size)
        await handle.read(bytes, 0, info.size, 0)
        const archive = core.openFanote(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
        summary = summaryOf(archive.manifest, archive.readOnly)
      }
    } catch (error) {
      summary = { error: error?.code || 'unreadable' }
      // A read the drive refused says nothing about the file: not remembered, the next look asks again.
      if (/^E[A-Z0-9]+$/u.test(summary.error)) return summary
    }
    if (peekCache.size >= PEEK_CACHE_LIMIT) peekCache.delete(peekCache.keys().next().value)
    peekCache.set(absolutePath, { identity, summary })
    return summary
  } finally {
    await handle.close().catch(() => {})
  }
}

const forgetPeek = (absolutePath) => { peekCache.delete(absolutePath) }

/** Archives below `roots`, but not in one of `folders`, that were last seen with one of these `created` (a Set). They may be gone or changed since. */
const knownWithCreated = (createds, folders, roots) => [...peekCache].flatMap(([file, { summary }]) => (createds.has(summary?.created) && !folders.some((folder) => file.startsWith(`${folder}${path.sep}`)) && roots.some((root) => file.startsWith(`${root}${path.sep}`)) ? [{ file, created: summary.created }] : []))
/** The last summary peeked for a path, even if the file changed or is gone since (for removal events). */
const lastKnownSummary = (absolutePath) => peekCache.get(absolutePath)?.summary ?? null

/** The whole archive, opened and validated by the core. Throws FanoteError (with `.code`) on a damaged file. */
const readFanoteFile = async (absolutePath) => {
  const { handle, info } = await openRegular(absolutePath)
  try {
    if (info.size > MAX_ARCHIVE_BYTES) throw new core.FanoteError('too-large', 'Die Notiz ist zu groß.')
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < info.size) {
      const { bytesRead } = await handle.read(bytes, offset, info.size - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== info.size) throw new core.FanoteError('corrupt', 'Die Notiz wurde während des Lesens verändert.')
    const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const archive = core.openFanote(view)
    return { bytes: view, archive, info, sha256: await core.sha256Hex(view) }
  } finally {
    await handle.close().catch(() => {})
  }
}

/**
 * Reads only some entries of an archive with positioned reads (central directory from the end of the file, then each
 * entry's local header and data), CRC-checked. For readers that need the text of a big note but not its PDF (search,
 * statistics). Anything unusual (ZIP64, encryption, odd methods, a bad name) throws; callers then use readFanoteFile.
 * Returns Map<name, Uint8Array> of the names that exist, plus the entry list. `open`: see audit/readonly.cjs.
 */
const readFanoteEntries = async (absolutePath, wanted, { open = openRegular } = {}) => {
  const { handle, info } = await open(absolutePath)
  try {
    if (info.size > MAX_ARCHIVE_BYTES || info.size < 22) throw new core.FanoteError('not-zip', 'not an archive')
    const tailLength = Math.min(info.size, 22 + 65_535)
    const tail = Buffer.alloc(tailLength)
    await handle.read(tail, 0, tailLength, info.size - tailLength)
    let eocd = -1
    for (let at = tailLength - 22; at >= 0; at -= 1) if (readU32(tail, at) === 0x06054b50) { eocd = at; break }
    if (eocd < 0) throw new core.FanoteError('not-zip', 'no end record')
    const count = readU16(tail, eocd + 10)
    const directorySize = readU32(tail, eocd + 12)
    const directoryOffset = readU32(tail, eocd + 16)
    if (count > core.DEFAULT_FANOTE_LIMITS.maxEntries || directoryOffset + directorySize > info.size) throw new core.FanoteError('corrupt', 'bad central directory')
    const directory = Buffer.alloc(directorySize)
    await handle.read(directory, 0, directorySize, directoryOffset)
    const names = []
    const found = new Map()
    let at = 0
    for (let index = 0; index < count; index += 1) {
      if (readU32(directory, at) !== 0x02014b50) throw new core.FanoteError('corrupt', 'bad central entry')
      const flags = readU16(directory, at + 8)
      const method = readU16(directory, at + 10)
      const crc = readU32(directory, at + 16)
      const compressedSize = readU32(directory, at + 20)
      const size = readU32(directory, at + 24)
      const nameLength = readU16(directory, at + 28)
      const extraLength = readU16(directory, at + 30)
      const commentLength = readU16(directory, at + 32)
      const localOffset = readU32(directory, at + 42)
      const name = directory.subarray(at + 46, at + 46 + nameLength).toString('utf8')
      at += 46 + nameLength + extraLength + commentLength
      if (name.endsWith('/')) continue
      names.push(name)
      if (!wanted.includes(name)) continue
      if (flags & 0x0001) throw new core.FanoteError('encrypted', 'encrypted entry')
      if (method !== 0 && method !== 8) throw new core.FanoteError('unsupported-method', 'unsupported method')
      if (size > core.DEFAULT_FANOTE_LIMITS.maxEntryBytes || compressedSize > info.size) throw new core.FanoteError('too-large', 'entry too large')
      const header = Buffer.alloc(30)
      await handle.read(header, 0, 30, localOffset)
      if (readU32(header, 0) !== 0x04034b50) throw new core.FanoteError('corrupt', 'bad local header')
      const dataOffset = localOffset + 30 + readU16(header, 26) + readU16(header, 28)
      if (dataOffset + compressedSize > directoryOffset) throw new core.FanoteError('corrupt', 'entry runs into the directory')
      const data = Buffer.alloc(compressedSize)
      await handle.read(data, 0, compressedSize, dataOffset)
      const raw = method === 0 ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : await core.inflateRawAsync(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), size)
      if (raw.length !== size || await core.crc32Async(raw) !== crc) throw new core.FanoteError('crc-mismatch', `entry ${name} is damaged`)
      found.set(name, raw)
    }
    return { entries: found, names, info }
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Reads every entry (CRC-checked by the core) and compares it with the manifest. Throws when anything is off. */
const verifyArchiveBytes = async (bytes, expectedEntries = null) => {
  const archive = core.openFanote(bytes)
  if (archive.readOnly) throw new core.FanoteError('manifest-invalid', 'written archive is read-only')
  const all = await archive.readAll()
  const actual = await archive.actualContentHash()
  if (actual !== archive.manifest.contentHash) throw new core.FanoteError('corrupt', 'content hash mismatch after write')
  if (archive.warnings.length) throw new core.FanoteError('corrupt', `written archive has warnings: ${archive.warnings.map((w) => w.code).join(',')}`)
  if (expectedEntries) {
    const expected = expectedEntries instanceof Map ? expectedEntries : new Map(Object.entries(expectedEntries))
    if (expected.size !== all.size) throw new core.FanoteError('corrupt', 'entry count changed while writing')
    for (const [name, data] of expected) {
      const got = all.get(name)
      if (!got || got.length !== data.length || Buffer.compare(Buffer.from(got.buffer, got.byteOffset, got.byteLength), Buffer.from(data.buffer, data.byteOffset, data.byteLength)) !== 0) {
        throw new core.FanoteError('corrupt', `entry ${name} differs after write`)
      }
    }
  }
  return archive
}

const syncDirectory = async (directory) => {
  try {
    const handle = await fsp.open(directory, fs.constants.O_RDONLY)
    try { await handle.sync() } finally { await handle.close() }
  } catch {
    // Some file systems cannot sync a directory handle.
  }
}

/**
 * Whether `target` no longer holds the archive that was read (`readFanoteFile`). A file that is gone or cannot be read counts
 * as changed: the save starts again and finds out what is there, so an archive that is written back is written as such.
 */
const archiveReplacedSince = async (target, read) => {
  const info = await fsp.lstat(target).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
  if (!info) return true
  if (fileIdentity(info) === fileIdentity(read.info)) return false
  // Another time or inode with the same bytes (copied back, a network drive that rounds times) is the same archive.
  return readFanoteFile(target).then((now) => now.sha256 !== read.sha256, () => true)
}

/**
 * Atomic, verified archive write (7.4). `exclusive` refuses to replace an existing file (conversion, new notes).
 * `expectedEntries` (name -> bytes) is compared with what was read back from disk. `beforeReplace()` runs
 * before the rename while the previous archive is still in place (history snapshot).
 * `replaces` (what `readFanoteFile` returned) is the version the new one was made from. It is looked at right before every
 * attempt to rename: when another program put a different one there or removed it, that stays and `fanote-archive-changed` is thrown.
 */
const writeFanoteFile = async (targetPath, bytes, { exclusive = false, expectedEntries = null, mode = 0o600, beforeReplace = null, replaces = null } = {}) => {
  const directory = path.dirname(targetPath)
  const temporaryPath = path.join(directory, `.fanotes-${process.pid}.${crypto.randomBytes(10).toString('hex')}.tmp`)
  let handle
  try {
    handle = await fsp.open(
      temporaryPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0),
      mode,
    )
    await handle.writeFile(bytes)
    await handle.sync()
    // Read back from the file, not from memory: a short write or a bad disk must not replace a good note.
    const info = await handle.stat()
    if (info.size !== bytes.length) throw new core.FanoteError('corrupt', 'short write')
    const back = Buffer.alloc(info.size)
    await handle.read(back, 0, info.size, 0)
    await handle.close()
    handle = null
    await verifyArchiveBytes(new Uint8Array(back.buffer, back.byteOffset, back.byteLength), expectedEntries)
    const writtenSha256 = await core.sha256Hex(back)
    if (beforeReplace) await beforeReplace()
    if (exclusive) await publishNewFile(temporaryPath, targetPath)
    else if (replaces) {
      await retryWhileBusy(async () => {
        if (await archiveReplacedSince(targetPath, replaces)) throw Object.assign(new Error('the archive was replaced during the save'), { code: 'fanote-archive-changed' })
        await fsp.rename(temporaryPath, targetPath)
      })
    } else await renameWithRetry(temporaryPath, targetPath)
    await syncDirectory(directory)
    forgetPeek(targetPath)
    // `info`: the file as written. A rename keeps size, time and inode, so it also names the archive now in place, and
    // never one that another program puts there next.
    return { sha256: writtenSha256, info }
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await fsp.rm(temporaryPath, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Copies an archive as a note of its own: everything is the same but `created`, which tells two notes apart for life (shares
 * remember their note by it). An archive this version cannot rewrite faithfully is copied as it is.
 * `writeFanote`: the archive writer, for the app the one off the main thread.
 */
const copyFanoteAsNewNote = async (source, target, created, writeFanote = core.writeFanote) => {
  let copy = null
  let entries
  try {
    const { archive } = await readFanoteFile(source)
    entries = await archive.readAll()
    const { manifest } = archive
    if (!archive.readOnly && archive.kind && !archive.warnings.length) {
      copy = await writeFanote({
        kind: archive.kind, title: manifest.title, created, modified: manifest.modified, generator: manifest.generator, entries,
        ...(manifest.preview ? { preview: { source: manifest.preview.source } } : {}),
        ...(manifest.legacyExtension ? { legacyExtension: manifest.legacyExtension } : {}),
        unknownKeys: archive.unknownKeys,
      })
    }
  } catch { /* damaged: copied below, byte for byte */ }
  if (copy) await writeFanoteFile(target, copy.bytes, { exclusive: true, expectedEntries: entries })
  else await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL)
}

/**
 * The modification stamp path-keyed PDF records (pdf-ocr, page-text) use for a PDF inside an archive: the first
 * 48 bits of its SHA-256 as a number. It is the same on every device and changes only with the PDF's bytes.
 */
const stableDocumentMtime = (sha256Hex) => Number.parseInt(String(sha256Hex).slice(0, 12), 16)

/** The generator record of this app (`manifest.generator`). */
const generatorFor = (version) => ({ app: 'FaNotes', version: String(version || '0.0.0'), platform: process.platform })

/** A deterministic one-page PDF that says the preview is not rendered yet (6.3). Same bytes every time. */
const PLACEHOLDER_PREVIEW_SOURCE = '0'.repeat(64)
let placeholderBytes = null
const placeholderPreviewPdf = () => {
  if (placeholderBytes) return placeholderBytes
  const lines = ['FaNotes', 'Die Vorschau dieser Notiz wird beim nächsten Öffnen in FaNotes erstellt.', 'The preview of this note is created the next time it is opened in FaNotes.']
  // WinAnsi text in the standard Helvetica font: no font embedding, no dates, no IDs.
  const escape = (text) => Buffer.from(text, 'latin1').toString('latin1').replace(/[\\()]/gu, (char) => `\\${char}`)
  const stream = `BT /F1 18 Tf 56 760 Td (${escape(lines[0])}) Tj ET\nBT /F1 11 Tf 56 730 Td (${escape(lines[1])}) Tj ET\nBT /F1 11 Tf 56 712 Td (${escape(lines[2])}) Tj ET\n`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`,
  ]
  let body = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  placeholderBytes = new Uint8Array(Buffer.from(body, 'latin1'))
  return placeholderBytes
}

module.exports = {
  writtenBackKey,
  copyFanoteAsNewNote,
  MAX_ARCHIVE_BYTES,
  PLACEHOLDER_PREVIEW_SOURCE,
  core,
  fileIdentity,
  forgetPeek,
  knownWithCreated,
  lastKnownSummary,
  generatorFor,
  manifestFromPrefix,
  peekFanote,
  placeholderPreviewPdf,
  readFanoteEntries,
  readFanoteFile,
  sha256,
  stableDocumentMtime,
  verifyArchiveBytes,
  writeFanoteFile,
}
