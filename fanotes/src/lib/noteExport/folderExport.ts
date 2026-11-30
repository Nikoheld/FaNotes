// Folder export: every text note of a folder (with its sub folders) as Markdown files in one ZIP.
import type { VaultEntry } from '../../types'
import { noteExportBaseName } from '../simpleLatex'

/** Relative paths of the Markdown notes below `folderPath` ('' is the whole vault), in tree order. */
export function collectFolderNotePaths(tree: readonly VaultEntry[], folderPath: string): string[] {
  const out: string[] = []
  const walk = (entries: readonly VaultEntry[]) => {
    for (const entry of entries) {
      if (entry.kind === 'folder') walk(entry.children ?? [])
      else if (/\.md$/iu.test(entry.relativePath)) out.push(entry.relativePath)
    }
  }
  if (!folderPath) { walk(tree); return out }
  const find = (entries: readonly VaultEntry[]): VaultEntry | null => {
    for (const entry of entries) {
      if (entry.kind !== 'folder') continue
      if (entry.relativePath === folderPath) return entry
      const inner = find(entry.children ?? [])
      if (inner) return inner
    }
    return null
  }
  const folder = find(tree)
  if (folder) walk(folder.children ?? [])
  return out
}

/** Name inside the ZIP for a note: its path below the folder, every part made safe for any file system. */
export function folderZipEntryName(notePath: string, folderPath: string): string {
  const inside = folderPath && notePath.startsWith(`${folderPath}/`) ? notePath.slice(folderPath.length + 1) : notePath
  const parts = inside.split('/')
  const last = parts.pop() ?? ''
  const safe = parts.map((part) => noteExportBaseName(part))
  safe.push(`${noteExportBaseName(last.replace(/\.md$/iu, ''))}.md`)
  return safe.join('/')
}

/** Builds the ZIP bytes; names that collide after cleaning get " (2)", " (3)" ... */
export async function buildFolderZip(notes: ReadonlyArray<{ path: string; content: string }>, folderPath: string): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const root = noteExportBaseName(folderPath ? folderPath.split('/').pop() ?? '' : 'FaNotes')
  const used = new Set<string>()
  for (const note of notes) {
    const name = folderZipEntryName(note.path, folderPath)
    let candidate = name
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = name.replace(/\.md$/u, ` (${n}).md`)
    used.add(candidate.toLowerCase())
    zip.file(`${root}/${candidate}`, note.content)
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
