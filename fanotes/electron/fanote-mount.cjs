'use strict'

// The vault side of .fanote on the desktop (docs/FANOTE_FORMAT.md 2.7 and 7.1): every note stored in an archive is
// addressed by its logical path (`A/X.md`, `A/X.pdf`, `A/X.famd`, `A/X.story/...`); this module maps such a path to
// the file in the note's working copy, lists archives in the tree under their logical names, finds worksheets inside
// open archives, keeps thin history snapshots of replaced archives and owns one FanoteSessions per vault.
// main.cjs wires it into resolveVaultPath, the tree, the watcher, rename/move/trash and quit.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const layout = require('./fanote-layout.cjs')
const store = require('./fanote-store.cjs')
const { staleNoteError } = require('./note-save-guard.cjs')
const { FanoteSessions, canonicalPath, probeCaseInsensitive, renameWithRetry, sessionIdFor, writeDurable, writeJsonAtomic } = require('./fanote-sessions.cjs')

const { core } = store
const zipPool = require('./fanote-zip-pool.cjs')

const HISTORY_KEEP = 30
// A thin snapshot is cut at most this often per archive. Every pack of a note being typed into replaces the archive
// (idle pack, sync pack), which used to cut a snapshot each time: one every few seconds, all 30 kept ones from the last
// minutes of one editing run, and a zip of the whole archive on the main thread for each.
const HISTORY_MIN_INTERVAL_MS = 10 * 60 * 1000

/** The work folder name of a vault: its path, case-folded on a case-insensitive file system. */
const vaultKey = (root, caseInsensitive = false) => crypto.createHash('sha1').update(canonicalPath(root, caseInsensitive)).digest('hex').slice(0, 16)

const WORKSHEET_FILE = /^pictures\/([a-zA-Z0-9_-]{1,96})\.json$/u
const exists = (target) => fsp.lstat(target).then(() => true, () => false)

const isInside = (parent, candidate) => {
  const relative = path.relative(parent, candidate)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Tree entry of an archive under its logical name; null when the archive is not editable here (shown as is). */
const logicalTreeEntry = (entry, summary) => {
  if (!summary || summary.error || summary.readOnly || !summary.kind) return null
  const logical = layout.logicalPathFor(entry.relativePath, summary.kind, summary.legacyExtension)
  if (!logical) return null
  const name = logical.slice(logical.lastIndexOf('/') + 1)
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return { ...entry, name, relativePath: logical, extension, archivePath: entry.relativePath }
}

/**
 * Replaces `.fanote` file entries of one directory listing by their logical entries. A logical name that a real
 * legacy file of the same directory already uses stays an archive entry (extension `fanote`): the legacy file wins
 * its path until the straggler is converted (11.4). Both are marked, so the sidebar can tell them apart without
 * showing `X.fanote`: `besideOldFile` on the archive, `oldFile` on the legacy file.
 * `absoluteOf(entry)` gives the archive's absolute path.
 */
const mapTreeEntries = async (entries, absoluteOf) => {
  const taken = new Set(entries.filter((entry) => entry.kind === 'file' && entry.extension !== 'fanote').map((entry) => entry.name.normalize('NFC').toLowerCase()))
  const loose = new Set(taken)
  const doubled = new Set()
  // Story folders are listed as files with extension "story".
  const result = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || entry.extension !== 'fanote') {
      result.push(entry)
      continue
    }
    const summary = await store.peekFanote(await absoluteOf(entry))
    const mapped = logicalTreeEntry(entry, summary)
    if (mapped && loose.has(mapped.name.normalize('NFC').toLowerCase())) {
      doubled.add(mapped.name.normalize('NFC').toLowerCase())
      result.push({ ...entry, archivePath: entry.relativePath, besideOldFile: true })
      continue
    }
    if (!mapped || taken.has(mapped.name.normalize('NFC').toLowerCase())) {
      result.push({ ...entry, archivePath: entry.relativePath, ...(summary?.error ? { fanoteError: summary.error } : summary?.readOnly ? { fanoteReadOnly: true } : {}) })
      continue
    }
    taken.add(mapped.name.normalize('NFC').toLowerCase())
    result.push(mapped)
  }
  return doubled.size ? result.map((entry) => (entry.kind === 'file' && !entry.archivePath && doubled.has(entry.name.normalize('NFC').toLowerCase()) ? { ...entry, oldFile: true } : entry)) : result
}

