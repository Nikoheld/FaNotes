'use strict'

// Per-path sidecar records under `.fanotes/<directory>/<hash>.json` (PDF OCR, page text): each one names the
// vault path it belongs to. Helpers to find the ones of an entry (a file or a folder subtree) and to copy them
// to another path, used by folder duplication and the trash undo snapshot.
const fsp = require('node:fs/promises')
const path = require('node:path')

const NAME = /^[a-f0-9]{32}\.json$/u

/**
 * `[{ file, name, record }]` for every sidecar whose path is `fromPath` or below it. With `{ exact: true }`
 * (a single file) only the sidecar named by `store.sidecarName(fromPath)` is read instead of the whole directory.
 */
async function listSidecars(root, directoryName, store, fromPath, { exact = false } = {}) {
  const directory = path.join(root, '.fanotes', directoryName)
  let names
  try {
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return []
    names = exact ? [store.sidecarName(fromPath)] : await fsp.readdir(directory)
  } catch {
    return []
  }
  const found = []
  for (const name of names) {
    if (!NAME.test(name)) continue
    const file = path.join(directory, name)
    try {
      const info = await fsp.lstat(file)
      if (!info.isFile() || info.isSymbolicLink() || info.size > store.MAX_BYTES) continue
      const record = store.sanitize(JSON.parse(await fsp.readFile(file, 'utf8')))
      if (!record) continue
      if (record.path !== fromPath && (exact || !record.path.startsWith(`${fromPath}/`))) continue
      found.push({ file, name, record })
    } catch { /* unreadable sidecars are skipped */ }
  }
  return found
}

/**
 * Copies the sidecars of `fromPath` to `toPath`. `restat(record)` may return `{ size, mtimeMs }` of the
 * copied file (or null to skip the record, e.g. when the copy is missing). Existing sidecars are kept.
 */
async function copySidecars(root, directoryName, store, fromPath, toPath, restat = null) {
  let copied = 0
  const directory = path.join(root, '.fanotes', directoryName)
  for (const { record } of await listSidecars(root, directoryName, store, fromPath)) {
    const nextPath = record.path === fromPath ? toPath : `${toPath}${record.path.slice(fromPath.length)}`
    let next = { ...record, path: nextPath }
    if (restat) {
      const stat = await restat(next)
      if (!stat) continue
      next = { ...next, ...stat }
    }
    const destination = path.join(directory, store.sidecarName(nextPath))
    try {
      await fsp.writeFile(destination, `${JSON.stringify(next)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      copied += 1
    } catch (error) {
      if (error?.code !== 'EEXIST') console.warn('FaNotes: Sidecar konnte nicht kopiert werden:', error?.message ?? error)
    }
  }
  return copied
}

module.exports = { listSidecars, copySidecars }
