import { crc32, openFanote, extractZipEntry, ENTRY_DOCUMENT_PDF, ENTRY_MANIFEST, ENTRY_MIMETYPE, ENTRY_NOTE_FAMD, ENTRY_NOTE_MD, ENTRY_PREVIEW_PDF, ENTRY_SIDE_PAGES, ENTRY_STORY_JSON, type ZipEntryInfo } from './fanote'
import { parseNoteBackups, serializeNoteBackups, type NoteBackupSnapshot } from './noteBackup'
import { parseNoteLinks, serializeNoteLinks, type NoteLinkRecord } from './noteLink'
import { parseNoteTextFields, parseNoteTextFieldTombstones, type NoteTextField, type NoteTextFieldTombstone } from './noteTextField'
import { parseAnnotations, payloadHoldsPlacedText, type NoteAnnotation } from '../../electron/noteAnnotation.mjs'
import { parseOfficeSource, type OfficeSource } from '../../electron/officeSource.mjs'
import { famdIsDamaged } from '../../electron/famdDamage.mjs'
import { newerFamd, unknownFamdHeader } from '../../electron/famdOwner.mjs'
import { parsePageStats, type PageStats } from './pageStats'
import { isPaperStyle } from './paperStyles'
import { isZeroedFile } from './zeroedFile'
import { canonicalMetaBytes, isMetaJsonPath } from './sync/metaMerge'
import type { PaperStyle } from '../types'
import {
  FAMD_V2_SCHEMA,
  FamdTooLargeError,
  MAX_PAYLOAD_CHARS,
  assertPayloadFits,
  encodeV2Document,
  famdEncodingForSave,
  isActiveV2,
  readV2Payload,
  lastHeaderStart,
  payloadCutIndexAny,
} from '../../electron/famdV2.mjs'

export { famdEncodingForSave, FamdTooLargeError }

export const FAMD_EXTENSION = '.famd'
export const FAMD_SCHEMA = 'fanotes-famd-v1'
export const MARKDOWN_NOTE_EXTENSIONS = ['.md', '.markdown', '.famd'] as const
export const NOTE_FILE_EXTENSIONS = ['.md', '.markdown', '.famd', '.pdf'] as const

const V1_MARKER_TEXT = 'fanotes-famd:v1'
const FAMD_HEADER_AT = /^<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n/u
const WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->/gu

export type FamdPayload = {
  schema: typeof FAMD_SCHEMA
  updatedAt: string
  ink: Record<string, unknown> | null
  worksheets: string[]
  paperStyle?: PaperStyle
  noteLinks?: NoteLinkRecord[]
  noteBackups?: NoteBackupSnapshot[]
  pageStats?: PageStats
  textFields?: NoteTextField[]
  /** Boxes deleted in one window, so a stale edit of them elsewhere can be told from a box that never existed. */
  textFieldTombstones?: NoteTextFieldTombstone[]
  /** Study annotations (callouts, stamps, reference images ...). Versions before them drop this key on save. */
  annotations?: NoteAnnotation[]
  /** Office file this PDF note was converted from (desktop). Older versions drop it on save. */
  officeSource?: OfficeSource
  /** PDF notes: which frame the ink was written in. 1 = the page shown without its own /Rotate (older versions), 2 = with it. Older versions drop this key on save. */
  pdfFrame?: 1 | 2
}

export const isNoteFileName = (name: string) => (
  NOTE_FILE_EXTENSIONS.some((extension) => name.toLocaleLowerCase('en-US').endsWith(extension))
)

export const isPdfNotePath = (relativePath: string) => (
  relativePath.toLocaleLowerCase('en-US').endsWith('.pdf')
)

export const noteStem = (relativePath: string) => relativePath.replace(/\.(md|markdown|famd|pdf)$/iu, '')

export const companionNotePath = (relativePath: string, extension: '.md' | '.famd') => (
  `${noteStem(relativePath)}${extension}`
)

