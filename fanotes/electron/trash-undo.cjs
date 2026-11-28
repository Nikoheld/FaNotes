'use strict'

// Undo for "move to trash". The OS trash cannot be restored from Electron, so before an
// entry is trashed a private copy is kept in <userData>/undo-trash/<token>/ for a short time.
// Restoring copies it back (never over an existing file). Tokens are random hex; nothing
// outside that folder is ever touched.
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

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
 * items: [{ relativePath, absolutePath }]. Returns a token, or null when nothing could be kept
 * (too large, unreadable): the caller then simply offers no undo.
 */
async function snapshot(baseDir, items) {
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
      entries.push({ index, relativePath: item.relativePath })
    }
    await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ entries }))
    return token
  } catch {
    return null
  }
}

/**
 * Copy the snapshot back. `locate(relativePath)` maps a vault path to an absolute destination
 * (and may throw). Existing destinations are skipped. Returns the restored relative paths.
 */
async function restore(baseDir, token, locate) {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new Error('Rückgängig ist nicht mehr möglich.')
  const dir = path.join(baseDir, token)
  let manifest
  try { manifest = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8')) } catch { throw new Error('Rückgängig ist nicht mehr möglich.') }
  const restored = []
  for (const entry of manifest.entries ?? []) {
    const destination = await locate(entry.relativePath)
    try { await fsp.lstat(destination); continue } catch { /* free to restore */ }
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    await fsp.cp(path.join(dir, 'files', String(entry.index)), destination, { recursive: true, errorOnExist: true })
    restored.push(entry.relativePath)
  }
  await fsp.rm(dir, { recursive: true, force: true })
  if (!restored.length) throw new Error('Der Eintrag existiert bereits oder konnte nicht wiederhergestellt werden.')
  return restored
}

module.exports = { MAX_SNAPSHOT_BYTES, KEEP_MS, purgeOld, snapshot, restore }
