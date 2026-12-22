'use strict'

// How the audit tools look at files: never a write, a lock, a rename or a repair, and no time stamp moved. The app's own
// readers of journals and lists put damaged files aside, delete old temporary ones or make missing ones; this does none
// of that and only reports.
//
// Reading a file can move its "last read" time. Linux lets the owner of a file switch that off per open (O_NOATIME); on
// Windows and macOS, and for the folders that are listed, the system decides as with every other program that looks.
//
// Everything here is synchronous: it runs in the worker of runner.cjs, one file after the other, which is kind to the
// disk the app is writing to.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const { O_RDONLY, O_NOFOLLOW = 0, O_NOATIME = 0, O_NONBLOCK = 0 } = fs.constants
/** Without O_NONBLOCK a pipe with the name of a note would hold the reader for ever. */
const FLAGS = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
const TRIES = 3
const CHUNK = 1024 * 1024
/** A file changed this recently can change once more without a new time. */
const FRESH_MS = 3000

const problem = (code) => Object.assign(new Error(code), { code })
const identityOf = (info) => `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`

let looks = 0
/** The same for as long as a file is certainly the same: one changed a moment ago is new with every look. */
const versionOf = (info) => (Date.now() - info.mtimeMs < FRESH_MS ? `${identityOf(info)}:${looks += 1}` : identityOf(info))

const openSync = (file) => {
  // Windows has no O_NOFOLLOW.
  if (!O_NOFOLLOW && fs.lstatSync(file).isSymbolicLink()) throw problem('ELOOP')
  // Only the owner may ask for O_NOATIME.
  try { return fs.openSync(file, FLAGS | O_NOATIME) } catch (error) { if (error.code !== 'EPERM' || !O_NOATIME) throw error }
  return fs.openSync(file, FLAGS)
}
/** The same as a FileHandle with its stat, the way fanote-store.cjs opens an archive. */
const openHandle = async (file) => {
  if (!O_NOFOLLOW && (await fsp.lstat(file)).isSymbolicLink()) throw problem('ELOOP')
  const handle = await fsp.open(file, FLAGS | O_NOATIME).catch((error) => { if (error.code !== 'EPERM' || !O_NOATIME) throw error; return fsp.open(file, FLAGS) })
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw problem('not-a-file')
    return { handle, info }
  } catch (error) { await handle.close().catch(() => {}); throw error }
}

const fill = (fd, length, at) => {
  const bytes = Buffer.allocUnsafe(length)
  let done = 0
  while (done < length) {
    const got = fs.readSync(fd, bytes, done, length - done, at + done)
    if (!got) return bytes.subarray(0, done)
    done += got
  }
  return bytes
}

/** `work(fd, info)` on the open file; it is closed whatever happens. */
const withFile = (file, work) => {
  const fd = openSync(file)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile()) throw problem('not-a-file')
    return work(fd, info)
  } finally { fs.closeSync(fd) }
}

/**
 * Whether the file still holds these bytes at this place. The times alone do not say so: a rewrite of the same length
 * within one step of the clock (up to 16 ms on Windows) leaves them as they were, and Windows may note the time only
 * when the writer closes the file. Two readings that are the same show what the file held between them.
 */
const unchanged = (fd, bytes, at) => {
  for (let from = 0; from < bytes.length; from += CHUNK) {
    const part = bytes.subarray(from, from + CHUNK)
    if (!fill(fd, part.length, at + from).equals(part)) return false
  }
  return true
}
/** Reads until one reading holds: `read(fd, info)` gives `[[bytes, place], …]`. */
const readSteady = (file, max, read) => {
  for (let attempt = 1; ; attempt += 1) {
    const found = withFile(file, (fd, info) => {
      if (info.size > max) throw problem('too-large')
      const parts = read(fd, info)
      return parts.every(([bytes, at, length]) => bytes.length === length && unchanged(fd, bytes, at)) && identityOf(fs.fstatSync(fd)) === identityOf(info) ? { info, parts: parts.map(([bytes]) => bytes) } : null
    })
    if (found) return found
    if (attempt === TRIES) throw problem('changing')
  }
}

/**
 * The whole file, never a mix of two versions: when it changed while it was read, it is read again. Throws with `code`:
 * `too-large`, `changing`, `not-a-file` or the system's.
 */
const readBytes = (file, max) => {
  const { info, parts: [bytes] } = readSteady(file, max, (fd, { size }) => [[fill(fd, size, 0), 0, size]])
  return { bytes, info }
}

/** The first and the last bytes of a file of any size, of one version. */
const readEnds = (file, first, last) => {
  const { info, parts: [head, tail] } = readSteady(file, Infinity, (fd, { size }) => [[0, Math.min(first, size)], [Math.max(0, size - last), Math.min(last, size)]].map(([at, length]) => [fill(fd, length, at), at, length]))
  return { info, head, tail }
}

const readText = (file, max) => readBytes(file, max).bytes.toString('utf8')

/** `{ value }`, `{ missing: true }`, or `{ error: code }` for a file that is there and cannot be used. */
const readJson = (file, max) => {
  let text
  try { text = readText(file, max) } catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? { missing: true } : { error: error.code ?? 'unreadable' } }
  try { return { value: JSON.parse(text.replace(/^\uFEFF/u, '')) } } catch { return { error: 'damaged' } }
}

const listDir = (folder) => { try { return fs.readdirSync(folder, { withFileTypes: true }) } catch { return [] } }
const statOf = (file) => { try { return fs.lstatSync(file) } catch { return null } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Files and bytes below a folder; `seen` limits the work. */
const sizeOf = (folder, seen = { left: 100_000 }) => {
  const total = { files: 0, bytes: 0 }
  for (const item of listDir(folder)) {
    if ((seen.left -= 1) < 0) { total.more = true; break }
    const target = path.join(folder, item.name)
    if (item.isDirectory()) { const inner = sizeOf(target, seen); total.files += inner.files; total.bytes += inner.bytes; if (inner.more) total.more = true } else if (item.isFile()) { total.files += 1; total.bytes += statOf(target)?.size ?? 0 }
  }
  return total
}

module.exports = { identityOf, isObject, listDir, openHandle, problem, readBytes, readEnds, readJson, readText, sizeOf, statOf, versionOf }