export const emptyFamdPayload = (updatedAt = new Date().toISOString()): FamdPayload => ({
  schema: FAMD_SCHEMA,
  updatedAt,
  ink: null,
  worksheets: [],
})

export const worksheetIdsFromMarkdown = (markdown: string) => (
  [...markdown.matchAll(WORKSHEET_MARKER)].map((match) => match[1])
)

const isFamdSidecarJson = (value: string) => {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') || !trimmed.includes(FAMD_SCHEMA)) return false
  try {
    const parsed = JSON.parse(trimmed) as { schema?: unknown }
    return parsed?.schema === FAMD_SCHEMA
  } catch {
    return false
  }
}

export const stripFamdPayload = (source: string) => {
  if (typeof source !== 'string' || !source) return ''
  let text = source
  // A plain note (the usual case) has neither marker. Only a real trailing payload cuts; user text never does.
  const cut = text.includes('fanotes-famd:') ? payloadCutIndexAny(text) : -1
  if (cut >= 0) text = text.slice(0, cut)
  text = text.trimEnd()
  if (isFamdSidecarJson(text)) return ''
  if (text.endsWith('}')) {
    // The legacy sidecar is the last JSON object that starts a line. Earlier lines of the prose may start with `{`
    // too, so try the candidates from the end instead of only the first one.
    let from = text.length
    for (let tries = 0; tries < 64; tries += 1) {
      const at = text.lastIndexOf('\n{', from - 1)
      if (at < 0) break
      if (isFamdSidecarJson(text.slice(at + 1))) return text.slice(0, at).replace(/\s+$/u, '')
      from = at
    }
  }
  return text
}

const payloadFromParsed = (parsed: Partial<FamdPayload> & { schema?: string } | null): FamdPayload | null => {
  if (!parsed || typeof parsed !== 'object' || parsed.schema !== FAMD_SCHEMA && parsed.schema !== FAMD_V2_SCHEMA) return null
  const worksheets = Array.isArray(parsed.worksheets)
    ? parsed.worksheets.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(id))
    : []
  const ink = parsed.ink && typeof parsed.ink === 'object' && !Array.isArray(parsed.ink)
    ? parsed.ink as Record<string, unknown>
    : null
  const updatedAt = typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt))
    ? new Date(parsed.updatedAt).toISOString()
    : new Date().toISOString()
  const paperStyle = isPaperStyle(parsed.paperStyle) ? parsed.paperStyle : undefined
  const noteLinks = parseNoteLinks(parsed.noteLinks)
  const noteBackups = parseNoteBackups(parsed.noteBackups)
  const pageStats = parsed.pageStats ? parsePageStats(parsed.pageStats, Date.parse(updatedAt) || Date.now()) : undefined
  const textFields = parseNoteTextFields(parsed.textFields)
  const textFieldTombstones = parseNoteTextFieldTombstones(parsed.textFieldTombstones)
  const annotations = parseAnnotations(parsed.annotations)
  const officeSource = parseOfficeSource(parsed.officeSource)
  const pdfFrame = parsed.pdfFrame === 1 || parsed.pdfFrame === 2 ? parsed.pdfFrame : undefined
  return {
    schema: FAMD_SCHEMA,
    updatedAt,
    ink,
    worksheets,
    ...(paperStyle ? { paperStyle } : {}),
    ...(noteLinks.length ? { noteLinks } : {}),
    ...(noteBackups.length ? { noteBackups } : {}),
    ...(pageStats ? { pageStats } : {}),
    ...(textFields.length ? { textFields } : {}),
    ...(textFieldTombstones.length ? { textFieldTombstones } : {}),
    ...(annotations.length ? { annotations } : {}),
    ...(officeSource ? { officeSource } : {}),
    ...(pdfFrame ? { pdfFrame } : {}),
  }
}

