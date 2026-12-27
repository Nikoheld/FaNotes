'use strict'

// The file list of the vault for the sync (sync.cjs `scan`): every file with its size and times. A scan looks at each file, and
// a sync round scans several times: 78 scans took 17 s of the main process in an hour. The work is done in a worker thread;
// where that cannot run, here.

const fsp = require('node:fs/promises')
const path = require('node:path')
const { setAsideOf } = require('./replace-read.cjs')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

const INTERNAL_DIRECTORY = '.fanotes'
// Local only: caches, and the .fanote conversion's journal and backup of the legacy files (docs/FANOTE_FORMAT.md 8.1).
// `fanote-aliases.json` is note metadata and syncs. Keep in step with SKIPPED_INTERNAL in src/lib/sync/engine.ts.
const SKIPPED_INTERNAL = new Set(['history', 'tree-cache', 'trash', 'legacy-backup', 'linked-leftovers', 'fanote-migration.json'])
const MAX_ENTRIES = 100_000
const MAX_DEPTH = 40

const incomplete = () => {
  const error = new Error('Der Vault wurde unvollständig gelesen.')
  error.code = 'EINCOMPLETE'
  return error
}

/** The entry `name` of a folder once the save that holds it aside is over; none when it does not come back. */
const afterItsSave = async (directory, name) => {
  for (let look = 0; look < 5; look += 1) {
    const info = await fsp.lstat(path.join(directory, name)).catch(() => null)
    if (info) return [{ name, isFile: () => info.isFile(), isDirectory: () => info.isDirectory(), isSymbolicLink: () => info.isSymbolicLink() }]
    await new Promise((resolve) => { setTimeout(resolve, 40) })
  }
  return []
}

/**
 * Walks one logical folder. `directories` are the real folders behind it: the vault folder itself, or, for a
 * linked folder (folder-locations.cjs), the linked locations, which are merged like the tree does. A file that
 * exists in several locations is taken from the first one.
 */
async function scanDirectory(root, directories, logical, depth, out, linkedFolders) {
  if (depth > MAX_DEPTH || out.length >= MAX_ENTRIES) throw incomplete()
  // A linked folder is read from its locations only, never from the vault folder of that name (it is hidden by the
  // link). With no location reachable the list is empty: nothing under it is scanned, so nothing there looks new.
  const merged = linkedFolders[logical]
  const sources = merged ?? directories
  const children = new Map()
  for (const directory of sources) {
    let entries
    try {
      entries = await fsp.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT' && (depth > 0 || merged)) continue
      throw incomplete()
    }
    // In the middle of a save a note is under a hidden name for a moment (replace-read.cjs): listed right then, it is not missing.
    for (const { name } of entries) {
      const note = setAsideOf(name)
      if (note && !entries.some((entry) => entry.name === note)) entries.push(...await afterItsSave(directory, note))
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const slot = children.get(entry.name) ?? { directories: [], file: null }
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) slot.directories.push(absolute)
      else if (entry.isFile() && !slot.file) slot.file = absolute
      children.set(entry.name, slot)
    }
  }
  for (const [name, slot] of children) {
    if (out.length >= MAX_ENTRIES) throw incomplete()
    const relative = logical ? `${logical}/${name}` : name
    if (name.startsWith('.')) {
      // Only the shared FaNotes metadata folder at the vault root takes part; every other dotfile is local.
      if (!(depth === 0 && name === INTERNAL_DIRECTORY)) continue
    }
    if (depth === 1 && relative.startsWith(`${INTERNAL_DIRECTORY}/`) && SKIPPED_INTERNAL.has(name)) continue
    if (slot.directories.length) {
      await scanDirectory(root, slot.directories, relative, depth + 1, out, linkedFolders)
      continue
    }
    if (!slot.file) continue
    if (/\.tmp$/iu.test(name)) continue
    let info
    try {
      info = await fsp.lstat(slot.file)
    } catch {
      continue
    }
    if (!info.isFile()) continue
    out.push({ path: relative, size: info.size, mtimeMs: Math.round(info.mtimeMs), ctimeMs: Math.round(info.ctimeMs) })
  }
}

/** `linkedFolders`: `{ 'Logical/Folder': [reachable real directories] }`. Throws `EINCOMPLETE` rather than leave a file out. */
const scanHere = async (root, linkedFolders) => {
  const out = []
  await scanDirectory(root, [root], '', 0, out, linkedFolders)
  return out
}

const WORKER = 'fanotes-sync-scan'
let worker = null
let sequence = 0
const pending = new Map()

const lost = (ended) => {
  if (worker !== ended) return
  worker = null
  const waiters = [...pending.values()]
  pending.clear()
  for (const waiter of waiters) waiter.reject(Object.assign(new Error('the scan worker ended'), { noWorker: true }))
}

const askWorker = (root, linkedFolders) => new Promise((resolve, reject) => {
  if (!worker) {
    const started = new Worker(__filename, { workerData: WORKER })
    worker = started
    started.on('message', ({ id, files, error }) => {
      const waiter = pending.get(id)
      pending.delete(id)
      if (!pending.size) started.unref()
      if (error) waiter?.reject(Object.assign(new Error(error.message), { code: error.code }))
      else waiter?.resolve(files)
    })
    started.on('error', () => lost(started))
    started.on('exit', () => lost(started))
  }
  const id = ++sequence
  pending.set(id, { resolve, reject })
  worker.ref()
  worker.postMessage({ id, root, linkedFolders })
})

const scanVault = async (root, linkedFolders = {}) => {
  try {
    return await askWorker(root, linkedFolders)
  } catch (error) {
    if (error?.code === 'EINCOMPLETE') throw error
    return scanHere(root, linkedFolders)
  }
}

if (!isMainThread && workerData === WORKER) {
  parentPort.on('message', ({ id, root, linkedFolders }) => {
    scanHere(root, linkedFolders).then(
      (files) => parentPort.postMessage({ id, files }),
      (error) => parentPort.postMessage({ id, error: { message: String(error?.message || error), code: error?.code } }),
    )
  })
}

module.exports = { scanHere, scanVault, stopScanWorker: () => worker?.terminate() }
