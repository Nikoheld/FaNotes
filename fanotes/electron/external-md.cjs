'use strict'

// Markdown files that lie outside the vault ("Open with FaNotes" on a .md/.markdown file in Explorer or a Linux file
// manager, `fanotes README.md`, a drop on the window). They are somebody else's files, perhaps a README in a git
// repository, so FaNotes edits them in place and touches nothing else:
// - opening reads the file and writes nothing (no new mtime);
// - saving keeps the file's encoding (UTF-8 with or without BOM, UTF-16 with BOM), line endings (also mixed ones),
//   final newline (as the person leaves it), permissions, owner, group, POSIX ACLs and extended attributes, Windows ACLs
//   and alternate data streams, hard links and symbolic links (the link target is written, the link stays);
//   HOW: the file is rewritten in place (the same inode), never replaced by a temporary file and a rename. A rename would
//   lose what Node cannot see or cheaply carry over (the group when it is not the process's, ACLs, xattrs such as SELinux
//   labels, alternate data streams, a second hard link). Safety against a half-written file comes from a backup instead:
//   the old bytes are first written and flushed to `backupDir` (FaNotes' own data folder, never beside the file), the file
//   is rewritten and flushed, and the backup is removed only when that succeeded. A crash or a full disk in between leaves
//   the old bytes there (and a failed write puts them back at once);
// - no copy in the vault, no sidecar, no hidden folder, no FaNotes metadata in or beside the file;
// - a file another program changed since FaNotes read it is never overwritten (EXT_CHANGED), unless the person chose to.
// The renderer addresses such a file by a virtual path `external:<id>/<name>.md`; this module is the only place that
// knows the real path. Everything here runs without Electron so that it can be checked directly.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { fileURLToPath } = require('node:url')

const VIRTUAL_PREFIX = 'external:'
const MAX_LAUNCH_FILES = 32
/** Larger files make the editor unusable; a message is better than a frozen window. */
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_ASSET_BYTES = 16 * 1024 * 1024
const MAX_REGISTRY = 200
const ASSET_TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp']])

/** Error with a stable code. The message is what the person reads (German in source, translated by the UI layer). */
const failure = (code, message, cause) => Object.assign(new Error(message), { code, cause })

const MESSAGES = {
  EXT_MISSING: 'Die Datei wurde nicht gefunden. Sie wurde verschoben oder gelöscht.',
  EXT_NOT_FILE: 'Das ist keine normale Datei.',
  EXT_TOO_LARGE: 'Die Datei ist größer als 8 MB und lässt sich hier nicht bearbeiten.',
  EXT_BINARY: 'Die Datei enthält keinen Text, sondern Binärdaten.',
  EXT_NOT_UTF8: 'Die Datei ist nicht als UTF-8 gespeichert. FaNotes öffnet sie nicht, damit nichts verfälscht wird.',
  EXT_UNREADABLE: 'Die Datei lässt sich nicht lesen. Es fehlt die Berechtigung.',
  EXT_READONLY: 'Die Datei ist schreibgeschützt. FaNotes ändert sie nicht.',
  EXT_DENIED: 'Die Datei lässt sich nicht schreiben. Es fehlt die Berechtigung.',
  EXT_FULL: 'Der Datenträger ist voll. Die Datei wurde nicht verändert.',
  EXT_CHANGED: 'Die Datei wurde ausserhalb von FaNotes geändert.',
  EXT_UNKNOWN: 'Diese Datei ist FaNotes nicht (mehr) bekannt. Öffne sie noch einmal über den Dateimanager.',
}

const fail = (code, cause) => failure(code, MESSAGES[code], cause)

/** The readable error for a failed file system call. */
function describeFsError(error, { writing = false } = {}) {
  if (error?.code && String(error.code).startsWith('EXT_')) return error
  switch (error?.code) {
    case 'ENOENT': case 'ENOTDIR': return fail('EXT_MISSING', error)
    case 'ENOSPC': case 'EDQUOT': return fail('EXT_FULL', error)
    case 'EROFS': return fail('EXT_READONLY', error)
    case 'EACCES': case 'EPERM': return fail(writing ? 'EXT_DENIED' : 'EXT_UNREADABLE', error)
    case 'EISDIR': return fail('EXT_NOT_FILE', error)
    default: return failure('EXT_IO', `${error?.message ?? 'Unbekannter Fehler'}`, error)
  }
}

const isMarkdownName = (value) => typeof value === 'string' && /[^/\\]\.(?:md|markdown)$/iu.test(value)

/** Is this a virtual path of an outside file? */
const isVirtualPath = (value) => typeof value === 'string' && /^external:[0-9a-f]{16}\/[^/\\]+$/u.test(value)

