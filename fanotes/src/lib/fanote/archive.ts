// Reading and writing whole .fanote archives: layout, manifest, hashes and preview state on top of zip.ts.
import { canonicalJson } from './canonicalJson'
import { FanoteError } from './errors'
import { sha256Hex } from './sha256'
import {
  ENTRY_DOCUMENT_PDF,
  ENTRY_MANIFEST,
  ENTRY_MIMETYPE,
  ENTRY_PREVIEW_PDF,
  FANOTE_FORMAT,
  FANOTE_FORMAT_VERSION,
  FANOTE_MIME_TYPE,
  FANOTE_READER_VERSION,
  KNOWN_MANIFEST_KEYS,
  MAIN_ENTRY,
  isFanoteKind,
  parseManifest,
  unknownManifestKeys,
  type FanoteEntryRecord,
  type FanoteGenerator,
  type FanoteKind,
  type FanoteManifest,
} from './manifest'
import { assertEntryName, compareEntryNames, entryFoldKey, isStoredByName } from './paths'
import {
  DEFAULT_ZIP_LIMITS,
  METHOD_DEFLATED,
  METHOD_STORED,
  extractZipEntry,
  extractZipEntryAsync,
  readZipDirectory,
  isStoredSource,
  writeZip,
  writeZipParts,
  type ZipDirectory,
  type ZipLimits,
  type ZipPartEntry,
  type ZipParts,
  type ZipStoredSource,
  type ZipWriteEntry,
} from './zip'

export type FanoteLimits = ZipLimits & { maxManifestBytes: number }

export const DEFAULT_FANOTE_LIMITS: FanoteLimits = { ...DEFAULT_ZIP_LIMITS, maxManifestBytes: 1024 * 1024 }

const encoder = new TextEncoder()
const MIMETYPE_BYTES = encoder.encode(FANOTE_MIME_TYPE)

/**
 * The identity of a note's content: SHA-256 over `name NUL sha256 LF` of every entry except mimetype,
 * manifest.json and preview.pdf, in entry-name byte order. Equal content -> equal hash on every platform.
 */
export const fanoteContentHash = async (entries: Record<string, FanoteEntryRecord>): Promise<string> => {
  const names = Object.keys(entries).filter((name) => name !== ENTRY_PREVIEW_PDF).sort(compareEntryNames)
  return sha256Hex(encoder.encode(names.map((name) => `${name}\u0000${entries[name].sha256}\n`).join('')))
}

/** Cheap check of the first bytes: a .fanote written by FaNotes starts with the stored `mimetype` entry. */
export const looksLikeFanote = (head: Uint8Array): boolean => {
  const name = encoder.encode(ENTRY_MIMETYPE)
  if (head.length < 30 + name.length + MIMETYPE_BYTES.length) return false
  if (head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) return false
  const at = 30
  for (let i = 0; i < name.length; i += 1) if (head[at + i] !== name[i]) return false
  for (let i = 0; i < MIMETYPE_BYTES.length; i += 1) if (head[at + name.length + i] !== MIMETYPE_BYTES[i]) return false
  return true
}

export type FanotePreviewInput =
  /** preview.pdf in `entries` was rendered from exactly these entries. */
  | 'current'
  /** preview.pdf in `entries` is an older rendering, made from the content with this contentHash. */
  | { source: string }

export type FanoteWriteInput = {
  kind: FanoteKind
  title: string
  /** ISO-8601 UTC timestamps. Keep `modified` unchanged when the content did not change (see sameFanoteContent). */
  created: string
  modified: string
  generator: FanoteGenerator
  /** Every entry except mimetype and manifest.json; unknown entries read from an archive are passed back here. */
  entries: Record<string, Uint8Array> | Map<string, Uint8Array>
  /** Required when entries hold preview.pdf, must be omitted (or null) otherwise. */
  preview?: FanotePreviewInput | null
  legacyExtension?: string
  /** Manifest keys this version does not know (from FanoteArchive.unknownKeys), written back unchanged. */
  unknownKeys?: Record<string, unknown>
}

export type FanoteWriteResult = { bytes: Uint8Array; manifest: FanoteManifest }

/** Entries that are stored as they are (a PDF, a picture) may stand for bytes that lie in a file already. */
export type FanotePartsInput = Omit<FanoteWriteInput, 'entries'> & { entries: Map<string, Uint8Array | ZipStoredSource> }

