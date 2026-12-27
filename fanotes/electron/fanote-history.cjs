'use strict'

// Kept versions of `.fanote` archives (docs/FANOTE_FORMAT.md 7.4): thin snapshots in
// `.fanotes/history/<sha1(archive path)>/<id>.fanote-snapshot`, listed in `fanote-index.json` beside them. A snapshot is
// a zip of the manifest and every entry except preview.pdf; document.pdf is stored once per folder and version of the
// PDF. This module writes them, lists them, finds out which note they belong to and reads them back. Local only.
//
// A version belongs to the note whose archive path names its folder. A folder left behind by a rename (older versions of
// the app did not take it along, and a rename on another device or in a file manager never does) belongs to the note with
// the same `created`, which tells two notes apart for life, but only when that is certain: exactly one note of the vault
// has it, and its own versions do not alternate in time with those of the folder. Such versions are read where they lie;
// nothing is moved or deleted for it. Everything else is listed as a history without a note.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')
const store = require('./fanote-store.cjs')
const zipPool = require('./fanote-zip-pool.cjs')
const { exclusive, historyFolderName, historyRoot } = require('./note-history.cjs')
const { renameWithRetry } = require('./fs-retry.cjs')

const { core } = store
const HISTORY_KEEP = 30
// A thin snapshot is cut at most this often per archive. Every pack of a note being typed into replaces the archive
// (idle pack, sync pack), which used to cut a snapshot each time: one every few seconds, all 30 kept ones from the last
// minutes of one editing run, and a zip of the whole archive on the main thread for each.
const HISTORY_MIN_INTERVAL_MS = 10 * 60 * 1000

const INDEX = 'fanote-index.json'
const UNREADABLE_INDEX = 'fanote-index.unreadable.json'
const SNAPSHOT_FILE = /^([A-Za-z0-9._-]+)\.fanote-snapshot$/u
const SNAPSHOT_ID = /^[A-Za-z0-9._-]+$/u
const FOLDER = /^[0-9a-f]{40}$/u
const CONFLICT_COPY = / \(Konflikt [^/]*\)\.fanote$/iu
const DOCUMENT = 'document.pdf'

const folderOf = (root, relative) => path.join(historyRoot(root), historyFolderName(relative))
const snapshotPath = (directory, id) => path.join(directory, `${id}.fanote-snapshot`)
const gone = () => new Error('Diese Version gibt es nicht mehr.')
const compareSnapshotNames = (a, b) => (a.name === 'manifest.json' ? -1 : b.name === 'manifest.json' ? 1 : core.compareEntryNames(a.name, b.name))
const methodOf = (name) => (core.isStoredByName(name) ? core.METHOD_STORED : core.METHOD_DEFLATED)

/** Written beside, flushed, then renamed: a crash never leaves half a file under a name the index or a listing trusts. */
const writeWhole = async (target, data) => {
  const temporary = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    const handle = await fsp.open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameWithRetry(temporary, target)
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

const readIndex = async (directory) => {
  let raw
  try {
    raw = await fsp.readFile(path.join(directory, INDEX), 'utf8')
  } catch (error) {
    // Only a missing file is an empty history. After any other failure the next write would hide every version.
    if (error?.code === 'ENOENT') return { index: null, damaged: null }
    throw error
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.v === 1 && Array.isArray(parsed.snapshots)) {
      parsed.snapshots = parsed.snapshots.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && SNAPSHOT_ID.test(item.id))
      return { index: parsed, damaged: null }
    }
  } catch { /* damaged */ }
  return { index: null, damaged: raw }
}

/** The moment in a snapshot's name (`2026-12-03T10-15-20-123Z-a1b2c3`), else the time of the file. */
const timeOfSnapshot = async (directory, id) => {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)/u.exec(id)
  const at = match ? Date.parse(`${match[1]}:${match[2]}:${match[3]}.${match[4]}`) : NaN
  if (Number.isFinite(at)) return new Date(at).toISOString()
  return new Date((await fsp.stat(snapshotPath(directory, id))).mtimeMs).toISOString()
}

const seen = new Map()
/**
 * What a snapshot file says about itself, or null when it is damaged. A finished snapshot never changes what is asked here
 * but by taking over the PDF. Not store.peekFanote: its memory of archives in the vault is asked for notes with the same
 * `created`, and a kept version is no note.
 */