const entryNameOf = (session, absolutePath) => path.relative(session.entriesDir, absolutePath).split(path.sep).join('/')

class FanoteVault {
  /**
   * @param {object} options
   * @param {string} options.userDataDir
   * @param {string} options.appVersion
   * @param {() => string} [options.deviceName]
   * @param {(event: object) => void} [options.onPacked]  { root, archivePath, ... }
   * @param {(event: object) => void} [options.onReloaded]
   * @param {(event: object) => void} [options.onConflict]
   * @param {(root: string, session: object, contentHash: string) => Promise<Uint8Array|null>} [options.renderPreview]
   * @param {(message: string, detail?: object) => void} [options.log]
   * @param {object} [options.timings]
   */
  constructor(options) {
    this.options = options
    this.byRoot = new Map()
    this.caseByRoot = new Map()
    // Worksheets (pictures/<id>.json) seen in archive notes: vault key -> id -> archive path. A worksheet stays
    // reachable after its note's clean working copy was closed for being idle.
    this.worksheetOwners = new Map()
    // History folder -> time of its newest thin snapshot (see HISTORY_MIN_INTERVAL_MS).
    this.lastSnapshotAt = new Map()
  }

  /** Whether the vault's file system ignores case (probed once per vault; `options.caseInsensitive` overrides). */
  caseInsensitiveFor(root) {
    if (typeof this.options.caseInsensitive === 'boolean') return this.options.caseInsensitive
    const resolved = path.resolve(root)
    let value = this.caseByRoot.get(resolved)
    if (value === undefined) {
      value = probeCaseInsensitive(resolved)
      this.caseByRoot.set(resolved, value)
    }
    return value
  }

  rootKey(root) {
    return canonicalPath(root, this.caseInsensitiveFor(root))
  }

  workRoot(root) {
    return path.join(this.options.userDataDir, 'fanote-work', vaultKey(root, this.caseInsensitiveFor(root)))
  }

  /** The sessions of one vault (created on first use; crash recovery runs separately via recover()). */
  sessions(root) {
    const key = this.rootKey(root)
    let sessions = this.byRoot.get(key)
    if (sessions) return sessions
    // Callbacks name the vault as the app does (main.cjs compares it with the current vault path).
    const rootPath = path.resolve(root)
    sessions = new FanoteSessions({
      workRoot: this.workRoot(rootPath),
      caseInsensitive: this.caseInsensitiveFor(rootPath),
      appVersion: this.options.appVersion,
      deviceName: this.options.deviceName?.(),
      timings: this.options.timings,
      log: this.options.log,
      now: this.options.now,
      serializeWrite: this.options.serializeArchiveWrite ? (archivePath, operation) => this.options.serializeArchiveWrite(rootPath, archivePath, operation) : undefined,
      onPacked: (info) => this.options.onPacked?.({ root: rootPath, ...info }),
      onReloaded: (info) => this.options.onReloaded?.({ root: rootPath, ...info }),
      onConflict: (info) => this.options.onConflict?.({ root: rootPath, ...info }),
      renderPreview: this.options.renderPreview ? (session, contentHash) => this.options.renderPreview(rootPath, session, contentHash) : null,
      snapshotPrevious: (archivePath, bytes, manifest, options) => this.snapshotPrevious(rootPath, archivePath, bytes, manifest, options),
      prepareEntries: (session) => this.absorbWorksheets(rootPath, session),
    })
    this.byRoot.set(key, sessions)
    return sessions
  }

  /**
   * Crash recovery for a vault: every leftover working copy (7.5), including those left under the vault's previous
   * location after it was moved or renamed (see adoptMovedWorkingCopies).
   */
  async recover(root) {
    const moved = await this.adoptMovedWorkingCopies(root).catch((error) => {
      this.options.log?.('fanote: looking for working copies of a moved vault failed', { error: String(error?.message || error) })
      return []
    })
    const recovered = await this.sessions(root).recoverAll()
    return [...moved, ...recovered]
  }