const archiveEntries = async (input: FanoteWriteInput | FanotePartsInput): Promise<{ zipEntries: ZipPartEntry[]; manifest: FanoteManifest }> => {
  if (!isFanoteKind(input.kind)) throw new FanoteError('invalid-input', `Unknown kind ${String(input.kind)}`)
  const source: Array<[string, Uint8Array | ZipStoredSource]> = input.entries instanceof Map ? [...input.entries] : Object.entries(input.entries)
  const names = source.map(([name]) => name)
  const folded = new Set<string>()
  for (const name of names) {
    assertEntryName(name)
    if (name.endsWith('/')) throw new FanoteError('bad-entry-name', `Directory entry ${JSON.stringify(name)} cannot be written`)
    if (name === ENTRY_MIMETYPE || name === ENTRY_MANIFEST) throw new FanoteError('invalid-input', `${name} is written by the format itself`)
    const key = entryFoldKey(name)
    if (folded.has(key)) throw new FanoteError('duplicate-entry', `Entry ${JSON.stringify(name)} appears twice`)
    folded.add(key)
  }
  const main = MAIN_ENTRY[input.kind]
  if (!names.includes(main)) throw new FanoteError('missing-entry', `A ${input.kind} note needs ${main}`)
  if (input.kind === 'pdf' && !names.includes(ENTRY_DOCUMENT_PDF)) throw new FanoteError('missing-entry', 'A PDF note needs document.pdf')
  const hasPreview = names.includes(ENTRY_PREVIEW_PDF)
  if (hasPreview !== Boolean(input.preview)) {
    throw new FanoteError('invalid-input', hasPreview ? 'preview.pdf needs a preview source' : 'A preview source was given without preview.pdf')
  }
  for (const key of Object.keys(input.unknownKeys ?? {})) {
    if (KNOWN_MANIFEST_KEYS.has(key)) throw new FanoteError('invalid-input', `${key} is not an unknown manifest key`)
  }

  const sorted = source.slice().sort((a, b) => compareEntryNames(a[0], b[0]))
  const records: Record<string, FanoteEntryRecord> = {}
  for (const [name, data] of sorted) records[name] = { sha256: isStoredSource(data) ? data.sha256 : await sha256Hex(data), size: data.length }
  const contentHash = await fanoteContentHash(records)
  const previewSource = input.preview === 'current' ? contentHash : input.preview ? input.preview.source : null
  if (previewSource !== null && !/^[0-9a-f]{64}$/u.test(previewSource)) throw new FanoteError('invalid-input', 'Preview source must be a SHA-256 hex string')

  const manifest: FanoteManifest = {
    ...(input.unknownKeys ?? {}),
    format: FANOTE_FORMAT,
    formatVersion: FANOTE_FORMAT_VERSION,
    minReaderVersion: 1,
    kind: input.kind,
    title: input.title,
    created: input.created,
    modified: input.modified,
    generator: { app: input.generator.app, version: input.generator.version, platform: input.generator.platform },
    main,
    entries: records,
    contentHash,
    preview: previewSource === null ? null : { path: ENTRY_PREVIEW_PDF, source: previewSource, stale: previewSource !== contentHash },
    ...(input.legacyExtension ? { legacyExtension: input.legacyExtension } : {}),
  }
  // Round-trip through the parser: the writer must never produce a manifest its own reader refuses.
  const manifestBytes = encoder.encode(canonicalJson(manifest))
  parseManifest(manifestBytes)

  const zipEntries: ZipPartEntry[] = [
    { name: ENTRY_MIMETYPE, data: MIMETYPE_BYTES, method: METHOD_STORED },
    { name: ENTRY_MANIFEST, data: manifestBytes, method: METHOD_DEFLATED },
    ...sorted.map(([name, data]): ZipPartEntry => ({
      name,
      data,
      method: data.length === 0 || isStoredByName(name) ? METHOD_STORED : METHOD_DEFLATED,
    })),
  ]
  return { zipEntries, manifest }
}

/** Builds the manifest and the archive. Same input -> byte-identical output, here and in FanoteArchive.kt. */
export const writeFanote = async (input: FanoteWriteInput): Promise<FanoteWriteResult> => {
  const { zipEntries, manifest } = await archiveEntries(input)
  return { bytes: writeZip(zipEntries as ZipWriteEntry[]), manifest }
}

/** The same archive as pieces, so that big entries that did not change are copied from file to file and never held in memory. */
export const writeFanoteParts = async (input: FanotePartsInput): Promise<ZipParts & { manifest: FanoteManifest }> => {
  const { zipEntries, manifest } = await archiveEntries(input)
  return { ...writeZipParts(zipEntries), manifest }
}

export type FanoteWarning =
  | { code: 'mimetype-missing' }
  | { code: 'mimetype-not-first' }
  | { code: 'unlisted-entry'; name: string }
  | { code: 'listed-entry-missing'; name: string }
  | { code: 'hash-mismatch'; name: string }
  | { code: 'content-hash-mismatch' }

export type FanoteArchive = {
  manifest: FanoteManifest
  kind: FanoteKind | null
  /** True when the file needs a newer reader or has an unknown kind: show the preview, never write it. */
  readOnly: boolean
  /** Entry names except mimetype and manifest.json, in archive order. */
  names: string[]
  directory: ZipDirectory
  warnings: FanoteWarning[]
  unknownKeys: Record<string, unknown>
  has: (name: string) => boolean
  /** Uncompressed, CRC-checked bytes. A sha256 different from the manifest adds a hash-mismatch warning. */
  read: (name: string) => Promise<Uint8Array>
  readText: (name: string) => Promise<string>
  /** Reads every entry; afterwards `warnings` is complete. */
  readAll: () => Promise<Map<string, Uint8Array>>
  /** The contentHash of what is actually in the archive (manifest.contentHash can be stale after a hand edit). */
  actualContentHash: () => Promise<string>
}