const lookInto = async (file) => {
  const info = await fsp.stat(file)
  const stamp = `${info.size}:${info.mtimeMs}`
  const known = seen.get(file)
  if (known?.stamp === stamp) return known.about
  let about = null
  try {
    const { names, entries } = await store.readFanoteEntries(file, ['manifest.json'])
    const manifest = core.parseManifest(entries.get('manifest.json'))
    about = {
      created: typeof manifest.created === 'string' ? manifest.created : null,
      kind: manifest.kind ?? null,
      contentHash: manifest.contentHash,
      documentSha256: manifest.entries[DOCUMENT]?.sha256 ?? null,
      documentIncluded: names.includes(DOCUMENT),
      bytes: info.size,
    }
  } catch (error) {
    // What the drive refused says nothing about the file.
    if (/^E[A-Z0-9]+$/u.test(error?.code ?? '')) throw error
  }
  if (seen.size >= 5_000) seen.delete(seen.keys().next().value)
  seen.set(file, { stamp, about })
  return about
}

/**
 * The index of a history folder, completed by the snapshot files it does not name: two snapshots at the same moment
 * lost each other's entry before they were queued, and a damaged index names none.
 */
const loadHistory = async (directory, relative = null) => {
  const { index: stored, damaged } = await readIndex(directory)
  const index = stored ?? { v: 1, path: relative, snapshots: [] }
  const names = await fsp.readdir(directory).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  const files = new Set(names.flatMap((name) => { const match = SNAPSHOT_FILE.exec(name); return match ? [match[1]] : [] }))
  const known = new Set(index.snapshots.map((item) => item.id))
  let found = false
  for (const id of files) {
    if (known.has(id)) continue
    const about = await lookInto(snapshotPath(directory, id))
    if (!about) continue
    const { bytes, ...facts } = about
    index.snapshots.push({ id, at: await timeOfSnapshot(directory, id), ...facts })
    found = true
  }
  if (found) index.snapshots.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
  return { index, damaged, files }
}

