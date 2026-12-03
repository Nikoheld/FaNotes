'use strict'

// Working copies of open .fanote notes (docs/FANOTE_FORMAT.md section 7). Editors read and write plain files in
// `<workRoot>/<sessionId>/entries/`, outside the vault, so the vault watcher and sync never see half-written state.
// The archive is written ("packed") after an idle pause, at least every few minutes while editing, before the
// note is renamed, moved, trashed or shared, and on quit. Every pack is atomic and verified (fanote-store.cjs),
// keeps the replaced archive as a thin history snapshot, and merges entry-wise when the archive changed on disk
// meanwhile (sync pulled a newer version); what cannot be merged is kept as a conflict copy. Nothing is dropped.
//
// Layout of a session directory:
//   session.json   { v, archivePath, archiveSha256, baseEntries, manifest, fileState, dirty, ... }
//   entries/       the note's entries as plain files (zip names, validated by the format core)
//   base/          small entries as last opened or packed: the merge base

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const store = require('./fanote-store.cjs')
const { ENTRY } = require('./fanote-layout.cjs')

const { core } = store

const SESSION_VERSION = 1
const BASE_MAX_BYTES = 8 * 1024 * 1024
const LARGE_STORED_BYTES = 32 * 1024 * 1024

const DEFAULT_TIMINGS = Object.freeze({
  tickMs: 2_000,
  idleMs: 10_000,
  idleLargeMs: 60_000,
  maxDirtyMs: 2 * 60_000,
  maxDirtyLargeMs: 10 * 60_000,
  closeCleanAfterMs: 10 * 60_000,
  maxCleanSessions: 16,
  previewIdleMs: 5 * 60_000,
  previewRetryMs: 5 * 60_000,
})

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const toUint8 = (buffer) => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
const sessionIdFor = (archivePath) => crypto.createHash('sha1').update(path.resolve(archivePath)).digest('hex').slice(0, 24)

