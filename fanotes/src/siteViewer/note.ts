// Opens a .fanote (ZIP) or a legacy .famd / .md for the website viewer. Everything happens in memory in the browser;
// the archive reader is the app's own hardened one (src/lib/fanote), tightened with browser-sized limits.
import {
  DEFAULT_FANOTE_LIMITS,
  ENTRY_DOCUMENT_PDF,
  ENTRY_MANIFEST,
  ENTRY_NOTE_FAMD,
  ENTRY_NOTE_MD,
  ENTRY_PREVIEW_PDF,
  ENTRY_SIDE_PAGES,
  ENTRY_STORY_JSON,
  FanoteError,
  looksLikeFanote,
  openFanote,
  type FanoteArchive,
  type FanoteLimits,
  type FanoteManifest,
} from '../lib/fanote'
import { parseFamd, stripFamdPayload, type FamdPayload } from '../lib/famd'
import { parsePdfSidePages, PDF_SIDE_PAGES_KIND, type PdfSidePagesStore } from '../lib/pdfSidePages'
import { readPdfMarks, type PdfTextMark } from '../lib/pdfTextMarks'
import type { WorksheetPlacement } from '../types'

/** What the browser will hold. Tighter than the format's own ceiling (1 GiB / 2 GiB) because the page is one tab. */
export const VIEWER_LIMITS: FanoteLimits = {
  ...DEFAULT_FANOTE_LIMITS,
  maxArchiveBytes: 384 * 1024 * 1024,
  maxEntries: 4000,
  maxEntryBytes: 320 * 1024 * 1024,
  maxTotalBytes: 768 * 1024 * 1024,
}

/** Most bytes the viewer inflates for one entry of each use. */
export const ENTRY_CAPS = {
  text: 24 * 1024 * 1024,
  famd: 64 * 1024 * 1024,
  picture: 64 * 1024 * 1024,
  pdf: 320 * 1024 * 1024,
  sidecar: 4 * 1024 * 1024,
}
export const MAX_LEGACY_BYTES = 64 * 1024 * 1024
const VERIFY_ENTRY_BYTES = 16 * 1024 * 1024
const VERIFY_TOTAL_BYTES = 128 * 1024 * 1024

export type NoteKind = 'markdown' | 'famd' | 'pdf' | 'story' | 'unknown'
export type NoteSource = 'fanote' | 'famd' | 'md'

export type PictureKind = 'image' | 'pdf' | 'html'

export type PictureInfo = {
  id: string
  entry: string
  kind: PictureKind
  /** `pictures/<id>.json` exists: the picture is a worksheet of the note. */
  hasRecord: boolean
  mime: string
  placement: WorksheetPlacement | null
  aspect: number | null
  title: string
  textBoxes: Array<{ id: string; page: number; x: number; y: number; width: number; text: string; fontSize: number }>
  highlights: Array<{ id: string; page: number; x: number; y: number; width: number; height: number; color: string }>
}

export type EntryInfo = { name: string; size: number; role: string }

export type ViewerNote = {
  source: NoteSource
  fileName: string
  title: string
  kind: NoteKind
  manifest: FanoteManifest | null
  /** The file needs a newer reader (or has an unknown kind): only the preview is trustworthy. */
  readOnly: boolean
  markdown: string
  payload: FamdPayload | null
  /** Why the handwriting layer could not be read (the text stays visible). */
  payloadError: string | null
  sidePages: PdfSidePagesStore | null
  pdfMarks: PdfTextMark[]
  pictures: Map<string, PictureInfo>
  hasDocumentPdf: boolean
  hasPreview: boolean
  previewStale: boolean
  entries: EntryInfo[]
  warnings: string[]
  size: number
  /** Reads one entry (inflated, CRC and size checked). Rejects past the byte cap. */
  read: (name: string, cap?: number) => Promise<Uint8Array>
  /** Raw bytes of the legacy file the note came from (legacy sources only). */
  legacyBytes: Uint8Array | null
  /** Entries whose bytes failed the size or CRC check. Filled by `verify`. */
  broken: Set<string>
  /** Reads the smaller entries once so a damaged or manipulated one is found early (CRC, declared size). */
  verify: () => Promise<void>
}