export const parseFamd = (source: string): { markdown: string; payload: FamdPayload | null } => {
  const markdown = stripFamdPayload(source)
  if (typeof source !== 'string' || !source) return { markdown: '', payload: null }
  if (isActiveV2(source)) {
    const payload = payloadFromParsed(readV2Payload(source) as Partial<FamdPayload>)
    if (!payload) throw new Error('famd v2 payload')
    return { markdown, payload }
  }
  // The same header strip cuts at: one rule for where the payload starts.
  const headerAt = source.includes(V1_MARKER_TEXT) ? lastHeaderStart(source, 'v1') : -1
  if (headerAt < 0) return { markdown, payload: null }
  const match = FAMD_HEADER_AT.exec(source.slice(headerAt, headerAt + 1024))
  if (!match) return { markdown, payload: null }
  const length = Number(match[1])
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_PAYLOAD_CHARS) {
    return { markdown, payload: null }
  }
  const start = headerAt + match[0].length
  const json = source.slice(start, start + length)
  if (json.length !== length) return { markdown, payload: null }
  try {
    return { markdown, payload: payloadFromParsed(JSON.parse(json) as Partial<FamdPayload>) }
  } catch {
    return { markdown, payload: null }
  }
}

export const readPageStatsFromNote = (content: string, now = Date.now()) => {
  const { payload } = parseFamd(content)
  if (payload?.pageStats) return parsePageStats(payload.pageStats, now)
  if (payload?.updatedAt) {
    return parsePageStats({ createdAt: payload.updatedAt, modifiedAt: payload.updatedAt }, now)
  }
  return parsePageStats(null, now)
}

export const writePageStatsIntoNote = (content: string, stats: PageStats) => {
  const { markdown, payload } = parseFamd(typeof content === 'string' ? content : '')
  const next: FamdPayload = {
    ...(payload ?? emptyFamdPayload(stats.modifiedAt)),
    pageStats: stats,
    // Statistics move on a timer. The note's own timestamp stays, or a later
    // statistics-only save would look like an edit to every other device.
    updatedAt: payload?.updatedAt || stats.modifiedAt,
  }
  return serializeFamd(markdown, next, famdEncodingForSave(content))
}

const syncTextDecoder = new TextDecoder()
const syncTextEncoder = new TextEncoder()

/** A note file whose body can carry a `.famd` payload. PDF bytes are not notes. */
export const isFamdSyncPath = (path: string) => /\.(?:md|markdown|famd)$/iu.test(path)

/** As `parseFamd`, but one of a later version is a file without a payload for this one, and no error. */
const readOrLater = (text: string) => {
  try { return parseFamd(text) } catch (error) {
    if (newerFamd(text)) return { markdown: text, payload: null }
    throw error
  }
}

/**
 * Bytes that decide whether a note changed for sync.
 * A file without page statistics is returned untouched, so a vault that never
 * stored them is not rewritten. Statistics are removed; the note timestamp is kept.
 */
export const canonicalSyncBytes = (path: string, bytes: Uint8Array): Uint8Array => {
  if (!isFamdSyncPath(path)) return bytes
  const text = syncTextDecoder.decode(bytes)
  const parsed = readOrLater(text)
  if (!parsed.payload?.pageStats) return bytes
  const { pageStats: _pageStats, ...rest } = parsed.payload
  return syncTextEncoder.encode(serializeFamd(parsed.markdown, rest, famdEncodingForSave(text)))
}

export type NoteSyncKind = 'present' | 'blank' | 'unreadable'

const IDENTITY_STAMP = '1970-01-01T00:00:00.000Z'

export const headerLooksStored = (text: string) => text.includes('fanotes-famd:v1') || text.includes('fanotes-famd:v2') || unknownFamdHeader(text)

/**
 * True when the ink object, including packed strokes and collapsed sections, holds marks.
 * A collapsed subsection parks its strokes eight levels under the famd payload.
 */
