'use strict'

// Whether a sheet picture's files may go. A picture is deleted on a guess (the note it was removed from, or whose
// insertion was interrupted or undone, does not show it), but a conflict copy, a duplicate or any other note can name the
// same picture. So its files go only when no note of the vault names it. When that cannot be said for certain (a file
// that cannot be read, a linked folder that is away) they stay.
//
// The vault is read in a worker thread, and only when there is a picture to decide about.

const fsp = require('node:fs/promises')
const path = require('node:path')
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads')

/** Files that are a note's own text. A `.story` folder keeps its text in JSON files. */
const NOTE_FILE = /\.(?:md|markdown|famd)$/iu
const STORY_FILE = /(?:^|\/)[^/]+\.story\/.*\.json$/iu
/** Snapshots of earlier versions: they would name every picture a note ever had. */
const HISTORY = '.fanotes/history'

const archiveText = (name) => NOTE_FILE.test(name) || (/\.json$/iu.test(name) && !name.startsWith('pictures/') && name !== 'manifest.json')
const stem = (file) => file.replace(/\.[^./]+$/u, '')

/**
 * The ids of `wanted` that no note names. `wanted`: `{ id, except }`, `except` the logical path of the note whose own
 * naming does not count (the caller has decided about it). Throws when it cannot be sure.
 */
async function scanForUnused({ root, linked = {}, workRoot = null, trash = null, wanted }) {
  const store = require('../fanote-store.cjs')
  const unused = new Map(wanted.map((item) => [item.id, item]))
  /** Real path of every archive walked, with the logical paths of the notes it stands for. */
  const archives = new Map()
  const exists = (target) => fsp.lstat(target).then(() => true, (error) => { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false; throw error })

  /** The files that are the note `except` itself: its text, its handwriting, and its archive when no loose file is there. */
  const own = new Map()
  for (const { except } of wanted) {
    if (!except || own.has(except)) continue
    const files = new Set([except, `${stem(except)}.famd`, `.fanotes/pdf-side/${except}.famd`])
    const folder = Object.keys(linked).find((name) => except.startsWith(`${name}/`))
    const bases = folder ? linked[folder] : [root]
    const rest = folder ? except.slice(folder.length + 1) : except
    let loose = false
    for (const base of bases) loose ||= await exists(path.join(base, rest))
    if (!loose) files.add(`${stem(except)}.fanote`)
    own.set(except, files)
  }
  const isOwn = (except, logical) => Boolean(except && own.get(except)?.has(logical))

  const found = (bytes, logicals) => {
    for (const [id, { except }] of unused) {
      if (logicals.every((logical) => isOwn(except, logical))) continue
      if (bytes.includes(id)) unused.delete(id)
    }
  }

  const walk = async (directory, logical, visit, optional = false) => {
    let entries
    try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch (error) {
      if (optional && error?.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (!unused.size) return
      const name = logical ? `${logical}/${entry.name}` : entry.name
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (name === HISTORY || entry.name === '.git') continue
        await walk(file, name, visit)
      } else if (entry.isFile()) await visit(file, name)
    }
  }

  const note = async (file, logical) => {
    if (/\.fanote$/iu.test(logical)) {
      archives.set(path.resolve(file), [...(archives.get(path.resolve(file)) ?? []), logical])
      const { archive } = await store.readFanoteFile(file)
      // Written by a newer version: where it names its pictures is not known here.
      if (archive.readOnly) throw new Error('newer note')
      for (const name of archive.names) if (archiveText(name)) found(Buffer.from(await archive.read(name)), [logical])
    } else if (NOTE_FILE.test(logical) || STORY_FILE.test(logical)) found(await fsp.readFile(file), [logical])
  }

  // Every location of a linked folder has to be there before anything counts.
  for (const locations of Object.values(linked)) {
    for (const location of locations) {
      const info = await fsp.lstat(location)
      if (!info.isDirectory()) throw new Error('linked folder is away')
    }
  }
  await walk(root, '', note)
  for (const [folder, locations] of Object.entries(linked)) for (const location of locations) await walk(location, folder, note)
  // Notes deleted with "undo" still on offer.
  if (trash) await walk(trash, '.fanotes-trash', note, true)

  // Unpacked working copies of archive notes can be ahead of their archive.
  if (workRoot) {
    const list = async (directory) => fsp.readdir(directory, { withFileTypes: true }).then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(directory, entry.name)), (error) => { if (error?.code === 'ENOENT') return []; throw error })
    for (const vault of await list(workRoot)) {
      for (const session of await list(vault)) {
        if (!unused.size) break
        const record = await fsp.readFile(path.join(session, 'session.json'), 'utf8').then(JSON.parse, (error) => { if (error?.code === 'ENOENT') return null; throw error })
        const logicals = archives.get(path.resolve(String(record?.archivePath ?? ''))) ?? ['.fanotes-work']
        await walk(path.join(session, 'entries'), '', async (file, name) => { if (archiveText(name)) found(await fsp.readFile(file), logicals) }, true)
      }
    }
  }
  return [...unused.keys()]
}