const writeIndex = async (directory, index, damaged) => {
  if (damaged !== null) {
    // Kept once: the first damaged index is the one that may still name something.
    await fsp.writeFile(path.join(directory, UNREADABLE_INDEX), damaged, { mode: 0o600, flag: 'wx' }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
  }
  await writeWhole(path.join(directory, INDEX), `${JSON.stringify(index, null, 2)}\n`)
}

/** Moves document.pdf from a snapshot about to be dropped into the one that still depends on it. */
const handOnDocument = async (directory, holder, dependent) => {
  const holderBytes = new Uint8Array(await fsp.readFile(snapshotPath(directory, holder.id)))
  const pdf = core.readZipDirectory(holderBytes).byName.get(DOCUMENT)
  if (!pdf) throw new Error('the holder snapshot has no document.pdf')
  const target = snapshotPath(directory, dependent.id)
  const targetBytes = new Uint8Array(await fsp.readFile(target))
  const targetZip = core.readZipDirectory(targetBytes)
  if (targetZip.byName.has(DOCUMENT)) return
  const entries = []
  for (const entry of targetZip.entries) {
    if (!entry.directory) entries.push({ name: entry.name, data: await core.extractZipEntryAsync(targetBytes, entry), method: methodOf(entry.name) })
  }
  entries.push({ name: DOCUMENT, data: await core.extractZipEntryAsync(holderBytes, pdf), method: methodOf(DOCUMENT) })
  await writeWhole(target, await zipPool.writeZip(core, entries.sort(compareSnapshotNames)))
}

/** The entry whose file really holds this PDF: an entry alone does not prove it, and a version without its PDF is no note. */
const documentHolder = async (directory, snapshots, documentSha) => {
  for (const item of snapshots) {
    if (!item.documentIncluded || item.documentSha256 !== documentSha) continue
    if ((await lookInto(snapshotPath(directory, item.id)).catch(() => null))?.documentIncluded) return item
  }
  return null
}

/**
 * Keeps one version of an archive: `bytes`, or an archive as `store.outlineOfKnown` gives it. `pace` (folder -> time of its newest snapshot) limits how often without `force`.
 * One at a time per folder: two that read the index together would lose one entry.
 */
const recordSnapshot = async ({ root, relative, bytes, manifest, force = false, pace = new Map(), log }) => {
  const directory = folderOf(root, relative)
  // The pace is checked before anything is read or zipped: most packs of a note being edited cut no snapshot.
  const paced = () => { const at = pace.get(directory); return !force && at !== undefined && Date.now() - at < HISTORY_MIN_INTERVAL_MS }
  if (paced()) return { paced: true }
  return exclusive(directory, async () => {
    if (paced()) return { paced: true }
    await makeFolders(directory, { mode: 0o700 })
    const { index, damaged, files } = await loadHistory(directory, relative)
    index.path = relative
    const newest = index.snapshots.at(-1)
    const newestAt = newest ? Date.parse(newest.at) : NaN
    if (Number.isFinite(newestAt)) pace.set(directory, newestAt)
    if (paced()) return { paced: true }
    // An archive that was not read as a whole comes with its entries, read when they are asked for. It is one FaNotes wrote.
    const archive = bytes instanceof Uint8Array ? core.openFanote(bytes) : bytes
    const kept = () => {
      const documentSha = manifest.entries[DOCUMENT]?.sha256 ?? null
      return Boolean(newest) && files.has(newest.id) && newest.contentHash === manifest.contentHash && newest.documentSha256 === documentSha
    }
    if (!store.lostEntries(archive).length && kept()) return undefined
    if (bytes instanceof Uint8Array) {
      // Another program can have taken an entry out or changed one: listed as before, this version could never be read again.
      const matching = await store.matchingManifest(archive)
      if (matching !== archive.manifest) manifest = matching
      if (kept()) return undefined
    }
    const documentSha = manifest.entries[DOCUMENT]?.sha256 ?? null
    const holder = documentSha ? await documentHolder(directory, index.snapshots, documentSha) : null
    const zipEntries = [{ name: 'manifest.json', data: new TextEncoder().encode(core.canonicalJson(manifest)), method: core.METHOD_DEFLATED }]
    let documentIncluded = false
    for (const name of archive.names) {
      if (name === 'preview.pdf') continue
      if (name === DOCUMENT) {
        if (holder) continue
        documentIncluded = true
      }
      zipEntries.push({ name, data: await archive.read(name), method: methodOf(name) })
    }
    const now = new Date().toISOString()
    const id = `${now.replace(/[:.]/gu, '-')}-${crypto.randomBytes(3).toString('hex')}`
    await writeWhole(snapshotPath(directory, id), await zipPool.writeZip(core, zipEntries.sort(compareSnapshotNames)))
    const created = typeof manifest.created === 'string' ? manifest.created : null
    index.snapshots.push({ id, at: now, contentHash: manifest.contentHash, documentSha256: documentSha, documentIncluded, created, kind: manifest.kind ?? null })
    const dropped = await dropOldest(directory, index, created, log)
    // The index first, then the files: a crash in between leaves a file too many, never an entry without its file.
    await writeIndex(directory, index, damaged)
    pace.set(directory, Date.now())
    for (const item of dropped) await fsp.rm(snapshotPath(directory, item.id), { force: true }).catch(() => {})
    return undefined
  })
}

/** Takes the oldest versions of this note over HISTORY_KEEP out of the index. Those of another note that once had this path do not count and stay. */
const dropOldest = async (directory, index, created, log) => {
  if (index.snapshots.length <= HISTORY_KEEP) return []
  const own = []
  for (const item of index.snapshots) {
    const about = item.created === undefined ? await lookInto(snapshotPath(directory, item.id)).catch(() => null) : item
    if (about && about.created === created) own.push(item)
  }
  return takeOut(directory, index, own.slice(0, Math.max(0, own.length - HISTORY_KEEP)), log)
}

/** Takes these versions out of the index; answers those whose files may go. */
const takeOut = async (directory, index, items, log) => {
  const dropped = []
  for (const item of items) {
    // A dropped snapshot that carries the PDF hands it on to the oldest later one that needs it, so the PDF is stored once.
    const others = index.snapshots.filter((other) => other !== item)
    const dependent = item.documentIncluded ? others.find((other) => other.documentSha256 === item.documentSha256 && !other.documentIncluded) : null
    if (dependent && !await documentHolder(directory, others, item.documentSha256)) {
      try {
        await handOnDocument(directory, item, dependent)
        dependent.documentIncluded = true
      } catch (error) {
        // It stays until its PDF can be handed on: other versions are incomplete without it.
        log?.('fanote: handing on a history PDF failed', { error: String(error?.message || error) })
        continue
      }
    }
    index.snapshots = others
    dropped.push(item)
  }
  return dropped
}

/**
 * Deletes these versions of a folder. The newest one always stays, and so does one whose PDF others need and cannot get.
 * `isStill` is asked once nothing else writes there: without a yes nothing goes. Answers the ids that are gone.
 */
const removeVersions = (root, folder, ids, isStill, log) => {
  if (!FOLDER.test(folder)) throw new Error('Ungültiger Verlaufseintrag.')
  const directory = path.join(historyRoot(root), folder)
  return exclusive(directory, async () => {
    const { index, damaged } = await loadHistory(directory)
    if (!await isStill()) return []
    const dropped = await takeOut(directory, index, index.snapshots.slice(0, -1).filter((item) => ids.includes(item.id)), log)
    if (!dropped.length) return []
    await writeIndex(directory, index, damaged)
    for (const item of dropped) await fsp.rm(snapshotPath(directory, item.id), { force: true })
    return dropped.map((item) => item.id)
  })
}

/** Every history folder with versions of an archive: `{ folder, path, entries: [{ id, at, created, kind, bytes }] }`, oldest entry first. */
const catalog = async (root) => {
  const names = await fsp.readdir(historyRoot(root)).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  const folders = names.filter((name) => FOLDER.test(name))
  const result = []
  const look = async (folder) => {
    const directory = path.join(historyRoot(root), folder)
    const { index, files } = await exclusive(directory, () => loadHistory(directory))
    const entries = []
    for (const item of index.snapshots) {
      if (!files.has(item.id)) continue
      const about = await lookInto(snapshotPath(directory, item.id))
      if (about) entries.push({ id: item.id, at: item.at, created: about.created, kind: about.kind, bytes: about.bytes })
    }
    if (entries.length) result.push({ folder, path: typeof index.path === 'string' ? index.path : '', entries })
  }
  // One unreadable folder must not hide the others.
  const worker = async () => { while (folders.length) await look(folders.shift()).catch(() => {}) }
  await Promise.all(Array.from({ length: 8 }, worker))
  return result.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.folder < b.folder ? -1 : 1))
}