/**
 * One argument as an absolute path of a Markdown file: strips quotes, decodes file:// URLs (also `file://server/share`
 * and `file:///C:/...`), makes a relative path absolute. '' when it is not one.
 */
function markdownPathFromArgument(argument, cwd, { platform = process.platform, afterSeparator = false } = {}) {
  if (typeof argument !== 'string' || argument.length === 0 || argument.length > 4096 || argument.includes('\0')) return ''
  let value = argument.trim().replace(/^(["'])(.*)\1$/u, '$2')
  if (!afterSeparator && value.startsWith('--')) return ''
  // A single dash is only a file when it cannot be a Chromium switch (`-x=y`).
  if (value.startsWith('-') && !value.startsWith('--') && value.includes('=') && !isMarkdownName(value.slice(value.indexOf('=') + 1))) return ''
  if (/^[a-z][a-z0-9+.-]+:\/\//iu.test(value) && !/^file:\/\//iu.test(value)) return ''
  if (/^file:\/\//iu.test(value)) {
    try { value = fileURLToPath(value, { windows: platform === 'win32' }) } catch { return '' }
  }
  if (!isMarkdownName(value)) return ''
  const api = platform === 'win32' ? path.win32 : path.posix
  if (api.isAbsolute(value)) return api.normalize(value)
  return cwd && api.isAbsolute(cwd) ? api.resolve(cwd, value) : ''
}

/**
 * The Markdown files in the launch arguments, in order, without duplicates. Options (`--flag`) are ignored; after a
 * bare `--` every argument is a file name (so `fanotes -- --odd.md` works).
 */
function parseMarkdownLaunchArguments(argv, { cwd = '', platform = process.platform } = {}) {
  const files = []
  if (!Array.isArray(argv)) return files
  let afterSeparator = false
  for (const argument of argv) {
    if (typeof argument !== 'string') continue
    if (!afterSeparator && argument === '--') { afterSeparator = true; continue }
    const file = markdownPathFromArgument(argument, cwd, { platform, afterSeparator })
    if (file && !files.includes(file) && files.length < MAX_LAUNCH_FILES) files.push(file)
  }
  return files
}

// ---- reading ----

/**
 * The text of a file's bytes plus what is needed to write it back the same way.
 * Throws EXT_BINARY (NUL bytes) or EXT_NOT_UTF8 (not decodable without loss).
 */
function decodeBytes(buffer) {
  let encoding = 'utf8'
  let bom = false
  let body = buffer
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) { bom = true; body = buffer.subarray(3) }
  else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) { encoding = 'utf16le'; bom = true; body = buffer.subarray(2) }
  else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) { encoding = 'utf16be'; bom = true; body = buffer.subarray(2) }
  let text
  if (encoding === 'utf8') {
    if (body.includes(0)) throw fail('EXT_BINARY')
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(body) } catch { throw fail('EXT_NOT_UTF8') }
  } else {
    if (body.length % 2 !== 0) throw fail('EXT_NOT_UTF8')
    const swapped = encoding === 'utf16be' ? Buffer.from(body).swap16() : body
    text = Buffer.from(swapped).toString('utf16le')
    if (text.includes('\0') || text.includes('�')) throw fail('EXT_BINARY')
  }
  return { text, encoding, bom }
}

function encodeText(text, { encoding, bom }) {
  if (encoding === 'utf8') return Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(text, 'utf8')])
  const body = Buffer.from(text, 'utf16le')
  const ordered = encoding === 'utf16be' ? body.swap16() : body
  return Buffer.concat([Buffer.from(encoding === 'utf16be' ? [0xfe, 0xff] : [0xff, 0xfe]), ordered])
}

/** Splits text into lines with the break each had: `{ text, end }` where end is '\r\n', '\n', '\r' or '' (last line only). */
function splitLines(text) {
  const lines = []
  const pattern = /\r\n|\n|\r/gu
  let last = 0
  let match
  while ((match = pattern.exec(text)) !== null) {
    lines.push({ text: text.slice(last, match.index), end: match[0] })
    last = match.index + match[0].length
  }
  lines.push({ text: text.slice(last), end: '' })
  return lines
}

const toLf = (text) => text.replace(/\r\n?/gu, '\n')

/**
 * The text the editor works with (LF only) for what is on disk. Nothing else is changed: no trimming, no front matter
 * handling, no payload stripping.
 */
const editorText = (decodedText) => toLf(decodedText)

/**
 * The file text that results from the editor's LF text `next`, given the file's earlier text `original` (raw, as decoded).
 * Unchanged lines at the start and the end keep their own line break; changed lines get the file's usual one, or their
 * own when a line was replaced by a line; the file keeps having or not having a final newline.
 */
