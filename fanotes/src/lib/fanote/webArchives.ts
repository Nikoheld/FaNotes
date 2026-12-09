// The web build's view of `.fanote` notes (docs/FANOTE_FORMAT.md 2.7, 6.2 "Web", WEB-FANOTE in the PR).
//
// The browser vault keeps a synced `.fanote` as one opaque blob (an "asset"), exactly like the engine delivered it.
// This module reads such blobs and presents them under their logical paths (`A/X.fanote` -> `A/X.md`, `.famd`,
// `.pdf` or `.story`) so the tree, the editor view and the PDF viewer can show them. It is READ-ONLY by design:
// the web build never renders `preview.pdf` and never writes an archive in v1, so nothing here builds one.
// Nothing here ever creates the legacy file of an archive note.
import { openFanote, FanoteError, type FanoteArchive, type FanoteKind } from './index'
import { ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD, ENTRY_NOTE_MD, ENTRY_PREVIEW_PDF, FANOTE_EXTENSION } from './manifest'

export const WEB_ARCHIVE_READ_ONLY_MESSAGE = 'Diese Notiz ist ein .fanote-Archiv und im Browser nur lesbar. Bearbeite sie in der Desktop- oder Android-App.'

const decoder = new TextDecoder('utf-8')

/** Archives bigger than this are not cached between reads (a 200 MB PDF note is read once per use). */
const CACHE_MAX_BYTES = 24 * 1024 * 1024
const CACHE_MAX_ENTRIES = 4

export type WebArchiveInfo = {
  /** The stored path of the archive (`A/X.fanote`). */
  archivePath: string
  /** The path the app shows and opens: `A/X.md`, `A/X.famd`, `A/X.pdf` or `A/X.story`. */
  logicalPath: string
  /** `kind` of the manifest, or `preview` when this build cannot read the kind (newer or unknown): only preview.pdf is shown. */
  kind: FanoteKind | 'preview'
  /** Extension of the logical path without the dot. */
  extension: string
  title: string
  modifiedAt: string
  /** Size of the main entry as the manifest records it. */
  size: number
  /** Entry names except mimetype and manifest.json. */
  entries: string[]
  /** Logical path of the `.famd` companion (ink, text fields) of a markdown or PDF note, when the archive holds `note.famd`. */
  companionPath: string | null
  /** True when the note's text is not readable but a preview exists. Always read-only. */
  previewOnly: boolean
}

export type WebArchiveIssue = { archivePath: string; reason: string }

export type WebArchiveStoreOptions = {
  /** The archive bytes, or null when the blob is gone. */
  readBytes: (archivePath: string) => Promise<Uint8Array | null>
  /** A real (legacy) file or folder occupies this path: it wins it, the archive is then shown under another name. */
  isTaken: (path: string) => boolean
}

const stemOf = (path: string) => path.replace(/\.[^./]+$/u, '')

const logicalExtension = (kind: FanoteKind, legacyExtension: string | undefined): string => {
  if (kind === 'markdown') return /^\.(?:md|markdown)$/iu.test(legacyExtension ?? '') ? legacyExtension!.slice(1).toLowerCase() : 'md'
  if (kind === 'famd') return 'famd'
  if (kind === 'pdf') return 'pdf'
  return 'story'
}

type Indexed = {
  archivePath: string
  kind: FanoteKind | 'preview'
  extension: string
  title: string
  modifiedAt: string
  size: number
  entries: string[]
  hasFamd: boolean
}

/**
 * Index of the archives of one browser vault. `index` reads one archive's directory and manifest (nothing else is
 * inflated), `read*` extract single entries on demand. The store never writes anything, anywhere.
 */
export class WebArchiveStore {
  private readonly indexed = new Map<string, Indexed>()
  private readonly broken = new Map<string, string>()
  private readonly cache = new Map<string, FanoteArchive>()
  /** Bumped by every index/remove so a read that started earlier cannot re-cache stale bytes. */
  private readonly generation = new Map<string, number>()
  private readonly options: WebArchiveStoreOptions

  constructor(options: WebArchiveStoreOptions) {
    this.options = options
  }

  static isArchivePath(path: string) {
    return !path.startsWith('.') && !/\.story\//iu.test(path) && path.toLowerCase().endsWith(FANOTE_EXTENSION)
  }

