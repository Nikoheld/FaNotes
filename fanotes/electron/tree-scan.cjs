'use strict'
// Helpers for the vault tree scan in the main process.
//
// 1. createTreeScanCache: the watcher walks the vault in the background and the
//    renderer may reuse that walk once. A walk that started before one of our own
//    mutations (create/rename/move/trash/import ...) can miss the change, so every
//    scan remembers the structure generation it started in and is only reusable
//    while that generation is still current.
// 2. mergeTreeEntries: a folder that exists in several linked locations is one
//    logical folder; its children from all locations are merged.

// 3. The live tree: the last full walk, kept up to date by the watcher's folder passes (patchLive), so a caller that
//    wants the whole tree again (the document search lists it after every save) is answered without walking the vault.
//    It is dropped by every own mutation (bump) and is only served while the watcher is settled (see main.cjs).

/** Folder node for the logical path `folder` ('' is the root list), or null. */
function findChildren(entries, folder) {
  let list = entries
  if (!folder) return list
  for (const name of folder.split('/')) {
    const node = list.find((entry) => entry.kind === 'folder' && entry.name === name)
    if (!node) return null
    node.children ??= []
    list = node.children
  }
  return list
}

/** Replaces the direct children of each folder by `listed.get(folder)` (a shallow listing); folders keep their subtrees. */
function patchFolders(entries, listed) {
  for (const [folder, fresh] of listed) {
    const list = findChildren(entries, folder)
    if (!list) return false
    const known = new Map(list.filter((entry) => entry.kind === 'folder').map((entry) => [entry.name, entry]))
    const next = []
    for (const entry of fresh) {
      if (entry.kind === 'folder') {
        const existing = known.get(entry.name)
        if (!existing) return false
        // The folder's own facts (colour, modified time, linked locations) are the fresh ones; its subtree stays.
        next.push({ ...entry, children: existing.children ?? [] })
      } else {
        next.push(entry)
      }
    }
    if ([...known.keys()].some((name) => !fresh.some((entry) => entry.kind === 'folder' && entry.name === name))) return false
    list.splice(0, list.length, ...next)
  }
  return true
}

function createTreeScanCache({ now = Date.now, maxAgeMs = 5000 } = {}) {
  let generation = 0
  let scan = null
  let live = null
  return {
    /** Remembers a finished full walk as the live tree (`token` from begin()). */
    setLive(token, root, entries) {
      live = { root, entries, at: now(), generation: token }
    },
    /** Applies the watcher's folder listings to the live tree; false (and no live tree) when they do not fit. */
    patchLive(root, listed) {
      if (!live || live.root !== root || live.generation !== generation) { live = null; return false }
      if (!patchFolders(live.entries, listed)) { live = null; return false }
      return true
    },
    /** The live tree, or null when an own mutation, the vault or its age says it may be wrong. */
    liveTree(root, { maxAge = 120_000 } = {}) {
      if (!live || live.root !== root || live.generation !== generation || now() - live.at >= maxAge) return null
      return live.entries
    },
    dropLive() { live = null },
    generation: () => generation,
    /** Call before AND after every own mutation of the vault structure. */
    bump() {
      generation += 1
      scan = null
      live = null
      return generation
    },
    /** Call when a walk starts; pass the token to finish(). */
    begin: () => generation,
    finish(token, root, entries) {
      scan = { root, entries, at: now(), generation: token, reusable: false }
    },
    /** The watcher announced a change: its latest walk may now answer one getTree. */
    markReusable(root) {
      if (scan?.root === root) scan.reusable = true
    },
    /** Returns the reusable walk (once) or null. Always consumes the stored walk. */
    take(root, { fromWatcher = false } = {}) {
      const current = scan
      scan = null
      if (!fromWatcher || !current?.reusable || current.root !== root) return null
      if (current.generation !== generation) return null
      if (now() - current.at >= maxAgeMs) return null
      return current.entries
    },
  }
}

function mergeTreeEntries(target, extra) {
  const byName = new Map(target.map((entry) => [entry.name, entry]))
  for (const entry of extra) {
    const existing = byName.get(entry.name)
    if (!existing) {
      target.push(entry)
      byName.set(entry.name, entry)
    } else if (existing.kind === 'folder' && entry.kind === 'folder') {
      existing.children = mergeTreeEntries(existing.children ?? [], entry.children ?? [])
    }
  }
  return target
}

module.exports = { createTreeScanCache, mergeTreeEntries, patchFolders }