function composeLike(original, next) {
  const originalLf = toLf(original)
  if (next === originalLf) return original
  const lines = splitLines(original)
  const hadFinalNewline = lines[lines.length - 1].end === '' && lines[lines.length - 1].text === '' && lines.length > 1
  // Lines with their breaks; the empty piece after a final break is not a line.
  const old = original === '' ? [] : (hadFinalNewline ? lines.slice(0, -1) : lines)
  const counts = new Map()
  for (const line of old) if (line.end) counts.set(line.end, (counts.get(line.end) ?? 0) + 1)
  let usual = '\n'
  let best = 0
  for (const [end, count] of counts) if (count > best) { best = count; usual = end }
  // The final newline is what the person left: typing one at the end adds it, deleting it removes it. The editor adds and
  // drops nothing of its own (an unchanged text returned above untouched).
  const body = next
  const fresh = body.length === 0 ? [] : (body.endsWith('\n') ? body.slice(0, -1) : body).split('\n')
  const finalLine = fresh.length - 1
  const bodyFinal = body.endsWith('\n')
  const oldText = old.map((line) => line.text)
  let prefix = 0
  while (prefix < oldText.length && prefix < fresh.length && oldText[prefix] === fresh[prefix]) prefix += 1
  let suffix = 0
  while (suffix < oldText.length - prefix && suffix < fresh.length - prefix && oldText[oldText.length - 1 - suffix] === fresh[fresh.length - 1 - suffix]) suffix += 1
  const middleOld = oldText.length - prefix - suffix
  const middleNew = fresh.length - prefix - suffix
  let out = ''
  for (let index = 0; index < fresh.length; index += 1) {
    let end
    if (index < prefix) end = old[index].end
    else if (index >= fresh.length - suffix) end = old[oldText.length - (fresh.length - index)].end
    else {
      const offset = index - prefix
      end = offset < Math.min(middleOld, middleNew) ? old[prefix + offset].end : usual
    }
    if (!end) end = usual
    if (index === finalLine && !bodyFinal) end = ''
    out += fresh[index] + end
  }
  return out
}

const hashOf = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

// ---- reading and writing one file ----

