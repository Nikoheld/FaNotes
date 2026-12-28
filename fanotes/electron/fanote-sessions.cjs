'use strict'

// Working copies of open .fanote notes (docs/FANOTE_FORMAT.md section 7). Editors read and write plain files in
// `<workRoot>/<sessionId>/entries/`, outside the vault, so the vault watcher and sync never see half-written state.
// The archive is written ("packed") after an idle pause, at least every few minutes while editing, before the
// note is renamed, moved, trashed or shared, and on quit. Every pack is atomic and verified (fanote-store.cjs),
// keeps the replaced archive as a thin history snapshot, and merges entry-wise when the archive changed on disk
// meanwhile (sync pulled a newer version); what cannot be merged is kept as a conflict copy. Nothing is dropped.
//
// Layout of a session directory:
//   session.json   { v, archivePath, archiveSha256, baseEntries, manifest, fileState, unpacked, pending, dirty, ... }
//   entries/       the note's entries as plain files (zip names, validated by the format core)
//   base/          small entries as last opened or packed: the merge base
//
// A working copy is never deleted in place. A new extraction is written to `<workRoot>/.staging/` and renamed over the
// session directory; a discarded one is renamed to `<workRoot>/.trash/` first and deleted there (with retries for
// Windows EBUSY/EPERM). If even the rename fails, session.json is renamed to session.dropped.json before anything is
// deleted, so a half-deleted copy is never taken for an edit. Leftovers in both folders are swept at the next start.
// A working copy that cannot be recovered is never deleted: it is moved to `<workRoot>/kept/`.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')
const store = require('./fanote-store.cjs')
const { isAnotherNote, madeAtAnotherTime } = store.core
const { DEFAULT_DELAYS_MS, retryWhileBusy } = require('./fs-retry.cjs')
const { ENTRY } = require('./fanote-layout.cjs')
const { staleNoteError } = require('./note-save-guard.cjs')
const { judgeEntry, judgeOlderEntry, replacedSince } = require('./fanote-damage.cjs')

const { core } = store
const zipPool = require('./fanote-zip-pool.cjs')

const SESSION_VERSION = 1
// What the archive writer demands per kind (fanote-core): a note without it cannot be packed, so nobody removed it.
const REQUIRED_ENTRIES = Object.freeze({ markdown: [ENTRY.noteMd], famd: [ENTRY.noteFamd], pdf: [ENTRY.documentPdf], story: [ENTRY.storyJson] })
const BASE_MAX_BYTES = 8 * 1024 * 1024
const LARGE_STORED_BYTES = 32 * 1024 * 1024
// A PDF or picture from this size on that did not change is copied from the old archive to the new one, piece by piece.
const COPY_STORED_BYTES = 1024 * 1024
// How often one pack starts again when another program replaces the archive while it is being written.
const PACK_ATTEMPTS = 3
/** How often the window is told again that another note waits for it. */
const REPLACED_AGAIN_MS = 5000
/** Packs after which the window does not go on with the note: another note is taken without waiting for it. */
const WITHOUT_WINDOW = new Set(['quit', 'vault-switch', 'recovery'])

const DEFAULT_TIMINGS = Object.freeze({
  tickMs: 2_000,
  // The file in the folder follows "Saved" this soon after the last edit (it was 10 s while a pack still blocked the window).
  idleMs: 4_000,
  idleLargeMs: 60_000,
  maxDirtyMs: 2 * 60_000,
  maxDirtyLargeMs: 10 * 60_000,
  closeCleanAfterMs: 10 * 60_000,
  maxCleanSessions: 16,
  previewIdleMs: 5 * 60_000,
  previewRetryMs: 5 * 60_000,
  // After this long a preview gives its place to the next note; the renderer itself gives up after 30 s.
  previewLimitMs: 90_000,
  // A session whose idle work takes longer (a stalled network share) no longer holds up the other notes.
  sessionTickMs: 30_000,
  // How rarely session.json is rewritten while a copy that is already dirty keeps changing.
  persistEditsMs: 5_000,
})

const TRASH_DIR = '.trash'
const STAGING_DIR = '.staging'
const KEPT_DIR = 'kept'
const RECORD = 'session.json'
const DROPPED_RECORD = 'session.dropped.json'
// Our own temp files (`.fanotes-<pid>.<hex>.tmp`, as atomicWrite in main.cjs and fanote-store.cjs name them).
const OWN_TEMP_FILE = /^\.fanotes-\d+\.[0-9a-f]+\.tmp$/u
const ownTempName = () => `.fanotes-${process.pid}.${crypto.randomBytes(10).toString('hex')}.tmp`

/** Entries holding famd text: page statistics and timestamps inside them are no edit (see `famdLogicalText`). */
const LOGICAL_ENTRIES = new Set([ENTRY.noteFamd, ENTRY.sidePages])
/**
 * True when two versions of an entry are the same note: equal bytes, or famd text that differs only in statistics and
 * timestamps. Handwriting is read in the archive worker: a full page took 200 to 400 ms, and the window got no pen points meanwhile.
 */
const sameLogically = async (name, a, b) => {
  if (a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0) return true
  if (!LOGICAL_ENTRIES.has(name)) return false
  return zipPool.sameFamdNote(a, b).catch(() => false)
}

const sha256 = core.sha256Hex
/** Of an entry; one that stays in its file brings its own. */
const hashOf = async (data) => (core.isStoredSource(data) ? data.sha256 : sha256(data))
/** Instead of the bytes of a rendered preview: the document of a PDF note without marks is its own preview. */
const PREVIEW_IS_DOCUMENT = 'document'
/** SHA-256 of every entry, `name -> hex`. */
const hashesOf = async (entries) => {
  const result = new Map()
  for (const [name, data] of entries) result.set(name, await hashOf(data))
  return result
}
const toUint8 = (buffer) => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
const PLATFORM_CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin'
/**
 * The key of a path: resolved, and on a case-insensitive file system also NFC-normalised and lower-cased, so
 * `C:\Notes\X.fanote` and `c:\notes\x.fanote` are one note with one working copy.
 */
const canonicalPath = (target, caseInsensitive = false) => {
  const resolved = path.resolve(target)
  return caseInsensitive ? resolved.normalize('NFC').toLowerCase() : resolved
}
const sessionIdFor = (archivePath, caseInsensitive = false) => crypto.createHash('sha1').update(canonicalPath(archivePath, caseInsensitive)).digest('hex').slice(0, 24)

const swapCase = (text) => [...text].map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase())).join('')
/**
 * Whether the file system holding `directory` ignores case: the directory is looked up again with the case of its
 * name swapped and compared by device and inode. Falls back to the platform default when no name has letters or the
 * directory does not exist.
 */
const probeCaseInsensitive = (directory, fallback = PLATFORM_CASE_INSENSITIVE) => {
  let current = path.resolve(directory)
  for (;;) {
    const name = path.basename(current)
    const swapped = swapCase(name)
    if (name && swapped !== name) {
      try {
        const original = fs.statSync(current)
        let variant
        try {
          variant = fs.statSync(path.join(path.dirname(current), swapped))
        } catch (error) {
          if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false
          return fallback
        }
        return original.dev === variant.dev && original.ino === variant.ino
      } catch {
        return fallback
      }
    }
    const parent = path.dirname(current)
    if (parent === current) return fallback
    current = parent
  }
}

const exists = (target) => fsp.lstat(target).then(() => true, () => false)

// Windows keeps files busy (virus scanner, indexer, an editor still closing its handle): such failures are retried
// (fs-retry.cjs; tests set `platform` to exercise the retries on Linux).
const RETRY = { platform: process.platform, delays: DEFAULT_DELAYS_MS }
const withRetry = (operation) => retryWhileBusy(operation, { platform: RETRY.platform, delays: RETRY.delays })
// `.trash/` and `.staging/` go once empty (a concurrent user makes them again: despiteRemoval).
const removeIfEmpty = (directory) => fsp.rmdir(directory).catch(() => {})
/**
 * `operation` makes one of these two folders and puts something into it. Another note that is cleared away at the same time can
 * remove the folder while it is still empty (each note has a lock of its own), even within `mkdir` with `recursive`, which finds it,
 * looks at it once more and then says ENOENT. Then again, as long as `wanted()`.
 */
const despiteRemoval = async (operation, wanted = async () => true) => {
  for (let attempt = 1; ; attempt += 1) {
    try { return await operation() } catch (error) {
      if (error?.code !== 'ENOENT' || attempt === 20 || !await wanted()) throw error
    }
  }
}
const removeTree = (target) => withRetry(() => fsp.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }))
const renameWithRetry = (from, to) => withRetry(() => fsp.rename(from, to))

const keptError = (detail) => Object.assign(
  new Error('Die Arbeitskopie dieser Notiz konnte nicht geprüft werden und bleibt erhalten. Bitte die Notiz später erneut öffnen.'),
  { code: 'fanote-working-copy-kept', detail },
)