const decoder = new TextDecoder('utf-8')

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

export const extensionOf = (name: string) => {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

/** Image bytes by their signature, whatever the name says. SVG is never shown as a picture. */
export const sniffImage = (bytes: Uint8Array): string | null => {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

export const isPdfBytes = (bytes: Uint8Array) => {
  const limit = Math.min(bytes.length - 4, 1024)
  for (let at = 0; at < limit; at += 1) {
    if (bytes[at] === 0x25 && bytes[at + 1] === 0x50 && bytes[at + 2] === 0x44 && bytes[at + 3] === 0x46) return true
  }
  return false
}

const readJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(decoder.decode(bytes))
  } catch {
    return null
  }
}

const clampUnit = (value: unknown, fallback: number, min = 0, max = 1) => (finite(value) ? Math.min(max, Math.max(min, value)) : fallback)

/** `pictures/<id>.json`: the worksheet record, cleaned to what the viewer draws. */
const readPictureRecord = (value: unknown): Partial<PictureInfo> => {
  if (!isRecord(value)) return {}
  const placementRaw = value.placement
  let placement: WorksheetPlacement | null = null
  if (isRecord(placementRaw) && finite(placementRaw.x) && finite(placementRaw.y) && finite(placementRaw.width) && placementRaw.width > 0) {
    placement = {
      x: clampUnit(placementRaw.x, 0, -2, 4),
      y: clampUnit(placementRaw.y, 0, -2, 400),
      width: clampUnit(placementRaw.width, 1, 0.02, 4),
      ...(Number.isSafeInteger(placementRaw.page) && (placementRaw.page as number) >= 1 ? { page: placementRaw.page as number } : {}),
      ...(placementRaw.side === true ? { side: true } : {}),
    }
  }
  const textBoxes = Array.isArray(value.textBoxes) ? value.textBoxes.flatMap((box) => {
    if (!isRecord(box) || typeof box.text !== 'string') return []
    return [{
      id: typeof box.id === 'string' ? box.id.slice(0, 96) : '',
      page: Number.isSafeInteger(box.page) ? Number(box.page) : 1,
      x: clampUnit(box.x, 0),
      y: clampUnit(box.y, 0),
      width: clampUnit(box.width, 0.3, 0.02, 1),
      text: box.text.slice(0, 8000),
      fontSize: clampUnit(box.fontSize, 14, 6, 120),
    }]
  }).slice(0, 400) : []
  const highlights = Array.isArray(value.highlights) ? value.highlights.flatMap((mark) => {
    if (!isRecord(mark)) return []
    return [{
      id: typeof mark.id === 'string' ? mark.id.slice(0, 96) : '',
      page: Number.isSafeInteger(mark.page) ? Number(mark.page) : 1,
      x: clampUnit(mark.x, 0),
      y: clampUnit(mark.y, 0),
      width: clampUnit(mark.width, 0.1, 0, 1),
      height: clampUnit(mark.height, 0.02, 0, 1),
      color: typeof mark.color === 'string' && /^#[0-9a-f]{6}$/iu.test(mark.color) ? mark.color : '#ffe066',
    }]
  }).slice(0, 400) : []
  return {
    placement,
    aspect: finite(value.aspect) && value.aspect > 0.01 && value.aspect < 100 ? value.aspect : null,
    title: typeof value.title === 'string' ? value.title.slice(0, 200) : '',
    textBoxes,
    highlights,
  }
}

const stemOf = (fileName: string) => fileName.replace(/^.*[\\/]/u, '').replace(/\.(?:fanote|famd|md|markdown)$/iu, '') || 'Notiz'

const roleOf = (name: string): string => {
  if (name === ENTRY_NOTE_MD) return 'Text'
  if (name === ENTRY_NOTE_FAMD) return 'Handschrift und Zusätze'
  if (name === ENTRY_DOCUMENT_PDF) return 'PDF-Dokument'
  if (name === ENTRY_SIDE_PAGES) return 'Leere Seiten daneben'
  if (name === ENTRY_PREVIEW_PDF) return 'Vorschau'
  if (name === ENTRY_STORY_JSON) return 'Schreibprojekt'
  if (name.startsWith('pictures/')) return name.endsWith('.json') ? 'Bildposition' : 'Bild'
  if (name.startsWith('assets/')) return 'Zeichnung aus der Bibliothek'
  if (name.startsWith('files/')) return 'Anhang'
  if (name.startsWith('scenes/') || name.startsWith('bible/') || name.startsWith('snapshots/')) return 'Schreibprojekt'
  return 'Weiterer Eintrag'
}