  /**
   * Working copies are kept per vault path. When a vault folder is moved or renamed (or an older version keyed it
   * without case folding), its unpacked edits would sit in a work folder nobody recovers. Each other vault work
   * folder is checked: the vault root of a working copy is the ancestor of its archive path whose key names the
   * folder. If that root is this vault (another key spelling) or was moved away, and this vault holds the same
   * archive at the same relative path (same manifest `created`), the working copy moves here and is recovered like
   * any other; the three-way merge (or a conflict copy) takes care of later changes. Nothing is deleted.
   * A root that may only be offline (its parent folder is gone too, or it is a drive root: a USB stick, a network
   * drive) is left alone, so a copy of that vault never takes its edits; they are recovered when it is back.
   * The move is crash-safe: session.json first names the new path (and `movedFrom`), then the folder is renamed;
   * a run after a crash in between finds the old root through `movedFrom`.
   */
  async adoptMovedWorkingCopies(root) {
    const rootPath = path.resolve(root)
    const key = this.rootKey(rootPath)
    const caseInsensitive = this.caseInsensitiveFor(rootPath)
    const base = path.join(this.options.userDataDir, 'fanote-work')
    const own = this.workRoot(rootPath)
    const active = new Set([...this.byRoot.values()].map((item) => item.workRoot))
    const vaultNames = await fsp.readdir(base).catch(() => [])
    const results = []
    for (const vaultName of vaultNames) {
      const vaultDirectory = path.join(base, vaultName)
      if (!/^[0-9a-f]{16}$/u.test(vaultName) || vaultDirectory === own || active.has(vaultDirectory)) continue
      for (const name of await fsp.readdir(vaultDirectory).catch(() => [])) {
        if (!/^[0-9a-f]{24}$/u.test(name)) continue
        const directory = path.join(vaultDirectory, name)
        let record
        try {
          record = JSON.parse(await fsp.readFile(path.join(directory, 'session.json'), 'utf8'))
        } catch {
          continue
        }
        if (typeof record?.archivePath !== 'string' || !path.isAbsolute(record.archivePath)) continue
        let original = record.archivePath
        let oldRoot = rootOfWorkFolder(original, vaultName)
        if (!oldRoot && typeof record.movedFrom === 'string' && path.isAbsolute(record.movedFrom)) {
          original = record.movedFrom
          oldRoot = rootOfWorkFolder(original, vaultName)
        }
        if (!oldRoot) continue
        const sameVault = canonicalPath(oldRoot, caseInsensitive) === key
        if (!sameVault) {
          if (await exists(oldRoot)) continue
          const parent = path.dirname(oldRoot)
          if (parent === oldRoot || !(await exists(parent))) {
            this.options.log?.('fanote: working copy of a vault that may be offline kept', { directory })
            continue
          }
        }
        const relative = path.relative(oldRoot, original)
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
        const archivePath = path.join(rootPath, relative)
        if (!sameVault) {
          // Only the same note: a vault elsewhere that happens to use the same path is left alone.
          const here = await store.readFanoteFile(archivePath).catch(() => null)
          if (!here || !record.manifest?.created || here.archive.manifest.created !== record.manifest.created) continue
        }
        const target = path.join(own, sessionIdFor(archivePath, caseInsensitive))
        if (await exists(target)) {
          this.options.log?.('fanote: working copy of a moved vault kept; the note has another one here', { directory })
          continue
        }
        await fsp.mkdir(own, { recursive: true, mode: 0o700 })
        if (record.archivePath !== archivePath) await writeJsonAtomic(path.join(directory, 'session.json'), { ...record, archivePath, movedFrom: original })
        await renameWithRetry(directory, target)
        results.push({ directory: target, action: 'moved', movedFrom: directory })
      }
    }
    return results
  }

  /** The session owning an absolute path inside a working copy, or null. */
  sessionForWorkPath(absolutePath) {
    const resolved = path.resolve(absolutePath)
    for (const sessions of this.byRoot.values()) {
      if (!isInside(sessions.workRoot, resolved)) continue
      for (const session of sessions.list()) if (resolved === session.entriesDir || isInside(session.entriesDir, resolved)) return { sessions, session }
    }
    return null
  }