/** Opens an archive from untrusted bytes: checks the container and the manifest, inflates nothing else yet. */
export const openFanote = (data: Uint8Array, limits: FanoteLimits = DEFAULT_FANOTE_LIMITS): FanoteArchive => {
  const directory = readZipDirectory(data, limits)
  const warnings: FanoteWarning[] = []
  const files = directory.entries.filter((entry) => !entry.directory)
  const mimetype = directory.byName.get(ENTRY_MIMETYPE)
  if (!mimetype) warnings.push({ code: 'mimetype-missing' })
  else {
    if (files[0] !== mimetype) warnings.push({ code: 'mimetype-not-first' })
    if (mimetype.size > 256) throw new FanoteError('bad-mimetype', 'mimetype entry is too large')
    const value = new TextDecoder().decode(extractZipEntry(data, mimetype)).trim()
    if (value !== FANOTE_MIME_TYPE) throw new FanoteError('bad-mimetype', `Unexpected mimetype ${JSON.stringify(value.slice(0, 80))}`)
  }
  const manifestEntry = directory.byName.get(ENTRY_MANIFEST)
  if (!manifestEntry) throw new FanoteError('manifest-missing', 'The archive has no manifest.json')
  if (manifestEntry.size > limits.maxManifestBytes) throw new FanoteError('too-large', 'manifest.json is too large')
  const manifest = parseManifest(extractZipEntry(data, manifestEntry))
  const names = files.map((entry) => entry.name).filter((name) => name !== ENTRY_MIMETYPE && name !== ENTRY_MANIFEST)
  const present = new Set(names)
  const kind = isFanoteKind(manifest.kind) ? manifest.kind : null
  const readOnly = kind === null || manifest.minReaderVersion > FANOTE_READER_VERSION
  if (!readOnly && kind) {
    if (!present.has(MAIN_ENTRY[kind])) throw new FanoteError('missing-entry', `The ${kind} note has no ${MAIN_ENTRY[kind]}`)
    if (manifest.main !== MAIN_ENTRY[kind]) throw new FanoteError('manifest-invalid', `main must be ${MAIN_ENTRY[kind]} for a ${kind} note`)
  }
  for (const name of names) if (!manifest.entries[name]) warnings.push({ code: 'unlisted-entry', name })
  for (const name of Object.keys(manifest.entries)) if (!present.has(name)) warnings.push({ code: 'listed-entry-missing', name })

  const hashes = new Map<string, string>()
  const read = async (name: string) => {
    const entry = directory.byName.get(name)
    if (!entry || entry.directory || name === ENTRY_MIMETYPE || name === ENTRY_MANIFEST) throw new FanoteError('missing-entry', `No entry ${JSON.stringify(name)}`)
    const bytes = await extractZipEntryAsync(data, entry)
    if (!hashes.has(name)) {
      const hash = await sha256Hex(bytes)
      const listed = manifest.entries[name]
      // Looked at again: another read of the same entry may have come first, and a warning is given once.
      const first = !hashes.has(name)
      hashes.set(name, hash)
      if (first && listed && (listed.sha256 !== hash || listed.size !== bytes.length)) warnings.push({ code: 'hash-mismatch', name })
    }
    return bytes
  }
  const archive: FanoteArchive = {
    manifest,
    kind,
    readOnly,
    names,
    directory,
    warnings,
    unknownKeys: unknownManifestKeys(manifest),
    has: (name) => present.has(name),
    read,
    readText: async (name) => new TextDecoder('utf-8').decode(await read(name)),
    readAll: async () => {
      const all = new Map<string, Uint8Array>()
      for (const name of names) all.set(name, await read(name))
      return all
    },
    actualContentHash: async () => {
      const records: Record<string, FanoteEntryRecord> = {}
      for (const name of names) {
        if (!hashes.has(name)) await read(name)
        records[name] = { sha256: hashes.get(name)!, size: directory.byName.get(name)!.size }
      }
      const actual = await fanoteContentHash(records)
      if (actual !== manifest.contentHash && !warnings.some((warning) => warning.code === 'content-hash-mismatch')) {
        warnings.push({ code: 'content-hash-mismatch' })
      }
      return actual
    },
  }
  return archive
}

/** True when two manifests describe the same note content and the same preview state (no rewrite needed). */
export const sameFanoteContent = (a: FanoteManifest, b: FanoteManifest) => (
  a.contentHash === b.contentHash && (a.preview?.source ?? null) === (b.preview?.source ?? null) && a.title === b.title
)
