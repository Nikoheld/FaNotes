// manifest.json of a .fanote (schema in fanotes/docs/FANOTE_FORMAT.md, "Manifest"). Readers keep every key they do
// not know and write it back unchanged, so a newer app's additions survive a save by an older one.
import { assertCanonicalNumbers } from './canonicalJson'
import { FanoteError } from './errors'
import { entryNameProblem } from './paths'

export const FANOTE_FORMAT = 'fanote'
/** The format version this code writes. */
export const FANOTE_FORMAT_VERSION = 1
/** The highest `minReaderVersion` this code may edit. Files that need more open read-only (preview only). */
export const FANOTE_READER_VERSION = 1
export const FANOTE_EXTENSION = '.fanote'
export const FANOTE_MIME_TYPE = 'application/vnd.fasrv.fanote+zip'

export const ENTRY_MIMETYPE = 'mimetype'
export const ENTRY_MANIFEST = 'manifest.json'
export const ENTRY_NOTE_MD = 'note.md'
export const ENTRY_NOTE_FAMD = 'note.famd'
export const ENTRY_DOCUMENT_PDF = 'document.pdf'
export const ENTRY_SIDE_PAGES = 'side-pages.famd'
export const ENTRY_PREVIEW_PDF = 'preview.pdf'
/** Main entry of a writing project (kind `story`): the `Name.story/story.json` file. */
export const ENTRY_STORY_JSON = 'story.json'
export const DIR_PICTURES = 'pictures/'
export const DIR_ASSETS = 'assets/'
export const DIR_FILES = 'files/'

// `story` (writing projects) came with phase 2; phase-1 readers open such files read-only (unknown kind).
export const FANOTE_KINDS = ['markdown', 'famd', 'pdf', 'story'] as const
export type FanoteKind = typeof FANOTE_KINDS[number]

/** The entry that defines each kind (`main` in the manifest). */
export const MAIN_ENTRY: Record<FanoteKind, string> = {
  markdown: ENTRY_NOTE_MD,
  famd: ENTRY_NOTE_FAMD,
  pdf: ENTRY_DOCUMENT_PDF,
  story: ENTRY_STORY_JSON,
}

export const isFanoteKind = (value: unknown): value is FanoteKind => (FANOTE_KINDS as readonly unknown[]).includes(value)

export type FanoteEntryRecord = { sha256: string; size: number }
export type FanoteGenerator = { app: string; version: string; platform: string }
export type FanotePreview = {
  path: string
  /** contentHash of the note the preview was rendered from. */
  source: string
  /** True when `source` differs from the manifest's contentHash (derived; written for people and tools). */
  stale: boolean
}

export type FanoteManifest = {
  format: typeof FANOTE_FORMAT
  formatVersion: number
  minReaderVersion: number
  kind: string
  title: string
  created: string
  modified: string
  generator: FanoteGenerator
  main: string
  entries: Record<string, FanoteEntryRecord>
  contentHash: string
  preview: FanotePreview | null
  /** Original extension when it was not the kind's default (".markdown"), for "convert back". */
  legacyExtension?: string
  [unknownKey: string]: unknown
}

export const KNOWN_MANIFEST_KEYS: ReadonlySet<string> = new Set([
  'format', 'formatVersion', 'minReaderVersion', 'kind', 'title', 'created', 'modified', 'generator', 'main', 'entries',
  'contentHash', 'preview', 'legacyExtension',
])

const HEX64 = /^[0-9a-f]{64}$/u
const MAX_TEXT = 1024

const invalid = (detail: string) => new FanoteError('manifest-invalid', `Invalid manifest: ${detail}`)

const isObject = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const text = (value: unknown, key: string, max = MAX_TEXT) => {
  if (typeof value !== 'string' || value.length > max) throw invalid(`${key} must be a string of at most ${max} characters`)
  return value
}

const positiveInt = (value: unknown, key: string) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw invalid(`${key} must be a positive integer`)
  return value
}

/**
 * Parses and checks manifest.json. Structural problems throw `manifest-invalid`; whether the entries it lists
 * exist and match is checked by the archive reader.
 */
export const parseManifest = (bytes: Uint8Array): FanoteManifest => {
  let parsed: unknown
  try {
    let json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (json.charCodeAt(0) === 0xfeff) json = json.slice(1)
    parsed = JSON.parse(json)
  } catch {
    throw invalid('not UTF-8 JSON')
  }
  if (!isObject(parsed)) throw invalid('not an object')
  assertCanonicalNumbers(parsed)
  if (parsed.format !== FANOTE_FORMAT) throw invalid('format is not "fanote"')
  positiveInt(parsed.formatVersion, 'formatVersion')
  positiveInt(parsed.minReaderVersion, 'minReaderVersion')
  text(parsed.kind, 'kind', 64)
  text(parsed.title, 'title')
  text(parsed.created, 'created', 64)
  text(parsed.modified, 'modified', 64)
  if (!isObject(parsed.generator)) throw invalid('generator must be an object')
  text(parsed.generator.app, 'generator.app', 64)
  text(parsed.generator.version, 'generator.version', 64)
  text(parsed.generator.platform, 'generator.platform', 64)
  const main = text(parsed.main, 'main')
  if (entryNameProblem(main)) throw invalid('main is not a valid entry name')
  if (!isObject(parsed.entries)) throw invalid('entries must be an object')
  for (const [name, record] of Object.entries(parsed.entries)) {
    if (entryNameProblem(name) || name.endsWith('/')) throw invalid(`entries has a bad name ${JSON.stringify(name)}`)
    if (!isObject(record) || typeof record.sha256 !== 'string' || !HEX64.test(record.sha256)) throw invalid(`entries.${name}.sha256`)
    if (typeof record.size !== 'number' || !Number.isSafeInteger(record.size) || record.size < 0) throw invalid(`entries.${name}.size`)
  }
  if (typeof parsed.contentHash !== 'string' || !HEX64.test(parsed.contentHash)) throw invalid('contentHash')
  if (parsed.preview !== null) {
    if (!isObject(parsed.preview)) throw invalid('preview must be an object or null')
    const path = text(parsed.preview.path, 'preview.path')
    if (entryNameProblem(path)) throw invalid('preview.path')
    if (typeof parsed.preview.source !== 'string' || !HEX64.test(parsed.preview.source)) throw invalid('preview.source')
    if (typeof parsed.preview.stale !== 'boolean') throw invalid('preview.stale')
  }
  if (parsed.legacyExtension !== undefined) text(parsed.legacyExtension, 'legacyExtension', 16)
  return parsed as FanoteManifest
}

/** The keys of a parsed manifest this version does not know, to be written back unchanged. */
export const unknownManifestKeys = (manifest: Record<string, unknown>): Record<string, unknown> => (
  Object.fromEntries(Object.entries(manifest).filter(([key]) => !KNOWN_MANIFEST_KEYS.has(key)))
)