/** Two sets of versions that alternate in time come from two notes that existed side by side. */
const alternate = (a, b) => {
  const inside = (entries, others) => {
    const times = others.map((entry) => Date.parse(entry.at))
    const [first, last] = [Math.min(...times), Math.max(...times)]
    return entries.some((entry) => { const at = Date.parse(entry.at); return at > first && at < last })
  }
  return a.length > 0 && b.length > 0 && inside(a, b) && inside(b, a)
}

/**
 * Whose versions they are. `notes`: every archive of the vault as `{ relative, created, kind }`, or null when they could
 * not all be read: then nothing is proven, and only the path counts. Returns `byNote` (archive path -> versions with
 * their folder, and `formerPath` for those of a folder left behind) and `others` (folders of no note that is there, and the
 * versions under a note's path that are surely another one's: both dates readable and different).
 */
const attribute = (folders, notes) => {
  const byNote = new Map()
  const others = []
  const byFolder = new Map(folders.map((item) => [item.folder, item]))
  const homes = new Map((notes ?? []).map((note) => [historyFolderName(note.relative), note]))
  const owners = new Map()
  for (const note of notes ?? []) {
    if (!note.created || CONFLICT_COPY.test(note.relative)) continue
    owners.set(note.created, owners.has(note.created) ? null : note)
  }
  const version = (folder, entry, extra) => ({ folder: folder.folder, ...entry, ...extra })
  for (const [name, note] of homes) byNote.set(note.relative, (byFolder.get(name)?.entries ?? []).filter((entry) => !core.madeAtAnotherTime(entry.created, note.created)).map((entry) => version(byFolder.get(name), entry)))
  const claims = new Map()
  for (const folder of folders) {
    const home = homes.get(folder.folder)
    for (const created of new Set(folder.entries.map((entry) => entry.created))) {
      const owner = created ? owners.get(created) : null
      const entries = folder.entries.filter((entry) => entry.created === created && entry.kind === owner?.kind)
      if (!owner || owner === home || !entries.length || home?.created === created) continue
      if (!claims.has(owner)) claims.set(owner, [])
      claims.get(owner).push({ folder, entries })
    }
  }
  const claimed = new Set()
  for (const [owner, list] of claims) {
    const own = byNote.get(owner.relative).filter((entry) => entry.created === owner.created)
    for (const claim of list) {
      if (alternate(claim.entries, own) || list.some((other) => other !== claim && alternate(claim.entries, other.entries))) continue
      for (const entry of claim.entries) {
        byNote.get(owner.relative).push(version(claim.folder, entry, claim.folder.path ? { formerPath: claim.folder.path } : {}))
        claimed.add(entry)
      }
    }
  }
  if (notes) {
    for (const folder of folders) {
      const home = homes.get(folder.folder)
      const entries = folder.entries.filter((entry) => !claimed.has(entry) && (!home || core.madeAtAnotherTime(entry.created, home.created)))
      if (entries.length) others.push({ ...folder, entries })
    }
  }
  return { byNote, others }
}