function scanInWorker(options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { pictureUse: options } })
    worker.once('message', (message) => (message.ok ? resolve(message.unused) : reject(new Error(message.error))))
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('picture scan ended early')))
  })
}

/**
 * @param {object} options
 * @param {() => Promise<object>} options.places     `{ root, linked, workRoot, trash }` of the open vault; throws when a part is unknown
 * @param {(notePath: string, id: string) => Promise<boolean | null>} options.noteShows   null: the note cannot say (gone, moved)
 * @param {(id: string) => Promise<unknown>} options.deleteFiles
 */
function createPictureCleanup({ places, noteShows, deleteFiles, scan = scanInWorker, log = () => {} }) {
  let waiting = []
  let queue = Promise.resolve()

  /** One reading of the vault for everything asked for meanwhile. */
  const unusedOf = (wanted) => new Promise((resolve, reject) => {
    waiting.push({ wanted, resolve, reject })
    if (waiting.length > 1) return
    queue = queue.then(() => new Promise((go) => setTimeout(go, 20))).then(async () => {
      const batch = waiting
      waiting = []
      // An id asked for twice with two different notes to leave out: neither is left out.
      const merged = new Map()
      for (const item of batch.flatMap((entry) => entry.wanted)) {
        merged.set(item.id, merged.has(item.id) && merged.get(item.id).except !== item.except ? { id: item.id, except: null } : item)
      }
      try {
        const unused = new Set(await scan({ ...await places(), wanted: [...merged.values()] }))
        for (const entry of batch) entry.resolve(unused)
      } catch (error) {
        for (const entry of batch) entry.reject(error)
      }
    })
  })

  /**
   * Deletes what nothing names. `entries`: `{ id, notePath }`. With `askNote` the note itself is asked first; without it
   * the caller knows the note let go of the picture (its file may not say so yet). Returns what was deleted, `retry`:
   * what could not be decided or removed now, and `error`: why a removal failed.
   */
  const clear = async (entries, { askNote = true } = {}) => {
    const deleted = []
    const retry = []
    const candidates = []
    let error
    const letGo = async (notePath, id) => !askNote || await noteShows(notePath, id) === false
    for (const { id, notePath } of entries) {
      if (!await letGo(notePath, id)) continue
      candidates.push({ id, except: notePath || null })
    }
    if (!candidates.length) return { deleted, retry }
    let unused
    try { unused = await unusedOf(candidates) } catch (scanError) {
      log('pictures kept: the vault could not be read whole', scanError)
      return { deleted, retry: candidates.map(({ id }) => id) }
    }
    for (const { id, except } of candidates) {
      // Asked again: the reading takes a while, and the note may have the picture back.
      if (!unused.has(id) || !await letGo(except, id)) continue
      try {
        await deleteFiles(id)
        deleted.push(id)
      } catch (deleteError) {
        error ??= deleteError
        retry.push(id)
      }
    }
    return { deleted, retry, error }
  }

  return { clear }
}

module.exports = { createPictureCleanup, scanForUnused }

if (!isMainThread && workerData?.pictureUse) {
  scanForUnused(workerData.pictureUse).then(
    (unused) => parentPort.postMessage({ ok: true, unused }),
    (error) => parentPort.postMessage({ ok: false, error: String(error?.code ?? error?.message ?? error) }),
  )
}
