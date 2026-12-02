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
const { FanoteSessions } = require('./fanote-sessions.cjs')

const { core } = store

const HISTORY_KEEP = 30

const vaultKey = (root) => crypto.createHash('sha1').update(path.resolve(root)).digest('hex').slice(0, 16)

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
 * its path until the straggler is converted (11.4).
 * `absoluteOf(entry)` gives the archive's absolute path.
 */
const mapTreeEntries = async (entries, absoluteOf) => {
  const taken = new Set(entries.filter((entry) => entry.kind === 'file' && entry.extension !== 'fanote').map((entry) => entry.name.normalize('NFC').toLowerCase()))
  // Story folders are listed as files with extension "story".
  const result = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || entry.extension !== 'fanote') {
      result.push(entry)
      continue
    }
    const summary = await store.peekFanote(await absoluteOf(entry))
    const mapped = logicalTreeEntry(entry, summary)
    if (!mapped || taken.has(mapped.name.normalize('NFC').toLowerCase())) {
      result.push({ ...entry, archivePath: entry.relativePath, ...(summary?.error ? { fanoteError: summary.error } : summary?.readOnly ? { fanoteReadOnly: true } : {}) })
      continue
    }
    taken.add(mapped.name.normalize('NFC').toLowerCase())
    result.push(mapped)
  }
  return result
}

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
  }

  workRoot(root) {
    return path.join(this.options.userDataDir, 'fanote-work', vaultKey(root))
  }

  /** The sessions of one vault (created on first use; crash recovery runs separately via recover()). */
  sessions(root) {
    const key = path.resolve(root)
    let sessions = this.byRoot.get(key)
    if (sessions) return sessions
    sessions = new FanoteSessions({
      workRoot: this.workRoot(key),
      appVersion: this.options.appVersion,
      deviceName: this.options.deviceName?.(),
      timings: this.options.timings,
      log: this.options.log,
      now: this.options.now,
      serializeWrite: this.options.serializeArchiveWrite ? (archivePath, operation) => this.options.serializeArchiveWrite(key, archivePath, operation) : undefined,
      onPacked: (info) => this.options.onPacked?.({ root: key, ...info }),
      onReloaded: (info) => this.options.onReloaded?.({ root: key, ...info }),
      onConflict: (info) => this.options.onConflict?.({ root: key, ...info }),
      renderPreview: this.options.renderPreview ? (session, contentHash) => this.options.renderPreview(key, session, contentHash) : null,
      snapshotPrevious: (archivePath, bytes, manifest) => this.snapshotPrevious(key, archivePath, bytes, manifest),
      prepareEntries: (session) => this.absorbWorksheets(key, session),
    })
    this.byRoot.set(key, sessions)
    return sessions
  }

  /** Crash recovery for a vault: every leftover working copy (7.5). */
  async recover(root) {
    return this.sessions(root).recoverAll()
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

  /** Runs a write into a working copy under the session lock, so a pack never reads half of an edit. */
  async guardWrite(absolutePath, operation) {
    const owner = this.sessionForWorkPath(absolutePath)
    if (!owner) return operation()
    const result = await owner.sessions.withLock(owner.session.archivePath, operation)
    await owner.sessions.markEdited(owner.session.archivePath).catch(() => {})
    return result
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
      const sessions = this.sessions(archive.root)
      const session = await sessions.open(archive.target)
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

  /** Like resolve(), but only finds the archive (for rename, move, trash, reveal): no session is opened. */
  async archiveFor(logical, resolveArchive) {
    for (const candidate of layout.archiveCandidates(logical)) {
      if (candidate.entry !== '' && candidate.logicalNote !== logical) continue
      let archive
      try {
        archive = await resolveArchive(candidate.archive)
      } catch {
        continue
      }
      const summary = await store.peekFanote(archive.target)
      if (summary.error || !summary.kind) continue
      if (!layout.candidateMatches(candidate, summary.kind, summary.legacyExtension)) continue
      return { ...archive, kind: summary.kind, legacyExtension: summary.legacyExtension, logical }
    }
    return null
  }

  /** Packs (no preview wait) and forgets every session of archives at or below `absolutePath`. */
  async release(root, absolutePath) {
    const sessions = this.byRoot.get(path.resolve(root))
    if (!sessions) return
    const resolved = path.resolve(absolutePath)
    for (const session of sessions.list()) {
      if (session.archivePath !== resolved && !isInside(resolved, session.archivePath)) continue
      await sessions.flush(session.archivePath, 'structure')
      await sessions.forget(session.archivePath)
    }
  }

  /** Before a share or export of one note: the archive holds every edit. */
  async flush(root, archivePath, reason = 'flush') {
    const sessions = this.byRoot.get(path.resolve(root))
    return sessions ? sessions.flush(archivePath, reason) : { written: false }
  }

  /**
   * Before a sync scan: pack the small working copies whose last edit is at least `minIdleMs` old, so the scan
   * uploads the edit now instead of the archive from before it (and again after the idle pack).
   */
  async packSettled(root, minIdleMs = 2_000) {
    const sessions = this.byRoot.get(path.resolve(root))
    if (!sessions) return []
    const results = []
    for (const session of sessions.list()) {
      try {
        await sessions.refreshDirty(session)
        if (!session.dirty || session.large || sessions.now() - session.lastEditAt < minIdleMs) continue
        results.push({ archivePath: session.archivePath, ...(await sessions.pack(session.archivePath, { reason: 'sync' })) })
      } catch (error) {
        results.push({ archivePath: session.archivePath, error: String(error?.message || error) })
      }
    }
    return results
  }

  /** Quit, suspend, vault switch: pack every dirty working copy of every vault within the budget. */
  async packAll(options = {}) {
    const results = []
    for (const sessions of this.byRoot.values()) results.push(...await sessions.packAll(options))
    return results
  }

  /** Worksheet files of an open archive (pictures/<id>.*): the directory that holds them, or null. */
  worksheetDirectory(root, id) {
    const sessions = this.byRoot.get(path.resolve(root))
    if (!sessions) return null
    for (const session of sessions.list()) {
      const directory = path.join(session.entriesDir, 'pictures')
      if (Object.prototype.hasOwnProperty.call(session.baseEntries || {}, `pictures/${id}.json`) || fs.existsSync(path.join(directory, `${id}.json`))) return directory
    }
    return null
  }

  /**
   * Pictures pasted into an archive note are imported into `.fanotes/worksheets/` like everywhere else; before the
   * next pack they are copied into the note's `pictures/` (3). The vault copy stays until no legacy note uses it.
   */
  async absorbWorksheets(root, session) {
    const texts = []
    for (const name of [layout.ENTRY.noteMd, layout.ENTRY.noteFamd]) {
      const data = await fsp.readFile(path.join(session.entriesDir, name), 'utf8').catch(() => null)
      if (data) texts.push(data)
    }
    const ids = layout.worksheetIdsIn(texts.join('\n'))
    if (!ids.length) return
    const pictures = path.join(session.entriesDir, 'pictures')
    const present = new Set(await fsp.readdir(pictures).catch(() => []))
    const vaultDirectory = path.join(root, '.fanotes', 'worksheets')
    let vaultFiles = null
    for (const id of ids) {
      if (present.has(`${id}.json`)) continue
      vaultFiles ??= await fsp.readdir(vaultDirectory).catch(() => [])
      const files = vaultFiles.filter((name) => name === `${id}.json` || name.startsWith(`${id}.`))
      if (!files.includes(`${id}.json`)) continue
      await fsp.mkdir(pictures, { recursive: true, mode: 0o700 })
      for (const name of files) {
        core.assertEntryName(`pictures/${name}`)
        const source = path.join(vaultDirectory, name)
        const info = await fsp.lstat(source).catch(() => null)
        if (!info?.isFile()) continue
        await fsp.copyFile(source, path.join(pictures, name))
      }
    }
  }

  /** An archive changed on disk (sync, another program): reload or merge its working copy. */
  async archiveChanged(root, archivePath) {
    const sessions = this.byRoot.get(path.resolve(root))
    if (!sessions) return { action: 'none' }
    store.forgetPeek(archivePath)
    return sessions.archiveChanged(archivePath)
  }

  stop() {
    for (const sessions of this.byRoot.values()) sessions.stop()
  }

  hasSessions() {
    for (const sessions of this.byRoot.values()) if (sessions.list().length) return true
    return false
  }

  /** After a watcher event: every open working copy of the vault whose archive changed reloads or waits to merge. */
  async checkArchives(root) {
    const sessions = this.byRoot.get(path.resolve(root))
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
  async snapshotPrevious(root, archivePath, bytes, manifest) {
    const relative = path.relative(root, archivePath).split(path.sep).join('/')
    if (!relative || relative.startsWith('..')) return
    const archive = core.openFanote(bytes)
    const directory = path.join(root, '.fanotes', 'history', crypto.createHash('sha1').update(relative).digest('hex'))
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
    const indexPath = path.join(directory, 'fanote-index.json')
    let index = { v: 1, path: relative, snapshots: [] }
    try {
      const parsed = JSON.parse(await fsp.readFile(indexPath, 'utf8'))
      if (parsed?.v === 1 && Array.isArray(parsed.snapshots)) index = parsed
    } catch { /* first snapshot */ }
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
    await fsp.writeFile(path.join(directory, `${id}.fanote-snapshot`), core.writeZip(zipEntries), { mode: 0o600 })
    index.snapshots.push({ id, at: new Date().toISOString(), contentHash: manifest.contentHash, documentSha256: documentSha, documentIncluded })
    while (index.snapshots.length > HISTORY_KEEP) {
      const dropped = index.snapshots.shift()
      // A dropped snapshot that carries the PDF hands it on to the next one that needs it.
      if (dropped.documentIncluded && index.snapshots.some((item) => item.documentSha256 === dropped.documentSha256 && !item.documentIncluded)) {
        index.snapshots.unshift(dropped)
        break
      }
      await fsp.rm(path.join(directory, `${dropped.id}.fanote-snapshot`), { force: true })
    }
    const temporary = `${indexPath}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 })
    await fsp.rename(temporary, indexPath)
  }
}

module.exports = { FanoteVault, logicalTreeEntry, mapTreeEntries, vaultKey }