  isWorkPath(absolutePath) {
    const resolved = path.resolve(absolutePath)
    for (const sessions of this.byRoot.values()) if (isInside(sessions.workRoot, resolved)) return true
    return false
  }

  /**
   * Runs a write into a working copy under the session lock, so a pack never reads half of an edit. `statisticsOnly`:
   * it is no edit of the note (FanoteSessions.saveEntry).
   */
  async guardWrite(absolutePath, operation, options = {}) {
    const owner = this.sessionForWorkPath(absolutePath)
    if (!owner) return operation()
    return owner.sessions.saveEntry(owner.session.archivePath, entryNameOf(owner.session, absolutePath), operation, options)
  }

  /**
   * Keeps the note as it is in the working copy as a conflict copy beside its archive. `expected`: the text `absolutePath` must
   * still have, else NOTE_STALE (a newer version came in; the save looks at that one).
   */
  async keepVersion(absolutePath, expected) {
    const owner = this.sessionForWorkPath(absolutePath)
    if (!owner) throw staleNoteError(absolutePath)
    return owner.sessions.keepVersion(owner.session.archivePath, entryNameOf(owner.session, absolutePath), expected)
  }

  /** Runs the delete of a working-copy file, which is written down before the file goes (FanoteSessions.removeEntry). */
  async guardRemove(absolutePath, operation) {
    const owner = this.sessionForWorkPath(absolutePath)
    if (!owner) return operation()
    return owner.sessions.removeEntry(owner.session.archivePath, entryNameOf(owner.session, absolutePath), operation)
  }

  /**
   * Maps a logical path onto a working-copy file. `resolveArchive(archiveRelPath)` resolves a vault path to
   * `{ root, target, relativePath }` of an existing regular file (throws otherwise). Returns null when no archive
   * holds the path.
   */
  async resolve(logical, resolveArchive) {
    for (const candidate of layout.archiveCandidates(logical)) {
      let archive
      try {
        archive = await resolveArchive(candidate.archive)
      } catch {
        continue
      }
      const summary = await store.peekFanote(archive.target)
      if (summary.error) {
        throw Object.assign(new Error('Die Notiz ist beschädigt und kann nicht geöffnet werden.'), { code: 'fanote-unreadable', fanoteCode: summary.error })
      }
      if (summary.readOnly) throw Object.assign(new Error('Diese Notiz braucht eine neuere FaNotes-Version.'), { code: 'fanote-read-only' })
      if (!layout.candidateMatches(candidate, summary.kind, summary.legacyExtension)) continue
      // A loose `X.md` hides the archive of that name: its handwriting is not the archive's.
      if (summary.kind === 'markdown' && candidate.entry === layout.ENTRY.noteFamd
        && await resolveArchive(layout.logicalPathFor(candidate.archive, summary.kind, summary.legacyExtension)).then(() => true, () => false)) continue
      const sessions = this.sessions(archive.root)
      const session = await sessions.open(archive.target)
      this.rememberWorksheets(archive.root, session)
      return {
        root: archive.root,
        target: sessions.entryPath(session, candidate.entry),
        archivePath: archive.target,
        archiveRelativePath: archive.relativePath,
        entry: candidate.entry,
        kind: summary.kind,
        logicalNote: layout.logicalPathFor(archive.relativePath, summary.kind, summary.legacyExtension),
      }
    }
    return null
  }

  /** `created` of the note whose working copy is open for this archive, or null: after a replacement on disk it is another one for a moment. */
  openIdentity(root, archivePath) {
    return this.byRoot.get(this.rootKey(root))?.get(archivePath)?.manifest?.created ?? null
  }

  /** The file of an entry in the working copy of an archive that is open right now, or null. Opens nothing. */
  openEntry(root, archivePath, entry) {
    const session = this.byRoot.get(this.rootKey(root))?.get(archivePath)
    return session && !session.recovering ? path.join(session.entriesDir, ...entry.split('/')) : null
  }

