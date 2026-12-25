'use strict'

// Undo for "move to trash". The OS trash cannot be restored from Electron, so before an
// entry is trashed a private copy is kept in <userData>/undo-trash/<token>/ for a short time.
// Restoring copies it back (never over an existing file). Tokens are random hex; nothing
// outside that folder is ever touched.
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')

const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024
const KEEP_MS = 60 * 60 * 1000
const TOKEN_RE = /^[0-9a-f]{32}$/u

async function sizeOf(target) {
  const info = await fsp.lstat(target)
  if (!info.isDirectory()) return info.size
  let total = 0
  for (const name of await fsp.readdir(target)) {
    total += await sizeOf(path.join(target, name))
    if (total > MAX_SNAPSHOT_BYTES) break
  }
  return total
}

/** Remove snapshots older than KEEP_MS (called at startup and before each new snapshot). */
async function purgeOld(baseDir, now = Date.now()) {
  let names = []
  try { names = await fsp.readdir(baseDir) } catch { return }
  for (const name of names) {
    if (!TOKEN_RE.test(name)) continue
    try {
      const info = await fsp.stat(path.join(baseDir, name))
      if (now - info.mtimeMs > KEEP_MS) await fsp.rm(path.join(baseDir, name), { recursive: true, force: true })
    } catch { /* already gone */ }
  }
}

/**
 * items: [{ relativePath, absolutePath, internal? }]. `internal` entries (PDF side pages) are best effort on
 * restore and never reported. `meta` is small JSON the caller gets back on restore (folder/file colours).
 * Returns a token, or null when nothing could be kept (too large, unreadable): the caller then simply
 * offers no undo.
 */
async function snapshot(baseDir, items, meta = null) {
  try {
    await purgeOld(baseDir)
    let total = 0
    for (const item of items) total += await sizeOf(item.absolutePath)
    if (total > MAX_SNAPSHOT_BYTES) return null
    const token = crypto.randomBytes(16).toString('hex')
    const dir = path.join(baseDir, token)
    await fsp.mkdir(path.join(dir, 'files'), { recursive: true, mode: 0o700 })
    const entries = []
    for (const [index, item] of items.entries()) {
      await fsp.cp(item.absolutePath, path.join(dir, 'files', String(index)), { recursive: true, errorOnExist: false })
      entries.push({ index, relativePath: item.relativePath, ...(item.internal ? { internal: true } : {}) })
    }
    await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ entries, meta }))
    return token
  } catch {
    return null
  }
}

const exists = async (target) => { try { await fsp.lstat(target); return true } catch { return false } }

const sameFile = async (first, second) => {
  try { return (await fsp.readFile(first)).equals(await fsp.readFile(second)) } catch { return false }
}

/**
 * Copy the snapshot back. `locate(relativePath)` maps a vault path to an absolute destination
 * (and may throw). All or nothing: when any visible entry (the note or its companions) is already
 * taken, nothing is restored and the snapshot stays for a retry (a new note with the same name must
 * never inherit the old ink). Every file is copied to a temporary name and renamed into place, so an
 * interrupted copy never leaves a truncated file. `prepare(meta)` runs first (it may return an async rollback that runs when the restore fails);
 * `onRestored(meta, restoredPaths)` runs afterwards.
 * Returns the restored relative paths.
 */
async function restore(baseDir, token, locate, onRestored = null, now = Date.now(), prepare = null) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('Rückgängig ist nicht mehr möglich.')
  const dir = path.join(baseDir, token)
  let manifest
  try {
    const info = await fsp.stat(dir)
    if (now - info.mtimeMs > KEEP_MS) {
      await fsp.rm(dir, { recursive: true, force: true })
      throw new Error('expired')
    }
    manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'))
  } catch { throw new Error('Rückgängig ist nicht mehr möglich.') }
  const rollbackPrepare = prepare ? await prepare(manifest.meta ?? null) : null
  try {
    return await restoreEntries(baseDir, dir, manifest, locate, onRestored)
  } catch (error) {
    if (typeof rollbackPrepare === 'function') await Promise.resolve(rollbackPrepare()).catch(() => {})
    throw error
  }
}

async function restoreEntries(baseDir, dir, manifest, locate, onRestored) {
  const plan = []
  for (const entry of manifest.entries ?? []) {
    let destination
    try { destination = await locate(entry.relativePath) } catch (error) { if (entry.internal) continue; throw error }
    if (await exists(destination)) {
      if (entry.internal) continue
      // A companion the system trash refused is still at its place, byte for byte: there is nothing to put back.
      if (entry.index > 0 && await sameFile(path.join(dir, 'files', String(entry.index)), destination)) continue
      throw new Error('Der Eintrag existiert bereits oder konnte nicht wiederhergestellt werden.')
    }
    plan.push({ entry, destination })
  }
  const done = []
  try {
    for (const { entry, destination } of plan) {
      await makeFolders(path.dirname(destination))
      const temporary = `${destination}.restoring-${crypto.randomBytes(4).toString('hex')}`
      try {
        await fsp.cp(path.join(dir, 'files', String(entry.index)), temporary, { recursive: true, force: false, errorOnExist: true })
        if (await exists(destination)) throw new Error('Der Eintrag existiert bereits oder konnte nicht wiederhergestellt werden.')
        await fsp.rename(temporary, destination)
      } catch (error) {
        await fsp.rm(temporary, { recursive: true, force: true }).catch(() => {})
        if (entry.internal) continue
        throw error
      }
      done.push({ entry, destination })
    }
  } catch (error) {
    // Roll back what this call put in place; the snapshot stays so a retry still works.
    for (const { destination } of done.reverse()) await fsp.rm(destination, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  const restored = done.filter(({ entry }) => !entry.internal).map(({ entry }) => entry.relativePath)
  if (!restored.length) throw new Error('Der Eintrag existiert bereits oder konnte nicht wiederhergestellt werden.')
  await fsp.rm(dir, { recursive: true, force: true })
  if (onRestored) { try { await onRestored(manifest.meta ?? null, restored) } catch { /* colours are cosmetic */ } }
  return restored
}

module.exports = { MAX_SNAPSHOT_BYTES, KEEP_MS, purgeOld, snapshot, restore }