const withCap = (archive: FanoteArchive, name: string, cap: number) => {
  const entry = archive.directory.byName.get(name)
  if (!entry || entry.directory) throw new FanoteError('missing-entry', `No entry ${JSON.stringify(name)}`)
  if (entry.size > cap) throw new FanoteError('too-large', `${name} is larger than the viewer reads (${cap} bytes)`)
  return archive.read(name)
}

const describeWarnings = (archive: FanoteArchive): string[] => {
  const seen = new Set<string>()
  for (const warning of archive.warnings) seen.add(warning.code)
  return [...seen]
}

/** Cheap check of the first bytes: an archive starts with the ZIP local header signature. */
export const looksLikeZip = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)

const parseLegacy = (text: string): { markdown: string; payload: FamdPayload | null; error: string | null; sideKind: boolean } => {
  const markdown = stripFamdPayload(text)
  if (!/fanotes-famd/u.test(text)) return { markdown, payload: null, error: null, sideKind: false }
  try {
    const parsed = parseFamd(text)
    const ink = parsed.payload?.ink as { kind?: unknown } | null | undefined
    return { markdown: parsed.markdown, payload: parsed.payload, error: null, sideKind: ink?.kind === PDF_SIDE_PAGES_KIND }
  } catch (error) {
    return { markdown, payload: null, error: error instanceof Error ? error.message : String(error), sideKind: false }
  }
}

const noteFromLegacy = (bytes: Uint8Array, fileName: string): ViewerNote => {
  if (bytes.length > MAX_LEGACY_BYTES) throw new FanoteError('too-large', 'The file is larger than the viewer opens')
  const text = decoder.decode(bytes)
  const legacy = parseLegacy(text)
  const isFamd = /\.famd$/iu.test(fileName) || Boolean(legacy.payload)
  const sidePages = legacy.sideKind ? parsePdfSidePages(text) : null
  return {
    source: isFamd ? 'famd' : 'md',
    fileName,
    title: stemOf(fileName),
    kind: sidePages ? 'pdf' : isFamd ? 'famd' : 'markdown',
    manifest: null,
    readOnly: false,
    markdown: legacy.markdown,
    payload: sidePages ? null : legacy.payload,
    payloadError: legacy.error,
    sidePages,
    pdfMarks: readPdfMarks(legacy.markdown),
    pictures: new Map(),
    hasDocumentPdf: false,
    hasPreview: false,
    previewStale: false,
    entries: [],
    warnings: [],
    size: bytes.length,
    read: async () => { throw new FanoteError('missing-entry', 'A legacy note has no entries') },
    legacyBytes: bytes,
    broken: new Set(),
    verify: async () => undefined,
  }
}

const readStoryTitle = (value: unknown) => (isRecord(value) && typeof value.title === 'string' ? value.title.slice(0, 300) : '')