  /** Like resolve(), but only finds the archive (for rename, move, trash, reveal): no session is opened. */
  async archiveFor(logical, resolveArchive) {
    // Only "not there" means there is no such note: an archive that is locked or cannot be read is a note that exists,
    // and saying otherwise could record its delete.
    let failure = null
    for (const candidate of layout.archiveCandidates(logical)) {
      let archive
      try {
        archive = await resolveArchive(candidate.archive)
      } catch (error) {
        if (error?.code !== 'ENOENT') failure ??= error
        continue
      }
      const summary = await store.peekFanote(archive.target)
      if (summary.error || !summary.kind) {
        if (summary.error !== 'ENOENT') failure ??= Object.assign(new Error('Die Notiz konnte nicht gelesen werden.'), { code: summary.error || 'unreadable' })
        continue
      }
      if (!layout.candidateMatches(candidate, summary.kind, summary.legacyExtension) || !layout.isWholeNote(candidate, summary.kind)) continue
      return { ...archive, kind: summary.kind, legacyExtension: summary.legacyExtension, logical }
    }
    if (failure) throw failure
    return null
  }

  /** Packs (no preview wait) and forgets every session of archives at or below `absolutePath`. */
  async release(root, absolutePath) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return
    // Compared by key: on a case-insensitive file system another spelling of the same path is the same note.
    const released = sessions.keyOf(absolutePath)
    const affected = (archivePath) => {
      const candidate = sessions.keyOf(archivePath)
      return candidate === released || isInside(released, candidate)
    }
    const owners = this.worksheetOwners.get(this.rootKey(root))
    if (owners) for (const [id, archivePath] of owners) if (affected(archivePath)) owners.delete(id)
    for (const session of sessions.list()) {
      if (!affected(session.archivePath)) continue
      await sessions.flush(session.archivePath, 'structure')
      await sessions.forget(session.archivePath)
    }
  }

  /**
   * Packs and forgets EVERY session of the vault, including notes in linked folders outside the vault root (which
   * `release(root, root)` cannot match). Throws while a session remains, so a caller never converts stale archives.
   */
  async releaseAll(root) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return
    this.worksheetOwners.delete(this.rootKey(root))
    for (const session of sessions.list()) {
      await sessions.flush(session.archivePath, 'structure')
      await sessions.forget(session.archivePath)
    }
    if (sessions.list().length) throw new Error('Offene Notizen konnten nicht gespeichert werden. Bitte versuche es erneut.')
  }

  /** Before a share or export of one note: the archive holds every edit. */
  async flush(root, archivePath, reason = 'flush') {
    const sessions = this.byRoot.get(this.rootKey(root))
    return sessions ? sessions.flush(archivePath, reason) : { written: false }
  }

  /**
   * Before a sync scan: pack the small working copies whose last edit is at least `minIdleMs` old, so the scan
   * uploads the edit now instead of the archive from before it (and again after the idle pack). With `maxDirtyMs`,
   * a copy that has waited this long is packed even if it was just edited: someone who writes by hand without a pause is
   * synced too. Not for typed text: a pack under the typist lets the next pull replace the copy the editor is based on.
   */
  async packSettled(root, minIdleMs = 2_000, maxDirtyMs = Infinity) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return []
    const results = []
    for (const session of sessions.list()) {
      try {
        await sessions.refreshDirty(session)
        if (!session.dirty || session.large) continue
        if (sessions.now() - session.lastEditAt < minIdleMs && sessions.now() - session.firstDirtyAt < maxDirtyMs) continue
        results.push({ archivePath: session.archivePath, ...(await sessions.pack(session.archivePath, { reason: 'sync' })) })
      } catch (error) {
        results.push({ archivePath: session.archivePath, error: String(error?.message || error) })
      }
    }
    return results
  }

  /** Quit, suspend, vault switch: pack every dirty working copy of every vault within one budget in total. */
  async packAll({ budgetMs = 15_000, ...options } = {}) {
    const deadline = typeof options.deadline === 'number' ? options.deadline : Date.now() + budgetMs
    const results = []
    for (const sessions of this.byRoot.values()) results.push(...await sessions.packAll({ ...options, deadline }))
    return results
  }

  /**
   * Notes which worksheets an archive note holds, so they can be found after its working copy was closed. `scan` also
   * lists pictures/ in the working copy (worksheets added since it was opened); resolve() skips that on its hot path.
   */
  rememberWorksheets(root, session, { scan = false } = {}) {
    const key = this.rootKey(root)
    let owners = this.worksheetOwners.get(key)
    if (!owners) this.worksheetOwners.set(key, owners = new Map())
    const names = new Set(Object.keys(session.baseEntries || {}))
    if (scan) {
      try {
        for (const name of fs.readdirSync(path.join(session.entriesDir, 'pictures'))) names.add(`pictures/${name}`)
      } catch { /* no pictures */ }
    }
    for (const name of names) {
      const match = WORKSHEET_FILE.exec(name)
      if (match) owners.set(match[1], session.archivePath)
    }
  }

  /**
   * Worksheet files of an archive note (pictures/<id>.*): the directory that holds them, or null. An open working
   * copy is used as it is; a note whose clean copy was closed meanwhile (10 idle minutes) is opened again.
   */
  async worksheetDirectory(root, id) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return null
    for (const session of sessions.list()) {
      const directory = path.join(session.entriesDir, 'pictures')
      if (Object.prototype.hasOwnProperty.call(session.baseEntries || {}, `pictures/${id}.json`) || fs.existsSync(path.join(directory, `${id}.json`))) {
        session.lastAccessAt = sessions.now()
        this.rememberWorksheets(root, session, { scan: true })
        return directory
      }
    }
    const owners = this.worksheetOwners.get(this.rootKey(root))
    const archivePath = owners?.get(id)
    if (!archivePath) return null
    const summary = await store.peekFanote(archivePath)
    if (summary.error || summary.readOnly || !summary.entries?.includes(`pictures/${id}.json`)) {
      owners.delete(id)
      return null
    }
    const session = await sessions.open(archivePath)
    this.rememberWorksheets(root, session, { scan: true })
    const directory = path.join(session.entriesDir, 'pictures')
    return fs.existsSync(path.join(directory, `${id}.json`)) ? directory : null
  }

  /**
   * Pictures pasted into an archive note are imported into `.fanotes/worksheets/` like everywhere else; before the
   * next pack they are copied into the note's `pictures/` (3). The vault copy stays until no legacy note uses it.
   */
  async absorbWorksheets(root, session) {
    const texts = []
    for (const name of [layout.ENTRY.noteMd, layout.ENTRY.noteFamd]) {
      // Megabytes of handwriting, before every pack: only a text that has the word is decoded and searched for markers.
      const data = await fsp.readFile(path.join(session.entriesDir, name)).catch(() => null)
      if (data?.includes('fanotes-worksheet:')) texts.push(data.toString('utf8'))
    }
    const ids = layout.worksheetIdsIn(texts.join('\n'))
    if (!ids.length) return
    const pictures = path.join(session.entriesDir, 'pictures')
    const present = new Set(await fsp.readdir(pictures).catch(() => []))
    let absorbed = false
    const vaultDirectory = path.join(root, '.fanotes', 'worksheets')
    let vaultFiles = null
    for (const id of ids) {
      if (present.has(`${id}.json`)) continue
      vaultFiles ??= await fsp.readdir(vaultDirectory).catch(() => [])
      const files = vaultFiles.filter((name) => name === `${id}.json` || name.startsWith(`${id}.`))
      if (!files.includes(`${id}.json`)) continue
      await fsp.mkdir(pictures, { recursive: true, mode: 0o700 })
      // The record last: with it in place, the picture's other files are taken as copied.
      for (const name of files.sort((a, b) => Number(a === `${id}.json`) - Number(b === `${id}.json`))) {
        core.assertEntryName(`pictures/${name}`)
        const source = path.join(vaultDirectory, name)
        const info = await fsp.lstat(source).catch(() => null)
        if (!info?.isFile()) continue
        await writeDurable(path.join(pictures, name), await fsp.readFile(source))
        absorbed = true
      }
    }
    if (absorbed) this.rememberWorksheets(root, session, { scan: true })
  }

  /** A sync pull is about to replace or remove this archive: its current version is kept in the history first (when new). */
  async snapshotBeforeReplace(root, archivePath) {
    const bytes = await fsp.readFile(archivePath)
    const archive = core.openFanote(new Uint8Array(bytes))
    await this.snapshotPrevious(root, archivePath, new Uint8Array(bytes), archive.manifest, { force: true })
  }

  /** The sync replaces an archive: see FanoteSessions.replaceArchive. */
  replaceArchive(root, archivePath, write) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return write()
    store.forgetPeek(archivePath)
    return sessions.replaceArchive(archivePath, write)
  }

  /** An archive changed on disk (sync, another program): reload or merge its working copy. */
  async archiveChanged(root, archivePath) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return { action: 'none' }
    store.forgetPeek(archivePath)
    return sessions.archiveChanged(archivePath)
  }

  stop() {
    for (const sessions of this.byRoot.values()) sessions.stop()
  }

  /** True while any open working copy was edited within `withinMs` (background housekeeping waits for a quiet moment). */
  isEditing(withinMs = 30_000) {
    for (const sessions of this.byRoot.values()) {
      for (const session of sessions.list()) {
        if (session.dirty || sessions.now() - (session.lastEditAt ?? 0) < withinMs) return true
      }
    }
    return false
  }

  hasSessions() {
    for (const sessions of this.byRoot.values()) if (sessions.list().length) return true
    return false
  }

  /** After a watcher event: every open working copy of the vault whose archive changed reloads or waits to merge. */
  async checkArchives(root) {
    const sessions = this.byRoot.get(this.rootKey(root))
    if (!sessions) return
    for (const session of sessions.list()) {
      try {
        await sessions.archiveChanged(session.archivePath)
      } catch (error) {
        this.options.log?.('fanote: checking a changed archive failed', { error: String(error?.message || error) })
      }
    }
  }

  /**
   * Previous version of an archive (7.4): a thin snapshot in `.fanotes/history/<sha1(archive path)>/`. It holds the
   * manifest and every entry except document.pdf and preview.pdf; the PDF is only kept when it changed. Local only.
   */
  async snapshotPrevious(root, archivePath, bytes, manifest, { force = false } = {}) {
    // An archive in a linked folder is kept under its vault path (`identityOf`), like a note inside the vault.
    const relative = (this.options.identityOf ? this.options.identityOf(root, archivePath) : null) ?? path.relative(root, archivePath).split(path.sep).join('/')
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return
    const directory = path.join(root, '.fanotes', 'history', crypto.createHash('sha1').update(relative).digest('hex'))
    // The pace is checked before anything is read or zipped: most packs of a note being edited cut no snapshot.
    const lastAt = this.lastSnapshotAt.get(directory)
    if (!force && lastAt !== undefined && Date.now() - lastAt < HISTORY_MIN_INTERVAL_MS) return { paced: true }
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
    const indexPath = path.join(directory, 'fanote-index.json')
    let index = { v: 1, path: relative, snapshots: [] }
    try {
      const parsed = JSON.parse(await fsp.readFile(indexPath, 'utf8'))
      if (parsed?.v === 1 && Array.isArray(parsed.snapshots)) index = parsed
    } catch { /* first snapshot */ }
    const newest = index.snapshots.at(-1)
    const newestAt = newest ? Date.parse(newest.at) : NaN
    if (Number.isFinite(newestAt)) this.lastSnapshotAt.set(directory, newestAt)
    if (!force && Number.isFinite(newestAt) && Date.now() - newestAt < HISTORY_MIN_INTERVAL_MS) return { paced: true }
    if (newest && newest.contentHash === manifest.contentHash && newest.documentSha256 === (manifest.entries['document.pdf']?.sha256 ?? null)) return
    // An archive that was not read as a whole comes with its entries, read when they are asked for.
    const archive = bytes instanceof Uint8Array ? core.openFanote(bytes) : bytes
    const documentSha = manifest.entries['document.pdf']?.sha256 ?? null
    const previousDocument = index.snapshots.find((item) => item.documentIncluded && item.documentSha256 === documentSha)
    const zipEntries = [{ name: 'manifest.json', data: new TextEncoder().encode(core.canonicalJson(manifest)), method: core.METHOD_DEFLATED }]
    let documentIncluded = false
    for (const name of archive.names) {
      if (name === 'preview.pdf') continue
      if (name === 'document.pdf') {
        if (previousDocument) continue
        documentIncluded = true
      }
      zipEntries.push({ name, data: await archive.read(name), method: core.isStoredByName(name) ? core.METHOD_STORED : core.METHOD_DEFLATED })
    }
    zipEntries.sort((a, b) => (a.name === 'manifest.json' ? -1 : b.name === 'manifest.json' ? 1 : core.compareEntryNames(a.name, b.name)))
    const id = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${crypto.randomBytes(3).toString('hex')}`
    await fsp.writeFile(path.join(directory, `${id}.fanote-snapshot`), await zipPool.writeZip(core, zipEntries), { mode: 0o600 })
    this.lastSnapshotAt.set(directory, Date.now())
    index.snapshots.push({ id, at: new Date().toISOString(), contentHash: manifest.contentHash, documentSha256: documentSha, documentIncluded })
    while (index.snapshots.length > HISTORY_KEEP) {
      const dropped = index.snapshots.shift()
      // A dropped snapshot that carries the PDF hands it on to the oldest later snapshot that needs it, so the history
      // keeps shrinking to HISTORY_KEEP while the PDF stays unchanged (the PDF is stored once, never duplicated).
      if (dropped.documentIncluded) {
        const dependent = index.snapshots.find((item) => item.documentSha256 === dropped.documentSha256 && !item.documentIncluded)
        if (dependent) {
          try {
            await handOnDocument(directory, dropped, dependent)
            dependent.documentIncluded = true
          } catch (error) {
            // The holder is unreadable: the next snapshot of this PDF simply carries it again.
            this.options.log?.('fanote: handing on a history PDF failed', { error: String(error?.message || error) })
          }
        }
      }
      await fsp.rm(path.join(directory, `${dropped.id}.fanote-snapshot`), { force: true })
    }
    const temporary = `${indexPath}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 })
    await fsp.rename(temporary, indexPath)
  }
}

