'use strict'

// How much space the stores beside the notes take, and what of them may be deleted by a click in the settings. Nothing here
// runs by itself, and nothing is offered that may be the only copy of something:
//   history   versions older than 90 days of .fanote notes that are there; the newest one of each always stays. Versions of
//             another note that had the name before stay too, and all text versions, also those of a note that
//             is gone: they may be all that is left of it
//   kept      working copies set aside after a crash (fanote-sessions.cjs, `kept/`): only those whose every file is, byte for
//             byte, in a note of the vault
//   onenote   the unpacked import tool; the next import unpacks it again
// The rest is only shown: backups of the conversion have their own list with a button each, worksheets belong to notes.

const fsp = require('node:fs/promises')
const path = require('node:path')
const store = require('./fanote-store.cjs')
const fanoteHistory = require('./fanote-history.cjs')

const { core } = store
const HISTORY_MIN_AGE_MS = 90 * 24 * 60 * 60 * 1000
/** Not part of the note: the record of the working copy, and what the app makes again. */
const NOT_THE_NOTE = new Set(['preview.pdf'])

/** Every regular file below a folder as `{ relative, absolute, size }`; a folder that is not there has none. */
const filesBelow = async (directory, prefix = '') => {
  const entries = await fsp.readdir(directory, { withFileTypes: true }).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  const result = []
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name)
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) result.push(...await filesBelow(absolute, relative))
    else if (entry.isFile()) {
      const info = await fsp.lstat(absolute).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
      if (info) result.push({ relative, absolute, size: info.size })
    }
  }
  return result
}
const sizeOf = async (directory) => (await filesBelow(directory)).reduce((sum, file) => sum + file.size, 0)

/**
 * @param {object} host
 * @param {() => Promise<string>} host.root
 * @param {() => string} host.userData
 * @param {(root: string) => string} host.workRoot  folder of the working copies of this vault
 * @param {(root: string) => Promise<string[]>} host.archives  absolute path of every archive; throws when a folder does not answer
 * @param {{ oldOnes: (before: number) => Promise<object[]> }} host.versions
 */
const createStorageUse = (host) => {
  const toolFolder = () => path.join(host.userData(), 'tool-cache', 'onenote')
  const keptFolder = (root) => path.join(host.workRoot(root), 'kept')

  /** SHA-256 -> `[{ archive, name }]` of everything the notes hold, as their manifests say. */
  const heldByNotes = async (root) => {
    const held = new Map()
    for (const archive of await host.archives(root)) {
      let manifest
      try { manifest = core.parseManifest((await store.readFanoteEntries(archive, ['manifest.json'])).entries.get('manifest.json')) } catch { continue }
      for (const [name, { sha256 }] of Object.entries(manifest.entries)) {
        if (!held.has(sha256)) held.set(sha256, [])
        held.get(sha256).push({ archive, name })
      }
    }
    return held
  }

  /** The note really holds these bytes: read from the file, not only named in its manifest. */
  const reallyHeld = async (places, sha256) => {
    for (const { archive, name } of places ?? []) {
      const data = await store.readFanoteEntries(archive, [name]).then((read) => read.entries.get(name), () => null)
      if (data && await core.sha256Hex(data) === sha256) return true
    }
    return false
  }

  /** Copies set aside that hold nothing the notes do not have: `[{ directory, bytes }]`. */
  const spareCopies = async (root) => {
    const kept = keptFolder(root)
    const names = await fsp.readdir(kept).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
    if (!names.length) return []
    const held = await heldByNotes(root)
    const spare = []
    for (const name of names) {
      const directory = path.join(kept, name)
      const files = await filesBelow(directory)
      // Beside `entries/` lie the record and `base/`, the version the edits were made on: neither is the note's text or ink.
      const content = files.filter((file) => file.relative.startsWith('entries/') && !NOT_THE_NOTE.has(file.relative.slice('entries/'.length)))
      if (!content.length || files.some((file) => !/^(?:entries|base)\/|^session(?:\.dropped)?\.json$/u.test(file.relative))) continue
      let covered = true
      for (const file of content) {
        const sha256 = await core.sha256Hex(await fsp.readFile(file.absolute))
        if (!await reallyHeld(held.get(sha256), sha256)) { covered = false; break }
      }
      if (covered) spare.push({ directory, bytes: files.reduce((sum, file) => sum + file.size, 0) })
    }
    return spare
  }

  const bytesOf = (list) => list.reduce((sum, item) => sum + (item.bytes ?? 0), 0)

  /** One row per store that takes space. `free`: what the button would delete now; `before`: the moment that is meant by "older". */
  const list = async () => {
    const root = await host.root()
    const internal = path.join(root, '.fanotes')
    const before = Date.now() - HISTORY_MIN_AGE_MS
    const rows = await Promise.all([
      (async () => {
        const bytes = await sizeOf(path.join(internal, 'history'))
        const old = bytes ? (await host.versions.oldOnes(before)).flatMap((item) => item.entries) : []
        return { id: 'history', bytes, free: bytesOf(old), count: old.length, before }
      })(),
      (async () => { const spare = await spareCopies(root); return { id: 'kept', bytes: await sizeOf(keptFolder(root)), free: bytesOf(spare), count: spare.length } })(),
      (async () => { const bytes = await sizeOf(toolFolder()); return { id: 'onenote', bytes, free: bytes, count: bytes ? 1 : 0 } })(),
      (async () => ({ id: 'backups', bytes: await sizeOf(path.join(internal, 'legacy-backup')), free: 0, count: 0 }))(),
      (async () => ({ id: 'worksheets', bytes: await sizeOf(path.join(internal, 'worksheets')), free: 0, count: 0 }))(),
    ])
    return rows.filter((row) => row.bytes > 0)
  }

  /** Deletes what `list` offered for one store. Asked again right before: what came to be needed meanwhile stays. */
  const free = async (id, before) => {
    const root = await host.root()
    if (id === 'history') {
      // Never younger than offered, whatever the caller says.
      const limit = Math.min(Number(before) || 0, Date.now() - HISTORY_MIN_AGE_MS)
      let freed = 0
      for (const { folder, entries, isStill } of await host.versions.oldOnes(limit)) {
        const gone = new Set(await fanoteHistory.removeVersions(root, folder, entries.map((entry) => entry.id), isStill))
        freed += bytesOf(entries.filter((entry) => gone.has(entry.id)))
      }
      return { bytes: freed }
    }
    if (id === 'kept') {
      const spare = await spareCopies(root)
      for (const { directory } of spare) await fsp.rm(directory, { recursive: true, force: true })
      return { bytes: bytesOf(spare) }
    }
    if (id === 'onenote') {
      const bytes = await sizeOf(toolFolder())
      await fsp.rm(toolFolder(), { recursive: true, force: true })
      return { bytes }
    }
    throw new Error('Diese Daten lassen sich hier nicht löschen.')
  }

  return { list, free }
}

module.exports = { HISTORY_MIN_AGE_MS, createStorageUse }
