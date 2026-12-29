'use strict'

const { originalPath } = require('./windowsNames.mjs')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const core = require('./fanote-core.bundle.cjs')
const { makeFolders } = require('./folder-guard.cjs')
const { renameWithRetry } = require('./fs-retry.cjs')
const {
  MAX_FORCED_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_BYTES,
  SHORT_RETENTION_MS,
  nextSnapshotTier,
  retainSnapshots,
  snapshotExtension,
  versionsOfNote,
} = require('./noteHistoryPolicy.mjs')

const historyFolderName = (relativePath) => crypto
  .createHash('sha1')
  .update(originalPath(relativePath.replace(/\\/gu, '/')))
  .digest('hex')

const historyRoot = (vaultRoot) => path.join(vaultRoot, '.fanotes', 'history')

const snapshotDir = (vaultRoot, relativePath) => path.join(historyRoot(vaultRoot), historyFolderName(relativePath))

/** A folder for versions of a note that is gone and whose path another one has: no path leads to its name, the index says which it was. */
const apartDir = (vaultRoot, relativePath) => snapshotDir(vaultRoot, `${relativePath}\n${crypto.randomBytes(8).toString('hex')}`)

const indexPath = (directory) => path.join(directory, 'index.json')

const resolveNow = (now) => {
  if (now instanceof Date) return now.getTime()
  if (typeof now === 'number' && Number.isFinite(now)) return now
  if (typeof now === 'string') {
    const parsed = Date.parse(now)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

const SNAPSHOT_ID = /^[A-Za-z0-9._-]+$/u

/**
 * One operation at a time per history folder. Every operation reads the index, changes it and writes it back, so
 * two overlapping ones (a save and the history panel, say) would lose each other's entry and leave an orphan file.
 */
const queues = new Map()
const exclusive = (directory, task) => {
  const previous = queues.get(directory) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.catch(() => {})
  queues.set(directory, tail)
  tail.then(() => { if (queues.get(directory) === tail) queues.delete(directory) })
  return run
}

/** Writes `data` and flushes it to disk, so an index never points at a file that a crash left empty. */
const writeSynced = async (target, data) => {
  const handle = await fsp.open(target, 'w', 0o600)
  try {
    await handle.writeFile(data, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
}

const snapshotFileName = (entry) => `${entry.id}${entry.ext === '.famd' ? '.famd' : '.md'}`

/** A damaged index as it was read: kept beside the new one before that replaces it. */
const DAMAGED = Symbol('damaged index')

/** The versions whose files are there, for an index that is missing or damaged. Weekly ones never expire, so finding them deletes none. */
const indexFromFiles = async (directory, damaged) => {
  const index = { format: 'fanotes-history-v1', snapshots: [] }
  if (damaged) index[DAMAGED] = damaged
  const names = await fsp.readdir(directory).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  for (const id of new Set(names.flatMap((name) => (/^\d{4}-\d{2}-\d{2}T[A-Za-z0-9-]+\.(?:md|famd)$/u.test(name) ? [name.slice(0, name.lastIndexOf('.'))] : [])))) {
    const at = Date.parse(id.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z).*$/u, '$1:$2:$3.$4'))
    if (!Number.isFinite(at)) continue
    const ext = names.includes(`${id}.md`) ? '.md' : '.famd'
    const { size } = await fsp.stat(path.join(directory, `${id}${ext}`))
    index.snapshots.push({ id, createdAt: new Date(at).toISOString(), bytes: size, tier: 'week', ext, ...(ext === '.md' && names.includes(`${id}.famd`) ? { companion: true } : {}) })
  }
  index.snapshots.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
  return index
}

const readIndex = async (directory) => {
  let raw = ''
  try {
    raw = await fsp.readFile(indexPath(directory), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.format !== 'fanotes-history-v1' || !Array.isArray(parsed.snapshots)) return await indexFromFiles(directory, raw)
    // An entry that is not an object with a plain id would crash every later pass, or name a file outside this folder.
    parsed.snapshots = parsed.snapshots.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string' && SNAPSHOT_ID.test(entry.id))
    return parsed
  } catch (error) {
    // A missing or damaged index is made anew from the files. After an I/O error it must not be: the
    // next snapshot would replace the index and hide every earlier revision.
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return indexFromFiles(directory, raw)
    throw error
  }
}

const writeIndex = async (directory, index) => {
  await makeFolders(directory, { mode: 0o700 })
  const temporary = path.join(directory, `.index-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`)
  try {
    if (index[DAMAGED]) {
      await fsp.writeFile(path.join(directory, 'index.unreadable.json'), index[DAMAGED], { mode: 0o600, flag: 'wx' }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
    }
    await writeSynced(temporary, `${JSON.stringify(index, null, 2)}\n`)
    await renameWithRetry(temporary, indexPath(directory))
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

const deleteSnapshotFiles = async (directory, entry) => {
  await fsp.rm(path.join(directory, `${entry.id}.md`), { force: true }).catch(() => {})
  await fsp.rm(path.join(directory, `${entry.id}.famd`), { force: true }).catch(() => {})
}

const readSnapshotFile = async (directory, entry) => fsp.readFile(path.join(directory, snapshotFileName(entry)), 'utf8')

const indexesDiffer = (left, right) => JSON.stringify(left) !== JSON.stringify(right)

/** A date the shared rule can read: it differs from one of two others. */
const isDate = (created) => ['1970-01-01T00:00:00Z', '1971-01-01T00:00:00Z'].some((other) => core.madeAtAnotherTime(created, other))

/** The note of a path for the clean-up. `created`: of its `.fanote`; a loose note and an unreadable date have none. */
const noteOf = (created) => ({ madeAtAnotherTime: core.madeAtAnotherTime, ...(isDate(created) ? { created } : {}) })

/** `note`: the note the path has now, as in noteHistoryPolicy.mjs. `there`: false when none is certainly there; then nothing goes. */
const applyRetention = async (index, nowMs, note, there = true) => {
  if (!there) return { kept: index.snapshots, removed: [] }
  const kept = retainSnapshots(index.snapshots, nowMs, note)
  const removed = index.snapshots.filter((snapshot) => !kept.some((item) => item.id === snapshot.id))
  return { kept, removed }
}

const commitIndex = async (directory, index, snapshots, removed) => {
  if (!indexesDiffer(index.snapshots, snapshots) && removed.length === 0) return
  const previous = index.snapshots
  index.snapshots = snapshots
  try {
    await writeIndex(directory, index)
  } catch (error) {
    index.snapshots = previous
    throw error
  }
  for (const entry of removed) await deleteSnapshotFiles(directory, entry)
}

const recordNoteHistorySnapshotNow = async (vaultRoot, relativePath, content, options = {}) => {
  const note = noteOf(options.noteCreated)
  const text = typeof content === 'string' ? content : ''
  const companion = typeof options.companion === 'string' && options.companion.trim() ? options.companion : ''
  const nowMs = resolveNow(options.now)
  const directory = snapshotDir(vaultRoot, relativePath)
  const exists = await fsp.stat(directory).then((info) => info.isDirectory()).catch(() => false)
  if (!text.trim() && !companion) {
    if (!exists) return
    const index = await readIndex(directory)
    const { kept, removed } = await applyRetention(index, nowMs, note, options.there)
    await commitIndex(directory, index, kept, removed)
    return
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  const companionBytes = companion ? Buffer.byteLength(companion, 'utf8') : 0
  // The state a restore is about to replace is kept whatever its size (Android: up to the same size), or the restore stops.
  const limit = options.force ? MAX_FORCED_SNAPSHOT_BYTES : MAX_SNAPSHOT_BYTES
  if (options.force && (bytes > limit || companionBytes > limit)) throw new Error('Diese Notiz ist zu groß für den Verlauf.')
  if (bytes > limit) return
  if (!exists && bytes <= 0 && companionBytes === 0) return
  await makeFolders(directory, { mode: 0o700 })
  const index = await readIndex(directory)
  const { kept, removed } = await applyRetention(index, nowMs, note, options.there)
  const ext = snapshotExtension(relativePath)
  // A version of another note says nothing about this one: neither whether it changed nor how old its last version is.
  const own = versionsOfNote(kept, note)
  const last = [...own, ...(note.created ? versionsOfNote(kept, noteOf()) : [])].sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)).at(-1)
  let changed = true
  if (last) {
    try {
      const previous = await readSnapshotFile(directory, last)
      const previousCompanion = last.companion && last.ext !== '.famd'
        ? await fsp.readFile(path.join(directory, `${last.id}.famd`), 'utf8')
        : ''
      changed = previous !== text || previousCompanion !== companion
    } catch {
      changed = true
    }
  }
  // `force` (a restore is about to replace this state) skips the 12-hour pacing; a weekly entry never expires.
  const tier = changed ? (options.force ? 'week' : nextSnapshotTier(own, nowMs)) : null
  const canStoreCompanion = ext !== '.famd' && companion && companionBytes > 0 && companionBytes <= limit
  if (!changed || !tier || (bytes <= 0 && !canStoreCompanion)) {
    index.path = index.path || originalPath(relativePath)
    await commitIndex(directory, index, kept, removed)
    return
  }
  const createdAt = new Date(nowMs).toISOString()
  const id = `${createdAt.replace(/[:.]/gu, '-')}-${crypto.randomBytes(3).toString('hex')}`
  const entry = {
    id,
    createdAt,
    bytes,
    tier,
    ext,
    ...(canStoreCompanion ? { companion: true } : {}),
    ...(note.created ? { noteCreated: note.created } : {}),
  }
  const primaryPath = path.join(directory, snapshotFileName(entry))
  const companionPath = canStoreCompanion ? path.join(directory, `${id}.famd`) : ''
  try {
    await writeSynced(primaryPath, text)
    if (companionPath) await writeSynced(companionPath, companion)
  } catch (error) {
    await fsp.rm(primaryPath, { force: true }).catch(() => {})
    if (companionPath) await fsp.rm(companionPath, { force: true }).catch(() => {})
    throw error
  }
  const next = [...kept, entry]
  index.path = originalPath(relativePath)
  try {
    await commitIndex(directory, index, next, removed)
  } catch (error) {
    await fsp.rm(primaryPath, { force: true }).catch(() => {})
    if (companionPath) await fsp.rm(companionPath, { force: true }).catch(() => {})
    throw error
  }
}

const recordNoteHistorySnapshot = (vaultRoot, relativePath, content, options = {}) => exclusive(
  snapshotDir(vaultRoot, relativePath),
  () => recordNoteHistorySnapshotNow(vaultRoot, relativePath, content, options),
)

/**
 * Whether a version from the sync, or a save of the window, takes much of the text or ink away that is here: another note took
 * the name, the other device cut it down, or a fault wrote an empty text. What is here is kept at once then, not only every
 * 12 hours. Counted: written lines (also a single one, when nothing of the text is left), and the size of the ink.
 */
const losesMuch = (before, after) => {
  const written = (text) => text.split(/\r?\n/u).filter((line) => line.trim() && !/^(?:\{|<!--)/u.test(line))
  const drawn = (text) => text.length - written(text).reduce((sum, line) => sum + line.length, 0)
  const left = new Set(written(after))
  const lines = written(before)
  const gone = lines.filter((line) => !left.has(line)).length
  return gone * 4 >= Math.max(lines.length, 8) || (lines.length > 0 && left.size === 0) || (drawn(before) > 1000 && drawn(after) * 2 < drawn(before))
}

/** The entries that are surely another note's than the one made at `noteCreated`: both dates readable and different. */
const versionsOfAnother = (snapshots, noteCreated) => snapshots.filter((entry) => core.madeAtAnotherTime(entry.noteCreated, noteCreated))

/**
 * The versions of the note at the path. `noteCreated`: of its `.fanote`; those of another note are left out, they are listed
 * with the versions without a note. `there`: false when no note is certainly there; then all are shown and none cleaned up.
 */
const listNoteHistory = (vaultRoot, relativePath, now = Date.now(), { noteCreated, there = true } = {}) => {
  const directory = snapshotDir(vaultRoot, relativePath)
  return exclusive(directory, () => listNoteHistoryNow(directory, now, noteOf(noteCreated), there))
}

const listNoteHistoryNow = async (directory, now, note, there) => {
  const index = await readIndex(directory)
  const nowMs = resolveNow(now)
  const { kept, removed } = await applyRetention(index, nowMs, note, there)
  if (removed.length > 0 || indexesDiffer(index.snapshots, kept)) {
    await commitIndex(directory, index, kept, removed)
  }
  const another = there ? versionsOfAnother(kept, note.created) : []
  return kept.filter((entry) => !another.includes(entry)).reverse().map(({ id, createdAt, bytes }) => ({ id, createdAt, bytes }))
}

const readNoteHistory = (vaultRoot, relativePath, snapshotId) => readNoteHistoryIn(vaultRoot, historyFolderName(relativePath), snapshotId)

/** The same by the name of the history folder, for a note whose path is not known any more. */
const readNoteHistoryIn = async (vaultRoot, folder, snapshotId) => {
  if (!/^[0-9a-f]{40}$/u.test(folder) || typeof snapshotId !== 'string' || !SNAPSHOT_ID.test(snapshotId)) throw new Error('Ungültiger Verlaufseintrag.')
  const directory = path.join(historyRoot(vaultRoot), folder)
  const index = await readIndex(directory)
  const entry = index.snapshots.find((item) => item.id === snapshotId)
  if (!entry) throw new Error('Dieser Verlaufseintrag existiert nicht mehr.')
  let content
  try {
    content = await readSnapshotFile(directory, entry)
  } catch (error) {
    if (error?.code === 'ENOENT' && entry.ext !== '.famd') {
      content = await fsp.readFile(path.join(directory, `${entry.id}.md`), 'utf8')
    } else {
      throw error
    }
  }
  const result = { id: entry.id, createdAt: entry.createdAt, content, ext: entry.ext === '.famd' ? '.famd' : '.md' }
  if (entry.companion && entry.ext !== '.famd') {
    result.companion = await fsp.readFile(path.join(directory, `${entry.id}.famd`), 'utf8')
  }
  return result
}

/** Every folder with text versions, as `{ folder, path, snapshots }`. Reads only. */
const listAllNoteHistories = async (vaultRoot) => {
  const names = await fsp.readdir(historyRoot(vaultRoot)).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  const result = []
  for (const folder of names.filter((name) => /^[0-9a-f]{40}$/u.test(name))) {
    const index = await readIndex(path.join(historyRoot(vaultRoot), folder)).catch(() => null)
    if (index?.snapshots.length) result.push({ folder, path: typeof index.path === 'string' ? toPosix(index.path) : '', snapshots: index.snapshots.map(({ id, createdAt, bytes, noteCreated }) => ({ id, createdAt, bytes, noteCreated })) })
  }
  return result
}

/** A 12-hour version that is over its time, or one without a tier: only then the note is looked for. */
const mayThin = (index, nowMs) => index.snapshots.some((snapshot) => snapshot.tier !== 'week' && !(nowMs - Date.parse(snapshot.createdAt) < SHORT_RETENTION_MS))

/**
 * The clean-up at the start. `noteAt(path)` answers `{ there: true, noteCreated }` for a note that is certainly there, and
 * `{ there: false }` in every other case: the versions of a note that is gone may be all that is left of it, so nothing of them goes.
 */
const pruneVaultHistory = async (vaultRoot, now = Date.now(), noteAt = async () => ({ there: false })) => {
  const nowMs = resolveNow(now)
  for (const { folder, path: notePath } of await listAllNoteHistories(vaultRoot)) {
    // A folder set apart is of a note that is gone, whatever is at its path.
    if (!notePath || historyFolderName(notePath) !== folder) continue
    const directory = path.join(historyRoot(vaultRoot), folder)
    try {
      await exclusive(directory, async () => {
        const index = await readIndex(directory)
        if (!mayThin(index, nowMs)) return
        const { there, noteCreated } = await noteAt(notePath)
        if (!there) return
        const { kept, removed } = await applyRetention(index, nowMs, noteOf(noteCreated))
        if (removed.length > 0 || indexesDiffer(index.snapshots, kept)) await commitIndex(directory, index, kept, removed)
      })
    } catch (error) {
      console.warn('FaNotes: Verlauf konnte nicht aufgeräumt werden:', error?.message ?? error)
    }
  }
}

const toPosix = (value) => originalPath(String(value).replace(/\\/gu, '/'))

const swapPrefix = (value, from, to) => (value === from ? to : `${to}${value.slice(from.length)}`)

const ARCHIVE_INDEX = 'fanote-index.json'

const readIndexPath = async (directory, name = 'index.json') => {
  try {
    const parsed = JSON.parse(await fsp.readFile(path.join(directory, name), 'utf8'))
    return typeof parsed?.path === 'string' ? toPosix(parsed.path) : ''
  } catch {
    return ''
  }
}

/**
 * History folders that belong to `relativePath`: its own and, with `nested`, those of every note below it
 * (a folder). Each hit is `{ name, directory, notePath }`; the folder name is the key of `notePath`.
 * `archives`: with the versions of `.fanote` files (fanote-history.cjs), which are kept under the path of the archive.
 */
const historyFoldersFor = async (vaultRoot, relativePath, nested = false, { archives = false } = {}) => {
  const from = toPosix(relativePath)
  const found = new Map()
  const own = snapshotDir(vaultRoot, from)
  if (await fsp.stat(own).then((info) => info.isDirectory()).catch(() => false)) {
    found.set(path.basename(own), { name: path.basename(own), directory: own, notePath: from })
  }
  if (nested) {
    let names = []
    try {
      names = await fsp.readdir(historyRoot(vaultRoot), { withFileTypes: true })
    } catch {
      names = []
    }
    for (const entry of names) {
      if (!entry.isDirectory() || found.has(entry.name)) continue
      const directory = path.join(historyRoot(vaultRoot), entry.name)
      const notePath = await readIndexPath(directory) || (archives ? await readIndexPath(directory, ARCHIVE_INDEX) : '')
      if (!notePath.startsWith(`${from}/`)) continue
      // Only a folder whose name is the hash of its recorded path is ours to move.
      if (historyFolderName(notePath) !== entry.name) continue
      found.set(entry.name, { name: entry.name, directory, notePath })
    }
  }
  return [...found.values()]
}

const rewriteIndexPath = (directory, notePath) => exclusive(directory, async () => {
  const archiveIndex = path.join(directory, ARCHIVE_INDEX)
  const raw = await fsp.readFile(archiveIndex, 'utf8').catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
  if (raw !== null) {
    // A damaged one stays as it is: its versions are found by their files.
    let parsed = null
    try { parsed = JSON.parse(raw) } catch { /* damaged */ }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const temporary = `${archiveIndex}.${crypto.randomBytes(4).toString('hex')}.tmp`
      try {
        await writeSynced(temporary, `${JSON.stringify({ ...parsed, path: notePath }, null, 2)}\n`)
        await renameWithRetry(temporary, archiveIndex)
      } catch (error) {
        await fsp.rm(temporary, { force: true }).catch(() => {})
        throw error
      }
    }
    // A folder of an archive has no list of text versions; one is not made for it.
    if (!await fsp.stat(indexPath(directory)).then(() => true, () => false)) return
  }
  const index = await readIndex(directory)
  index.path = notePath
  await writeIndex(directory, index)
})

/**
 * Moves the version history along with a renamed or moved note (or every note of a folder).
 * An existing history at the destination is never replaced or lost. Returns the number of folders moved.
 */
const relocateNoteHistory = async (vaultRoot, fromPath, toPath, nested = false) => {
  const from = toPosix(fromPath)
  const to = toPosix(toPath)
  if (from === to) return 0
  let moved = 0
  for (const item of await historyFoldersFor(vaultRoot, from, nested, { archives: true })) {
    const nextPath = swapPrefix(item.notePath, from, to)
    const destination = snapshotDir(vaultRoot, nextPath)
    try {
      // A note can only be moved to a free path: a history that lies there is of one that is gone. It stays, in a folder of its own.
      if (await fsp.stat(destination).then(() => true, () => false)) await exclusive(destination, () => renameWithRetry(destination, apartDir(vaultRoot, nextPath)))
      // After whatever still writes into the folder.
      await exclusive(item.directory, () => renameWithRetry(item.directory, destination))
      await rewriteIndexPath(destination, nextPath)
      moved += 1
    } catch (error) {
      console.warn('FaNotes: Verlauf konnte nicht mit verschoben werden:', error?.message ?? error)
    }
  }
  return moved
}

/** Copies the history of a note (or of every note of a folder) to the copy's path. Returns the folders copied. */
const copyNoteHistory = async (vaultRoot, fromPath, toPath, nested = false) => {
  const from = toPosix(fromPath)
  const to = toPosix(toPath)
  let copied = 0
  for (const item of await historyFoldersFor(vaultRoot, from, nested)) {
    const nextPath = swapPrefix(item.notePath, from, to)
    const destination = snapshotDir(vaultRoot, nextPath)
    if (await fsp.stat(destination).then(() => true, () => false)) continue
    try {
      await fsp.cp(item.directory, destination, { recursive: true, errorOnExist: true, force: false })
      await rewriteIndexPath(destination, nextPath)
      copied += 1
    } catch (error) {
      await fsp.rm(destination, { recursive: true, force: true }).catch(() => {})
      console.warn('FaNotes: Verlauf konnte nicht kopiert werden:', error?.message ?? error)
    }
  }
  return copied
}

/** The ids of the text versions kept for an entry now, as `[{ path, ids }]`: for `setLaterApart`. */
const versionIdsOf = async (folders) => Promise.all(folders.map(async ({ directory, notePath }) => ({ path: notePath, ids: (await readIndex(directory)).snapshots.map(({ id }) => id) })))

/**
 * A note is back at `notePath` and had the versions `ids` when it went. What was kept there since is of another note that had
 * the name for a while: it goes into a folder of its own and is listed with the versions without a note.
 */
const setLaterApart = (vaultRoot, notePath, ids) => {
  const directory = snapshotDir(vaultRoot, notePath)
  return exclusive(directory, async () => {
    const index = await readIndex(directory)
    const later = index.snapshots.filter((snapshot) => !ids.includes(snapshot.id))
    if (!later.length) return
    const apart = apartDir(vaultRoot, notePath)
    await makeFolders(apart, { mode: 0o700 })
    for (const { id } of later) {
      for (const name of [`${id}.md`, `${id}.famd`]) await fsp.copyFile(path.join(directory, name), path.join(apart, name)).catch((error) => { if (error?.code !== 'ENOENT') throw error })
    }
    await writeIndex(apart, { ...index, path: toPosix(notePath), snapshots: later })
    await commitIndex(directory, index, index.snapshots.filter((snapshot) => !later.includes(snapshot)), later)
  })
}

module.exports = {
  MAX_SNAPSHOT_BYTES,
  exclusive,
  historyFolderName,
  historyRoot,
  historyFoldersFor,
  relocateNoteHistory,
  copyNoteHistory,
  setLaterApart,
  versionIdsOf,
  versionsOfAnother,
  recordNoteHistorySnapshot,
  losesMuch,
  listAllNoteHistories,
  listNoteHistory,
  readNoteHistory,
  readNoteHistoryIn,
  pruneVaultHistory,
}
