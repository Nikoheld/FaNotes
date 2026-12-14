// "Zuletzt geändert" order of the file tree: recency of files and folders, and the comparator that uses it.
// Pure and DOM-free so scripts/check-qol-tree.mjs can test it. Entries are immutable per tree snapshot, so the
// recency of a folder is memoised per entry object; a new snapshot gets fresh objects and recomputes lazily.

const recencyCache = new WeakMap()

const timeOf = (entry) => Date.parse(entry?.modifiedAt ?? '') || 0

/**
 * Newest modification time (ms) of a tree entry. A file uses its own time (the scan already folds a note's
 * companion file into it). A folder uses the newest time of anything inside it, recursively, and its own time
 * only when it holds nothing with a known time (an empty folder).
 */
export function entryRecency(entry) {
  if (!entry) return 0
  if (entry.kind !== 'folder') return timeOf(entry)
  const cached = recencyCache.get(entry)
  if (cached !== undefined) return cached
  let newest = 0
  for (const child of entry.children ?? []) newest = Math.max(newest, entryRecency(child))
  const value = newest || timeOf(entry)
  recencyCache.set(entry, value)
  return value
}

/** Folders first, then files. Name mode: by name. Modified mode: newest first at every level, folders included. */
export function compareTreeEntries(left, right, mode, compareNames, recencyOf = entryRecency) {
  if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
  if (mode === 'modified') {
    const delta = recencyOf(right) - recencyOf(left)
    if (delta) return delta
  }
  return compareNames(left.name, right.name)
}

/**
 * A copy of the tree where the entry at `relativePath` has the given modification time. Only the entries on the
 * way down are new objects, so the sorted-order caches of untouched branches stay valid.
 */
export function touchTreeEntry(entries, relativePath, modifiedAt) {
  let changed = false
  const next = entries.map((entry) => {
    if (entry.relativePath === relativePath && entry.kind !== 'folder') {
      if (entry.modifiedAt === modifiedAt) return entry
      changed = true
      return { ...entry, modifiedAt }
    }
    if (entry.kind === 'folder' && entry.children && relativePath.startsWith(`${entry.relativePath}/`)) {
      const children = touchTreeEntry(entry.children, relativePath, modifiedAt)
      if (children === entry.children) return entry
      changed = true
      return { ...entry, children }
    }
    return entry
  })
  return changed ? next : entries
}