/** Every file of one version, checked against its manifest. The PDF may be in another snapshot of the folder, or in one of the archives `documentIn(sha256)` names. */
const readVersion = async (root, folder, id, { only = null, documentIn = null } = {}) => {
  if (!FOLDER.test(folder) || !SNAPSHOT_ID.test(id)) throw new Error('Ungültiger Verlaufseintrag.')
  const directory = path.join(historyRoot(root), folder)
  // In the queue: a snapshot being cut may just hand the PDF on.
  return exclusive(directory, async () => {
    const file = snapshotPath(directory, id)
    const { names, entries: head } = await store.readFanoteEntries(file, ['manifest.json']).catch((error) => { throw error?.code === 'ENOENT' ? gone() : error })
    const manifest = core.parseManifest(head.get('manifest.json'))
    const wanted = Object.keys(manifest.entries).filter((name) => name !== 'preview.pdf' && (!only || only(name)))
    const { entries } = await store.readFanoteEntries(file, wanted.filter((name) => names.includes(name)))
    if (wanted.includes(DOCUMENT) && !entries.has(DOCUMENT)) {
      const { sha256: documentSha } = manifest.entries[DOCUMENT]
      const { index } = await loadHistory(directory)
      const holder = await documentHolder(directory, index.snapshots, documentSha)
      for (const source of holder ? [snapshotPath(directory, holder.id)] : await documentIn?.(documentSha) ?? []) {
        const pdf = await store.readFanoteEntries(source, [DOCUMENT]).then((read) => read.entries.get(DOCUMENT), () => null)
        if (!pdf || await core.sha256Hex(pdf) !== documentSha) continue
        entries.set(DOCUMENT, pdf)
        break
      }
    }
    for (const name of wanted) {
      const data = entries.get(name)
      if (data && await core.sha256Hex(data) === manifest.entries[name].sha256) continue
      throw new Error(name === DOCUMENT ? 'Das PDF dieser Version ist nicht mehr vorhanden.' : 'Diese Version ist beschädigt.')
    }
    return { manifest, entries }
  })
}

/** The bytes of an entry that is gone from the note, from the newest kept version that has exactly these; null without one. */
const findEntry = async ({ root, relative, name, sha256 }) => {
  const directory = folderOf(root, relative)
  return exclusive(directory, async () => {
    const { index, files } = await loadHistory(directory, relative)
    for (const { id } of [...index.snapshots].reverse()) {
      if (!files.has(id)) continue
      const found = await store.readFanoteEntries(snapshotPath(directory, id), [name]).then(({ entries }) => entries.get(name), () => null)
      if (found && await core.sha256Hex(found) === sha256) return found
    }
    return null
  })
}

module.exports = { findEntry, HISTORY_KEEP, SNAPSHOT_ID, FOLDER, attribute, catalog, readVersion, recordSnapshot, removeVersions }