export const inkHasMarks = (value: unknown, depth = 0): boolean => {
  if (!value || depth > 24) return false
  if (Array.isArray(value)) return value.some((item) => inkHasMarks(item, depth + 1))
  if (typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (typeof record.famdPts === 'string' && record.famdPts.length > 0) return true
  if (Array.isArray(record.points) && record.points.length > 0) return true
  if (Array.isArray(record.figurePaths) && record.figurePaths.length > 0) return true
  if (Array.isArray(record.strokes) && record.strokes.some((stroke) => inkHasMarks(stroke, depth + 1))) return true
  return inkHasMarks(record.ink, depth + 1) || inkHasMarks(record.hidden, depth + 1) || inkHasMarks(record.sections, depth + 1)
}

export const textFieldsHaveText = (payload: FamdPayload | null) => payloadHoldsPlacedText(payload)

/** A `.fanote` archive (docs/FANOTE_FORMAT.md): one file per note, whatever its kind. */
export const isFanoteSyncPath = (path: string) => /[^/]\.fanote$/iu.test(path)

const FAMD_ENTRIES = [ENTRY_NOTE_FAMD, ENTRY_SIDE_PAGES]

const entrySyncKind = (name: string, data: Uint8Array): NoteSyncKind => noteSyncKind(name === ENTRY_NOTE_MD ? 'note.md' : 'note.famd', data)

/**
 * present/blank/unreadable of a `.fanote` (doc 8.2). Unreadable: the archive does not open, or an entry that decides
 * the note's content fails its integrity check (CRC of the main entry and of the famd entries; the PDF and the
 * pictures are not inflated). Blank: no prose and no ink in the main entry (and the companion famd), no
 * `document.pdf`; a story is blank only when it holds nothing but an empty `story.json`. `preview.pdf` never counts.
 */
const fanoteSyncKind = (bytes: Uint8Array, kindOfEntry: (name: string, data: Uint8Array) => NoteSyncKind = entrySyncKind): NoteSyncKind => {
  let archive
  try {
    archive = openFanote(bytes)
  } catch {
    return 'unreadable'
  }
  // A kind or version this build cannot read: the content cannot be judged, so it is never taken for blank.
  if (archive.readOnly || !archive.kind) return 'present'
  const read = (name: string) => {
    const entry = archive.directory.byName.get(name)
    if (!entry) return null
    return extractZipEntry(bytes, entry)
  }
  try {
    const kind = archive.kind
    let blank = true
    if (kind === 'story') {
      for (const name of archive.names) if (name !== ENTRY_STORY_JSON) blank = false
      const raw = read(ENTRY_STORY_JSON)
      if (!raw) return 'unreadable'
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as { binder?: unknown }
      if (!parsed || typeof parsed !== 'object') return 'unreadable'
      if (Array.isArray(parsed.binder) && parsed.binder.length > 0) blank = false
      return blank ? 'blank' : 'present'
    }
    if (kind === 'pdf') blank = false
    if (archive.has(ENTRY_DOCUMENT_PDF)) blank = false
    const main = kind === 'markdown' ? ENTRY_NOTE_MD : kind === 'famd' ? ENTRY_NOTE_FAMD : null
    const checked = [...(main ? [main] : []), ...FAMD_ENTRIES.filter((name) => name !== main)]
    for (const name of checked) {
      const data = read(name)
      if (!data) continue
      const entryKind = kindOfEntry(name, data)
      if (entryKind === 'unreadable') return 'unreadable'
      if (entryKind === 'present') blank = false
    }
    if (main && !archive.has(main)) return 'unreadable'
    return blank ? 'blank' : 'present'
  } catch {
    return 'unreadable'
  }
}

/**
 * What decides whether a `.fanote` is the same note as another (doc 8.3): every entry except `mimetype`,
 * `manifest.json` and `preview.pdf` by name, CRC-32 and size, read from the central directory. Equal content gives
 * equal bytes whatever the preview, title or timestamps say; a manifest that claims a hash it does not match is
 * not believed. Null when the archive does not open.
 */
/** The bytes of a famd entry without page statistics and timestamps; null when it does not read as a note. */
export const logicalFamdBytes = (bytes: Uint8Array): Uint8Array | null => {
  try {
    return identitySyncBytes('note.famd', bytes)
  } catch {
    return null
  }
}

const fanoteIdentityBytes = (bytes: Uint8Array, logicalOfEntry: (entry: ZipEntryInfo) => Uint8Array | null = (entry) => logicalFamdBytes(extractZipEntry(bytes, entry))): Uint8Array | null => {
  try {
    const archive = openFanote(bytes)
    const lines = archive.directory.entries
      .filter((entry) => !entry.directory && entry.name !== ENTRY_MIMETYPE && entry.name !== ENTRY_MANIFEST && entry.name !== ENTRY_PREVIEW_PDF)
      .map((entry) => {
        // A note's own text: page statistics (every open and close changes them) and timestamps are no content.
        if (entry.name === ENTRY_NOTE_FAMD || entry.name === ENTRY_SIDE_PAGES) {
          const logical = logicalOfEntry(entry)
          if (logical) return `${entry.name}\0${crc32(logical)}\0${logical.length}\n`
        }
        return `${entry.name}\0${entry.crc32}\0${entry.size}\n`
      })
      .sort()
    return syncTextEncoder.encode(`fanote-content\n${lines.join('')}`)
  } catch {
    return null
  }
}

/** Whether an `unreadable` note is only that because a newer app version wrote its payload: not damaged, all of it is there. */
export const noteIsNewer = (path: string, bytes: Uint8Array): boolean => {
  try {
    if (isFamdSyncPath(path)) return newerFamd(syncTextDecoder.decode(bytes))
    if (!isFanoteSyncPath(path)) return false
    const { directory } = openFanote(bytes)
    const unread = [ENTRY_NOTE_MD, ...FAMD_ENTRIES].flatMap((name) => {
      const entry = directory.byName.get(name)
      const data = entry && extractZipEntry(bytes, entry)
      return data && entrySyncKind(name, data) === 'unreadable' ? [data] : []
    })
    return unread.length > 0 && unread.every((data) => newerFamd(syncTextDecoder.decode(data)))
  } catch {
    return false
  }
}

/** For shares: whether these bytes are a damaged `.famd`. `companion`: a note or PDF of its name lies beside it. */
export const famdBytesDamaged = (bytes: Uint8Array, companion: boolean): boolean => {
  let text: string
  try { text = syncTextDecoder.decode(bytes) } catch { return true }
  return famdIsDamaged(text, { parseFamd, companion })
}

/** Blank means no prose and no ink. A truncated famd, and any file with zeros for its content, is unreadable and must not be uploaded. */
/** Without a payload this version can read. One of a later version is whole: it goes from device to device byte for byte, and nothing is put in its place. */
const unread = (text: string): NoteSyncKind => (newerFamd(text) ? 'present' : 'unreadable')

export const noteSyncKind = (path: string, bytes: Uint8Array): NoteSyncKind => {
  if (!bytes.byteLength) return 'blank'
  if (isZeroedFile(path, bytes)) return 'unreadable'
  if (isFanoteSyncPath(path)) return fanoteSyncKind(bytes)
  if (!isFamdSyncPath(path)) return 'present'
  let text: string
  try {
    text = syncTextDecoder.decode(bytes)
  } catch {
    return 'unreadable'
  }
  try {
    if (isActiveV2(text)) {
      const payload = payloadFromParsed(readV2Payload(text) as Partial<FamdPayload>)
      if (!payload) return unread(text)
      const markdown = stripFamdPayload(text).trim()
      if (!markdown && !inkHasMarks(payload) && !textFieldsHaveText(payload)) return 'blank'
      return 'present'
    }
  } catch {
    return unread(text)
  }
  const parsed = parseFamd(text)
  if (headerLooksStored(text) && !parsed.payload) return unread(text)
  const markdown = parsed.markdown.trim()
  if (!markdown && !inkHasMarks(parsed.payload) && !textFieldsHaveText(parsed.payload)) return 'blank'
  return 'present'
}

/**
 * Hash input that ignores page statistics and timestamps.
 * Two saves of the same strokes and prose produce the same bytes.
 */
export const identitySyncBytes = (path: string, bytes: Uint8Array): Uint8Array | null => {
  if (isFanoteSyncPath(path)) return noteSyncKind(path, bytes) === 'unreadable' ? null : fanoteIdentityBytes(bytes)
  if (noteSyncKind(path, bytes) === 'unreadable') return null
  // A `.fanotes/` data file is the same when its data is: another writer's layout or key order is not an edit.
  if (isMetaJsonPath(path)) return bytes.byteLength ? canonicalMetaBytes(bytes) ?? bytes : bytes
  if (!isFamdSyncPath(path)) return bytes
  const text = syncTextDecoder.decode(bytes)
  const parsed = readOrLater(text)
  if (!parsed.payload) return canonicalSyncBytes(path, bytes)
  return syncTextEncoder.encode(identityText(parsed.markdown, parsed.payload, famdEncodingForSave(text)))
}

/**
 * `noteSyncKind`, `identitySyncBytes` and `canonicalSyncBytes` of one file in one go: the file is opened, unpacked and
 * parsed once instead of three or four times. Every result is what those functions give, byte for byte
 * (scripts/check-sync-note-judge.mjs). Where one of them throws (a note over the size limit, a damaged payload), its
 * error is kept here instead, so the caller can throw it where it always did.
 */
export type NoteJudgement = {
  kind: NoteSyncKind
  /** Null: the file is unreadable. */
  identity: Uint8Array | null
  /** The very `bytes` handed in when sync sends them unchanged. */
  canonical: Uint8Array
  identityError?: unknown
  canonicalError?: unknown
}

export const judgeNoteBytes = (path: string, bytes: Uint8Array): NoteJudgement => {
  if (isFanoteSyncPath(path)) return judgeFanoteBytes(bytes)
  if (isFamdSyncPath(path)) return judgeFamdBytes(bytes, true)
  const kind = noteSyncKind(path, bytes)
  return { kind, identity: identitySyncBytes(path, bytes), canonical: bytes }
}

const judgeFamdBytes = (bytes: Uint8Array, withCanonical: boolean): NoteJudgement => {
  if (!bytes.byteLength) return { kind: 'blank', identity: bytes, canonical: bytes }
  if (isZeroedFile('note.famd', bytes)) return { kind: 'unreadable', identity: null, canonical: bytes }
  let text: string
  let parsed: ReturnType<typeof parseFamd>
  try {
    text = syncTextDecoder.decode(bytes)
    parsed = readOrLater(text)
  } catch (error) {
    // Only a damaged v2 payload (or a text too long for a string) gets here; a damaged v1 payload parses as "none".
    return { kind: 'unreadable', identity: null, canonical: bytes, canonicalError: error }
  }
  const { markdown, payload } = parsed
  if (!payload && newerFamd(text)) return { kind: 'present', identity: bytes, canonical: bytes }
  if (!payload) return headerLooksStored(text) ? { kind: 'unreadable', identity: null, canonical: bytes } : { kind: markdown.trim() ? 'present' : 'blank', identity: bytes, canonical: bytes }
  const encoding = famdEncodingForSave(text)
  const result: NoteJudgement = {
    kind: !markdown.trim() && !inkHasMarks(payload) && !textFieldsHaveText(payload) ? 'blank' : 'present',
    identity: null,
    canonical: bytes,
  }
  try { result.identity = syncTextEncoder.encode(identityText(markdown, payload, encoding)) } catch (error) { result.identityError = error }
  if (withCanonical && payload.pageStats) {
    const { pageStats: _pageStats, ...rest } = payload
    try { result.canonical = syncTextEncoder.encode(serializeFamd(markdown, rest, encoding)) } catch (error) { result.canonicalError = error }
  }
  return result
}

const judgeFanoteBytes = (bytes: Uint8Array): NoteJudgement => {
  if (!bytes.byteLength) return { kind: 'blank', identity: null, canonical: bytes }
  // What the kind found out about the famd entries serves the identity as well.
  const judged = new Map<string, NoteJudgement>()
  const judgeEntry = (name: string, data: Uint8Array) => {
    const result = judgeFamdBytes(data, false)
    judged.set(name, result)
    return result
  }
  const kind = fanoteSyncKind(bytes, (name, data) => (name === ENTRY_NOTE_MD ? entrySyncKind(name, data) : judgeEntry(name, data).kind))
  if (kind === 'unreadable') return { kind, identity: null, canonical: bytes }
  // An entry whose identity cannot be written (null, or an error) counts by its checksum, as in `logicalFamdBytes`.
  const identity = fanoteIdentityBytes(bytes, (entry) => (judged.get(entry.name) ?? judgeEntry(entry.name, extractZipEntry(bytes, entry))).identity)
  return { kind, identity, canonical: bytes }
}

const identityText = (markdown: string, payload: FamdPayload, encoding: 'v1' | 'v2') => {
  const { pageStats: _pageStats, ink, ...rest } = payload
  const stableInk = ink && typeof ink === 'object'
    ? { ...ink, updatedAt: IDENTITY_STAMP }
    : ink
  return serializeFamd(markdown, {
    ...rest,
    updatedAt: IDENTITY_STAMP,
    ink: stableInk,
  }, encoding)
}

/** Put this device's page statistics back into a note downloaded from sync. */
export const withLocalPageStats = (downloaded: string, local: string): string => {
  const stats = parseFamd(local).payload?.pageStats
  if (!stats) return downloaded
  const remote = parseFamd(downloaded)
  if (!remote.payload) return downloaded
  return serializeFamd(remote.markdown, {
    ...remote.payload,
    updatedAt: remote.payload.updatedAt,
    pageStats: stats,
  }, famdEncodingForSave(downloaded))
}

export const serializeFamd = (markdown: string, payload: FamdPayload, encoding?: 'v1' | 'v2') => {
  const body = stripFamdPayload(markdown)
  const next: FamdPayload = {
    schema: FAMD_SCHEMA,
    updatedAt: payload.updatedAt || new Date().toISOString(),
    ink: payload.ink && typeof payload.ink === 'object' ? payload.ink : null,
    worksheets: payload.worksheets.length ? payload.worksheets : worksheetIdsFromMarkdown(body),
    ...(isPaperStyle(payload.paperStyle) ? { paperStyle: payload.paperStyle } : {}),
  }
  const noteLinks = serializeNoteLinks(payload.noteLinks)
  if (noteLinks.length) next.noteLinks = noteLinks as NoteLinkRecord[]
  const noteBackups = serializeNoteBackups(payload.noteBackups)
  if (noteBackups.length) next.noteBackups = noteBackups
  if (payload.pageStats) next.pageStats = payload.pageStats
  const textFields = parseNoteTextFields(payload.textFields)
  if (textFields.length) next.textFields = textFields
  const textFieldTombstones = parseNoteTextFieldTombstones(payload.textFieldTombstones)
  if (textFieldTombstones.length) next.textFieldTombstones = textFieldTombstones
  const annotations = parseAnnotations(payload.annotations)
  if (annotations.length) next.annotations = annotations
  const officeSource = parseOfficeSource(payload.officeSource)
  if (officeSource) next.officeSource = officeSource
  if (payload.pdfFrame === 1 || payload.pdfFrame === 2) next.pdfFrame = payload.pdfFrame
  if (encoding === 'v2') return encodeV2Document(body, next)
  const json = JSON.stringify(next)
  assertPayloadFits(json)
  return `${body ? `${body}\n\n` : ''}<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
}