export const openNoteBytes = async (bytes: Uint8Array, fileName: string): Promise<ViewerNote> => {
  if (!looksLikeZip(bytes)) {
    if (/\.fanote$/iu.test(fileName)) throw new FanoteError('not-zip', 'Not a ZIP archive')
    return noteFromLegacy(bytes, fileName)
  }
  const archive = openFanote(bytes, VIEWER_LIMITS)
  const manifest = archive.manifest
  const kind: NoteKind = archive.kind ?? 'unknown'
  const names = archive.names
  const note: ViewerNote = {
    source: 'fanote',
    fileName,
    title: manifest.title || stemOf(fileName),
    kind,
    manifest,
    readOnly: archive.readOnly,
    markdown: '',
    payload: null,
    payloadError: null,
    sidePages: null,
    pdfMarks: [],
    pictures: new Map(),
    hasDocumentPdf: archive.has(ENTRY_DOCUMENT_PDF),
    hasPreview: archive.has(ENTRY_PREVIEW_PDF),
    previewStale: Boolean(manifest.preview?.stale),
    entries: names.map((name) => ({ name, size: archive.directory.byName.get(name)?.size ?? 0, role: roleOf(name) })),
    warnings: describeWarnings(archive),
    size: bytes.length,
    read: (name, cap = ENTRY_CAPS.picture) => withCap(archive, name, cap),
    legacyBytes: null,
    broken: new Set(),
    verify: async () => {
      let budget = VERIFY_TOTAL_BYTES
      for (const entry of note.entries) {
        const info = archive.directory.byName.get(entry.name)
        if (!info || entry.name === ENTRY_MANIFEST || info.size > VERIFY_ENTRY_BYTES || info.size > budget) continue
        budget -= info.size
        try {
          await archive.read(entry.name)
        } catch {
          note.broken.add(entry.name)
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    },
  }
  if (archive.readOnly) return note

  if (archive.has(ENTRY_NOTE_MD)) {
    try {
      note.markdown = stripFamdPayload(decoder.decode(await note.read(ENTRY_NOTE_MD, ENTRY_CAPS.text)))
    } catch (error) {
      note.payloadError = error instanceof Error ? error.message : String(error)
    }
  }
  if (archive.has(ENTRY_NOTE_FAMD)) {
    try {
      const text = decoder.decode(await note.read(ENTRY_NOTE_FAMD, ENTRY_CAPS.famd))
      const legacy = parseLegacy(text)
      note.payload = legacy.payload
      if (legacy.error) note.payloadError = legacy.error
      // A page (kind famd) keeps its typed text in the famd body; a text note keeps it in note.md.
      if (kind === 'famd' && legacy.markdown.trim()) note.markdown = legacy.markdown
      if (kind === 'famd' && !note.markdown) note.markdown = legacy.markdown
    } catch (error) {
      note.payloadError = error instanceof Error ? error.message : String(error)
    }
  }
  if (archive.has(ENTRY_SIDE_PAGES)) {
    try {
      note.sidePages = parsePdfSidePages(decoder.decode(await note.read(ENTRY_SIDE_PAGES, ENTRY_CAPS.famd)))
    } catch {
      note.sidePages = null
    }
  }
  note.pdfMarks = readPdfMarks(note.markdown)

  // Pictures: pictures/<id>.<ext> with an optional pictures/<id>.json placement record.
  for (const name of names) {
    if (!name.startsWith('pictures/') || name.endsWith('.json')) continue
    const extension = extensionOf(name)
    const id = name.slice('pictures/'.length, name.length - extension.length - 1)
    if (!id || id.includes('/')) continue
    const kindOfPicture: PictureKind = extension === 'pdf' ? 'pdf' : extension === 'html' ? 'html' : 'image'
    if (kindOfPicture === 'image' && !IMAGE_MIME[extension]) continue
    let record: Partial<PictureInfo> = {}
    const json = `pictures/${id}.json`
    if (archive.has(json)) {
      try {
        record = readPictureRecord(readJson(await note.read(json, ENTRY_CAPS.sidecar)))
      } catch {
        record = {}
      }
    }
    note.pictures.set(id, {
      id,
      entry: name,
      kind: kindOfPicture,
      hasRecord: archive.has(json),
      mime: IMAGE_MIME[extension] ?? (kindOfPicture === 'pdf' ? 'application/pdf' : 'text/html'),
      placement: record.placement ?? null,
      aspect: record.aspect ?? null,
      title: record.title ?? '',
      textBoxes: record.textBoxes ?? [],
      highlights: record.highlights ?? [],
    })
  }
  if (kind === 'story' && archive.has(ENTRY_STORY_JSON)) {
    try {
      const title = readStoryTitle(readJson(await note.read(ENTRY_STORY_JSON, ENTRY_CAPS.sidecar)))
      if (title) note.title = title
    } catch {
      // The manifest title stays.
    }
  }
  note.entries.unshift({ name: ENTRY_MANIFEST, size: archive.directory.byName.get(ENTRY_MANIFEST)?.size ?? 0, role: 'Verzeichnis' })
  return note
}

export { looksLikeFanote }
