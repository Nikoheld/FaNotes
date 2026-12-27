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
//
// Nothing outside the vault and the profile is ever read. So no function here takes a path: they take a place, which is
// a root (rootOf) and the names below it, and none of those names may be a link. That is looked at before and after a
// file or folder is used. On Linux the system also says which file is really open, so a folder swapped for a link in
// between is noticed too. One gap remains for the lists of folders and for size and time (entriesIn, statOf) everywhere,
// and for files elsewhere: a link put there and taken away again within that moment. Hard links look like any other file.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const { O_RDONLY, O_NOFOLLOW = 0, O_NOATIME = 0, O_NONBLOCK = 0 } = fs.constants
/** Without O_NONBLOCK a pipe with the name of a note would hold the reader for ever. */
const FLAGS = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
const TRIES = 3
const CHUNK = 4 * 1024 * 1024
/** A file changed this recently can change once more without a new time. */
const FRESH_MS = 3000
const DAY = 86_400_000

const problem = (code) => Object.assign(new Error(code), { code })

// ---------------------------------------------------------------- places

class Place {
  constructor(root, abs, parts) { this.root = root; this.abs = abs; this.parts = parts; Object.freeze(this) }

  /** A place below this one: `at('.fanotes/history')`, or one name from a list. */
  at(relative) {
    const parts = String(relative).split('/')
    if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0') || (path.sep === '\\' && /[\\:]/u.test(part)))) throw problem('not-a-place')
    return new Place(this.root, path.join(this.abs, ...parts), [...this.parts, ...parts])
  }
}
/**
 * The folder itself may be reached through links (a home folder on another disk): it is the one the user chose. A place
 * that is not there now stays what it is, and everything below it is missing.
 */
const rootOf = (folder) => {
  let root = path.resolve(folder)
  try { root = fs.realpathSync.native(root) } catch { /* not there */ }
  return new Place(root, root, [])
}

/** Throws when any name from the root to this place is a link. Missing ones are the business of whoever opens it. */
const withoutLinks = (place) => {
  if (!(place instanceof Place)) throw new TypeError('Only a place may be read.')
  let at = place.root
  for (const part of place.parts) {
    at = path.join(at, part)
    const info = fs.lstatSync(at, { throwIfNoEntry: false })
    if (!info) return
    if (info.isSymbolicLink()) throw problem('is-a-link')
  }
}
/** The same for a file that is open, by what the system says it is. */
const reallyInside = (place, fd) => {
  withoutLinks(place)
  if (process.platform !== 'linux') return
  let real
  try { real = fs.readlinkSync(`/proc/self/fd/${fd}`) } catch { return }
  if (real !== place.root && !real.startsWith(place.root === '/' ? '/' : `${place.root}/`)) throw problem('is-a-link')
}

const openSync = (place) => {
  withoutLinks(place)
  // Only the owner may ask for O_NOATIME.
  try { return fs.openSync(place.abs, FLAGS | O_NOATIME) } catch (error) { if (error.code !== 'EPERM' || !O_NOATIME) throw error }
  return fs.openSync(place.abs, FLAGS)
}
/** The same as a FileHandle with its stat, the way fanote-store.cjs opens an archive. */
const openHandle = async (place) => {
  withoutLinks(place)
  const handle = await fsp.open(place.abs, FLAGS | O_NOATIME).catch((error) => { if (error.code !== 'EPERM' || !O_NOATIME) throw error; return fsp.open(place.abs, FLAGS) })
  try {
    reallyInside(place, handle.fd)
    const info = await handle.stat()
    if (!info.isFile()) throw problem('not-a-file')
    return { handle, info }
  } catch (error) { await handle.close().catch(() => {}); throw error }
}

// ---------------------------------------------------------------- what went wrong

/**
 * A file the system does not give out now says nothing about what is in it: another program holds it, or it may not be
 * read. These words are never "damaged", and an answer that holds one is asked for again the next time.
 */
const SYSTEM_WORDS = { EBUSY: 'in-use', EAGAIN: 'in-use', ETXTBSY: 'in-use', EIO: 'disk-error', ELOOP: 'is-a-link', ...(process.platform === 'win32' ? { EPERM: 'in-use', EACCES: 'in-use' } : { EPERM: 'not-allowed', EACCES: 'not-allowed' }) }
const PASSING = new Set([...Object.values(SYSTEM_WORDS), 'cannot-be-read', 'changing', 'gone', 'no-time'])
const wordOf = (error) => {
  const code = typeof error === 'string' ? error : error?.code
  if (typeof code !== 'string') return 'unreadable'
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'gone'
  if (Object.hasOwn(SYSTEM_WORDS, code)) return SYSTEM_WORDS[code]
  return /^E[A-Z0-9]+$/u.test(code) ? 'cannot-be-read' : /^[a-z][a-z0-9-]{0,39}$/u.test(code) ? code : 'unreadable'
}
/** Whether an error is about this moment and not about the file. */
const passing = (word) => PASSING.has(word)
/** Something is there and it cannot be said what: never "there is none". A link is not followed, as in the app, and reported by itself. */
const unknownNow = (word) => passing(word) && word !== 'gone' && word !== 'is-a-link'