/** Resolves an entry name below `directory`; refuses anything the format core would refuse or that escapes. */
const entryTarget = (directory, name) => {
  core.assertEntryName(name)
  const target = path.resolve(directory, ...name.split('/'))
  const relative = path.relative(directory, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new core.FanoteError('bad-entry-name', `Entry ${name} leaves the working copy`)
  return target
}

const writeNewFile = async (target, data) => {
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
  const handle = await fsp.open(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try { await handle.writeFile(data) } finally { await handle.close() }
}

const writeJsonAtomic = async (target, value) => {
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  const handle = await fsp.open(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fsp.rename(temporary, target)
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
        // Temp files of an atomic write in progress are not entries.
        if (/^\.fanotes-\d+\.[0-9a-f]+\.tmp$/u.test(entry.name) || entry.name.endsWith('.tmp')) continue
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
   * @param {(archivePath: string, previousBytes: Uint8Array, manifest: object) => Promise<void>} [options.snapshotPrevious]
   * @param {(message: string, detail?: object) => void} [options.log]
   */
  constructor(options) {
    this.workRoot = options.workRoot
    this.appVersion = options.appVersion
    this.deviceName = options.deviceName || os.hostname()
    this.onPacked = options.onPacked || (() => {})
    this.onReloaded = options.onReloaded || (() => {})
    this.onConflict = options.onConflict || (() => {})
    this.renderPreview = options.renderPreview || null
    this.snapshotPrevious = options.snapshotPrevious || null
    this.prepareEntries = options.prepareEntries || null
    this.log = options.log || (() => {})
    this.now = options.now || (() => Date.now())
    this.timings = { ...DEFAULT_TIMINGS, ...(options.timings || {}) }
    this.serializeWrite = typeof options.serializeWrite === 'function' ? options.serializeWrite : (_archivePath, operation) => operation()
    this.sessions = new Map()
    this.locks = new Map()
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

  /** Serialises every operation on one archive (open, pack, reload, close). */
  withLock(archivePath, operation) {
    const key = path.resolve(archivePath)
    const previous = this.locks.get(key) || Promise.resolve()
    const next = previous.catch(() => {}).then(operation)
    const tail = next.catch(() => {})
    this.locks.set(key, tail)
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key) })
    return next
  }

  sessionDir(archivePath) {
    return path.join(this.workRoot, sessionIdFor(archivePath))
  }

  get(archivePath) {
    return this.sessions.get(path.resolve(archivePath)) || null
  }

  list() {
    return [...this.sessions.values()]
  }

  /** The open session of the archive, or a new one (after crash recovery of a leftover directory). */
  open(archivePath, { readOnlyOk = false } = {}) {
    const key = path.resolve(archivePath)
    const existing = this.sessions.get(key)
    if (existing) {
      existing.lastAccessAt = this.now()
      return Promise.resolve(existing)
    }
    return this.withLock(key, async () => {
      const again = this.sessions.get(key)
      if (again) return again
      const directory = this.sessionDir(key)
      if (await fsp.lstat(path.join(directory, 'session.json')).then(() => true, () => false)) {
        // A session left by a crash or an unclean quit: recover it before opening the note again (7.5).
        await this.recoverDirectory(directory)
      }
      const session = await this.extract(key, { readOnlyOk })
      this.sessions.set(key, session)
      this.start()
      return session
    })
  }

  async extract(archivePath, { readOnlyOk = false } = {}) {
    const { archive, sha256: archiveSha256, info: archiveInfo } = await store.readFanoteFile(archivePath)
    if (archive.readOnly && !readOnlyOk) throw Object.assign(new Error('Diese Notiz braucht eine neuere FaNotes-Version.'), { code: 'fanote-read-only' })
    const directory = this.sessionDir(archivePath)
    await fsp.rm(directory, { recursive: true, force: true })
    await fsp.mkdir(path.join(directory, 'entries'), { recursive: true, mode: 0o700 })
    await fsp.mkdir(path.join(directory, 'base'), { recursive: true, mode: 0o700 })
    const entriesDir = path.join(directory, 'entries')
    const baseDir = path.join(directory, 'base')
    const baseEntries = {}
    for (const name of archive.names) {
      const data = await archive.read(name)
      baseEntries[name] = sha256(data)
      await writeNewFile(entryTarget(entriesDir, name), data)
      if (data.length <= BASE_MAX_BYTES && name !== ENTRY.preview) await writeNewFile(entryTarget(baseDir, name), data)
    }
    const fileState = await walkFiles(entriesDir)
    const manifest = archive.manifest
    const session = {
      v: SESSION_VERSION,
      id: sessionIdFor(archivePath),
      directory,
      entriesDir,
      baseDir,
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
      // A hand edit inside an archive tool (hash-mismatch warnings) is taken as the content: pack once to fix it.
      needsRewrite: archive.warnings.length > 0,
      baseEntries,
      fileState: fileStateObject(fileState),
      dirty: false,
      firstDirtyAt: 0,
      lastEditAt: 0,
      lastPackAt: 0,
      lastPreviewAttemptAt: 0,
      openedAt: this.now(),
      lastAccessAt: this.now(),
      large: archiveIsLarge(new Map(archive.names.map((name) => [name, { size: archive.directory.byName.get(name).size }]))),
    }
    await this.persist(session)
    return session
  }

  async persist(session) {
    const record = {
      v: SESSION_VERSION,
      archivePath: session.archivePath,
      archiveSha256: session.archiveSha256,
      baseEntries: session.baseEntries,
      manifest: session.manifest,
      fileState: session.fileState,
      dirty: session.dirty,
      openedAt: session.openedAt,
      lastEditAt: session.lastEditAt,
      lastPackAt: session.lastPackAt,
    }
    await writeJsonAtomic(path.join(session.directory, 'session.json'), record)
  }

  /** Absolute path of an entry in the working copy (the file may not exist yet). */
  entryPath(session, name) {
    session.lastAccessAt = this.now()
    return name ? entryTarget(session.entriesDir, name) : session.entriesDir
  }

  /** Notes a change in the working copy. Called after editor writes; the tick also finds changes by itself. */
  async refreshDirty(session) {
    const state = await walkFiles(session.entriesDir)
    if (sameFileState(state, session.fileState)) return session.dirty
    if (!session.dirty) {
      session.dirty = true
      session.firstDirtyAt = this.now()
    }
    session.lastEditAt = this.now()
    session.fileState = fileStateObject(state)
    await this.persist(session).catch(() => {})
    return true
  }

  markEdited(archivePath) {
    const session = this.get(archivePath)
    if (!session) return Promise.resolve(false)
    return this.refreshDirty(session)
  }

  /** Reads the working copy: entry name -> bytes, plus the file state it was read at. */
  async readWorkingCopy(session) {
    const state = await walkFiles(session.entriesDir)
    const entries = new Map()
    for (const name of [...state.keys()].sort(core.compareEntryNames)) {
      try { core.assertEntryName(name) } catch { continue }
      entries.set(name, toUint8(await fsp.readFile(entryTarget(session.entriesDir, name))))
    }
    return { entries, state }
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
   */
  packLocked(archivePath, options = {}) {
    return this.serializeWrite(archivePath, () => this.packSerialized(archivePath, options))
  }

  async packSerialized(archivePath, { preview = null, previewFor = null, force = false, reason = 'idle' } = {}) {
    const session = this.get(archivePath)
    if (!session) return { written: false, reason: 'no-session' }
    if (session.readOnly) return { written: false, reason: 'read-only' }
    if (this.prepareEntries) {
      try {
        await this.prepareEntries(session)
      } catch (error) {
        this.log('fanote: preparing entries failed', { archivePath, error: String(error?.message || error) })
      }
    }
    const { entries: working, state } = await this.readWorkingCopy(session)
    let entries = working

    // Did someone else write the archive since we opened or packed it?
    let onDisk = null
    try {
      onDisk = await store.readFanoteFile(archivePath)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        this.log('fanote: archive unreadable while packing; keeping the working copy', { archivePath, code: error?.code })
        return { written: false, reason: 'archive-unreadable' }
      }
    }
    let remoteTaken = null
    if (onDisk && onDisk.sha256 !== session.archiveSha256) {
      const merged = await this.mergeWithDisk(session, entries, onDisk)
      if (merged.conflict) {
        const conflictPath = await this.writeConflictCopy(session, entries)
        await this.reloadLocked(session, onDisk)
        return { written: false, conflictPath, reason: 'conflict' }
      }
      entries = merged.entries
      remoteTaken = merged.remoteTaken
    }

    const records = {}
    for (const [name, data] of entries) if (name !== ENTRY.preview) records[name] = { sha256: sha256(data), size: data.length }
    const contentHash = await core.fanoteContentHash(records)
    const diskManifest = onDisk?.archive.manifest ?? null
    const previousSource = diskManifest?.preview?.source ?? session.manifest.previewSource
    const contentChanged = !diskManifest || diskManifest.contentHash !== contentHash

    let previewInput
    entries = new Map(entries)
    if (preview && previewFor === contentHash) {
      entries.set(ENTRY.preview, preview)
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
    if (!force && !session.needsRewrite && diskManifest && !contentChanged
      && (diskManifest.preview?.source ?? null) === previewSource && diskManifest.title === title) {
      await this.afterPack(session, state, onDisk.sha256, diskManifest, entries, remoteTaken)
      return { written: false, contentHash, reason: 'unchanged' }
    }
    const nowIso = new Date(this.now()).toISOString()
    const { bytes, manifest } = await core.writeFanote({
      kind: session.manifest.kind,
      title,
      created: diskManifest?.created ?? session.manifest.created ?? nowIso,
      modified: contentChanged ? nowIso : (diskManifest?.modified ?? session.manifest.modified ?? nowIso),
      generator: store.generatorFor(this.appVersion),
      entries,
      preview: previewInput,
      legacyExtension: session.manifest.legacyExtension,
      unknownKeys: diskManifest ? onDisk.archive.unknownKeys : session.manifest.unknownKeys,
    })
    const written = await store.writeFanoteFile(archivePath, bytes, {
      exclusive: !onDisk,
      expectedEntries: entries,
      beforeReplace: onDisk && this.snapshotPrevious
        ? async () => {
          try {
            await this.snapshotPrevious(archivePath, onDisk.bytes, onDisk.archive.manifest)
          } catch (error) {
            this.log('fanote: history snapshot failed', { error: String(error?.message || error) })
          }
        }
        : null,
    })
    session.needsRewrite = false
    session.lastPackAt = this.now()
    await this.afterPack(session, state, written.sha256, manifest, entries, remoteTaken)
    this.onPacked({ archivePath, contentHash, previewFresh: previewInput === 'current', contentChanged, reason })
    return { written: true, contentHash, contentChanged }
  }

  /**
   * After a pack (or a pack that found nothing to write): entries taken from the other side and a new preview are
   * written into the working copy, the merge base becomes what is on disk now, and the session is clean unless the
   * working copy changed while packing.
   */
  async afterPack(session, state, archiveSha256, manifest, entries, remoteTaken) {
    const updates = new Map(remoteTaken ?? [])
    const currentPreview = await fsp.readFile(entryTarget(session.entriesDir, ENTRY.preview)).catch(() => null)
    const packedPreview = entries.get(ENTRY.preview)
    if (packedPreview && (!currentPreview || Buffer.compare(currentPreview, Buffer.from(packedPreview.buffer, packedPreview.byteOffset, packedPreview.byteLength)) !== 0)) {
      updates.set(ENTRY.preview, packedPreview)
    }
    for (const [name, data] of updates) {
      const target = entryTarget(session.entriesDir, name)
      if (!data) {
        await fsp.rm(target, { force: true })
        continue
      }
      const temporary = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`
      await writeNewFile(temporary, data)
      await fsp.rename(temporary, target)
    }
    session.archiveSha256 = archiveSha256
    session.archiveIdentity = await fsp.lstat(session.archivePath).then((info) => store.fileIdentity(info), () => null)
    session.manifest = {
      ...session.manifest,
      title: manifest.title,
      created: manifest.created,
      modified: manifest.modified,
      contentHash: manifest.contentHash,
      previewSource: manifest.preview?.source ?? null,
    }
    const contentEntries = [...entries].filter(([name]) => name !== ENTRY.preview)
    session.baseEntries = Object.fromEntries(contentEntries.map(([name, data]) => [name, sha256(data)]))
    await fsp.rm(session.baseDir, { recursive: true, force: true })
    await fsp.mkdir(session.baseDir, { recursive: true, mode: 0o700 })
    for (const [name, data] of contentEntries) if (data.length <= BASE_MAX_BYTES) await writeNewFile(entryTarget(session.baseDir, name), data)
    const current = await walkFiles(session.entriesDir)
    // Our own updates changed some files on purpose; any other difference is an edit made while packing.
    const untouched = (map) => new Map([...map].filter(([name]) => !updates.has(name)))
    const editedSince = !sameFileState(untouched(current), untouched(state))
    session.fileState = fileStateObject(current)
    session.dirty = editedSince
    session.firstDirtyAt = editedSince ? this.now() : 0
    if (editedSince) session.lastEditAt = this.now()
    await this.persist(session).catch(() => {})
  }

  /**
   * Entry-wise three-way merge of the working copy with an archive that changed on disk (7.5 step 3). An entry
   * changed on one side only takes that side; preview.pdf takes either side; anything changed on both sides is a
   * conflict (the caller keeps both versions).
   */
  async mergeWithDisk(session, local, onDisk) {
    const remote = await onDisk.archive.readAll()
    const remoteHashes = new Map([...remote].map(([name, data]) => [name, sha256(data)]))
    const localHashes = new Map([...local].map(([name, data]) => [name, sha256(data)]))
    const names = new Set([...remote.keys(), ...local.keys(), ...Object.keys(session.baseEntries)])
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
      } else if (l === base) {
        if (r) merged.set(name, remote.get(name))
        remoteTaken.set(name, r ? remote.get(name) : null)
      } else if (r === base) {
        if (l) merged.set(name, local.get(name))
      } else {
        return { conflict: true }
      }
    }
    return { conflict: false, entries: merged, remoteTaken }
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
    const { bytes } = await core.writeFanote({
      kind: session.manifest.kind,
      title: path.basename(target, '.fanote'),
      created: session.manifest.created ?? nowIso,
      modified: nowIso,
      generator: store.generatorFor(this.appVersion),
      entries: withPreview,
      preview,
      legacyExtension: session.manifest.legacyExtension,
      unknownKeys: session.manifest.unknownKeys,
    })
    await store.writeFanoteFile(target, bytes, { exclusive: true, expectedEntries: withPreview })
    this.log('fanote: kept both versions as a conflict copy', { archivePath: session.archivePath, conflictPath: target })
    this.onConflict({ archivePath: session.archivePath, conflictPath: target })
    return target
  }

  /** Replaces a clean working copy with the archive on disk (sync pulled a newer version). */
  async reloadLocked(session, onDisk = null) {
    const current = onDisk || await store.readFanoteFile(session.archivePath)
    const fresh = await this.extract(session.archivePath)
    Object.assign(session, fresh, { lastAccessAt: this.now() })
    this.sessions.set(path.resolve(session.archivePath), session)
    this.onReloaded({ archivePath: session.archivePath, contentHash: current.archive.manifest.contentHash })
  }

  /**
   * The archive changed on disk (sync, another program). A clean session reloads; a dirty one merges at its
   * next pack. A deleted archive closes a clean session; a dirty one is written back (edits are never dropped).
   */
  archiveChanged(archivePath) {
    const session = this.get(archivePath)
    if (!session) return Promise.resolve({ action: 'none' })
    return this.withLock(archivePath, async () => {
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
          await this.dropLocked(live)
          return { action: 'closed' }
        }
        return { action: 'unreadable' }
      }
      if (onDisk.sha256 === live.archiveSha256) {
        live.archiveIdentity = store.fileIdentity(onDisk.info)
        return { action: 'none' }
      }
      if (live.dirty) return { action: 'pending' }
      await this.reloadLocked(live, onDisk)
      return { action: 'reloaded' }
    })
  }

  async dropLocked(session) {
    this.sessions.delete(path.resolve(session.archivePath))
    await fsp.rm(session.directory, { recursive: true, force: true })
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
      if (session.dirty) return { closed: false }
      await this.dropLocked(session)
      return { closed: true }
    })
  }

  /** Before a rename, move, trash, share or export: pack (no preview wait) so the archive is complete. */
  async flush(archivePath, reason = 'flush') {
    const session = this.get(archivePath)
    if (!session) return { written: false }
    await this.refreshDirty(session)
    if (!session.dirty && !session.needsRewrite) return { written: false }
    return this.pack(archivePath, { reason })
  }

  /** Quit, logout, suspend, vault switch: pack every dirty session within the budget (7.3). */
  async packAll({ budgetMs = 15_000, reason = 'quit' } = {}) {
    const started = this.now()
    const results = []
    for (const session of this.list()) {
      if (this.now() - started > budgetMs) {
        results.push({ archivePath: session.archivePath, skipped: true })
        continue
      }
      try {
        await this.refreshDirty(session)
        if (session.dirty || session.needsRewrite) results.push({ archivePath: session.archivePath, ...(await this.pack(session.archivePath, { reason })) })
      } catch (error) {
        results.push({ archivePath: session.archivePath, error: String(error?.message || error) })
      }
    }
    return results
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

  async tick() {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.now()
      let clean = 0
      for (const session of this.list().sort((a, b) => b.lastAccessAt - a.lastAccessAt)) {
        try {
          await this.refreshDirty(session)
          if (session.dirty || session.needsRewrite) {
            const idle = session.large ? this.timings.idleLargeMs : this.timings.idleMs
            const max = session.large ? this.timings.maxDirtyLargeMs : this.timings.maxDirtyMs
            if (now - session.lastEditAt >= idle || now - session.firstDirtyAt >= max || session.needsRewrite) {
              await this.pack(session.archivePath, { reason: 'idle' })
            }
            continue
          }
          clean += 1
          const stale = session.manifest.previewSource !== session.manifest.contentHash
          if (stale && this.renderPreview && now - session.lastEditAt >= this.timings.previewIdleMs
            && now - session.lastPreviewAttemptAt >= this.timings.previewRetryMs) {
            session.lastPreviewAttemptAt = now
            await this.refreshPreview(session.archivePath)
          }
          if (now - session.lastAccessAt >= this.timings.closeCleanAfterMs || clean > this.timings.maxCleanSessions) {
            await this.close(session.archivePath)
          }
        } catch (error) {
          this.log('fanote: session tick failed', { archivePath: session.archivePath, error: String(error?.message || error) })
        }
      }
    } finally {
      this.ticking = false
    }
  }

  /** Renders the preview for the current content (if the renderer can) and packs it in. */
  async refreshPreview(archivePath) {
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
    const result = await this.pack(archivePath, { preview: bytes, previewFor: contentHash, reason: 'preview' })
    return { rendered: result.written === true, ...result }
  }

  /** Crash recovery at start: every leftover session directory of this vault (7.5). */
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
      if (!/^[0-9a-f]{24}$/u.test(name)) continue
      if ([...this.sessions.values()].some((session) => session.directory === directory)) continue
      results.push({ directory, ...(await this.recoverDirectory(directory)) })
    }
    return results
  }

  async recoverDirectory(directory) {
    let record
    try {
      record = JSON.parse(await fsp.readFile(path.join(directory, 'session.json'), 'utf8'))
      if (record?.v !== SESSION_VERSION || typeof record.archivePath !== 'string') throw new Error('unknown session record')
    } catch (error) {
      // Never delete what cannot be understood: it may hold the only copy of an edit.
      this.log('fanote: unreadable working copy kept for inspection', { directory, error: String(error?.message || error) })
      return { action: 'kept-unreadable' }
    }
    const archivePath = record.archivePath
    if (sessionIdFor(archivePath) !== path.basename(directory)) {
      this.log('fanote: working copy does not belong to its archive path; kept', { directory })
      return { action: 'kept-unreadable' }
    }
    const session = {
      ...record,
      id: path.basename(directory),
      directory,
      entriesDir: path.join(directory, 'entries'),
      baseDir: path.join(directory, 'base'),
      kind: record.manifest?.kind,
      readOnly: false,
      needsRewrite: false,
      firstDirtyAt: 0,
      lastPreviewAttemptAt: 0,
      lastAccessAt: this.now(),
    }
    // Dirty is decided by content, not by the flag: a crash can come before the flag was written.
    const { entries } = await this.readWorkingCopy(session)
    const changed = [...entries].some(([name, data]) => name !== ENTRY.preview && session.baseEntries[name] !== sha256(data))
      || Object.keys(session.baseEntries).some((name) => name !== ENTRY.preview && !entries.has(name))
    const key = path.resolve(archivePath)
    if (!changed) {
      await fsp.rm(directory, { recursive: true, force: true })
      return { action: 'removed-clean' }
    }
    session.dirty = true
    session.lastEditAt = this.now()
    this.sessions.set(key, session)
    try {
      const archiveExists = await fsp.lstat(archivePath).then(() => true, () => false)
      if (!archiveExists) await fsp.mkdir(path.dirname(archivePath), { recursive: true })
      const result = await this.packLocked(archivePath, { reason: 'recovery' })
      const live = this.get(archivePath)
      if (live && !live.dirty) await this.dropLocked(live)
      else this.sessions.delete(key)
      return { action: result.conflictPath ? 'conflict-copy' : 'packed', ...result }
    } catch (error) {
      this.sessions.delete(key)
      this.log('fanote: recovery could not pack; working copy kept', { archivePath, error: String(error?.message || error) })
      return { action: 'kept-error', error: String(error?.message || error) }
    }
  }
}

module.exports = { DEFAULT_TIMINGS, FanoteSessions, conflictCopyPath, sessionIdFor, walkFiles }