/** Resolves an entry name below `directory`; refuses anything the format core would refuse or that escapes. */
const entryTarget = (directory, name) => {
  core.assertEntryName(name)
  const target = path.resolve(directory, ...name.split('/'))
  const relative = path.relative(directory, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new core.FanoteError('bad-entry-name', `Entry ${name} leaves the working copy`)
  return target
}

const writeNewFile = async (target, data, { sync = false } = {}) => {
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  const handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try {
    await handle.writeFile(data)
    if (sync) await handle.sync()
  } finally {
    await handle.close()
  }
}

/** replacedSince for a file of the running app, where no power cut can have changed its size. */
const writtenSince = (stamp, file) => !file || file.size !== stamp.size || replacedSince(stamp, file)

/** Puts `data` at `target` through a synced temp file: a crash or a power cut leaves the old file or the new one. */
const writeDurable = async (target, data) => {
  const temporary = path.join(path.dirname(target), ownTempName())
  try {
    await writeNewFile(temporary, data, { sync: true })
    await renameWithRetry(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

const writeJsonAtomic = async (target, value) => {
  const temporary = path.join(path.dirname(target), ownTempName())
  const handle = await fsp.open(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await renameWithRetry(temporary, target)
}

/** Every regular file below `directory` as zip names (`a/b.json`), with size, mtime and inode. */
const walkFiles = async (directory) => {
  const result = new Map()
  const visit = async (dir, prefix) => {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name)
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) await visit(absolute, name)
      else if (entry.isFile()) {
        // Our own temp files of an atomic write in progress are not entries; any other `.tmp` file is.
        if (OWN_TEMP_FILE.test(entry.name)) continue
        const info = await fsp.lstat(absolute).catch(() => null)
        if (info?.isFile()) result.set(name, { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino })
      }
    }
  }
  await visit(directory, '')
  return result
}

const asStateMap = (value) => (value instanceof Map ? value : new Map(Object.entries(value || {})))

const sameFileState = (leftValue, rightValue) => {
  const left = asStateMap(leftValue)
  const right = asStateMap(rightValue)
  if (left.size !== right.size) return false
  for (const [name, a] of left) {
    const b = right.get(name)
    if (!b || a.size !== b.size || a.mtimeMs !== b.mtimeMs || a.ino !== b.ino) return false
  }
  return true
}

const fileStateObject = (map) => Object.fromEntries([...map].map(([name, value]) => [name, value]))

const conflictStamp = (at) => {
  const pad = (value) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}`
}

const cleanDeviceName = (name) => String(name || 'Gerät').replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40) || 'Gerät'

/** `A/X.fanote` -> `A/X (Konflikt <device> <date>).fanote`, the same pattern the sync engine uses. */
const conflictCopyPath = (archivePath, deviceName, at = new Date()) => {
  const directory = path.dirname(archivePath)
  const stem = path.basename(archivePath, path.extname(archivePath))
  return path.join(directory, `${stem} (Konflikt ${cleanDeviceName(deviceName)} ${conflictStamp(at)})${path.extname(archivePath)}`)
}

const archiveIsLarge = (entries) => {
  let stored = 0
  for (const [name, data] of entries) if (core.isStoredByName(name)) stored += data.length ?? data.size ?? 0
  return stored > LARGE_STORED_BYTES
}

/** Packs that run while a note is being edited cut history snapshots at most every 10 min; any other pack (close, quit, vault switch, show contents, structure change, recovery) always keeps the version it replaces if it is new. */
const PACED_PACK_REASONS = new Set(['idle', 'sync', 'preview'])

class FanoteSessions {
  /**
   * @param {object} options
   * @param {string} options.workRoot  directory for this vault's sessions (outside the vault)
   * @param {string} options.appVersion
   * @param {string} [options.deviceName]
   * @param {(info: object) => void} [options.onPacked]  after an archive was written (notify sync, watcher)
   * @param {(info: object) => void} [options.onReloaded]  after a working copy was replaced from disk
   * @param {(info: object) => void} [options.onConflict]  after a conflict copy was written
   * @param {(session: object, contentHash: string) => Promise<Uint8Array|null>} [options.renderPreview]
   * @param {(archivePath: string, name: string, sha256: string) => Promise<Uint8Array|null>} [options.findLost] a part of the
   *   note that is missing in its file, from a kept version
   * @param {(archivePath: string, previousBytes: Uint8Array, manifest: object) => Promise<void>} [options.snapshotPrevious]
   * @param {(archivePath: string) => boolean} [options.isOpenInWindow]  a tab of the window shows this note
   * @param {(info: object) => void} [options.onReplaced]  another note took the place of an open one (see waitsForWindow)
   * @param {() => number | null} [options.windowCall]  the running number of the window's call this code runs for
   * @param {(archivePath: string) => boolean} [options.isList]  the task list or the calendar (see replacedByAnother)
   * @param {(archivePath: string) => Promise<string[]>} [options.recordedDates]  the dates the sync knows this note by
   * @param {(message: string, detail?: object) => void} [options.log]
   */
  constructor(options) {
    this.workRoot = options.workRoot
    this.appVersion = options.appVersion
    this.deviceName = options.deviceName || os.hostname()
    this.onPacked = options.onPacked || (() => {})
    this.onReloaded = options.onReloaded || (() => {})
    this.onConflict = options.onConflict || (() => {})
    this.isOpenInWindow = typeof options.isOpenInWindow === 'function' ? options.isOpenInWindow : () => false
    this.onReplaced = options.onReplaced || (() => {})
    this.windowCall = typeof options.windowCall === 'function' ? options.windowCall : () => null
    this.renderPreview = options.renderPreview || null
    this.snapshotPrevious = options.snapshotPrevious || null
    this.findLost = options.findLost || null
    this.copyStoredBytes = options.copyStoredBytes ?? COPY_STORED_BYTES
    /** Notes written since their last history snapshot because of the pace (see PACED_PACK_REASONS). */
    this.pacedSkips = new Set()
    this.prepareEntries = options.prepareEntries || null
    this.isList = options.isList || (() => false)
    this.recordedDates = options.recordedDates || (async () => [])
    this.log = options.log || (() => {})
    this.now = options.now || (() => Date.now())
    this.timings = { ...DEFAULT_TIMINGS, ...(options.timings || {}) }
    this.serializeWrite = typeof options.serializeWrite === 'function' ? options.serializeWrite : (_archivePath, operation) => operation()
    this.caseInsensitive = typeof options.caseInsensitive === 'boolean' ? options.caseInsensitive : PLATFORM_CASE_INSENSITIVE
    this.sessions = new Map()
    this.locks = new Map()
    this.tickStuck = new Set()
    /** The preview being made (one at a time, `{ session }`), and that work. */
    this.previewOf = null
    this.previewWork = null
    /** Sessions whose preview was started and has not come back, also after its time was up. */
    this.previewStuck = new Set()
    this.staging = new Set()
    this.timer = null
    this.stopped = false
  }

  start() {
    if (this.timer || this.stopped) return
    this.timer = setInterval(() => { void this.tick() }, this.timings.tickMs)
    this.timer.unref?.()
  }

  stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** The map and lock key of an archive path (case-folded on a case-insensitive file system). */
  keyOf(archivePath) {
    return canonicalPath(archivePath, this.caseInsensitive)
  }

  /** Serialises every operation on one archive (open, pack, reload, close, recovery). */
  withLock(archivePath, operation) {
    const key = this.keyOf(archivePath)
    const previous = this.locks.get(key) || Promise.resolve()
    const next = previous.catch(() => {}).then(operation)
    const tail = next.catch(() => {})
    this.locks.set(key, tail)
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key) })
    return next
  }

  sessionDir(archivePath) {
    return path.join(this.workRoot, sessionIdFor(archivePath, this.caseInsensitive))
  }

  /** The session of an archive, also one that crash recovery is packing right now. */
  get(archivePath) {
    return this.sessions.get(this.keyOf(archivePath)) || null
  }

  /** The open sessions (not those that crash recovery is still packing). */
  list() {
    return [...this.sessions.values()].filter((session) => !session.recovering)
  }

  /**
   * Two spellings that fold to the same key must be the same file; otherwise (a name that only a Unicode case rule
   * tells apart) the note is refused rather than shown with another note's working copy.
   */
  async assertSameFile(sessionPath, requestedPath) {
    if (path.resolve(sessionPath) === path.resolve(requestedPath)) return
    const [left, right] = await Promise.all([fsp.stat(sessionPath).catch(() => null), fsp.stat(requestedPath).catch(() => null)])
    if (!left && !right) return
    if (left && right && left.dev === right.dev && left.ino === right.ino) return
    throw Object.assign(new Error('Eine andere Notiz mit fast gleichem Namen ist bereits geöffnet.'), { code: 'fanote-path-ambiguous' })
  }

  /** The open session of the archive, or a new one (after crash recovery of a leftover directory). */
  open(archivePath, { readOnlyOk = false } = {}) {
    const resolved = path.resolve(archivePath)
    const existing = this.get(resolved)
    if (existing && !existing.recovering && existing.archivePath === resolved) {
      existing.lastAccessAt = this.now()
      return Promise.resolve(existing)
    }
    return this.withLock(resolved, async () => {
      const again = this.get(resolved)
      if (again && !again.recovering) {
        await this.assertSameFile(again.archivePath, resolved)
        again.lastAccessAt = this.now()
        return again
      }
      const directory = this.sessionDir(resolved)
      await this.adoptLegacyDirectory(resolved)
      if (await exists(path.join(directory, RECORD))) {
        // A session left by a crash or an unclean quit: recover it before opening the note again (7.5). A working
        // copy that could not be packed (archive locked or unreadable, disk full) is opened as it is, still dirty.
        let recovered
        try {
          recovered = await this.recoverDirectoryLocked(directory, { adopt: true })
        } catch (error) {
          this.log('fanote: working copy could not be checked; kept, note not opened', { archivePath: resolved, error: String(error?.message || error) })
          throw keptError(String(error?.message || error))
        }
        if (recovered.session) {
          this.start()
          // The recovered copy may belong to another file whose name folds to the same key (Kelvin sign K and k):
          // it stays that note's open session, but is not shown for this one.
          await this.assertSameFile(recovered.session.archivePath, resolved)
          return recovered.session
        }
      }
      if (await exists(directory)) await this.clearLeftover(directory)
      const session = await this.extract(resolved, { readOnlyOk })
      this.sessions.set(this.keyOf(resolved), session)
      this.start()
      return session
    })
  }

  /**
   * A directory still at a session's place after recovery: a copy dropped half-way (session.dropped.json) is removed;
   * anything else (an unreadable session.json, a copy of another archive) is moved to `kept/`, never deleted.
   */
  async clearLeftover(directory) {
    if (!(await exists(path.join(directory, RECORD))) && await exists(path.join(directory, DROPPED_RECORD))) {
      await this.discardDirectory(directory)
      if (!(await exists(directory))) return
    }
    const target = path.join(this.workRoot, KEPT_DIR, `${path.basename(directory)}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`)
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await renameWithRetry(directory, target)
    } catch (error) {
      this.log('fanote: leftover working copy could not be moved aside; note not opened', { directory, error: String(error?.message || error) })
      throw keptError(String(error?.message || error))
    }
    this.log('fanote: unreadable working copy moved aside for inspection', { directory, keptAt: target })
  }

  /**
   * Older versions keyed working copies by the path as typed. On a case-insensitive file system that directory is
   * renamed to the case-folded key (if that one is free), so it is recovered before the note opens.
   */
  async adoptLegacyDirectory(archivePath) {
    if (!this.caseInsensitive) return
    const legacy = path.join(this.workRoot, sessionIdFor(archivePath, false))
    const directory = this.sessionDir(archivePath)
    if (legacy === directory || !(await exists(path.join(legacy, RECORD))) || await exists(directory)) return
    await renameWithRetry(legacy, directory).catch((error) => this.log('fanote: legacy working copy could not be renamed', { legacy, error: String(error?.message || error) }))
  }

  /** Moves a directory into `.trash/` (one rename, so it disappears from its place at once). */
  async moveToTrash(directory) {
    const target = path.join(this.workRoot, TRASH_DIR, `${path.basename(directory)}-${crypto.randomBytes(6).toString('hex')}`)
    await despiteRemoval(async () => {
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await renameWithRetry(directory, target)
    }, () => exists(directory))
    return target
  }

  /**
   * Removes a working copy that is clean (its content is in the archive). It is first renamed into `.trash/`; when
   * that fails, session.json is renamed to session.dropped.json before anything is deleted. A partly failed delete
   * therefore never leaves a session.json next to missing entries, which a later pack would take as deletions.
   */
  async discardDirectory(directory) {
    let trash
    try {
      trash = await this.moveToTrash(directory)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      await renameWithRetry(path.join(directory, RECORD), path.join(directory, DROPPED_RECORD)).catch((renameError) => {
        if (renameError?.code !== 'ENOENT') throw renameError
      })
      await removeTree(directory).catch((removeError) => this.log('fanote: removing a dropped working copy failed; removed at the next start', { directory, error: String(removeError?.message || removeError) }))
      return
    }
    await removeTree(trash).catch((error) => this.log('fanote: removing a discarded working copy failed; removed at the next start', { directory: trash, error: String(error?.message || error) }))
    await removeIfEmpty(path.dirname(trash))
  }

  /** Deletes what `.trash/` or `.staging/` hold (best effort; never touches an extraction in progress). */
  async sweep(directory, active = null) {
    const names = await fsp.readdir(directory).catch(() => [])
    for (const name of names) {
      const target = path.join(directory, name)
      if (active?.has(target)) continue
      await removeTree(target).catch((error) => this.log('fanote: sweeping a leftover failed', { target, error: String(error?.message || error) }))
    }
    await removeIfEmpty(directory)
  }

  /**
   * Extracts the archive into a fresh directory below `.staging/` and renames it into the session's place. The
   * working copy it replaces (`replacing`, a clean session reloading) is renamed away first and only deleted after the
   * swap; if the swap fails it is put back. A directory at the session's place is never overwritten otherwise.
   */
  async extract(archivePath, { readOnlyOk = false, replacing = null, expectedState = null } = {}) {
    const { archive, sha256: archiveSha256, info: archiveInfo } = await store.readFanoteFile(archivePath)
    if (archive.readOnly && !readOnlyOk) throw Object.assign(new Error('Diese Notiz braucht eine neuere FaNotes-Version.'), { code: 'fanote-read-only' })
    const directory = this.sessionDir(archivePath)
    const staging = path.join(this.workRoot, STAGING_DIR, `${path.basename(directory)}-${crypto.randomBytes(6).toString('hex')}`)
    this.staging.add(staging)
    try {
      const stagedEntries = path.join(staging, 'entries')
      const stagedBase = path.join(staging, 'base')
      await despiteRemoval(() => fsp.mkdir(stagedEntries, { recursive: true, mode: 0o700 }))
      await fsp.mkdir(stagedBase, { recursive: true, mode: 0o700 })
      const baseEntries = {}
      for (const name of archive.names) {
        const data = await archive.read(name)
        baseEntries[name] = await sha256(data)
        await writeNewFile(entryTarget(stagedEntries, name), data)
        if (data.length <= BASE_MAX_BYTES && name !== ENTRY.preview) await writeNewFile(entryTarget(stagedBase, name), data)
      }
      // A rename keeps size, mtime and inode of every file, so the state taken here holds after the swap.
      const fileState = await walkFiles(stagedEntries)
      const manifest = archive.manifest
      const lost = store.lostEntries(archive)
      if (lost.length) this.log('fanote: parts of a note are missing in its file; it is not written until it is edited', { archivePath, lost })
      const session = {
        v: SESSION_VERSION,
        id: path.basename(directory),
        directory,
        entriesDir: path.join(directory, 'entries'),
        baseDir: path.join(directory, 'base'),
        archivePath,
        archiveSha256,
        archiveIdentity: store.fileIdentity(archiveInfo),
        kind: archive.kind,
        readOnly: archive.readOnly,
        manifest: {
          kind: manifest.kind,
          title: manifest.title,
          created: manifest.created,
          modified: manifest.modified,
          contentHash: manifest.contentHash,
          previewSource: manifest.preview?.source ?? null,
          legacyExtension: manifest.legacyExtension,
          unknownKeys: archive.unknownKeys,
        },
        // A hand edit inside an archive tool (hash-mismatch warnings) is taken as the content: pack once to fix it. Not when a
        // part of the note is missing (`lost`): the list is the only trace of it, and looking at a note does not take that away.
        needsRewrite: archive.warnings.length > 0 && !lost.length,
        incomplete: lost.length > 0,
        baseEntries,
        fileState: fileStateObject(fileState),
        // The files as unpacked, not synced: the only ones a power cut can damage (repairLeftover).
        unpacked: fileStateObject(fileState),
        dirty: false,
        conflictSaved: null,
        firstDirtyAt: 0,
        lastEditAt: 0,
        lastPackAt: 0,
        lastPreviewAttemptAt: 0,
        openedAt: this.now(),
        lastAccessAt: this.now(),
        large: archiveIsLarge(new Map(archive.names.map((name) => [name, { size: archive.directory.byName.get(name).size }]))),
      }
      await this.persist(session, staging)
      let retired = null
      if (await exists(directory)) {
        if (!replacing || replacing.directory !== directory) throw keptError('a working copy is in the way')
        retired = await this.moveToTrash(directory)
        // An edit saved while we extracted (after the caller found the copy clean) is never thrown away: the old
        // copy goes back, the caller marks the session dirty and the next pack merges.
        const now = await walkFiles(path.join(retired, 'entries'))
        if (!sameFileState(now, expectedState ?? replacing.fileState)) {
          await this.putBack(retired, directory)
          throw Object.assign(new Error('The working copy changed while it was being reloaded.'), { code: 'fanote-working-copy-changed' })
        }
      }
      try {
        await renameWithRetry(staging, directory)
      } catch (error) {
        if (retired) await this.putBack(retired, directory)
        throw error
      }
      if (retired) {
        await removeTree(retired).catch((error) => this.log('fanote: removing a replaced working copy failed; removed at the next start', { directory: retired, error: String(error?.message || error) }))
        await removeIfEmpty(path.dirname(retired))
      }
      return session
    } catch (error) {
      await removeTree(staging).catch(() => {})
      throw error
    } finally {
      this.staging.delete(staging)
      if (!this.staging.size) await removeIfEmpty(path.dirname(staging))
    }
  }

  /**
   * Moves a retired working copy back into place. If its place is taken meanwhile, it goes to `kept/` instead of
   * staying in `.trash/` (which is swept): a working copy that may hold edits is never deleted.
   */
  async putBack(retired, directory) {
    try {
      await renameWithRetry(retired, directory)
    } catch (error) {
      const target = path.join(this.workRoot, KEPT_DIR, `${path.basename(directory)}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`)
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 }).catch(() => {})
      await renameWithRetry(retired, target).catch(() => {})
      this.log('fanote: the previous working copy could not be put back; kept for inspection', { directory, keptAt: target, error: String(error?.message || error) })
    }
  }

  /**
   * Writes session.json. One write after the other, each with the session as it is then: two at once could leave the
   * older record on the disk.
   */
  persist(session, directory = session.directory) {
    const writing = (session.writing ?? Promise.resolve()).catch(() => {}).then(async () => {
      const due = session.recordDue
      session.recordDue = false
      try {
        await this.writeRecord(session, directory)
      } catch (error) {
        session.recordDue = due || session.recordDue
        throw error
      }
    })
    session.writing = writing
    writing.catch(() => {})
    return writing
  }

  /** Waits until everything that must not be lost with the app (`recordDue`) is in session.json, whoever noticed it. */
  async recorded(session) {
    await session.writing?.catch(() => {})
    if (session.recordDue) await this.persist(session).catch(() => {})
  }

  async writeRecord(session, directory) {
    const record = {
      v: SESSION_VERSION,
      archivePath: session.archivePath,
      archiveSha256: session.archiveSha256,
      baseEntries: session.baseEntries,
      manifest: session.manifest,
      fileState: session.fileState,
      unpacked: session.unpacked,
      pending: session.pending ?? null,
      dirty: session.dirty,
      conflictSaved: session.conflictSaved ?? null,
      openedAt: session.openedAt,
      lastEditAt: session.lastEditAt,
      lastPackAt: session.lastPackAt,
    }
    // The same record again (a pack that found nothing new, a sync pass over every open copy) is not written twice.
    const text = JSON.stringify(record)
    if (directory === session.directory && session.persistedText === text && this.now() - (session.persistedAt ?? 0) < 30_000) return
    await writeJsonAtomic(path.join(directory, RECORD), record)
    if (directory === session.directory) {
      session.persistedText = text
      session.persistedAt = this.now()
    }
  }

  /** Absolute path of an entry in the working copy (the file may not exist yet). */
  entryPath(session, name) {
    session.lastAccessAt = this.now()
    return name ? entryTarget(session.entriesDir, name) : session.entriesDir
  }

  /** Notes a change in the working copy. Called after editor writes; the tick also finds changes by itself. */
  async refreshDirty(session) {
    const state = await walkFiles(session.entriesDir)
    // Saved or removed: no power cut can damage it any more, and it is never judged by what was unpacked. That is
    // written down at once (once for every file). saveEntry and removeEntry already did so; this catches every other
    // writer, also when a pack that just ended took the change into the file state.
    this.forgetUnpacked(session, (name, stamp) => writtenSince(stamp, state.get(name)))
    if (sameFileState(state, session.fileState)) {
      await this.recorded(session)
      return session.dirty
    }
    if (!session.dirty) {
      session.dirty = true
      session.firstDirtyAt = this.now()
      session.recordDue = true
    }
    session.lastEditAt = this.now()
    session.fileState = fileStateObject(state)
    // Only the change from clean to dirty has to reach the disk at once (a crash then finds the unpacked edits). Further
    // edits of a copy that is already marked dirty only move the file state, which a restart recomputes: they are
    // written at most every few seconds instead of with every autosave (an fsync'd write per keystroke burst).
    if (this.now() - (session.persistedAt ?? 0) < this.timings.persistEditsMs) await this.recorded(session)
    else await this.persist(session).catch(() => {})
    return true
  }

  /** Drops the stamps of unpacked files that `gone(name, stamp)` picks; true when there were any. */
  forgetUnpacked(session, gone) {
    const names = Object.entries(session.unpacked ?? {}).filter(([name, stamp]) => gone(name, stamp)).map(([name]) => name)
    if (!names.length) return false
    session.unpacked = { ...session.unpacked }
    for (const name of names) delete session.unpacked[name]
    session.recordDue = true
    return true
  }

  /**
   * Saves the entry `name` through `operation`, which syncs what it writes. Its stamp goes right after that, not by what
   * the clock or the inode say later, and not before: until the file is synced a power cut can still damage it.
   * `statisticsOnly`: the save moves page statistics on, nobody edited the note. A copy that holds edits keeps the time of
   * the last one: they are packed for the next sync as if this save had not been (a stroke waited 12 s longer).
   */
  async saveEntry(archivePath, name, operation, { statisticsOnly = false } = {}) {
    const held = statisticsOnly ? this.get(archivePath) : null
    const edits = held?.dirty ? { first: held.firstDirtyAt, last: held.lastEditAt } : null
    const call = this.windowCall()
    const result = await this.withLock(archivePath, async () => {
      this.refuseLateSave(archivePath, call)
      const written = await operation()
      const session = this.get(archivePath)
      if (session) {
        this.forgetUnpacked(session, (entry) => entry === name)
        await this.recorded(session)
      }
      return written
    })
    await this.markEdited(archivePath).catch(() => {})
    // Not when the copy was packed or opened anew meanwhile: `edits` are in the archive then.
    if (edits && this.get(archivePath) === held && held.dirty && held.firstDirtyAt === edits.first) held.lastEditAt = edits.last
    return result
  }

  /** The working copy as it is now as a conflict copy beside the archive, while its entry `name` still has the text `expected`. */
  keepVersion(archivePath, name, expected) {
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      const { entries } = session ? await this.readWorkingCopy(session) : { entries: new Map() }
      if (!entries.has(name) || Buffer.from(entries.get(name)).toString('utf8') !== expected) throw staleNoteError(archivePath)
      return this.writeConflictCopy(session, entries)
    })
  }

  /**
   * Removes the entry `name` through `operation`. The removal is written down first: at the next start a file that is
   * missing without it was lost in a power cut and comes back.
   */
  removeEntry(archivePath, name, operation) {
    const call = this.windowCall()
    return this.withLock(archivePath, async () => {
      this.refuseLateSave(archivePath, call)
      const session = this.get(archivePath)
      if (session) {
        this.forgetUnpacked(session, (entry) => entry === name)
        await this.recorded(session)
      }
      try {
        return await operation()
      } finally {
        if (session && this.get(archivePath) === session) await this.refreshDirty(session).catch(() => {})
      }
    })
  }

  markEdited(archivePath) {
    const session = this.get(archivePath)
    if (!session) return Promise.resolve(false)
    return this.refreshDirty(session)
  }

  /** Reads the working copy: entry name -> bytes, plus the file state it was read at. */
  async readWorkingCopy(session, known = null) {
    const state = await walkFiles(session.entriesDir)
    const entries = new Map()
    for (const name of [...state.keys()].sort(core.compareEntryNames)) {
      try { core.assertEntryName(name) } catch { continue }
      const stored = known && this.storedUnchanged(session, known, name, state.get(name))
      if (stored) {
        entries.set(name, stored)
        continue
      }
      entries.set(name, toUint8(await fsp.readFile(entryTarget(session.entriesDir, name))))
    }
    return { entries, state }
  }

  /**
   * What `store.readFanoteFile` would answer, without reading it, when the archive on disk is the one this session read or
   * wrote last (size, time and inode) and an entry in it is big enough to be copied. Else null: everything is read.
   */
  async knownArchive(session) {
    if (session.needsRewrite || session.incomplete || !session.archiveIdentity || !session.unpacked) return null
    if (!Object.entries(session.unpacked).some(([name, file]) => core.isStoredByName(name) && file.size >= this.copyStoredBytes)) return null
    const known = await store.outlineOfKnown(session.archivePath, { identity: session.archiveIdentity, sha256: session.archiveSha256 }).catch(() => null)
    if (!known || known.archive.manifest.contentHash !== session.manifest.contentHash) return null
    return known.archive.directory.entries.some((entry) => core.isStoredByName(entry.name) && entry.size >= this.copyStoredBytes) ? known : null
  }

  /** The archive's own entry in place of a file of the working copy that is still exactly as it was unpacked from it. */
  storedUnchanged(session, known, name, stamp) {
    const unpacked = session.unpacked[name]
    const entry = known.archive.directory.entries.find((item) => item.name === name)
    const record = known.archive.manifest.entries[name]
    if (!unpacked || !entry || !record || entry.method !== 0 || !core.isStoredByName(name) || entry.size < this.copyStoredBytes || entry.size !== stamp.size) return null
    if (!sameFileState(new Map([[name, stamp]]), new Map([[name, unpacked]]))) return null
    if (name !== ENTRY.preview && session.baseEntries[name] !== record.sha256) return null
    return { stored: true, length: entry.size, crc32: entry.crc32, sha256: record.sha256, from: name }
  }

  async readBase(session) {
    const base = new Map()
    for (const name of Object.keys(session.baseEntries)) {
      const data = await fsp.readFile(entryTarget(session.baseDir, name)).catch(() => null)
      if (data) base.set(name, toUint8(data))
    }
    return base
  }

  /**
   * Writes the archive from the working copy (7.4). Options:
   *  preview: Uint8Array rendered from exactly the current content (`previewFor` = its contentHash), else the
   *           existing preview is kept (stale) or a placeholder is added.
   *  force: write even when the content did not change (a hand-edited archive is normalised).
   * Returns { written, contentHash, conflictPath? }.
   */
  pack(archivePath, options = {}) {
    return this.withLock(archivePath, () => this.packLocked(archivePath, options))
  }

  /**
   * The archive is read and replaced inside `serializeWrite` (the app's per-path write queue, which the sync uses for
   * its own writes of the archive), so a sync write never lands between our read of the disk and our rename.
   * A program outside the app (Syncthing, a cloud folder, another computer on a network drive) does not know that queue:
   * when it replaced the archive meanwhile, its version stays and the pack starts again from it, which merges or keeps both.
   */
  packLocked(archivePath, options = {}) {
    return this.serializeWrite(archivePath, async () => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await this.packSerialized(archivePath, options)
        } catch (error) {
          if (error?.code === 'fanote-stored-entry') {
            // The archive is damaged where it did not change: the working copy has these bytes too.
            this.log('fanote: an unchanged entry could not be copied; packing from the working copy', { archivePath, error: error.message })
            options = { ...options, copyStored: false }
            attempt -= 1
            continue
          }
          if (error?.code !== 'fanote-archive-changed') throw error
          this.log('fanote: the archive was changed by another program while packing', { archivePath, attempt })
          // The working copy stays as it is, still dirty; the next pack tries again.
          if (attempt >= PACK_ATTEMPTS) return { written: false, reason: 'archive-changed' }
        }
      }
    })
  }

  async packSerialized(archivePath, { preview = null, previewFor = null, force = false, reason = 'idle', copyStored = true, takeOver = false } = {}) {
    const session = this.get(archivePath)
    if (!session) return { written: false, reason: 'no-session' }
    if (session.readOnly) return { written: false, reason: 'read-only' }
    // Never pack a working copy that is not whole: one whose session.json is gone was dropped or half replaced, and
    // its missing files are not deletions.
    if (session.broken || !(await exists(path.join(session.directory, RECORD)))) {
      this.log('fanote: working copy incomplete; not packed', { archivePath })
      return { written: false, reason: 'working-copy-incomplete' }
    }
    if (this.prepareEntries) {
      try {
        await this.prepareEntries(session)
      } catch (error) {
        this.log('fanote: preparing entries failed', { archivePath, error: String(error?.message || error) })
      }
    }
    // The archive is the one we wrote or read last and holds big entries that did not change: they stay in their file.
    const known = copyStored && !force ? await this.knownArchive(session) : null
    let { entries: working, state } = await this.readWorkingCopy(session, known)
    let entries = working

    // Did someone else write the archive since we opened or packed it?
    let onDisk = known
    try {
      onDisk ??= await store.readFanoteFile(archivePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.log('fanote: archive unreadable while packing; keeping the working copy', { archivePath, code: error?.code })
        return { written: false, reason: 'archive-unreadable' }
      }
    }
    // The file is gone and nothing was edited: the note was deleted, and a preview that was being made must not bring it back.
    // Asked of the files now: something may have been written while the preview was made.
    if (!onDisk && !await this.refreshDirty(session)) return { written: false, reason: 'gone' }
    let remoteTaken = null
    if (onDisk && await this.finishPending(session, entries, state, onDisk)) {
      ({ entries: working, state } = await this.readWorkingCopy(session))
      entries = working
    }
    if (onDisk && onDisk.sha256 !== session.archiveSha256) {
      const another = await this.replacedByAnother(session, onDisk)
      if (another && !takeOver && !WITHOUT_WINDOW.has(reason) && this.waitsForWindow(session, onDisk)) return { written: false, reason: 'replaced-waiting' }
      if (!another) session.replacedBy = null
      const merged = another ? { conflict: true } : await this.mergeWithDisk(session, entries, onDisk)
      if (merged.conflict) {
        // The same working copy against the same archive is kept once: when the reload after a conflict copy fails
        // (directory busy), the next packs retry the reload instead of writing a copy each time.
        const saved = session.conflictSaved
        let conflictPath
        if (saved && saved.archiveSha256 === onDisk.sha256 && sameFileState(state, saved.fileState) && await exists(saved.conflictPath)) {
          conflictPath = saved.conflictPath
        } else if (!another || await this.editedHere(session, entries)) {
          conflictPath = await this.writeConflictCopy(session, entries)
          session.conflictSaved = { archiveSha256: onDisk.sha256, fileState: fileStateObject(state), conflictPath }
          await this.persist(session).catch(() => {})
        }
        try {
          await this.reloadLocked(session, onDisk, state)
        } catch (error) {
          this.log('fanote: reload after a conflict copy failed; retried at the next pack', { archivePath, error: String(error?.message || error) })
          return { written: false, conflictPath, reason: 'conflict', reloadFailed: true }
        }
        return conflictPath ? { written: false, conflictPath, reason: 'conflict' } : { written: false, reason: 'replaced' }
      }
      entries = merged.entries
      remoteTaken = new Map([...(remoteTaken ?? []), ...merged.remoteTaken])
    }

    const hashRecords = async (list) => {
      const result = {}
      for (const [name, data] of list) if (name !== ENTRY.preview) result[name] = { sha256: await hashOf(data), size: data.length }
      return result
    }
    let records = await hashRecords(entries)
    let contentHash = await core.fanoteContentHash(records)
    if (onDisk && onDisk.archive.manifest?.contentHash !== contentHash && !force) {
      const sameNote = await this.adoptDiskForStatsOnly(entries, onDisk).catch(() => null)
      if (sameNote) {
        entries = sameNote
        records = await hashRecords(entries)
        contentHash = await core.fanoteContentHash(records)
      }
    }
    const diskManifest = onDisk?.archive.manifest ?? null
    // Another program took parts out of the file. What the working copy still has goes back in; the rest is looked for in the kept
    // versions, but only once the note is edited: until then the file stays as it is, a sync or a backup can still bring it whole.
    const lost = onDisk ? store.lostEntries(onDisk.archive) : []
    if (lost.length) {
      const inFile = await hashRecords(await onDisk.archive.readAll())
      if (await core.fanoteContentHash(inFile) === contentHash) {
        await this.afterPack(session, state, onDisk, diskManifest, new Map([...entries].filter(([name]) => name !== ENTRY.preview)), remoteTaken, working)
        session.incomplete = true
        return { written: false, contentHash, reason: 'incomplete' }
      }
      entries = new Map(entries)
      remoteTaken = new Map(remoteTaken ?? [])
      for (const name of lost) {
        if (entries.has(name)) continue
        const found = await Promise.resolve(this.findLost?.(archivePath, name, diskManifest.entries[name].sha256)).catch(() => null)
        this.log('fanote: a part of a note was missing in its file', { archivePath, name, found: Boolean(found) })
        if (!found) continue
        entries.set(name, found)
        remoteTaken.set(name, found)
      }
      records = await hashRecords(entries)
      contentHash = await core.fanoteContentHash(records)
    }
    const previousSource = diskManifest?.preview?.source ?? session.manifest.previewSource
    const contentChanged = !diskManifest || diskManifest.contentHash !== contentHash

    let previewInput
    entries = new Map(entries)
    if (preview && previewFor === contentHash && (preview !== PREVIEW_IS_DOCUMENT || entries.has(ENTRY.documentPdf))) {
      entries.set(ENTRY.preview, preview === PREVIEW_IS_DOCUMENT ? entries.get(ENTRY.documentPdf) : preview)
      previewInput = 'current'
    } else if (entries.has(ENTRY.preview)) {
      // The working copy's preview is the archive's: it describes the content it was rendered from.
      const source = previousSource && /^[0-9a-f]{64}$/u.test(previousSource) ? previousSource : store.PLACEHOLDER_PREVIEW_SOURCE
      previewInput = { source }
    } else {
      entries.set(ENTRY.preview, store.placeholderPreviewPdf())
      previewInput = { source: store.PLACEHOLDER_PREVIEW_SOURCE }
    }
    const previewSource = previewInput === 'current' ? contentHash : previewInput.source
    const stem = path.basename(archivePath, path.extname(archivePath))
    // The file name is the title in the app; the manifest title follows it at the next content change (4).
    const title = contentChanged ? stem : (diskManifest?.title ?? session.manifest.title ?? stem)
    if (!force && !session.needsRewrite && !lost.length && diskManifest && !contentChanged
      && (diskManifest.preview?.source ?? null) === previewSource && diskManifest.title === title) {
      await this.afterPack(session, state, onDisk, diskManifest, entries, remoteTaken, working)
      return { written: false, contentHash, reason: 'unchanged' }
    }
    const nowIso = new Date(this.now()).toISOString()
    const writeArchive = known ? zipPool.writeFanoteParts : zipPool.writeFanote
    const packed = await writeArchive(core, {
      kind: session.manifest.kind,
      title,
      created: diskManifest?.created ?? session.manifest.created ?? nowIso,
      modified: contentChanged ? nowIso : (diskManifest?.modified ?? session.manifest.modified ?? nowIso),
      generator: store.generatorFor(this.appVersion),
      entries,
      preview: previewInput,
      legacyExtension: session.manifest.legacyExtension,
      // Its file is gone: deleted, or its folder is another one now. The edits come back, but as an archive no shared folder knows.
      unknownKeys: diskManifest ? onDisk.archive.unknownKeys : { ...session.manifest.unknownKeys, ...store.writtenBackKey() },
    })
    // A kill between the rename of the archive and the next session.json: this says that the archive is ours, so the
    // next start does not take it for a change from elsewhere.
    const taken = {}
    for (const name of (remoteTaken ?? new Map()).keys()) taken[name] = working.has(name) ? await sha256(working.get(name)) : null
    const { manifest } = packed
    const announce = async (archiveSha256) => {
      session.pending = { archiveSha256, baseEntries: Object.fromEntries(Object.entries(records).map(([name, record]) => [name, record.sha256])), taken }
      await this.persist(session).catch(() => {})
    }
    if (packed.bytes) await announce(await sha256(packed.bytes))
    const keepPrevious = onDisk && this.snapshotPrevious
    const written = await store.writeFanoteFile(archivePath, packed.bytes ?? packed, {
      exclusive: !onDisk,
      expectedEntries: entries,
      replaces: onDisk,
      beforeReplace: keepPrevious || !packed.bytes
        ? async (archiveSha256) => {
          // Of an archive in pieces the checksum is known only now.
          if (!packed.bytes) await announce(archiveSha256)
          if (!keepPrevious) return
          try {
            const kept = await this.snapshotPrevious(archivePath, onDisk.bytes ?? onDisk.archive, onDisk.archive.manifest, { force: !PACED_PACK_REASONS.has(reason) })
            // The pace skipped a restore point: the note is kept once more when it is closed or the app quits.
            if (kept?.paced) this.pacedSkips.add(this.keyOf(archivePath))
          } catch (error) {
            this.log('fanote: history snapshot failed', { error: String(error?.message || error) })
          }
        }
        : null,
    })
    session.needsRewrite = false
    session.incomplete = false
    session.lastPackAt = this.now()
    await this.afterPack(session, state, written, manifest, entries, remoteTaken, working)
    this.onPacked({ archivePath, contentHash, previewFresh: previewInput === 'current', contentChanged, reason })
    return { written: true, contentHash, contentChanged }
  }

  /**
   * The archive is the one this session was writing when it was interrupted: it becomes the merge base, and entries it
   * took from the other side go into the working copy unless they were edited here since. They are written there before the
   * base moves on: kept in memory only, a save that then fails or starts again would find the old entry beside the new
   * base and take it for an edit made here. Returns whether the working copy changed.
   */
  async finishPending(session, entries, state, onDisk) {
    const pending = session.pending
    if (!pending || onDisk.sha256 === session.archiveSha256 || onDisk.sha256 !== pending.archiveSha256) return false
    const written = new Set()
    let missed = false
    for (const [name, before] of Object.entries(pending.taken)) {
      const data = onDisk.archive.has(name) ? await onDisk.archive.read(name) : null
      const unedited = (entries.has(name) ? await sha256(entries.get(name)) : null) === before
      const taken = (unedited && await this.writeTaken(session, name, data, state)) || await this.takeLater(session, name, data, await this.readBaseEntry(session, name))
      if (taken === true) written.add(name)
      else if (taken === 'missed') missed = true
    }
    if (missed) await this.writeConflictCopy(session, await onDisk.archive.readAll())
    session.archiveSha256 = pending.archiveSha256
    session.baseEntries = pending.baseEntries
    session.pending = null
    if (written.size) {
      const current = await walkFiles(session.entriesDir)
      this.rememberTaken(session, written, current)
      const known = asStateMap(session.fileState)
      for (const name of written) {
        if (current.has(name)) known.set(name, current.get(name))
        else known.delete(name)
      }
      session.fileState = fileStateObject(known)
    }
    await this.persist(session).catch(() => {})
    return written.size > 0
  }

  /**
   * Writes (or, with null, removes) an entry of the other side in the working copy, only while its file still is what was
   * read (`state`): a file the editor wrote since is newer and stays. Returns whether it was written.
   */
  async writeTaken(session, name, data, state) {
    const target = entryTarget(session.entriesDir, name)
    const packedState = asStateMap(state)
    const info = await fsp.lstat(target).then((stat) => (stat.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino } : null), () => null)
    if (!sameFileState(new Map(info ? [[name, info]] : []), new Map(packedState.has(name) ? [[name, packedState.get(name)]] : []))) {
      this.log('fanote: an entry changed while packing; keeping the newer working copy', { archivePath: session.archivePath })
      return false
    }
    if (!data) {
      await fsp.rm(target, { force: true })
      return true
    }
    await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await writeDurable(target, data)
    return true
  }

  /**
   * For an entry of the other side that writeTaken left out because the working copy was saved meanwhile. A save that only
   * moved statistics (`before`: the entry without it) is no edit: the other side's entry goes in after all (true). 'same': the
   * copy has it already. 'missed': a real edit. The copy stays as it is and wins the next pack, so the caller has to keep the
   * other version first.
   */
  async takeLater(session, name, data, before) {
    const target = entryTarget(session.entriesDir, name)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const info = await fsp.lstat(target).then((stat) => ({ size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino }), () => null)
      const here = info ? toUint8(await fsp.readFile(target)) : null
      if (!here && !data) return 'same'
      if (here && data && await sameLogically(name, here, data)) return 'same'
      if (!here || !before || !await sameLogically(name, here, before)) return 'missed'
      if (await this.writeTaken(session, name, data, new Map([[name, info]]))) return true
    }
    return 'missed'
  }

  /** What was taken from the other side is a file nobody saved here, like an unpacked one. */
  rememberTaken(session, written, current) {
    session.unpacked = { ...session.unpacked }
    for (const name of written) {
      if (current.has(name)) session.unpacked[name] = current.get(name)
      else delete session.unpacked[name]
    }
  }

  /**
   * Whether the working copy differs from the archive this session was writing when it was interrupted. An undo while it
   * was written can be exactly what the note was opened with, and is an edit all the same.
   */
  async editedSincePending(session, entries) {
    const { pending } = session
    if (!pending || pending.archiveSha256 === session.archiveSha256) return false
    const onDisk = await store.readFanoteFile(session.archivePath).catch(() => null)
    if (onDisk?.sha256 !== pending.archiveSha256) return false
    const written = { ...pending.baseEntries, ...pending.taken }
    const hashes = await hashesOf(entries)
    return [...new Set([...Object.keys(written), ...entries.keys()])]
      .some((name) => name !== ENTRY.preview && (hashes.get(name) ?? null) !== (written[name] ?? null))
  }

  /**
   * After a pack (or a pack that found nothing to write): entries taken from the other side and a new preview are
   * written into the working copy, the merge base becomes what is on disk now, and the session is clean unless the
   * working copy changed while packing. `archive` is the version read or written, with its file information of that
   * moment: looked up here, the file could already be a newer one of another program, taken for known and never loaded.
   * `working`: the working copy as it was packed.
   */
  async afterPack(session, state, archive, manifest, entries, remoteTaken, working = null) {
    const updates = new Map(remoteTaken ?? [])
    let packedPreview = entries.get(ENTRY.preview)
    // Not touched here: the copy already holds the same bytes. A preview that is the document is copied like one.
    if (packedPreview && core.isStoredSource(packedPreview)) {
      if (packedPreview.from !== ENTRY.preview) updates.set(ENTRY.preview, packedPreview)
      packedPreview = null
    }
    const currentPreview = packedPreview && await fsp.readFile(entryTarget(session.entriesDir, ENTRY.preview)).catch(() => null)
    if (packedPreview && (!currentPreview || Buffer.compare(currentPreview, Buffer.from(packedPreview.buffer, packedPreview.byteOffset, packedPreview.byteLength)) !== 0)) {
      updates.set(ENTRY.preview, packedPreview)
    }
    // An entry taken from the other side is only written when the working copy still is what was packed. A file the
    // editor wrote while the archive was being written is newer than the merge: it stays, the session stays dirty and
    // the next pack sees it as a local change on top of the (now merged) base, so it wins. The other side's version is
    // then kept as a conflict copy, before the base moves on (a kill or a full disk here: the next pack does it).
    const written = new Set()
    let missed = false
    for (const [name, data] of updates) {
      if (name !== ENTRY.preview) {
        const taken = await this.writeTaken(session, name, data, state) || await this.takeLater(session, name, data, working?.get(name) ?? null)
        if (taken === true) written.add(name)
        else if (taken === 'missed') missed = true
        continue
      }
      const target = entryTarget(session.entriesDir, name)
      written.add(name)
      if (!data) {
        await fsp.rm(target, { force: true })
        continue
      }
      const temporary = path.join(path.dirname(target), ownTempName())
      if (core.isStoredSource(data)) await fsp.copyFile(entryTarget(session.entriesDir, data.from), temporary, fs.constants.COPYFILE_EXCL)
      else await writeNewFile(temporary, data)
      await renameWithRetry(temporary, target)
    }
    if (missed) await this.writeConflictCopy(session, entries)
    // Worked out before the session changes: it is never seen with a new archive and the old base.
    const contentEntries = [...entries].filter(([name]) => name !== ENTRY.preview)
    const baseEntries = Object.fromEntries(await hashesOf(contentEntries))
    session.pending = null
    session.archiveSha256 = archive.sha256
    session.archiveIdentity = store.fileIdentity(archive.info)
    session.manifest = {
      ...session.manifest,
      title: manifest.title,
      created: manifest.created,
      modified: manifest.modified,
      contentHash: manifest.contentHash,
      previewSource: manifest.preview?.source ?? null,
    }
    const previousBase = session.baseEntries
    session.baseEntries = baseEntries
    try {
      // base/ only mirrors baseEntries (the hashes decide every merge); a failure here costs nothing but the copy.
      // What did not change stays: a small edit of a note with pictures does not write all of them again.
      await fsp.mkdir(session.baseDir, { recursive: true, mode: 0o700 })
      const kept = new Set()
      for (const [name, info] of await walkFiles(session.baseDir)) {
        const data = entries.get(name)
        if (data && name !== ENTRY.preview && info.size === data.length && previousBase[name] === baseEntries[name]) kept.add(name)
        else await fsp.rm(entryTarget(session.baseDir, name), { force: true })
      }
      for (const [name, data] of contentEntries) {
        if (!kept.has(name) && data.length <= BASE_MAX_BYTES && !core.isStoredSource(data)) await writeNewFile(entryTarget(session.baseDir, name), data)
      }
    } catch (error) {
      this.log('fanote: refreshing the merge base copy failed', { archivePath: session.archivePath, error: String(error?.message || error) })
    }
    const current = await walkFiles(session.entriesDir)
    // Our own updates changed some files on purpose; any other difference is an edit made while packing.
    const untouched = (map) => new Map([...map].filter(([name]) => !written.has(name)))
    const editedSince = !sameFileState(untouched(current), untouched(state))
    session.fileState = fileStateObject(current)
    this.rememberTaken(session, written, current)
    session.dirty = editedSince
    session.firstDirtyAt = editedSince ? this.now() : 0
    if (editedSince) session.lastEditAt = this.now()
    await this.persist(session).catch(() => {})
    // A page that read the note before this (the task list, the calendar) has the old version, and nobody else tells it.
    if ([...written].some((name) => name !== ENTRY.preview)) this.onReloaded({ archivePath: session.archivePath, contentHash: manifest.contentHash, kind: session.manifest.kind, legacyExtension: session.manifest.legacyExtension, entries: Object.keys(baseEntries) })
  }

  /**
   * Entry-wise three-way merge of the working copy with an archive that changed on disk (7.5 step 3). An entry
   * changed on one side only takes that side; preview.pdf takes either side; anything changed on both sides is a
   * conflict (the caller keeps both versions).
   */
  async mergeWithDisk(session, local, onDisk) {
    const remote = await onDisk.archive.readAll()
    const remoteHashes = await hashesOf(remote)
    const localHashes = await hashesOf(local)
    const names = new Set([...remote.keys(), ...local.keys(), ...Object.keys(session.baseEntries)])
    const lost = new Set(store.lostEntries(onDisk.archive))
    const merged = new Map()
    const remoteTaken = new Map()
    for (const name of [...names].sort(core.compareEntryNames)) {
      const base = session.baseEntries[name]
      const l = localHashes.get(name)
      const r = remoteHashes.get(name)
      if (name === ENTRY.preview) {
        // Either side's preview will do; the manifest's preview source says whether it is stale.
        const data = remote.get(name) ?? local.get(name)
        if (data) merged.set(name, data)
        continue
      }
      if (l === r) {
        if (l) merged.set(name, local.get(name))
      } else if (l && lost.has(name)) {
        // Missing there though the list names it: not removed by anybody who edited the note.
        merged.set(name, local.get(name))
      } else if (l === base) {
        if (r) merged.set(name, remote.get(name))
        remoteTaken.set(name, r ? remote.get(name) : null)
      } else if (r === base) {
        if (l) merged.set(name, local.get(name))
      } else if (l && r && LOGICAL_ENTRIES.has(name)) {
        // Both sides differ byte by byte. Statistics and timestamps are no edit: the same note on both sides takes the
        // archive's version, a note this side did not really change takes the archive's, one the archive did not
        // really change keeps this side's. Only two real edits are a conflict.
        const baseBytes = await this.readBaseEntry(session, name)
        if (await sameLogically(name, local.get(name), remote.get(name)) || (baseBytes && await sameLogically(name, local.get(name), baseBytes))) {
          merged.set(name, remote.get(name))
          remoteTaken.set(name, remote.get(name))
        } else if (baseBytes && await sameLogically(name, remote.get(name), baseBytes)) {
          merged.set(name, local.get(name))
        } else {
          return { conflict: true }
        }
      } else {
        return { conflict: true }
      }
    }
    return { conflict: false, entries: merged, remoteTaken }
  }

  /**
   * Another note took the place of the one this copy was made from (that one was renamed or trashed and its name used again): the
   * archive on disk was made at another time, later or earlier. The two are never merged. The rule is that of the sync
   * (noteDate.ts, docs/SYNC.md "A new note under a freed name"): a date that cannot be read proves nothing, and a note that was
   * converted twice has two dates, which the sync recorded. Two devices make the task list and the calendar each for
   * themselves; those stay one list.
   */
  async replacedByAnother(session, onDisk) {
    const [theirs, mine] = [onDisk.archive.manifest.created, session.manifest?.created]
    if (!madeAtAnotherTime(theirs, mine) || this.isList(session.archivePath)) return false
    // Asked again every few seconds while the window is told: the answer for these two archives stays the same.
    if (session.judged?.sha256 !== onDisk.sha256 || session.judged.mine !== mine) {
      let recorded = []
      try { recorded = await this.recordedDates(session.archivePath) } catch (error) { this.log('fanote: the dates of a note could not be read', { archivePath: session.archivePath, error: String(error?.message || error) }) }
      // No record, or that of another note: only the date of this copy is known.
      const ours = recorded.length > 0 && !isAnotherNote(mine, recorded)
      const another = isAnotherNote(theirs, ours ? recorded : [mine])
      session.judged = { sha256: onDisk.sha256, mine, another }
    }
    return session.judged.another
  }

  /**
   * Another note took the place of one that is open in the window. Its working copy stays as it is until the window has saved
   * into it what it still held (text, strokes) and calls takeReplacement: the conflict copy of the old note then has all of
   * it, and nothing of it gets into the new note. The window is told again while nothing happens (it may have started anew).
   */
  waitsForWindow(session, onDisk) {
    if (!this.isOpenInWindow(session.archivePath)) return false
    const now = this.now()
    if (session.replacedBy?.sha256 !== onDisk.sha256 || now - session.replacedBy.toldAt >= REPLACED_AGAIN_MS) {
      session.replacedBy = { sha256: onDisk.sha256, toldAt: now }
      this.tellReplaced(session)
    }
    return true
  }

  /** The window knows the note by the path of the old one, also when it is told again after the new one was taken. */
  tellReplaced(session) {
    const { kind, legacyExtension } = session.replacedFrom ?? session.manifest
    this.onReplaced({ archivePath: session.archivePath, kind, legacyExtension })
  }

  /**
   * The new note was taken, but the window has not said that it shows it (something failed there): it is told again until it
   * does. True while its saves are refused. A tab that is gone has nothing to tell any more: its last saves get a moment.
   */
  waitsForShown(session, now) {
    if (session.windowKnowsSince !== Infinity) return false
    if (this.isOpenInWindow(session.archivePath)) {
      session.tabGoneAt = null
      if (now - session.toldAt >= REPLACED_AGAIN_MS) {
        session.toldAt = now
        this.tellReplaced(session)
      }
      return true
    }
    session.tabGoneAt ??= now
    if (now - session.tabGoneAt < REPLACED_AGAIN_MS) return true
    session.windowKnowsSince = undefined
    return false
  }

  /** A tab was opened for this note: it read the note that is here now. */
  openedInWindow(archivePath) {
    this.showsReplacement(archivePath)
  }

  /**
   * The window starts anew (reload, crash) and reads every note again; calls from `call` on are its own. A note that waited for the
   * window before that gives way now: what was saved into it is kept as a conflict copy.
   */
  async windowStartsAnew(call) {
    await Promise.all([...this.sessions.values()].map((held) => this.withLock(held.archivePath, async () => {
      const session = this.get(held.archivePath)
      if (!session || (session.windowKnowsSince !== Infinity && !session.replacedBy)) return
      if (session.replacedBy) await this.packLocked(session.archivePath, { reason: 'window-anew', takeOver: true })
      // A save of the old window that still waits for its turn is refused.
      if (!session.replacedBy) session.windowKnowsSince = call
    }).catch((error) => { this.log('fanote-replaced-not-taken', { error: String(error?.message ?? error) }) })))
  }

  /**
   * The window has saved everything it had of the old note: that is kept as a conflict copy when something was edited, and the
   * working copy becomes the new note. `taken` false: nothing was changed, the working copy still is the old note. From here on
   * the window's saves are refused until showsReplacement, or until the note is opened anew there. `current`: nothing waits (any
   * more), the working copy already is the note the window has.
   */
  takeReplacement(archivePath) {
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      if (!session) return { taken: true }
      if (session.windowKnowsSince === Infinity) return { taken: true }
      if (!session.replacedBy) return { taken: true, current: true }
      const result = await this.packLocked(archivePath, { reason: 'replaced', takeOver: true }).catch((error) => {
        // The new note is here all the same: the window must not go on with the old one.
        if (this.get(archivePath) === session && session.windowKnowsSince !== Infinity) throw error
        return {}
      })
      const taken = this.get(archivePath) !== session || session.windowKnowsSince === Infinity || !session.replacedBy
      return { taken, ...(result.conflictPath ? { conflictPath: result.conflictPath } : {}) }
    })
  }

  /** The window dropped what it had of the old note: its calls from now on mean the new one. */
  showsReplacement(archivePath) {
    const session = this.get(archivePath)
    if (session?.windowKnowsSince === Infinity) session.windowKnowsSince = this.windowCall() ?? 0
  }

  /** A save of the window that set out before it showed the note that is here now. `call`: its number (options.windowCall). */
  refuseLateSave(archivePath, call) {
    const since = this.get(archivePath)?.windowKnowsSince
    if (since !== undefined && call !== null && call < since) throw staleNoteError(archivePath)
  }

  /** The app makes a new note where one was deleted: the clean working copy the window's tab still had goes. */
  startAnew(archivePath) {
    if (!this.get(archivePath)) return Promise.resolve()
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      if (!session || await exists(archivePath)) return
      if (!await this.refreshDirty(session)) await this.dropLocked(session)
    })
  }

  /** Whether the working copy holds an edit; statistics and timestamps are none. In doubt it does. */
  async editedHere(session, entries) {
    if (Object.keys(session.baseEntries).some((name) => name !== ENTRY.preview && !entries.has(name))) return true
    for (const [name, data] of entries) {
      if (name === ENTRY.preview || await hashOf(data) === session.baseEntries[name]) continue
      const base = LOGICAL_ENTRIES.has(name) ? await this.readBaseEntry(session, name) : null
      if (!base || !await sameLogically(name, data, base)) return true
    }
    return false
  }

  /** The bytes of a small entry as last opened or packed (the merge base), or null. */
  async readBaseEntry(session, name) {
    const data = await fsp.readFile(entryTarget(session.baseDir, name)).catch(() => null)
    if (!data || await sha256(data) !== session.baseEntries[name]) return null
    return toUint8(data)
  }

  /**
   * The working copy against the archive on disk: the entries that differ byte by byte, when every one of them is
   * the same note apart from statistics and timestamps, are replaced by the archive's bytes, so the pack finds
   * nothing to write. Opening and closing a note changes its statistics every time; that never rewrites the archive.
   */
  async adoptDiskForStatsOnly(entries, onDisk) {
    const directory = new Map(onDisk.archive.directory.entries.filter((entry) => !entry.directory && entry.name !== 'mimetype' && entry.name !== 'manifest.json').map((entry) => [entry.name, entry]))
    const result = new Map(entries)
    let adopted = false
    for (const [name, data] of entries) {
      if (name === ENTRY.preview || core.isStoredSource(data)) continue
      const known = directory.get(name)
      if (!known) return null
      if (known.size === data.length && known.crc32 === await core.crc32Async(data)) continue
      if (!LOGICAL_ENTRIES.has(name)) return null
      const disk = await onDisk.archive.read(name)
      if (!await sameLogically(name, data, disk)) return null
      result.set(name, disk)
      adopted = true
    }
    for (const name of directory.keys()) if (name !== ENTRY.preview && !entries.has(name)) return null
    return adopted ? result : null
  }

  async writeConflictCopy(session, entries) {
    const at = new Date(this.now())
    let target = conflictCopyPath(session.archivePath, this.deviceName, at)
    for (let attempt = 2; await fsp.lstat(target).then(() => true, () => false); attempt += 1) {
      target = target.replace(/(?: \(\d+\))?\.fanote$/u, ` (${attempt}).fanote`)
    }
    const withPreview = new Map(entries)
    let preview = { source: session.manifest.previewSource && /^[0-9a-f]{64}$/u.test(session.manifest.previewSource) ? session.manifest.previewSource : store.PLACEHOLDER_PREVIEW_SOURCE }
    if (!withPreview.has(ENTRY.preview)) {
      withPreview.set(ENTRY.preview, store.placeholderPreviewPdf())
      preview = { source: store.PLACEHOLDER_PREVIEW_SOURCE }
    }
    const nowIso = at.toISOString()
    const { bytes } = await zipPool.writeFanote(core, {
      kind: session.manifest.kind,
      title: path.basename(target, '.fanote'),
      created: session.manifest.created ?? nowIso,
      modified: nowIso,
      generator: store.generatorFor(this.appVersion),
      entries: withPreview,
      preview,
      legacyExtension: session.manifest.legacyExtension,
      unknownKeys: { ...session.manifest.unknownKeys, ...store.writtenBackKey() },
    })
    await store.writeFanoteFile(target, bytes, { exclusive: true, expectedEntries: withPreview })
    this.log('fanote: kept both versions as a conflict copy', { archivePath: session.archivePath, conflictPath: target })
    this.onConflict({ archivePath: session.archivePath, conflictPath: target })
    return target
  }

  /**
   * Replaces a clean working copy with the archive on disk (sync pulled a newer version). The new copy is extracted
   * next to the old one and swapped in; when that fails the old copy stays as it was (or, if it could not be put
   * back, the session is closed and never packed).
   */
  async reloadLocked(session, onDisk = null, expectedState = null) {
    const current = onDisk || await store.readFanoteFile(session.archivePath)
    let fresh
    try {
      fresh = await this.extract(session.archivePath, { replacing: session, expectedState })
    } catch (error) {
      if (error?.code === 'fanote-working-copy-changed') await this.refreshDirty(session).catch(() => {})
      if (!(await exists(path.join(session.directory, RECORD)))) {
        session.broken = true
        if (this.get(session.archivePath) === session) this.sessions.delete(this.keyOf(session.archivePath))
      }
      throw error
    }
    const previousDirectory = session.directory
    const another = await this.replacedByAnother(session, current)
    const { kind, legacyExtension } = session.manifest
    Object.assign(session, fresh, { lastAccessAt: this.now(), replacedBy: null })
    // Until the window says that it shows the new note, whatever it saves here belongs to the old one.
    if (another && this.isOpenInWindow(session.archivePath)) Object.assign(session, { windowKnowsSince: Infinity, replacedFrom: { kind, legacyExtension }, toldAt: this.now(), tabGoneAt: null })
    this.sessions.set(this.keyOf(session.archivePath), session)
    // A legacy-named directory (recovered with a conflict copy) is not the one replaced: its content is kept in the
    // conflict copy, so it goes now instead of conflicting again at the next start.
    if (previousDirectory !== session.directory) await this.discardDirectory(previousDirectory).catch(() => {})
    this.onReloaded({ archivePath: session.archivePath, contentHash: current.archive.manifest.contentHash, kind: session.manifest.kind, legacyExtension: session.manifest.legacyExtension, entries: Object.keys(session.baseEntries) })
  }

  /**
   * The archive changed on disk (sync, another program). A clean session reloads; a dirty one merges at its
   * next pack. A deleted archive closes a clean session; a dirty one is written back (edits are never dropped).
   */
  archiveChanged(archivePath) {
    const session = this.get(archivePath)
    if (!session) return Promise.resolve({ action: 'none' })
    return this.withLock(archivePath, () => this.archiveChangedLocked(archivePath))
  }

  /**
   * The sync replaces an archive (`write`, its compare-and-swap included) while the session is locked: edits in the
   * working copy are packed first (the compare-and-swap then refuses and the engine merges them), and the copy is
   * reloaded before an editor can write into it again. An editor save that comes in between waits for the lock and
   * then finds a file it did not read (NOTE_STALE): the window merges it with the typed text. Without the lock it could
   * land between the write and the reload, and the next pack met two edits of the same entry (a conflict copy).
   */
  replaceArchive(archivePath, write) {
    if (!this.get(archivePath)) return write()
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      if (session && !session.readOnly) {
        await this.refreshDirty(session)
        if (session.dirty || session.needsRewrite) await this.packLocked(archivePath, { reason: 'sync' }).catch(() => undefined)
      }
      const written = await write()
      if (this.get(archivePath)) await this.archiveChangedLocked(archivePath).catch((error) => this.log('fanote: reloading after a sync write failed', { archivePath, error: String(error?.message || error) }))
      return written
    })
  }

  /** archiveChanged with the session's lock held. */
  async archiveChangedLocked(archivePath) {
    const live = this.get(archivePath)
    if (!live) return { action: 'none' }
    // Cheap first: an archive with the size, time and inode of our own last write did not change.
    const info = await fsp.lstat(archivePath).catch(() => null)
    if (info && live.archiveIdentity && store.fileIdentity(info) === live.archiveIdentity) return { action: 'none' }
    await this.refreshDirty(live)
    let onDisk = null
    try {
      onDisk = await store.readFanoteFile(archivePath)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        if (live.dirty) return { action: 'pending' }
        // Its tab may still have to save into it when another note takes the name.
        if (this.isOpenInWindow(archivePath)) return { action: 'gone' }
        await this.dropLocked(live)
        return { action: 'closed' }
      }
      return { action: 'unreadable' }
    }
    if (onDisk.sha256 === live.archiveSha256) {
      live.replacedBy = null
      live.archiveIdentity = store.fileIdentity(onDisk.info)
      return { action: 'none' }
    }
    if (await this.replacedByAnother(live, onDisk) && this.waitsForWindow(live, onDisk)) return { action: 'pending' }
    if (live.dirty) return { action: 'pending' }
    if (store.lostEntries(onDisk.archive).some((name) => live.baseEntries[name])) {
      // This copy still has what is missing in the file now: the next pack puts it back.
      live.dirty = true
      live.firstDirtyAt = this.now()
      live.recordDue = true
      await this.persist(live).catch(() => {})
      return { action: 'pending' }
    }
    try {
      await this.reloadLocked(live, onDisk)
    } catch (error) {
      if (error?.code === 'fanote-working-copy-changed') return { action: 'pending' }
      throw error
    }
    return { action: 'reloaded' }
  }

  /** True when the archive on disk is not the file this copy last read or wrote (size, time or inode differ). */
  async archiveMoved(session) {
    if (!session.archiveIdentity) return false
    const info = await fsp.lstat(session.archivePath).catch(() => null)
    return !info || store.fileIdentity(info) !== session.archiveIdentity
  }

  async dropLocked(session) {
    if (this.previewOf?.session === session) this.previewOf = null
    if (this.get(session.archivePath) === session) this.sessions.delete(this.keyOf(session.archivePath))
    await this.discardDirectory(session.directory)
  }

  /** Keeps the version on disk as a restore point when edits since the last snapshot were not kept because of the pace. */
  async snapshotPaced(archivePath) {
    const key = this.keyOf(archivePath)
    if (!this.pacedSkips.has(key) || !this.snapshotPrevious) return
    try {
      const current = await store.readFanoteFile(archivePath)
      await this.snapshotPrevious(archivePath, current.bytes, current.archive.manifest, { force: true })
      this.pacedSkips.delete(key)
    } catch (error) {
      this.log('fanote: history snapshot failed', { error: String(error?.message || error) })
    }
  }

  /** Packs a dirty session, then removes the working copy. */
  close(archivePath, { pack = true } = {}) {
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      if (!session) return { closed: false }
      await this.refreshDirty(session)
      if (session.dirty && pack) {
        const result = await this.packLocked(archivePath, { reason: 'close' })
        const after = this.get(archivePath)
        if (after?.dirty) return { closed: false, result }
      }
      if (!session.dirty) await this.snapshotPaced(archivePath)
      if (session.dirty || session.replacedBy) return { closed: false }
      await this.dropLocked(session)
      return { closed: true }
    })
  }

  /** Before a rename, move, trash, share or export: pack (no preview wait) so the archive is complete. */
  async flush(archivePath, reason = 'flush') {
    const session = this.get(archivePath)
    if (!session) return { written: false }
    await this.refreshDirty(session)
    if (!session.dirty && !session.needsRewrite && !session.replacedBy) return { written: false }
    const result = await this.pack(archivePath, { reason })
    // Before a rename, a share or an export: the archive there is not the note of this working copy.
    if (result.reason === 'replaced-waiting') throw Object.assign(new Error('Unter diesem Namen liegt jetzt eine andere Notiz. Versuche es gleich noch einmal.'), { code: 'fanote-note-replaced' })
    return result
  }

  /**
   * Quit, logout, suspend, vault switch: pack every dirty session within the budget (7.3). The budget is a hard
   * limit (`deadline`, a Date.now() time, wins over `budgetMs`): a pack that hangs (a busy network drive) does not
   * hold the quit. What is not packed in time stays as a dirty working copy on disk and is packed by the crash
   * recovery at the next start; nothing is dropped.
   */
  async packAll({ budgetMs = 15_000, reason = 'quit', deadline = null } = {}) {
    const end = typeof deadline === 'number' ? deadline : Date.now() + budgetMs
    const results = []
    const pending = new Map(this.list().map((session) => [session, session.archivePath]))
    const work = (async () => {
      for (const session of pending.keys()) {
        if (Date.now() >= end) break
        try {
          await this.refreshDirty(session)
          if (session.dirty || session.needsRewrite) results.push({ archivePath: session.archivePath, ...(await this.pack(session.archivePath, { reason })) })
          await this.snapshotPaced(session.archivePath)
        } catch (error) {
          results.push({ archivePath: session.archivePath, error: String(error?.message || error) })
        }
        pending.delete(session)
      }
    })()
    let timer = null
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, Math.max(0, end - Date.now()))
      timer.unref?.()
    })
    await Promise.race([work, timeout])
    clearTimeout(timer)
    const finished = [...results]
    for (const [session, archivePath] of pending) {
      const kept = Boolean(session.dirty || session.needsRewrite)
      if (kept) this.log('fanote: not packed in time; the working copy is packed at the next start', { archivePath, reason })
      finished.push({ archivePath, skipped: true, kept })
    }
    return finished
  }

  /** Forgets an archive that was renamed, moved or trashed by the app after a flush (the session is clean). */
  async forget(archivePath) {
    return this.withLock(archivePath, async () => {
      const session = this.get(archivePath)
      if (!session) return
      await this.refreshDirty(session)
      if (session.dirty) throw new Error('Die Notiz hat noch ungespeicherte Änderungen.')
      await this.dropLocked(session)
    })
  }

  /** The idle work of one session within a tick (reload, pack, preview, close). */
  async tickSession(session, state) {
    const { now } = state
    const waits = this.waitsForShown(session, now)
    // The vault watcher can miss an archive written by sync or another program (its event folded into a tree
    // the window had just fetched, a network drive without events). One lstat per open copy finds it anyway:
    // a clean copy reloads instead of serving the old content, a dirty one merges at its pack.
    if (await this.archiveMoved(session)) {
      const { action } = await this.archiveChanged(session.archivePath)
      if (action === 'closed' || action === 'reloaded' || action === 'gone' || session.replacedBy) return
    }
    await this.refreshDirty(session)
    if (session.dirty || session.needsRewrite) {
      const idle = session.large ? this.timings.idleLargeMs : this.timings.idleMs
      const max = session.large ? this.timings.maxDirtyLargeMs : this.timings.maxDirtyMs
      if (now - session.lastEditAt >= idle || now - session.firstDirtyAt >= max || session.needsRewrite) {
        await this.pack(session.archivePath, { reason: 'idle' })
      }
      return
    }
    state.clean += 1
    const stale = !session.incomplete && session.manifest.previewSource !== session.manifest.contentHash
    // Not awaited: a render takes up to 30 s, and the other notes are saved meanwhile.
    if (stale && this.renderPreview && !this.previewOf && !this.previewStuck.has(session) && now - session.lastEditAt >= this.timings.previewIdleMs
      && now - session.lastPreviewAttemptAt >= this.timings.previewRetryMs) {
      session.lastPreviewAttemptAt = now
      this.startPreview(session)
    }
    // A tab can write at any time, and that belongs into this copy, also when another note took the name meanwhile.
    if (this.previewOf?.session === session || waits || this.isOpenInWindow(session.archivePath)) return
    if (now - session.lastAccessAt >= this.timings.closeCleanAfterMs || state.clean > this.timings.maxCleanSessions) {
      await this.close(session.archivePath)
    }
  }

  async tick() {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.now()
      let clean = 0
      const state = { now, clean }
      for (const session of this.list().sort((a, b) => b.lastAccessAt - a.lastAccessAt)) {
        // Still stuck in an earlier tick: skip it, the others go on.
        if (this.tickStuck.has(session)) continue
        const work = this.tickSession(session, state).catch((error) => {
          this.log('fanote: session tick failed', { archivePath: session.archivePath, error: String(error?.message || error) })
        })
        this.tickStuck.add(session)
        void work.finally(() => this.tickStuck.delete(session))
        let timer
        const timedOut = await Promise.race([
          work.then(() => false),
          new Promise((resolve) => { timer = setTimeout(() => resolve(true), this.timings.sessionTickMs) }),
        ])
        clearTimeout(timer)
        if (timedOut) this.log('fanote: a session tick takes long; continuing with the other notes', { archivePath: session.archivePath })
      }
    } finally {
      this.ticking = false
    }
  }

  /** Renders one preview beside the ticks. The note stays open and can be edited, packed and closed meanwhile. */
  startPreview(session) {
    // Compared by this object: a preview that comes back late must not end the one that has the place by then.
    const turn = { session }
    const leave = () => { if (this.previewOf === turn) this.previewOf = null }
    this.previewOf = turn
    this.previewStuck.add(session)
    const timer = setTimeout(() => {
      if (this.previewOf === turn) this.log('fanote: a preview does not end; the next note gets its turn', { archivePath: session.archivePath })
      leave()
    }, this.timings.previewLimitMs)
    timer.unref?.()
    this.previewWork = this.refreshPreview(session.archivePath, turn).catch((error) => {
      this.log('fanote: preview refresh failed', { archivePath: session.archivePath, error: String(error?.message || error) })
    }).finally(() => {
      clearTimeout(timer)
      this.previewStuck.delete(session)
      leave()
    })
  }

  /** Renders the preview for the current content (if the renderer can) and packs it in. */
  async refreshPreview(archivePath, turn) {
    const session = this.get(archivePath)
    if (!session || !this.renderPreview) return { rendered: false }
    await this.flush(archivePath, 'preview')
    const contentHash = this.get(archivePath)?.manifest.contentHash
    if (!contentHash || this.get(archivePath)?.manifest.previewSource === contentHash) return { rendered: false }
    let bytes = null
    try {
      bytes = await this.renderPreview(this.get(archivePath), contentHash)
    } catch (error) {
      this.log('fanote: preview render failed', { archivePath, error: String(error?.message || error) })
    }
    if (!bytes || !bytes.length) return { rendered: false }
    // Quitting, closed, edited since or its time is up: the next start, opening or idle time renders another one.
    const current = this.get(archivePath)
    if (this.stopped || this.previewOf !== turn || current !== session || current.dirty || current.manifest.contentHash !== contentHash) return { rendered: false }
    const result = await this.pack(archivePath, { preview: bytes, previewFor: contentHash, reason: 'preview' })
    return { rendered: result.written === true, ...result }
  }

  /**
   * Crash recovery at start: every leftover session directory of this vault (7.5), and what an interrupted swap or
   * delete left in `.trash/` and `.staging/`. Each directory is recovered under its archive's lock, so a note that
   * opens meanwhile waits for it instead of recovering it a second time.
   */
  async recoverAll() {
    let names = []
    try {
      names = await fsp.readdir(this.workRoot)
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const results = []
    for (const name of names) {
      const directory = path.join(this.workRoot, name)
      if (name === TRASH_DIR) {
        await this.sweep(directory)
        continue
      }
      if (name === STAGING_DIR) {
        await this.sweep(directory, this.staging)
        continue
      }
      if (!/^[0-9a-f]{24}$/u.test(name)) continue
      if (this.list().some((session) => session.directory === directory)) continue
      let result
      try {
        result = await this.recoverOne(directory)
      } catch (error) {
        this.log('fanote: recovery failed; working copy kept', { directory, error: String(error?.message || error) })
        result = { action: 'kept-error', error: String(error?.message || error) }
      }
      if (result) results.push({ directory, ...result })
    }
    return results
  }

  async readRecord(directory) {
    try {
      const record = JSON.parse(await fsp.readFile(path.join(directory, RECORD), 'utf8'))
      if (record?.v !== SESSION_VERSION || typeof record.archivePath !== 'string') throw new Error('unknown session record')
      return { record }
    } catch (error) {
      return { error }
    }
  }

  async recoverOne(directory) {
    if (!(await exists(path.join(directory, RECORD))) && await exists(path.join(directory, DROPPED_RECORD))) {
      // Dropped while clean, but the delete did not finish: only leftovers of an archived state.
      await this.discardDirectory(directory)
      return { action: 'removed-dropped' }
    }
    const { record } = await this.readRecord(directory)
    if (!record) return this.recoverDirectoryLocked(directory)
    return this.withLock(record.archivePath, async () => {
      const live = this.get(record.archivePath)
      if (live && !live.recovering && live.directory === directory) return null
      if (!(await exists(path.join(directory, RECORD)))) return null
      return this.recoverDirectoryLocked(directory)
    })
  }

  /**
   * Files of a leftover working copy that a power cut emptied, shortened, zeroed or dropped (fanote-damage.cjs) are
   * taken from the archive again, so they are never packed as edits. `entries` and the files follow. Returns 'unclear'
   * when an entry changed in a way neither a save nor a power cut explains: both versions are kept then.
   */
  async repairLeftover(session, entries, state) {
    const opened = session.baseEntries
    const unpacked = asStateMap(session.unpacked ?? {})
    const older = session.unpacked ? null : await this.olderRecord(session)
    const hashes = await hashesOf(entries)
    const suspects = [...new Set([...Object.keys(opened), ...entries.keys()])]
      .filter((name) => name !== ENTRY.preview && (!entries.has(name) || hashes.get(name) !== opened[name]))
    if (!suspects.length) return 'sound'
    let disk
    const archive = async () => {
      if (disk === undefined) {
        disk = await store.readFanoteFile(session.archivePath).then((file) => file.archive, (error) => {
          if (error?.code === 'ENOENT') return null
          throw error
        })
      }
      return disk
    }
    const read = async (name) => ((await archive())?.has(name) ? (await archive()).read(name) : null)
    const original = async (name) => {
      const data = await read(name)
      return data && await sha256(data) === opened[name] ? data : this.readBaseEntry(session, name)
    }
    const put = async (name, data) => {
      await writeDurable(entryTarget(session.entriesDir, name), data)
      entries.set(name, data)
    }
    const lost = []
    let edited = session.dirty
    let unclear = false
    for (const name of suspects) {
      const entry = { name, data: entries.get(name) ?? null, current: state.get(name), original: () => original(name) }
      const verdict = older
        ? await judgeOlderEntry({ ...entry, recorded: older.files.get(name), unpacking: older.unpacking, required: older.required.includes(name) })
        : await judgeEntry({ ...entry, unpacked: unpacked.get(name) })
      if (verdict === 'lost') lost.push(name)
      else if (verdict === 'edit') edited = true
      else unclear = true
    }
    const gone = lost.length > 0 && !(await archive())
    // The note was removed elsewhere and nothing was edited here: there is nothing to keep.
    if (gone && !edited && !unclear) return 'nothing-edited'
    for (const name of lost) {
      const data = gone ? await original(name) : await read(name)
      // Without the archive the note would be written back blank: the working copy stays for another start instead.
      if (!data && gone && name in opened) throw new Error(`${name} was lost in a power cut and the note is gone`)
      if (data) await put(name, data)
      else {
        await fsp.rm(entryTarget(session.entriesDir, name), { force: true })
        entries.delete(name)
      }
    }
    // The preview of a working copy is always the archive's, so a damaged one needs no verdict.
    const preview = await read(ENTRY.preview).catch(() => null)
    if (preview && (!entries.has(ENTRY.preview) || hashes.get(ENTRY.preview) !== await sha256(preview))) await put(ENTRY.preview, preview)
    if (lost.length) this.log('fanote: parts of a working copy were lost in a power cut; taken from the note again', { archivePath: session.archivePath, entries: lost })
    return unclear ? 'unclear' : 'sound'
  }

  /** What a session.json without the stamps of the unpacked files says about them (judgeOlderEntry). */
  async olderRecord(session) {
    // The folder is made right before the first file is unpacked. Where its birth is not known, nothing counts as
    // unpacked by its time.
    const { birthtimeMs } = await fsp.lstat(session.entriesDir)
    return {
      files: asStateMap(session.fileState ?? {}),
      unpacking: { from: birthtimeMs > 0 ? birthtimeMs : Infinity, to: Number(session.openedAt) || 0 },
      required: REQUIRED_ENTRIES[session.kind] ?? [],
    }
  }

  /** Kept for callers of the previous API: recovers one directory under its archive's lock. */
  async recoverDirectory(directory) {
    return (await this.recoverOne(directory)) ?? { action: 'none' }
  }

  /**
   * Recovers one session directory; the caller holds the archive's lock. With `adopt` (open() of that note), a dirty
   * working copy that could not be packed becomes the open session instead of being left behind.
   */
  async recoverDirectoryLocked(directory, { adopt = false } = {}) {
    const { record, error: recordError } = await this.readRecord(directory)
    if (!record) {
      // Never delete what cannot be understood: it may hold the only copy of an edit.
      this.log('fanote: unreadable working copy kept for inspection', { directory, error: String(recordError?.message || recordError) })
      return { action: 'kept-unreadable' }
    }
    const archivePath = record.archivePath
    const name = path.basename(directory)
    const ownIds = [archivePath, ...(typeof record.movedFrom === 'string' ? [record.movedFrom] : [])]
      .flatMap((candidate) => [sessionIdFor(candidate, this.caseInsensitive), sessionIdFor(candidate, false)])
    if (!ownIds.includes(name)) {
      this.log('fanote: working copy does not belong to its archive path; kept', { directory })
      return { action: 'kept-unreadable' }
    }
    const key = this.keyOf(archivePath)
    // A legacy (not case-folded) directory while another copy holds the note's place is packed, never adopted.
    const canAdopt = adopt && directory === this.sessionDir(archivePath)
    const session = {
      ...record,
      id: name,
      directory,
      entriesDir: path.join(directory, 'entries'),
      baseDir: path.join(directory, 'base'),
      kind: record.manifest?.kind,
      readOnly: false,
      needsRewrite: false,
      firstDirtyAt: 0,
      lastPreviewAttemptAt: 0,
      lastAccessAt: this.now(),
      archiveIdentity: null,
      recovering: true,
    }
    // Dirty is decided by content, not by the flag: a crash can come before the flag was written.
    const { entries, state } = await this.readWorkingCopy(session)
    const repaired = await this.repairLeftover(session, entries, state)
    if (repaired === 'nothing-edited') {
      await this.discardDirectory(directory)
      return { action: 'removed-clean' }
    }
    if (repaired === 'unclear' && await exists(archivePath)) {
      const conflictPath = await this.writeConflictCopy(session, entries)
      await this.discardDirectory(directory)
      return { action: 'conflict-copy', conflictPath }
    }
    session.large = archiveIsLarge(entries)
    const changed = [...await hashesOf(entries)].some(([entry, hash]) => entry !== ENTRY.preview && session.baseEntries[entry] !== hash)
      || Object.keys(session.baseEntries).some((entry) => entry !== ENTRY.preview && !entries.has(entry))
      || await this.editedSincePending(session, entries)
    if (!changed) {
      await this.discardDirectory(directory)
      return { action: 'removed-clean' }
    }
    session.dirty = true
    session.firstDirtyAt = this.now()
    session.lastEditAt = this.now()
    if (this.sessions.has(key)) {
      // The note is open from another directory (a legacy one): leave this one for the next start.
      return { action: 'kept-unpacked' }
    }
    this.sessions.set(key, session)
    let result = null
    let failure = null
    try {
      const archiveExists = await exists(archivePath)
      if (!archiveExists) await makeFolders(path.dirname(archivePath))
      result = await this.packLocked(archivePath, { reason: 'recovery' })
    } catch (error) {
      failure = error
    }
    const live = this.sessions.get(key)
    if (live && !live.dirty && !failure) {
      await this.dropLocked(live)
      return { action: result.conflictPath ? 'conflict-copy' : 'packed', ...result }
    }
    if (canAdopt && live && !live.broken) {
      delete live.recovering
      live.lastAccessAt = this.now()
      if (failure) this.log('fanote: recovery could not pack; the working copy is opened as it is', { archivePath, error: String(failure?.message || failure) })
      return { action: 'adopted', session: live, ...(failure ? { error: String(failure?.message || failure) } : result) }
    }
    if (live) this.sessions.delete(key)
    if (failure) {
      this.log('fanote: recovery could not pack; working copy kept', { archivePath, error: String(failure?.message || failure) })
      return { action: 'kept-error', error: String(failure?.message || failure) }
    }
    return { action: 'kept-unpacked', ...result }
  }
}

module.exports = { DEFAULT_TIMINGS, FanoteSessions, PREVIEW_IS_DOCUMENT, RETRY, canonicalPath, conflictCopyPath, probeCaseInsensitive, renameWithRetry, sessionIdFor, walkFiles, writeDurable, writeJsonAtomic }
