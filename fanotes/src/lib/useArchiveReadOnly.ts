// The web build opens `.fanote` notes read-only (docs/FANOTE_FORMAT.md 6.2 "Web", webArchives.ts). An open tab whose
// tree entry says it lives in an archive is put on a `archive` hold: the editor, the toolbars and autosave already
// honour holds, and the banner above the note says why. Nothing is ever written for such a tab.
import { useEffect, useMemo } from 'react'
import type { MutableRefObject } from 'react'
import type { VaultEntry } from '../types'
import type { TabHold, TabHolds } from './useExternalTabChanges'

export const archiveNotePaths = (tree: readonly VaultEntry[]): Set<string> => {
  const found = new Set<string>()
  const walk = (entries: readonly VaultEntry[]) => {
    for (const entry of entries) {
      if (entry.kind === 'folder') walk(entry.children ?? [])
      else if (entry.archivePath) found.add(entry.relativePath)
    }
  }
  walk(tree)
  return found
}

export function useArchiveReadOnly(
  enabled: boolean,
  tree: readonly VaultEntry[],
  tabPaths: readonly string[],
  holds: TabHolds,
  holdsRef: MutableRefObject<TabHolds>,
  setHold: (path: string, hold: TabHold | null) => void,
) {
  const archived = useMemo(() => (enabled ? archiveNotePaths(tree) : new Set<string>()), [enabled, tree])
  useEffect(() => {
    if (!enabled) return
    for (const path of tabPaths) {
      if (archived.has(path)) {
        if (holdsRef.current[path]?.kind !== 'archive') setHold(path, { kind: 'archive', at: 0 })
      } else if (holdsRef.current[path]?.kind === 'archive') setHold(path, null)
    }
  }, [archived, enabled, holds, holdsRef, setHold, tabPaths])
}
