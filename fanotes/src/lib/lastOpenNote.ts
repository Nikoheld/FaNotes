import { originalPath } from '../../electron/windowsNames.mjs'

export const collectNotePaths = (
  entries: Array<{ kind?: string; relativePath?: string; children?: unknown[] }> | null | undefined,
): string[] => {
  const paths: string[] = []
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const record = node as { kind?: unknown; relativePath?: unknown; children?: unknown }
      if (record.kind === 'file' && typeof record.relativePath === 'string' && record.relativePath) {
        paths.push(record.relativePath)
      }
      if (Array.isArray(record.children)) walk(record.children)
    }
  }
  walk(entries)
  return paths
}

/** Files that open as a note in the editor: Markdown, handwriting pages and PDF notes. Pictures, Office files, searches and stories do not. */
export const isOpenableNotePath = (path: unknown): path is string => typeof path === 'string' && /\.(?:md|markdown|famd|pdf)$/iu.test(path)

/** Prefer the last opened path when it still exists; otherwise the fallback or first tree file. */
export const chooseRestoredNote = (
  savedPath: string | null | undefined,
  treePaths: string[] | null | undefined,
  fallback?: string | null,
) => {
  // Only real notes: a picture, an Office file or a search file first in the tree must never be "opened" as a note
  // (reading it is refused by the main process).
  const paths = Array.isArray(treePaths) ? treePaths.filter(isOpenableNotePath) : []
  const saved = typeof savedPath === 'string' ? savedPath : ''
  if (saved && paths.includes(saved)) return saved
  const next = typeof fallback === 'string' ? fallback : ''
  if (next && paths.includes(next)) return next
  return paths[0] ?? null
}

/** Files the main process lets the renderer read and write as text: Markdown and handwriting pages (a PDF note's text lives in its `.famd`). */
export const isTextNotePath = (path: unknown): path is string => typeof path === 'string' && /\.(?:md|markdown|famd)$/iu.test(path)

/** A path as notes and shared data write it, as the path of the note in this vault (Windows can hold it under another spelling). */
export const localNotePath = <T extends string | null>(entries: Parameters<typeof collectNotePaths>[0], path: T): T => {
  if (!path) return path
  const paths = collectNotePaths(entries)
  return (paths.includes(path) ? path : paths.find((candidate) => originalPath(candidate) === path) ?? path) as T
}