async function readSnapshot(file, { maxBytes = MAX_FILE_BYTES } = {}) {
  let handle
  try {
    handle = await fsp.open(file, fs.constants.O_RDONLY)
    const info = await handle.stat()
    if (!info.isFile()) throw fail('EXT_NOT_FILE')
    if (info.size > maxBytes) throw fail('EXT_TOO_LARGE')
    const bytes = await handle.readFile()
    if (bytes.length > maxBytes) throw fail('EXT_TOO_LARGE')
    return { bytes, info }
  } catch (error) {
    throw describeFsError(error)
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Rewrites the file `real` in place (see the header). `previous` are its old bytes: they are kept in `backupDir` until the
 * new ones are on disk, and put back at once when the write fails half way.
 */
async function writeKeepingFile(real, bytes, previous, backupDir) {
  let backup = ''
  if (backupDir) {
    try {
      await fsp.mkdir(backupDir, { recursive: true, mode: 0o700 })
      backup = path.join(backupDir, `${crypto.createHash('sha256').update(real).digest('hex').slice(0, 16)}-${path.basename(real)}.before`)
      const copy = await fsp.open(backup, 'w', 0o600)
      try { await copy.writeFile(previous); await copy.sync() } finally { await copy.close() }
    } catch (error) {
      throw describeFsError(error, { writing: true })
    }
  }
  let handle
  try {
    handle = await fsp.open(real, fs.constants.O_WRONLY)
    try {
      await handle.writeFile(bytes)
      await handle.truncate(bytes.length)
      await handle.sync()
    } catch (error) {
      // Half written (a full disk): put the old bytes back so that the person's file is not left cut off.
      try { await handle.write(previous, 0, previous.length, 0); await handle.truncate(previous.length); await handle.sync(); if (backup) await fsp.rm(backup, { force: true }) } catch { /* the backup stays */ }
      throw error
    }
  } finally {
    await handle?.close().catch(() => {})
  }
  if (backup) await fsp.rm(backup, { force: true }).catch(() => {})
  return 'in-place'
}

// ---- the registry of opened files ----

/**
 * The files FaNotes has been asked to open, by id. The id is a hash of the real path, so the same file always gets the
 * same virtual path (the tab that is already open is reused). `persist` receives the list to remember, so that a
 * recovery after a crash can still address the file.
 */
function createRegistry({ persist = () => {}, initial = [], backupDir = '' } = {}) {
  /** @type {Map<string, { id: string, key: string, path: string, name: string, lastHash: string | null, lastStat: { size: number, mtimeMs: number, ino: number } | null }>} */
  const entries = new Map()
  const remember = (file, key = file) => {
    const id = crypto.createHash('sha256').update(process.platform === 'win32' ? key.toLowerCase() : key).digest('hex').slice(0, 16)
    let entry = entries.get(id)
    // The same file opened again (also through a link) keeps its first name, so that the virtual path of its tab does not change.
    // The path is refreshed to the one just opened: a file first opened through a since-removed link stays readable.
    if (entry) { entries.delete(id); entry.path = file } else entry = { id, key, path: file, name: path.basename(file), lastHash: null, lastStat: null }
    entries.set(id, entry)
    while (entries.size > MAX_REGISTRY) entries.delete(entries.keys().next().value)
    return entry
  }
  // The key (the real path the id comes from) is remembered too: a file opened through a link or a mapped drive keeps its id.
  for (const item of initial) {
    if (item && typeof item.path === 'string' && path.isAbsolute(item.path) && isMarkdownName(item.path)) remember(path.normalize(item.path), typeof item.key === 'string' && path.isAbsolute(item.key) ? path.normalize(item.key) : path.normalize(item.path))
  }
  const save = () => { try { persist([...entries.values()].map((entry) => ({ path: entry.path, key: entry.key }))) } catch { /* best effort */ } }

  const api = {
    /** Registers an absolute path and returns its entry. `key` (the real path) makes a link and its target one file. Does not touch the file. */
    add(file, key = file) {
      const entry = remember(path.normalize(file), path.normalize(key))
      save()
      return entry
    },
    virtualPath: (entry) => `${VIRTUAL_PREFIX}${entry.id}/${entry.name}`,
    /** The entry of a virtual path, or null (also when the name part does not match: a made-up path never resolves). */
    lookup(virtualPath) {
      if (!isVirtualPath(virtualPath)) return null
      const [id, name] = virtualPath.slice(VIRTUAL_PREFIX.length).split('/')
      const entry = entries.get(id)
      return entry && entry.name === name ? entry : null
    },
    entries: () => [...entries.values()],

    /** Does the file still exist as a regular file (for recovery)? */
    async exists(entry) {
      try { return (await fsp.stat(entry.path)).isFile() } catch { return false }
    },

    /** Reads the file for the editor. Remembers what was read, to refuse a later write over a different file. */
    async read(entry) {
      const { bytes, info } = await readSnapshot(entry.path)
      const decoded = decodeBytes(bytes)
      entry.lastHash = hashOf(bytes)
      entry.lastStat = { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino }
      return editorText(decoded.text)
    },

    /** True when the file is not what FaNotes last read or wrote (cheap: no content read unless the stat changed). */
    async changedOnDisk(entry) {
      if (!entry.lastStat) return false
      let info
      try { info = await fsp.stat(entry.path) } catch { return true }
      return info.size !== entry.lastStat.size || info.mtimeMs !== entry.lastStat.mtimeMs || info.ino !== entry.lastStat.ino
    },

    /**
     * Writes the editor's text. Never over a file that changed since the last read unless `overwrite` is set, never
     * when the bytes would not change (no new mtime), and `recreate` writes a file that was deleted.
     * @returns {Promise<{ modifiedAt: string, written: boolean, mode: 'in-place' | 'none' }>}
     */
    async write(entry, content, { overwrite = false, recreate = false } = {}) {
      if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw fail('EXT_TOO_LARGE')
      let real
      try { real = await fsp.realpath(entry.path) } catch (error) {
        if (error?.code !== 'ENOENT' || !recreate) throw describeFsError(error, { writing: true })
        // Recreate a deleted file (the person asked for it): only where its folder still exists.
        const directory = await fsp.realpath(path.dirname(entry.path)).catch((cause) => { throw describeFsError(cause, { writing: true }) })
        const bytes = encodeText(composeLike('', toLf(content)), { encoding: 'utf8', bom: false })
        const target = path.join(directory, path.basename(entry.path))
        const handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o666 & ~(process.umask?.() ?? 0o022)).catch((cause) => { throw describeFsError(cause, { writing: true }) })
        try { await handle.writeFile(bytes); await handle.sync() } catch (error2) { await handle.close().catch(() => {}); throw describeFsError(error2, { writing: true }) }
        await handle.close()
        const info = await fsp.stat(target)
        entry.lastHash = hashOf(bytes)
        entry.lastStat = { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino }
        return { modifiedAt: info.mtime.toISOString(), written: true, mode: 'in-place' }
      }
      let snapshot
      try { snapshot = await readSnapshot(real) } catch (error) { throw describeFsError(error, { writing: true }) }
      const currentHash = hashOf(snapshot.bytes)
      if (!overwrite && entry.lastHash !== null && currentHash !== entry.lastHash) throw fail('EXT_CHANGED')
      if (!overwrite && entry.lastHash === null) throw fail('EXT_CHANGED')
      const decoded = decodeBytes(snapshot.bytes)
      const nextText = composeLike(decoded.text, toLf(content))
      const bytes = encodeText(nextText, decoded)
      if (bytes.equals(snapshot.bytes)) {
        entry.lastHash = currentHash
        entry.lastStat = { size: snapshot.info.size, mtimeMs: snapshot.info.mtimeMs, ino: snapshot.info.ino }
        return { modifiedAt: snapshot.info.mtime.toISOString(), written: false, mode: 'none' }
      }
      // Read-only: the Windows attribute shows as a missing write bit; on Linux access() also covers the owner and ACLs.
      if ((snapshot.info.mode & 0o222) === 0) throw fail('EXT_READONLY')
      try { await fsp.access(real, fs.constants.W_OK) } catch (error) { throw describeFsError(error, { writing: true }) }
      let mode
      try { mode = await writeKeepingFile(real, bytes, snapshot.bytes, backupDir) } catch (error) { throw describeFsError(error, { writing: true }) }
      const info = await fsp.stat(real)
      entry.lastHash = hashOf(bytes)
      entry.lastStat = { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino }
      return { modifiedAt: info.mtime.toISOString(), written: true, mode }
    },

    /**
     * A picture next to the file, as a data URL. Only relative paths of the picture types a note shows, resolved from the
     * file's own folder (`..` is allowed, as in every Markdown program), no URL, drive or absolute path, at most 16 MB,
     * a regular file after resolving links.
     */
    async readAsset(entry, source) {
      if (typeof source !== 'string' || !source || source.length > 2048 || source.includes('\0')) throw fail('EXT_MISSING')
      let relative = source.replaceAll('\\', '/')
      try { relative = decodeURIComponent(relative) } catch { /* keep the raw text */ }
      relative = relative.split(/[?#]/u)[0]
      if (!relative || relative.startsWith('/') || relative.startsWith('//') || /^[a-z][a-z0-9+.-]*:/iu.test(relative)) throw fail('EXT_MISSING')
      const mime = ASSET_TYPES.get(path.extname(relative).toLowerCase())
      if (!mime) throw fail('EXT_MISSING')
      const folders = [path.dirname(entry.path)]
      const realFolder = await fsp.realpath(path.dirname(entry.path)).catch(() => '')
      if (realFolder && realFolder !== folders[0]) folders.push(realFolder)
      const realNote = await fsp.realpath(entry.path).catch(() => '')
      if (realNote && !folders.includes(path.dirname(realNote))) folders.push(path.dirname(realNote))
      for (const folder of folders) {
        try {
          const target = await fsp.realpath(path.resolve(folder, ...relative.split('/')))
          const { bytes } = await readSnapshot(target, { maxBytes: MAX_ASSET_BYTES })
          return `data:${mime};base64,${bytes.toString('base64')}`
        } catch { /* the next folder */ }
      }
      throw fail('EXT_MISSING')
    },

    /** The absolute path of another Markdown file a relative link points to, or '' (only .md/.markdown that exist). */
    async resolveLink(entry, href) {
      if (typeof href !== 'string' || !href || href.length > 2048 || href.includes('\0')) return ''
      let relative = href.split(/[?#]/u)[0].replaceAll('\\', '/')
      try { relative = decodeURIComponent(relative) } catch { /* keep the raw text */ }
      if (!relative || relative.startsWith('/') || /^[a-z][a-z0-9+.-]*:/iu.test(relative) || !isMarkdownName(relative)) return ''
      const target = path.resolve(path.dirname(entry.path), ...relative.split('/'))
      try { return (await fsp.stat(target)).isFile() ? target : '' } catch { return '' }
    },

    describe: (entry) => ({ name: entry.name, directory: path.dirname(entry.path), path: entry.path }),
  }
  return api
}

module.exports = {
  MAX_FILE_BYTES,
  MAX_LAUNCH_FILES,
  MESSAGES,
  VIRTUAL_PREFIX,
  composeLike,
  createRegistry,
  decodeBytes,
  describeFsError,
  encodeText,
  isMarkdownName,
  isVirtualPath,
  markdownPathFromArgument,
  parseMarkdownLaunchArguments,
}