// ---------------------------------------------------------------- reading

const identityOf = (info) => `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`
let looks = 0
const seen = new Map()
/**
 * The same for as long as a file is certainly the same. A file changed a moment ago can change again without a new time,
 * so it is new with every look. How long ago that was, only this computer's own clock can say (a network drive has its
 * own, and a time in the future says nothing): what changed within a day has to look the same for three seconds.
 */
const versionOf = (info) => {
  const id = identityOf(info)
  if (Date.now() - info.mtimeMs > DAY) return id
  const at = performance.now()
  if (!seen.has(id)) { if (seen.size > 250_000) seen.clear(); seen.set(id, at) }
  return at - seen.get(id) >= FRESH_MS ? id : `${id}:${looks += 1}`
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
const withFile = (place, work) => {
  const fd = openSync(place)
  try {
    reallyInside(place, fd)
    const info = fs.fstatSync(fd)
    if (!info.isFile()) throw problem('not-a-file')
    return work(fd, info)
  } finally { fs.closeSync(fd) }
}

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
/**
 * While a file is open, Windows refuses to put a new version in its place, and the app gives up on saving after about 2.3 s.
 * So a large file is read there in parts, closed in between for twice as long as it was open. `parts.apart` for tests.
 * `parts.swaps`: a file that is being replaced can be missing for a moment (readJson looks again). `parts.late()`: the time of
 * the call that runs is over, so nothing is waited for any more (reader.cjs).
 */
const parts = { apart: process.platform === 'win32', swaps: process.platform === 'win32', late: () => false }
/**
 * Reads the pieces `[place in the file, length]` that `wanted(size)` names, all of one version, or null when the file changed. The
 * times alone do not say so: a rewrite of the same length within one step of the clock (up to 16 ms on Windows) leaves
 * them as they were, and Windows may note the time only when the writer closes the file. Two readings that are the same show
 * what the file held between them.
 */
const readOnce = (place, max, wanted) => {
  let first = null
  let result = null
  let steps = null
  let next = 0
  const same = (info) => identityOf(info) === identityOf(first)
  const work = (fd, info) => {
    if (!first) {
      if (info.size > max) throw problem('too-large')
      first = info
      const pieces = wanted(info.size)
      result = pieces.map(([, length]) => Buffer.allocUnsafe(length))
      const each = pieces.flatMap(([at, length], index) => Array.from({ length: Math.ceil(length / CHUNK) }, (_, number) => ({ index, from: number * CHUNK, at: at + number * CHUNK, length: Math.min(CHUNK, length - number * CHUNK) })))
      steps = [...each.map((step) => ({ ...step, again: false })), ...each.map((step) => ({ ...step, again: true }))]
    } else if (!same(info)) return false
    for (;;) {
      if (next < steps.length) {
        const { index, from, at, length, again } = steps[next]
        const part = result[index].subarray(from, from + length)
        const bytes = fill(fd, length, at)
        if (bytes.length !== length || (again && !bytes.equals(part))) return false
        if (!again) bytes.copy(part)
        next += 1
      }
      // A small file is read in one go.
      if (next >= steps.length || (parts.apart && steps.length > 2)) return same(fs.fstatSync(fd))
    }
  }
  do {
    const from = performance.now()
    if (!withFile(place, work)) return null
    if (next < steps.length) pause(Math.min(2000, Math.max(2, 2 * (performance.now() - from))))
  } while (next < steps.length)
  return { info: first, pieces: result }
}
const readSteady = (place, max, wanted) => {
  for (let attempt = 1; ; attempt += 1) {
    let found = null
    // Replaced between two parts: the new one is read from its start.
    try { found = readOnce(place, max, wanted) } catch (error) { if (error.code !== 'ENOENT' || attempt === 1) throw error }
    if (found) return found
    if (attempt === TRIES) throw problem('changing')
  }
}

/**
 * The whole file, never a mix of two versions: when it changed while it was read, it is read again. Throws with `code`:
 * `too-large`, `changing`, `not-a-file`, `is-a-link` or the system's.
 */
const readBytes = (place, max) => {
  const { info, pieces: [bytes] } = readSteady(place, max, (size) => [[0, size]])
  return { bytes, info }
}

/** The first and the last bytes of a file of any size, of one version. */
const readEnds = (place, first, last) => {
  const { info, pieces: [head, tail] } = readSteady(place, Infinity, (size) => [[0, Math.min(first, size)], [Math.max(0, size - last), Math.min(last, size)]])
  return { info, head, tail }
}

const readText = (place, max) => readBytes(place, max).bytes.toString('utf8')

/** The looks after the first: together 620 ms, a third of the patience the app has when it replaces a file (fs-retry.cjs). */
const LOOK_AGAIN_MS = [20, 40, 80, 160, 320]
/** A file that stayed locked all that time is not waited for again so soon: a call has little time. */
const LOCKED_MS = 5000
const readBefore = new Set()
const locked = new Map()
/** A folder changed this recently can change once more without a new time. */
const SETTLED_MS = 1000
/** FAT and exFAT (a USB stick) never change the time of a folder for what happens in it, so no list is used for longer. */
const LISTED_MS = 5000
const listed = new Map()
/**
 * The names in the folder of a missing file. A record that never existed is asked for in every call, and on a slow disk a list
 * each time would leave no time for the notes: so a list is used again for as long as the folder has not changed, which it does
 * when a new version is put beside a file. A folder that is not there is not listed at all. `fresh`: never one from before.
 */
const namesIn = (folder, fresh) => {
  const info = statOf(folder)
  if (!info?.isDirectory()) { listed.delete(folder.abs); return [] }
  const id = identityOf(info)
  const known = listed.get(folder.abs)
  if (!fresh && known?.id === id && performance.now() - known.at < LISTED_MS) return known.names
  const settled = Math.abs(Date.now() - info.mtimeMs) > SETTLED_MS
  let names
  try { names = entriesIn(folder).map((item) => item.name) } catch { return [] }
  listed.delete(folder.abs)
  if (listed.size >= 50) listed.clear()
  if (settled) listed.set(folder.abs, { id, names, at: performance.now() })
  return names
}
/**
 * Whether the folder shows that a file is only being replaced: its name is there, or a new version is waiting beside it
 * (`<name>.….tmp`, or `.fanotes-….tmp`). One from long ago was left behind by a crash and says nothing.
 */
const beingReplaced = (place) => {
  const name = place.parts.at(-1)
  const folder = new Place(place.root, path.dirname(place.abs), place.parts.slice(0, -1))
  // A file that was read before is seldom away: its folder is always looked at itself.
  return namesIn(folder, readBefore.has(place.abs)).some((item) => {
    if (item === name) return true
    if (!item.endsWith('.tmp') || !(item.startsWith(`${name}.`) || item.startsWith('.fanotes-'))) return false
    const info = statOf(folder.at(item))
    return !info || Math.abs(Date.now() - info.mtimeMs) < 10_000
  })
}
/**
 * `{ value }`, `{ missing: true }`, or `{ error: word }` for a file that is there and cannot be used. `missing` is only said
 * of a file that is certainly not there. While the app puts a new version in place, Windows has no file of that name for a
 * moment, or refuses to open it: then it is looked for again, and what still cannot be read is `in-use`. A file that was
 * never there costs no wait, and a look into its folder only after that has changed, or every few seconds.
 */
const readJson = (place, max) => {
  let text
  let there = false
  for (let look = 0; text === undefined; look += 1) {
    try {
      text = readText(place, max)
      if (parts.swaps) { readBefore.add(place.abs); locked.delete(place.abs) }
    } catch (error) {
      const word = wordOf(error)
      if (!parts.swaps || (word !== 'gone' && word !== 'in-use')) return word === 'gone' ? { missing: true } : { error: word }
      if (word === 'in-use' || beingReplaced(place)) there = true
      const known = readBefore.has(place.abs)
      const waited = there && performance.now() - (locked.get(place.abs) ?? -Infinity) < LOCKED_MS
      const late = parts.late()
      if ((there || known) && !waited && !late && look < LOOK_AGAIN_MS.length) { pause(LOOK_AGAIN_MS[look]); continue }
      if (there && !waited && !late) locked.set(place.abs, performance.now())
      // No time was left for a calm look at one that was there before: that is not "missing" either.
      if (there || (known && late)) return { error: 'in-use' }
      readBefore.delete(place.abs)
      return { missing: true }
    }
  }
  try { return { value: JSON.parse(text.replace(/^\uFEFF/u, '')) } } catch { return { error: 'damaged' } }
}

/** What is in a folder. Throws with the system's code, or `is-a-link`. */
const entriesIn = (place) => {
  withoutLinks(place)
  const entries = fs.readdirSync(place.abs, { withFileTypes: true })
  withoutLinks(place)
  return entries
}
const listDir = (place) => { try { return entriesIn(place) } catch (error) { if (error instanceof TypeError) throw error; return [] } }
const statOf = (place) => { try { withoutLinks(place); return fs.lstatSync(place.abs) } catch (error) { if (error instanceof TypeError) throw error; return null } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Files and bytes below a folder; `more` when `late()` or the number of files ended it. */
const sizeOf = (place, late = () => false, limit = { left: 100_000 }) => {
  const total = { files: 0, bytes: 0 }
  for (const item of listDir(place)) {
    if ((limit.left -= 1) < 0 || late()) { total.more = true; break }
    let target
    try { target = place.at(item.name) } catch { continue }
    if (item.isDirectory()) { const inner = sizeOf(target, late, limit); total.files += inner.files; total.bytes += inner.bytes; if (inner.more) total.more = true } else if (item.isFile()) { total.files += 1; total.bytes += statOf(target)?.size ?? 0 }
  }
  return total
}

module.exports = { entriesIn, identityOf, isObject, listDir, openHandle, parts, passing, problem, readBytes, readEnds, readJson, readText, rootOf, sizeOf, statOf, unknownNow, versionOf, wordOf }
