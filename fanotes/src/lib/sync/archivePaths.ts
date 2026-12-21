// A note stored as `.fanote` appears in the tree under its logical path (`A/X.md`) with `archivePath` (`A/X.fanote`).
// The sync engine tracks the file on disk, so a delete, rename or move must be marked under the archive path, or the
// engine takes the archive for "vanished" and downloads it again (docs/FANOTE_FORMAT.md 8).
import type { VaultEntry } from '../../types'

const findEntry = (entries: readonly VaultEntry[], path: string): VaultEntry | null => {
  for (const entry of entries) {
    if (entry.relativePath === path) return entry
    if (entry.kind === 'folder' && entry.children && path.startsWith(`${entry.relativePath}/`)) {
      const found = findEntry(entry.children, path)
      if (found) return found
    }
  }
  return null
}

/** The vault path the sync engine tracks for the tree entry at `path`: its archive for a `.fanote` note, else `path`. */
export const syncPathOfEntry = (tree: readonly VaultEntry[], path: string): string => {
  const entry = findEntry(tree, path)
  return entry?.archivePath || path
}

/** A legacy note path (`A/X.md`, `A/X.famd`, `A/X.pdf`, a file in `A/X.story/`) next to an archive of the same stem (`A/X.fanote`, `A/X (2).fanote`). */
export const replacedByArchive = (path: string, present: ReadonlySet<string>) => archivesReplacing(path, present).length > 0

/** The local archives that may hold a legacy note: `X.fanote` and the numbered `X (…).fanote` of its stem. */
export const archivesReplacing = (path: string, present: ReadonlySet<string>): string[] => {
  const story = /^(.*?\.story)\//iu.exec(path)
  const match = story ? null : /^(.*)\.(?:md|markdown|famd|pdf)$/iu.exec(path)
  const stem = story ? story[1].slice(0, -'.story'.length) : match?.[1]
  if (!stem) return []
  const found: string[] = []
  if (present.has(`${stem}.fanote`)) found.push(`${stem}.fanote`)
  const prefix = `${stem} (`
  for (const candidate of present) if (candidate.startsWith(prefix) && candidate.endsWith('.fanote') && !candidate.slice(prefix.length).includes('/')) found.push(candidate)
  return found
}

/** The logical tree path of the note stored in the archive at `archive` (the archive path itself when the tree has no such entry). */
export const logicalPathOfArchive = (tree: readonly VaultEntry[], archive: string): string => {
  for (const entry of tree) {
    if (entry.archivePath === archive) return entry.relativePath
    if (entry.kind === 'folder' && entry.children && archive.startsWith(`${entry.relativePath}/`)) {
      const found = logicalPathOfArchive(entry.children, archive)
      if (found !== archive) return found
    }
  }
  return archive
}