  /** Reads the directory and manifest of one archive. A file that cannot be read is remembered as unreadable, never dropped from the vault. */
  async index(archivePath: string): Promise<void> {
    this.generation.set(archivePath, (this.generation.get(archivePath) ?? 0) + 1)
    this.cache.delete(archivePath)
    this.indexed.delete(archivePath)
    this.broken.delete(archivePath)
    let bytes: Uint8Array | null
    try {
      bytes = await this.options.readBytes(archivePath)
    } catch (error) {
      this.broken.set(archivePath, error instanceof Error ? error.message : String(error))
      return
    }
    if (!bytes) return
    try {
      const archive = openFanote(bytes)
      const manifest = archive.manifest
      const usable = archive.kind !== null && !archive.readOnly
      const kind: FanoteKind | 'preview' = usable ? archive.kind! : 'preview'
      if (!usable && !archive.has(ENTRY_PREVIEW_PDF)) throw new FanoteError('missing-entry', 'No preview in an archive this version cannot edit')
      this.indexed.set(archivePath, {
        archivePath,
        kind,
        extension: usable ? logicalExtension(archive.kind!, manifest.legacyExtension) : 'pdf',
        title: manifest.title,
        modifiedAt: manifest.modified,
        size: manifest.entries[manifest.main]?.size ?? 0,
        entries: archive.names,
        hasFamd: archive.has(ENTRY_NOTE_FAMD),
      })
      if (bytes.length <= CACHE_MAX_BYTES) this.remember(archivePath, archive)
    } catch (error) {
      this.broken.set(archivePath, error instanceof Error ? error.message : String(error))
    }
  }

  remove(archivePath: string) {
    this.generation.set(archivePath, (this.generation.get(archivePath) ?? 0) + 1)
    this.cache.delete(archivePath)
    this.indexed.delete(archivePath)
    this.broken.delete(archivePath)
  }

  /** Archives the app cannot show (damaged, not a ZIP, hash trouble that stops the reader). They stay in the vault and in sync untouched. */
  issues(): WebArchiveIssue[] {
    return [...this.broken].map(([archivePath, reason]) => ({ archivePath, reason }))
  }

  get size() { return this.indexed.size }

  /** Every archive with the path it is shown under. A real file or folder keeps its own path; the archive then appears as `Name (Archiv).ext`. */
  list(): WebArchiveInfo[] {
    const out: WebArchiveInfo[] = []
    const used = new Set<string>()
    const sorted = [...this.indexed.values()].sort((a, b) => (a.archivePath < b.archivePath ? -1 : a.archivePath > b.archivePath ? 1 : 0))
    for (const item of sorted) {
      const stem = item.archivePath.slice(0, -FANOTE_EXTENSION.length)
      const wanted = (suffix: string) => `${stem}${suffix}.${item.extension}`
      let logical = wanted('')
      const companion = (candidate: string) => (item.kind === 'markdown' || item.kind === 'pdf') && item.hasFamd ? `${stemOf(candidate)}.famd` : null
      const clash = (candidate: string) => {
        if (used.has(candidate) || this.options.isTaken(candidate)) return true
        const famd = companion(candidate)
        return famd !== null && (used.has(famd) || this.options.isTaken(famd))
      }
      for (let index = 1; clash(logical); index += 1) logical = wanted(index === 1 ? ' (Archiv)' : ` (Archiv ${index})`)
      used.add(logical)
      const companionPath = companion(logical)
      if (companionPath) used.add(companionPath)
      out.push({
        archivePath: item.archivePath,
        logicalPath: logical,
        kind: item.kind,
        extension: item.extension,
        title: item.title,
        modifiedAt: item.modifiedAt,
        size: item.size,
        entries: item.entries,
        companionPath,
        previewOnly: item.kind === 'preview',
      })
    }
    return out
  }

  /** The archive shown under `logicalPath`, its companion path, or (for a story) one of its files. */
  find(path: string): { info: WebArchiveInfo; role: 'main' | 'companion' | 'story-file'; entry?: string } | null {
    for (const info of this.list()) {
      if (info.logicalPath === path) return { info, role: 'main' }
      if (info.companionPath === path) return { info, role: 'companion' }
      if (info.kind === 'story' && path.startsWith(`${info.logicalPath}/`)) {
        const entry = path.slice(info.logicalPath.length + 1)
        if (info.entries.includes(entry)) return { info, role: 'story-file', entry }
      }
    }
    return null
  }

  /**
   * True when `path` is one of the archive notes' own paths, a companion, the story folder or a file inside it, or
   * any other note path sharing the stem of an archive note (`X.md` while `X.fanote` exists). The writes of the web
   * build check this and refuse: a legacy `X.md`/`X.famd` beside an archive would hide it or fight the conversion.
   */
  claims(path: string): boolean {
    if (!this.indexed.size) return false
    const found = this.find(path)
    if (found) return true
    const lower = path.toLowerCase()
    if (!/\.(?:md|markdown|famd|pdf)$/u.test(lower)) return false
    const stem = stemOf(lower)
    return this.list().some((info) => stemOf(info.logicalPath).toLowerCase() === stem)
  }

  /** True when `folder` (or any folder below it) holds an archive note. */
  containsArchive(folder: string): boolean {
    const prefix = folder ? `${folder}/` : ''
    for (const archivePath of [...this.indexed.keys(), ...this.broken.keys()]) {
      if (archivePath === folder || archivePath.startsWith(prefix)) return true
    }
    return false
  }

  isArchiveStored(path: string) {
    return this.indexed.has(path) || this.broken.has(path)
  }

  private remember(archivePath: string, archive: FanoteArchive) {
    this.cache.delete(archivePath)
    this.cache.set(archivePath, archive)
    while (this.cache.size > CACHE_MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value as string)
  }

