'use strict'
// fs.watch for a whole folder tree. On Windows and macOS the system does that itself. On Linux Node watches every single
// file instead and loses each one that is replaced: every save of FaNotes writes a new file and puts it in the old one's
// place, so after the first save neither an edit nor the deletion of that note was ever reported (Node 22 and 24). Here
// Linux watches the folders: a folder's own watch names everything that happens to the files in it, replaced or not.
const { hiddenEntry } = require('./windowsNames.mjs')
const fs = require('node:fs')
const path = require('node:path')

/** Hidden folders hold nothing the vault watchers ask for, except the side pages of PDF notes. */
function isUnwatchedFolder(relative) {
  const parts = relative.split('/')
  if (parts[0] === '.fanotes') return parts.length > 1 && (parts[1] !== 'pdf-side' || parts.slice(2).some((part) => hiddenEntry(part)))
  return parts.some((part) => hiddenEntry(part))
}

/** Same call and events as fs.watch(root, { recursive: true }, listener): (event, path relative to root). */
function watchFolders(root, options, listener, { platform = process.platform, watch = fs.watch } = {}) {
  if (platform !== 'linux') return watch(root, { ...options, recursive: true }, listener)
  const { recursive: _recursive, ...single } = options ?? {}
  /** Folder (relative, '' is the root) -> its watch. */
  const watches = new Map()
  const errorListeners = []
  let closed = false
  const inside = (folder, name) => (folder ? `${folder}/${name}` : name)

  const drop = (folder) => {
    for (const [key, watcher] of watches) {
      if (key !== folder && !key.startsWith(`${folder}/`)) continue
      watches.delete(key)
      try { watcher.close() } catch { /* already closed */ }
    }
  }
  const fail = (error) => { if (!closed) for (const tell of errorListeners) tell(error) }

  const add = (folder) => {
    if (closed || (folder && isUnwatchedFolder(folder))) return
    const absolute = path.join(root, folder)
    let watcher
    let entries
    try {
      watcher = watch(absolute, single, (event, name) => {
        if (closed || watches.get(folder) !== watcher) return
        const changed = name === null || name === undefined ? null : inside(folder, String(name))
        if (event === 'rename' && changed !== null) follow(changed)
        listener(event, changed)
      })
      watches.set(folder, watcher)
      watcher.on?.('error', fail)
      // Listed after the watch stands: a folder made in between is in the list or reported, never neither.
      entries = fs.readdirSync(absolute, { withFileTypes: true })
    } catch (error) {
      // A folder that went away again or may not be read is none to watch. Everything else (no watches left) is told.
      if (folder && ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error?.code)) { drop(folder); return }
      throw error
    }
    for (const entry of entries) if (entry.isDirectory()) add(inside(folder, entry.name))
  }
  /** Something appeared, went away or was replaced under this name: its old watch belongs to a folder that is elsewhere now. */
  const follow = (relative) => {
    drop(relative)
    let folder = false
    try { folder = fs.lstatSync(path.join(root, relative)).isDirectory() } catch { /* gone */ }
    if (!folder) return
    try { add(relative) } catch (error) { fail(error) }
  }
  const close = () => {
    closed = true
    for (const watcher of watches.values()) { try { watcher.close() } catch { /* already closed */ } }
    watches.clear()
  }

  try { add('') } catch (error) { close(); throw error }
  return { close, on(event, tell) { if (event === 'error') errorListeners.push(tell); return this } }
}

module.exports = { watchFolders, isUnwatchedFolder }
