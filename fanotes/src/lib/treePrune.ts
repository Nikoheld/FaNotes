import type { VaultEntry } from '../types'

/** The tree without `path` and everything below it. Same array back when it holds nothing of the sort. */
export function pruneTreePath(entries: VaultEntry[], path: string): VaultEntry[] {
  let changed = false
  const next: VaultEntry[] = []
  for (const entry of entries) {
    if (entry.relativePath === path || entry.relativePath.startsWith(`${path}/`)) { changed = true; continue }
    if (entry.children?.length) {
      const children = pruneTreePath(entry.children, path)
      if (children !== entry.children) { changed = true; next.push({ ...entry, children }); continue }
    }
    next.push(entry)
  }
  return changed ? next : entries
}

/** Whether `path` is listed anywhere in the tree (file or folder). */
export function treeHasPath(entries: VaultEntry[], path: string): boolean {
  return entries.some((entry) => entry.relativePath === path || (entry.children ? treeHasPath(entry.children, path) : false))
}
