'use strict'

// Lists the files of a vault for the sync. The app runs it in a worker thread (sync-scan-pool.cjs): a big vault has
// thousands of files, and looking at each one kept the main process busy for up to a second in the middle of a stroke.

const fsp = require('node:fs/promises')
const path = require('node:path')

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

module.exports = { scanDirectory, INTERNAL_DIRECTORY, SKIPPED_INTERNAL, MAX_ENTRIES, MAX_DEPTH }
