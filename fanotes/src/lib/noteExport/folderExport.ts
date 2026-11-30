// Folder export: every note of a folder (with its sub folders) in one ZIP: text notes as Markdown files with the
// pictures they link to, PDF notes as their PDF.
import type { VaultEntry } from '../../types'
import { noteExportBaseName } from '../simpleLatex'
import type { NoteImageResolver } from './types'

const NOTE_PATH = /\.(?:md|markdown|famd|pdf)$/iu

/** True for a note file that goes into the folder ZIP as its PDF. */
export const isFolderPdfPath = (notePath: string) => /\.pdf$/iu.test(notePath)

/**
 * Relative paths of the notes below `folderPath` ('' is the whole vault), in tree order: Markdown notes, handwriting
 * (.famd) notes and PDF notes. The .famd file next to a PDF is that PDF's companion, not a note of its own.
 */
export function collectFolderNotePaths(tree: readonly VaultEntry[], folderPath: string): string[] {
  const out: string[] = []
  const walk = (entries: readonly VaultEntry[]) => {
    const names = new Set(entries.map((entry) => entry.relativePath.toLocaleLowerCase('en-US')))
    for (const entry of entries) {
      if (entry.kind === 'folder') { walk(entry.children ?? []); continue }
      const lower = entry.relativePath.toLocaleLowerCase('en-US')
      if (!NOTE_PATH.test(lower)) continue
      if (lower.endsWith('.famd') && names.has(lower.replace(/\.famd$/u, '.pdf'))) continue
      out.push(entry.relativePath)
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

/** Name inside the ZIP for a note: its path below the folder, every part made safe for any file system. Text notes end in .md, PDF notes in .pdf. */
export function folderZipEntryName(notePath: string, folderPath: string): string {
  const inside = folderPath && notePath.startsWith(`${folderPath}/`) ? notePath.slice(folderPath.length + 1) : notePath
  const parts = inside.split('/')
  const last = parts.pop() ?? ''
  const safe = parts.map((part) => noteExportBaseName(part))
  safe.push(`${noteExportBaseName(last.replace(NOTE_PATH, ''))}.${isFolderPdfPath(last) ? 'pdf' : 'md'}`)
  return safe.join('/')
}

export type FolderZipNote = { path: string; content: string } | { path: string; bytes: Uint8Array }

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false
  return true
}

const fingerprint = (bytes: Uint8Array) => {
  let hash = 2166136261
  const step = Math.max(1, Math.floor(bytes.length / 4096))
  for (let index = 0; index < bytes.length; index += step) hash = Math.imul(hash ^ bytes[index], 16777619)
  return `${bytes.length}:${hash >>> 0}`
}

/**
 * Builds the ZIP bytes; names that collide after cleaning get " (2)", " (3)" ... Pictures a text note links to
 * (found through `resolveImage(notePath)`) are stored once in `<folder>/images/` and the links are rewritten to
 * relative paths that work from the note's place inside the ZIP.
 */
export async function buildFolderZip(
  notes: ReadonlyArray<FolderZipNote>,
  folderPath: string,
  resolveImage?: (notePath: string) => NoteImageResolver,
): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const root = noteExportBaseName(folderPath ? folderPath.split('/').pop() ?? '' : 'FaNotes')
  const used = new Set<string>()
  const pictures: Array<{ bytes: Uint8Array; name: string; key: string }> = []
  const pictureName = (image: { bytes: Uint8Array; mime: string }) => {
    const key = fingerprint(image.bytes)
    const same = pictures.find((item) => item.key === key && sameBytes(item.bytes, image.bytes))
    if (same) return same.name
    const extension = image.mime === 'image/jpeg' ? 'jpg' : image.mime.split('/')[1]
    const name = `images/bild-${pictures.length + 1}.${extension}`
    pictures.push({ bytes: image.bytes, name, key })
    zip.file(`${root}/${name}`, image.bytes)
    return name
  }
  const imageModules = resolveImage ? await Promise.all([import('./ast'), import('./prepare')]) : null
  for (const note of notes) {
    const name = folderZipEntryName(note.path, folderPath)
    const extension = isFolderPdfPath(name) ? 'pdf' : 'md'
    let candidate = name
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = name.replace(/\.(md|pdf)$/u, ` (${n}).${extension}`)
    used.add(candidate.toLowerCase())
    if ('bytes' in note) { zip.file(`${root}/${candidate}`, note.bytes); continue }
    let text = note.content
    if (resolveImage && imageModules) {
      const [{ collectImageSources, parseNoteMarkdown }, { prepareNoteMarkdown, resolveNoteImages }] = imageModules
      const sources = [...collectImageSources(parseNoteMarkdown(prepareNoteMarkdown(text)))].filter((source) => !source.startsWith('data:'))
      const found = await resolveNoteImages(sources, resolveImage(note.path))
      const up = '../'.repeat(candidate.split('/').length - 1)
      // Placeholders first: a picture named like a target (images/bild-1.png) must not be rewritten twice.
      const targets: string[] = []
      for (const [source, image] of found) {
        const token = `\u0000${targets.length}\u0000`
        targets.push(`${up}${pictureName(image)}`)
        text = text.split(`](${source}`).join(`](${token}`).split(`](<${source}>`).join(`](${token}`)
      }
      text = text.replace(/\u0000(\d+)\u0000/gu, (_all, index: string) => targets[Number(index)])
    }
    zip.file(`${root}/${candidate}`, text)
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