/** Moves document.pdf from a thin snapshot about to be dropped into the snapshot that still depends on it. */
const handOnDocument = async (directory, holder, dependent) => {
  const holderBytes = new Uint8Array(await fsp.readFile(path.join(directory, `${holder.id}.fanote-snapshot`)))
  const holderZip = core.readZipDirectory(holderBytes)
  const pdf = holderZip.byName.get('document.pdf')
  if (!pdf) throw new Error('the holder snapshot has no document.pdf')
  const document = core.extractZipEntry(holderBytes, pdf)
  const target = path.join(directory, `${dependent.id}.fanote-snapshot`)
  const targetBytes = new Uint8Array(await fsp.readFile(target))
  const targetZip = core.readZipDirectory(targetBytes)
  if (targetZip.byName.has('document.pdf')) return
  const entries = targetZip.entries.filter((entry) => !entry.directory)
    .map((entry) => ({ name: entry.name, data: core.extractZipEntry(targetBytes, entry), method: core.isStoredByName(entry.name) ? core.METHOD_STORED : core.METHOD_DEFLATED }))
  entries.push({ name: 'document.pdf', data: document, method: core.isStoredByName('document.pdf') ? core.METHOD_STORED : core.METHOD_DEFLATED })
  entries.sort((a, b) => (a.name === 'manifest.json' ? -1 : b.name === 'manifest.json' ? 1 : core.compareEntryNames(a.name, b.name)))
  const temporary = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(temporary, await zipPool.writeZip(core, entries), { mode: 0o600 })
  await fsp.rename(temporary, target)
}

/** The vault root of a working copy: the ancestor of its archive path whose key (either spelling) names the folder. */
const rootOfWorkFolder = (archivePath, vaultName) => {
  let current = path.dirname(path.resolve(archivePath))
  for (;;) {
    if (vaultKey(current, false) === vaultName || vaultKey(current, true) === vaultName) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

module.exports = { HISTORY_KEEP, FanoteVault, logicalTreeEntry, mapTreeEntries, vaultKey }