  private async open(archivePath: string): Promise<FanoteArchive | null> {
    const cached = this.cache.get(archivePath)
    if (cached) return cached
    const generation = this.generation.get(archivePath) ?? 0
    const bytes = await this.options.readBytes(archivePath)
    if (!bytes) return null
    const archive = openFanote(bytes)
    // A re-index (or removal) during the read stored newer bytes: do not overwrite them with the old archive.
    if (bytes.length <= CACHE_MAX_BYTES && (this.generation.get(archivePath) ?? 0) === generation) this.remember(archivePath, archive)
    return archive
  }

  /** The text of a markdown note, a handwriting page, or the `.famd` companion of a note or PDF. Null when `path` is none of those. */
  async readText(path: string): Promise<string | null> {
    const found = this.find(path)
    if (!found || found.role === 'story-file' || found.info.previewOnly) return null
    const { info, role } = found
    const entry = role === 'companion' ? ENTRY_NOTE_FAMD : info.kind === 'markdown' ? ENTRY_NOTE_MD : info.kind === 'famd' ? ENTRY_NOTE_FAMD : null
    if (!entry) return null
    const archive = await this.open(info.archivePath)
    if (!archive || !archive.has(entry)) return null
    return decoder.decode(await archive.read(entry))
  }

  /** The PDF of a PDF note (`document.pdf`; `preview.pdf` when that entry cannot be read), or the preview of an archive this build cannot open. */
  async readPdf(path: string): Promise<Uint8Array | null> {
    const found = this.find(path)
    if (!found || found.role !== 'main') return null
    const { info } = found
    if (info.kind !== 'pdf' && info.kind !== 'preview') return null
    const archive = await this.open(info.archivePath)
    if (!archive) return null
    if (info.kind === 'pdf' && archive.has(ENTRY_DOCUMENT_PDF)) {
      try { return await archive.read(ENTRY_DOCUMENT_PDF) } catch { /* fall back to the preview below */ }
    }
    return archive.has(ENTRY_PREVIEW_PDF) ? archive.read(ENTRY_PREVIEW_PDF) : null
  }

  /** `preview.pdf` of any readable archive note (a read-only rendering of the whole note), or null. */
  async readPreview(path: string): Promise<Uint8Array | null> {
    const found = this.find(path)
    if (!found) return null
    const archive = await this.open(found.info.archivePath)
    return archive?.has(ENTRY_PREVIEW_PDF) ? archive.read(ENTRY_PREVIEW_PDF) : null
  }

  /** A file of a writing project archive (`A/X.story/scenes/1.md`). */
  async readStoryFile(path: string): Promise<Uint8Array | null> {
    const found = this.find(path)
    if (!found || found.role !== 'story-file' || !found.entry) return null
    const archive = await this.open(found.info.archivePath)
    return archive?.has(found.entry) ? archive.read(found.entry) : null
  }

  /** Files of a story archive, relative to the `.story` folder; null when `story` is no archive project. */
  storyFiles(story: string): string[] | null {
    const info = this.list().find((item) => item.kind === 'story' && item.logicalPath === story)
    return info ? info.entries.filter((name) => !name.endsWith('/')) : null
  }

  /**
   * A picture or drawing record the note's markers point at, by the path the legacy layout uses
   * (`.fanotes/worksheets/<file>` is `pictures/<file>`, `.fanotes/assets/<file>` is `assets/<file>`). The first archive that holds it.
   */
  async readSharedFile(path: string): Promise<Uint8Array | null> {
    const entry = sharedEntryName(path)
    if (!entry) return null
    for (const info of this.list()) {
      if (info.previewOnly || !info.entries.includes(entry)) continue
      const archive = await this.open(info.archivePath)
      if (archive?.has(entry)) return archive.read(entry)
    }
    return null
  }

  hasSharedFile(path: string): boolean {
    const entry = sharedEntryName(path)
    return Boolean(entry) && this.list().some((info) => !info.previewOnly && info.entries.includes(entry!))
  }
}

/**
 * What a server-backup restore may put back next to the archives the vault keeps: rows (notes, PDFs) whose path an
 * archive note claims are the note's pre-conversion legacy files; restoring them would shadow the archive.
 */
export const dropRestoredShadows = <T extends { path: string }>(store: Pick<WebArchiveStore, 'claims'>, rows: readonly T[]): T[] => (
  rows.filter((row) => !store.claims(row.path))
)

/** `.fanotes/worksheets/<file>` -> `pictures/<file>`, `.fanotes/assets/<file>` -> `assets/<file>` (the layout of docs section 3). */
export const sharedEntryName = (path: string): string | null => {
  const worksheet = /^\.fanotes\/worksheets\/([^/]+)$/u.exec(path)
  if (worksheet) return `pictures/${worksheet[1]}`
  const asset = /^\.fanotes\/assets\/([^/]+)$/u.exec(path)
  return asset ? `assets/${asset[1]}` : null
}

export type { FanoteKind }
