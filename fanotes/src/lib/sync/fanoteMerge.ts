// Merging two versions of one `.fanote` archive (docs/FANOTE_FORMAT.md 8.4): an entry-wise three-way merge against
// the version both devices last had in common. Like autoMerge.ts, everything here either keeps every edit of both
// sides or returns null, and null means "keep both archives" (the whole-archive conflict copy). Nothing is dropped.
//
// Entries are compared by their CRC-32 and size from the zip directory, so a large `document.pdf` is never
// inflated to find out that it did not change. Only the entry that wins is extracted.
import {
  ENTRY_DOCUMENT_PDF,
  ENTRY_MANIFEST,
  ENTRY_MIMETYPE,
  ENTRY_NOTE_FAMD,
  ENTRY_NOTE_MD,
  ENTRY_PREVIEW_PDF,
  ENTRY_SIDE_PAGES,
  extractZipEntry,
  openFanote,
  writeFanote,
  type FanoteArchive,
  type FanoteGenerator,
  type ZipEntryInfo,
} from '../fanote'
import { canonicalJson } from '../fanote/canonicalJson'
import { isAnotherNote } from '../fanote/noteDate'
import { placeholderPage } from '../fanote/placeholderPreview'
import { FAMD_SCHEMA, famdEncodingForSave, logicalFamdBytes, parseFamd, serializeFamd, type FamdPayload } from '../famd'
import { linkFirstInk, markerIds } from './firstInk'
import { pagesDiffer } from './grownPage'
import { mergeManagedNote, mergeNoteStrict, sameNoteContent } from './autoMerge'
import type { MergeWhy } from './conflictInfo'

/** Entries that hold famd or markdown text and so can be merged line by line and stroke by stroke. */
const MERGEABLE = new Set([ENTRY_NOTE_MD, ENTRY_NOTE_FAMD, ENTRY_SIDE_PAGES])
const BASE_VERSION = 1
/** The base keeps only these entries' bytes; every entry's fingerprint is kept. Same cap as the text notes' bases. */
const MAX_BASE_TEXT_BYTES = 6 * 1024 * 1024
const MAX_BASE_BYTES = 8 * 1024 * 1024

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

const toBase64 = (bytes: Uint8Array) => {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

/** The merge base of one archive: the manifest facts and the small text entries, never `document.pdf` or the preview. */
export type FanoteBase = {
  v: typeof BASE_VERSION
  /** SHA-256 of the whole archive this base was taken from (the sync state's `sha256` of that revision). */
  archiveSha256: string
  kind: string
  title: string
  created: string
  contentHash: string
  /** name -> "crc32:size" of every entry except mimetype, manifest.json and preview.pdf. */
  fingerprints: Record<string, string>
  /** name -> base64 bytes of the mergeable text entries. */
  texts: Record<string, string>
}

const isContentEntry = (name: string) => name !== ENTRY_MIMETYPE && name !== ENTRY_MANIFEST && name !== ENTRY_PREVIEW_PDF

const fingerprintsOf = (archive: FanoteArchive) => {
  const result = new Map<string, string>()
  for (const entry of archive.directory.entries) {
    if (entry.directory || !isContentEntry(entry.name)) continue
    result.set(entry.name, `${entry.crc32}:${entry.size}`)
  }
  return result
}

/** The note text of a famd entry without statistics and timestamps, for comparing two versions; null when unreadable. */
const logicalOf = (bytes: Uint8Array) => {
  const logical = logicalFamdBytes(bytes)
  return logical ? decoder.decode(logical) : null
}

const sameBytes = (left: Uint8Array, right: Uint8Array) => left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index])

const extract = (bytes: Uint8Array, archive: FanoteArchive, name: string) => {
  const entry = archive.directory.byName.get(name)
  if (!entry || entry.directory) throw new Error(`No entry ${name}`)
  return extractZipEntry(bytes, entry)
}

/** What the base of an archive is made of: its facts and the still compressed text entries, without the rest of the archive. */
export type FanoteBaseParts = {
  facts: Omit<FanoteBase, 'texts'>
  entries: Array<{ info: ZipEntryInfo; data: Uint8Array }>
  /** About how large the base gets. */
  size: number
}

/** The date in the manifest of an archive, null when it does not open or names none. */
export const fanoteCreated = (archive: Uint8Array): string | null => {
  try {
    const { created } = openFanote(archive).manifest
    return typeof created === 'string' && created.length > 1 && created.length <= 64 ? created : null
  } catch {
    return null
  }
}

/** The date of the common version in its stored base, null when that is not the base of the archive `sha256`. */
export const baseCreated = (base: Uint8Array, sha256: string): string | null => {
  try {
    const { archiveSha256, created } = JSON.parse(decoder.decode(base)) as { archiveSha256?: unknown; created?: unknown }
    return archiveSha256 === sha256 && typeof created === 'string' && created.length > 1 && created.length <= 64 ? created : null
  } catch {
    return null
  }
}

/** Cheap: reads the directory and the manifest. Null when the archive does not open or its text is too large to keep. */
export const fanoteBaseParts = (archiveBytes: Uint8Array, archiveSha256: string): FanoteBaseParts | null => {
  try {
    const archive = openFanote(archiveBytes)
    const entries: FanoteBaseParts['entries'] = []
    let total = 0
    for (const name of MERGEABLE) {
      const entry = archive.directory.byName.get(name)
      if (!entry || entry.directory) continue
      total += entry.size
      if (total > MAX_BASE_TEXT_BYTES) return null
      entries.push({ info: { ...entry, dataOffset: 0 }, data: archiveBytes.slice(entry.dataOffset, entry.dataOffset + entry.compressedSize) })
    }
    const facts = {
      v: BASE_VERSION,
      archiveSha256,
      kind: archive.manifest.kind,
      title: archive.manifest.title,
      created: archive.manifest.created,
      contentHash: archive.manifest.contentHash,
      fingerprints: Object.fromEntries(fingerprintsOf(archive)),
    } as const
    return { facts, entries, size: JSON.stringify(facts).length + Math.ceil(total / 3) * 4 + 64 }
  } catch {
    return null
  }
}

/** The stored base; null when an entry is damaged or the base is too large to keep. */
export const packFanoteBase = ({ facts, entries }: FanoteBaseParts): Uint8Array | null => {
  try {
    const texts: Record<string, string> = {}
    for (const { info, data } of entries) texts[info.name] = toBase64(extractZipEntry(data, info))
    const base: FanoteBase = { ...facts, texts }
    const bytes = encoder.encode(JSON.stringify(base))
    return bytes.byteLength > MAX_BASE_BYTES ? null : bytes
  } catch {
    return null
  }
}

/** The base to keep for `archive`; null when it does not open or the text entries are too large to keep. */
export const buildFanoteBase = (archiveBytes: Uint8Array, archiveSha256: string): Uint8Array | null => {
  const parts = fanoteBaseParts(archiveBytes, archiveSha256)
  return parts && packFanoteBase(parts)
}

/** The base stored in `bytes`, when it was taken from the archive with this SHA-256. */
export const parseFanoteBase = (bytes: Uint8Array, archiveSha256: string): FanoteBase | null => {
  try {
    const parsed = JSON.parse(decoder.decode(bytes)) as Partial<FanoteBase>
    if (parsed.v !== BASE_VERSION || parsed.archiveSha256 !== archiveSha256) return null
    if (typeof parsed.kind !== 'string' || typeof parsed.title !== 'string' || typeof parsed.created !== 'string' || typeof parsed.contentHash !== 'string') return null
    if (!parsed.fingerprints || typeof parsed.fingerprints !== 'object' || !parsed.texts || typeof parsed.texts !== 'object') return null
    return parsed as FanoteBase
  } catch {
    return null
  }
}

/**
 * Two archives that hold the same note in other bytes: every entry that counts is there on both sides, byte for byte
 * (CRC-32 and size), or, for the text entries, the same note written by another writer (`sameNoteContent`: key
 * order, line endings, statistics and save times aside). The preview, the title and the manifest's times are no
 * content, as for the identity (docs/FANOTE_FORMAT.md 8.3).
 */
export const sameFanoteContent = (local: Uint8Array, remote: Uint8Array): boolean => {
  try {
    const left = openFanote(local)
    const right = openFanote(remote)
    if (left.readOnly || right.readOnly || !left.kind || left.kind !== right.kind) return false
    const leftPrints = fingerprintsOf(left)
    const rightPrints = fingerprintsOf(right)
    if (leftPrints.size !== rightPrints.size) return false
    for (const [name, print] of leftPrints) {
      const other = rightPrints.get(name)
      if (other === undefined) return false
      if (other === print) continue
      if (!MERGEABLE.has(name) || !sameNoteContent(extract(local, left, name), extract(remote, right, name))) return false
    }
    return true
  } catch {
    return false
  }
}

/** Stands in for an unknown common version: what both archives share is unchanged, everything else differs from it. */
const unknownBase = (left: FanoteArchive, right: FanoteArchive): FanoteBase | null => {
  const [mine, theirs] = [fingerprintsOf(left), fingerprintsOf(right)]
  if (mine.size !== theirs.size || [...mine.keys()].some((name) => !theirs.has(name))) return null
  return {
    v: BASE_VERSION,
    archiveSha256: '',
    kind: left.manifest.kind,
    title: left.manifest.title,
    created: left.manifest.created < right.manifest.created ? left.manifest.created : right.manifest.created,
    contentHash: '',
    fingerprints: Object.fromEntries([...mine].filter(([name, print]) => theirs.get(name) === print)),
    texts: {},
  }
}

export type InkRecord = { id: string; json: string }

/**
 * The first ink of a note, drawn on both devices (firstInk.ts): the merged text and ink entries, and the ink for the
 * drawing record that the note's link names. Null: this is another case, or not certain.
 */
const mergeFirstInk = (base: FanoteBase, mineOf: (name: string) => Uint8Array | null, theirsOf: (name: string) => Uint8Array | null, why: MergeWhy): { entries: Map<string, Uint8Array>; record: InkRecord | null } | null => {
  try {
    const read = (bytes: Uint8Array | null) => (bytes ? decoder.decode(bytes) : null)
    const before = (name: string) => (base.texts[name] === undefined ? null : decoder.decode(fromBase64(base.texts[name])))
    const [mine, theirs] = [read(mineOf(ENTRY_NOTE_FAMD)), read(theirsOf(ENTRY_NOTE_FAMD))]
    if (mine === null || theirs === null || (base.fingerprints[ENTRY_NOTE_FAMD] !== undefined && before(ENTRY_NOTE_FAMD) === null)) return null
    const [l, r] = [parseFamd(mine).payload, parseFamd(theirs).payload]
    const old = before(ENTRY_NOTE_FAMD) === null ? { schema: FAMD_SCHEMA, updatedAt: base.created, ink: null, worksheets: [] } satisfies FamdPayload : parseFamd(before(ENTRY_NOTE_FAMD)!).payload
    if (!old || old.ink || !l?.ink || !r?.ink) return null
    const entries = new Map<string, Uint8Array>()
    const [baseText, mineText, theirText] = [before(ENTRY_NOTE_MD), read(mineOf(ENTRY_NOTE_MD)), read(theirsOf(ENTRY_NOTE_MD))]
    let text = ''
    let id: string | null = null
    if (baseText !== null && mineText !== null && theirText !== null) {
      const linked = linkFirstInk(baseText, mineText, theirText)
      const merged = linked?.id ? mergeNoteStrict(encoder.encode(linked.base), encoder.encode(linked.local), encoder.encode(theirText), why) : null
      if (!merged) return null
      text = decoder.decode(merged)
      id = linked!.id
      entries.set(ENTRY_NOTE_MD, merged)
    } else if (baseText !== null || mineText !== null || theirText !== null) return null
    // The ink entry repeats the text; all three get the merged one, so only the ink is left to merge.
    const encodings = [mine, theirs].map(famdEncodingForSave)
    const [b, m, t] = [old, l, r].map((payload, index) => encoder.encode(serializeFamd(text, payload, encodings[Math.max(0, index - 1)])))
    const ink = mergeNoteStrict(b, m, t, why)
    if (!ink) return null
    entries.set(ENTRY_NOTE_FAMD, ink)
    return { entries, record: id ? { id, json: JSON.stringify(parseFamd(decoder.decode(ink)).payload!.ink) } : null }
  } catch {
    return null
  }
}

/** The drawing record of ink that was put on another page (grownPage.ts): merged by itself it would hold both pages' strokes. */
const grownInkRecord = (before: string | undefined, mine: Uint8Array | null, theirs: Uint8Array | null, merged: Map<string, Uint8Array>): InkRecord | null => {
  const text = merged.get(ENTRY_NOTE_MD)
  const famd = merged.get(ENTRY_NOTE_FAMD)
  if (!before || !mine || !theirs || !text || !famd) return null
  const [b, l, r, both] = [fromBase64(before), mine, theirs, famd].map((bytes) => parseFamd(decoder.decode(bytes)).payload)
  const ids = markerIds(decoder.decode(text))
  return b?.ink && l?.ink && r?.ink && both?.ink && ids.length === 1 && pagesDiffer([b, l, r]) ? { id: ids[0], json: JSON.stringify(both.ink) } : null
}

/**
 * The pages the apps put in while a note has no rendered preview, as "crc32:size" of `preview.pdf`: the desktop's
 * (placeholderPreviewPdf in electron/fanote-store.cjs) and the tablet's (FanoteWorkspace.kt). Only the bytes tell: a
 * placeholder can carry the source of an earlier real preview, and a rendered one the tablet's "never rendered" source.
 */
export const PLACEHOLDER_PREVIEWS: ReadonlySet<string> = new Set(['2188686895:820', '2004421409:615'])

const hasPreview = (archive: FanoteArchive) => archive.has(ENTRY_PREVIEW_PDF) && Boolean(archive.manifest.preview)
const hasRenderedPreview = (archive: FanoteArchive) => {
  const page = hasPreview(archive) ? archive.directory.byName.get(ENTRY_PREVIEW_PDF) : undefined
  return Boolean(page) && !PLACEHOLDER_PREVIEWS.has(`${page!.crc32}:${page!.size}`)
}

/** The measure of the size guards, here and on the server: so little is left that it can be a wiped note. */
export const muchSmaller = (now: number, before: number) => before >= 4096 && (now <= 1024 || now * 4 < before)

const contentSizes = (archive: FanoteArchive): ReadonlyMap<string, number> => new Map(archive.directory.entries.filter((entry) => !entry.directory && isContentEntry(entry.name)).map((entry) => [entry.name, entry.size]))
/** Every entry of `before` is still there, and no text, ink or drawing record shrank to less than a quarter. Else a note can be a wiped one. */
const holdsContent = (now: ReadonlyMap<string, number>, before: ReadonlyMap<string, number>) => (
  [...before].every(([name, size]) => now.has(name) && (!/\.(?:md|famd|json)$/iu.test(name) || now.get(name)! * 4 >= size))
)

/**
 * Whether a much smaller archive lost nothing but its preview (a placeholder in its place, or none) against the server's
 * version. False in doubt: the size guard holds then.
 */
export const lostOnlyItsPreview = (now: Uint8Array, before: Uint8Array): boolean => {
  try {
    const [left, right] = [openFanote(now), openFanote(before)]
    if (left.readOnly || right.readOnly || !left.kind || left.kind !== right.kind) return false
    const withoutPreview = (bytes: Uint8Array, archive: FanoteArchive) => bytes.byteLength - (archive.directory.byName.get(ENTRY_PREVIEW_PDF)?.compressedSize ?? 0)
    return !muchSmaller(withoutPreview(now, left), withoutPreview(before, right)) && holdsContent(contentSizes(left), contentSizes(right))
  } catch {
    return false
  }
}

/** The kind of note an archive holds, null when it does not open or this version cannot edit it. */
export const fanoteKindOf = (bytes: Uint8Array): string | null => {
  try {
    const archive = openFanote(bytes)
    return archive.readOnly ? null : archive.kind
  } catch {
    return null
  }
}

/**
 * Whether `other` is a note of another kind that was there before the list `list` was made: only such a note can have made
 * room for it. False when either does not open or has no usable date.
 */
export const isOlderOtherKind = (other: Uint8Array, list: Uint8Array): boolean => {
  try {
    const [left, right] = [openFanote(other), openFanote(list)]
    return !left.readOnly && !right.readOnly && Boolean(left.kind) && left.kind !== right.kind && Date.parse(left.manifest.created) < Date.parse(right.manifest.created)
  } catch {
    return false
  }
}

/** Whether `kept` is the note of `before` under another name, with everything it held (it may have been edited since). */
export const isNoteKept = (kept: Uint8Array, before: Uint8Array): boolean => {
  try {
    const [left, right] = [openFanote(kept), openFanote(before)]
    if (left.readOnly || right.readOnly || !left.kind || left.kind !== right.kind || left.manifest.created !== right.manifest.created) return false
    return fingerprintsOf(left).get(ENTRY_DOCUMENT_PDF) === fingerprintsOf(right).get(ENTRY_DOCUMENT_PDF) && holdsContent(contentSizes(left), contentSizes(right))
  } catch {
    return false
  }
}

/**
 * The side whose preview is kept: a rendered one before a placeholder. A note that can be a wiped one (`whole` false)
 * keeps its own: with the other side's it would be large enough to pass the size guards.
 */
const previewSide = (left: FanoteArchive, local: Uint8Array, right: FanoteArchive, remote: Uint8Array, whole: boolean) => {
  const sides = [{ archive: left, bytes: local }, { archive: right, bytes: remote }]
  if (!whole) return hasPreview(left) ? sides[0] : null
  return sides.find(({ archive }) => hasRenderedPreview(archive)) ?? sides.find(({ archive }) => hasPreview(archive)) ?? null
}

/**
 * `local` with the rendered preview of `remote`, stale as it is. Null: it has one itself, there is none, or the archive
 * would pass `maxBytes`.
 */
export const withPreviewOf = async (local: Uint8Array, remote: Uint8Array, generator: FanoteGenerator, maxBytes = Infinity): Promise<Uint8Array | null> => {
  try {
    const [left, right] = [openFanote(local), openFanote(remote)]
    if (left.readOnly || !left.kind || hasRenderedPreview(left) || !hasRenderedPreview(right) || !holdsContent(contentSizes(left), contentSizes(right))) return null
    const entries = new Map([...fingerprintsOf(left).keys()].map((name) => [name, extract(local, left, name)] as const))
    entries.set(ENTRY_PREVIEW_PDF, extract(remote, right, ENTRY_PREVIEW_PDF))
    const { title, created, modified, legacyExtension } = left.manifest
    const { bytes } = await writeFanote({
      kind: left.kind, title, created, modified, generator, entries,
      preview: { source: right.manifest.preview!.source },
      ...(typeof legacyExtension === 'string' ? { legacyExtension } : {}),
      unknownKeys: left.unknownKeys,
    })
    return bytes.byteLength > maxBytes ? null : bytes
  } catch {
    return null
  }
}

/**
 * `archive` with `created` as its date and nothing else changed: every entry and every other value of the manifest stays,
 * also those this version does not know. Null when it cannot be written like that, or only read by this version.
 */
export const withDate = async (bytes: Uint8Array, created: string, maxBytes = Infinity): Promise<Uint8Array | null> => {
  try {
    const archive = openFanote(bytes)
    if (archive.readOnly || !archive.kind) return null
    const { title, modified, generator, legacyExtension, preview } = archive.manifest
    const entries = new Map([...fingerprintsOf(archive).keys()].map((name) => [name, extract(bytes, archive, name)] as const))
    if (hasPreview(archive)) entries.set(ENTRY_PREVIEW_PDF, extract(bytes, archive, ENTRY_PREVIEW_PDF))
    const written = await writeFanote({
      kind: archive.kind, title, created, modified, generator, entries,
      preview: preview && hasPreview(archive) ? { source: preview.source } : null,
      ...(typeof legacyExtension === 'string' ? { legacyExtension } : {}),
      unknownKeys: archive.unknownKeys,
    })
    const again = openFanote(written.bytes)
    const facts = (of: FanoteArchive) => canonicalJson({ ...of.manifest, created: '' }) + canonicalJson(Object.fromEntries(of.directory.entries.filter((entry) => !entry.directory && entry.name !== ENTRY_MANIFEST).map((entry) => [entry.name, `${entry.crc32}:${entry.size}`])))
    return written.bytes.byteLength <= maxBytes && facts(again) === facts(archive) ? written.bytes : null
  } catch {
    return null
  }
}

/**
 * The archive of a text note with `text` in place of its text, also in the copy of the text its handwriting file starts
 * with. For a merge only, so its preview is that of the old text. Null when the archive cannot be edited.
 */
export const withNoteText = async (bytes: Uint8Array, text: string, generator: FanoteGenerator): Promise<Uint8Array | null> => {
  try {
    const archive = openFanote(bytes)
    if (archive.readOnly || archive.kind !== 'markdown') return null
    const { title, created, modified, legacyExtension, preview } = archive.manifest
    const entries = new Map([...fingerprintsOf(archive).keys()].map((name) => [name, extract(bytes, archive, name)] as const))
    const before = decoder.decode(entries.get(ENTRY_NOTE_MD))
    entries.set(ENTRY_NOTE_MD, encoder.encode(text))
    const famd = entries.get(ENTRY_NOTE_FAMD)
    if (famd) {
      const source = decoder.decode(famd)
      const { markdown, payload } = parseFamd(source)
      if (payload && markdown.trim() === before.replace(/\r\n?/gu, '\n').trim()) entries.set(ENTRY_NOTE_FAMD, encoder.encode(serializeFamd(text, payload, famdEncodingForSave(source))))
    }
    if (hasPreview(archive)) entries.set(ENTRY_PREVIEW_PDF, extract(bytes, archive, ENTRY_PREVIEW_PDF))
    return (await writeFanote({
      kind: 'markdown', title, created, modified, generator, entries,
      preview: preview && hasPreview(archive) ? { source: preview.source } : null,
      ...(typeof legacyExtension === 'string' ? { legacyExtension } : {}),
      unknownKeys: archive.unknownKeys,
    })).bytes
  } catch {
    return null
  }
}

export type FanoteMergeInput = {
  /** Null: no common version is known. Then only the task list and the calendar can be merged (managedMerge.ts). */
  base: FanoteBase | null
  local: Uint8Array
  remote: Uint8Array
  generator: FanoteGenerator
  now: Date
  /** What the sync takes per file: a merge above it gets a placeholder in place of its rendered preview. */
  maxBytes?: number
  /** The task list or the calendar: merged entry by entry, whenever each side was made. */
  managed?: boolean
  /** The dates the common note is known by: that of the common version, and that of this device's own file. Default: the first alone. */
  dates?: readonly string[]
}

/**
 * `merged`: the archive that keeps both sides' edits. `remote`: everything the local archive had is in the remote
 * one already (no merge needed). Null: something cannot be merged losslessly (an entry changed differently on
 * both sides, a deletion against an edit, another kind, an archive this build cannot edit): keep both archives.
 */
export const mergeFanote = async (input: FanoteMergeInput, why: MergeWhy = {}): Promise<{ kind: 'merged'; bytes: Uint8Array; inkRecord?: InkRecord } | { kind: 'remote' } | null> => {
  try {
    const { local, remote } = input
    why.reason = 'archive-unreadable'
    const left = openFanote(local)
    const right = openFanote(remote)
    why.reason = 'archive-kind'
    const base = input.base ?? unknownBase(left, right)
    if (!base) return null
    if (left.readOnly || right.readOnly || !left.kind || left.kind !== right.kind || left.kind !== base.kind) return null
    // Made at another time than the common note: another one took its name (docs/SYNC.md, "A new note under a freed name").
    // Two notes are never mixed. A date that cannot be read says nothing.
    const dates = input.dates ?? [base.created]
    if (input.base && !input.managed && [left, right].some((side) => isAnotherNote(side.manifest.created, dates))) return null
    why.reason = 'archive-entry'
    const leftPrints = fingerprintsOf(left)
    const rightPrints = fingerprintsOf(right)
    const names = new Set([...Object.keys(base.fingerprints), ...leftPrints.keys(), ...rightPrints.keys()])
    const merged = new Map<string, Uint8Array>()
    /** Entries of the result that only this device's archive has (or changed): the merge is not just the remote archive. */
    const fromLocal = new Set<string>()
    const entryOf = (bytes: Uint8Array, archive: FanoteArchive) => (name: string) => (archive.has(name) ? extract(bytes, archive, name) : null)
    const firstInk = input.base && leftPrints.get(ENTRY_NOTE_FAMD) !== rightPrints.get(ENTRY_NOTE_FAMD) ? mergeFirstInk(input.base, entryOf(local, left), entryOf(remote, right), why) : null
    why.reason = 'archive-entry'
    for (const [name, bytes] of firstInk?.entries ?? []) {
      merged.set(name, bytes)
      fromLocal.add(name)
      names.delete(name)
    }
    for (const name of [...names].sort()) {
      const before = base.fingerprints[name]
      const mine = leftPrints.get(name)
      const theirs = rightPrints.get(name)
      if (mine === theirs) {
        if (mine !== undefined) merged.set(name, extract(local, left, name))
        continue
      }
      if (name === ENTRY_NOTE_MD && mine !== undefined && theirs !== undefined && (mine === before || theirs === before)) {
        // A list changed on one side only: also then an older app may have dropped a field or the text beside the list.
        const [mineBytes, theirBytes] = [extract(local, left, name), extract(remote, right, name)]
        const result = mergeManagedNote(mine === before ? mineBytes : theirBytes, mineBytes, theirBytes, why)
        why.reason = 'archive-entry'
        if (result) {
          if (!sameBytes(result, theirBytes)) fromLocal.add(name)
          merged.set(name, result)
          continue
        }
      }
      if (mine === before) {
        // Only the other device touched it (changed, added or removed it).
        if (theirs !== undefined) merged.set(name, extract(remote, right, name))
      } else if (theirs === before) {
        fromLocal.add(name)
        if (mine !== undefined) merged.set(name, extract(local, left, name))
      } else if (!input.base && MERGEABLE.has(name) && mine !== undefined && theirs !== undefined) {
        const theirBytes = extract(remote, right, name)
        const result = mergeManagedNote(null, extract(local, left, name), theirBytes, why)
        if (!result) return null
        why.reason = 'archive-entry'
        if (!sameBytes(result, theirBytes)) fromLocal.add(name)
        merged.set(name, result)
      } else if (MERGEABLE.has(name) && mine !== undefined && theirs !== undefined && base.texts[name] !== undefined) {
        const baseBytes = fromBase64(base.texts[name])
        const mineBytes = extract(local, left, name)
        const theirBytes = extract(remote, right, name)
        // Page statistics and timestamps change on every open and close: they are no edit. The same note on both
        // sides, or a side that did not really change it, takes the other side's bytes without a merge.
        const mineLogical = logicalOf(mineBytes)
        const theirLogical = logicalOf(theirBytes)
        const baseLogical = logicalOf(baseBytes)
        if (mineLogical !== null && (mineLogical === theirLogical || mineLogical === baseLogical)) {
          merged.set(name, theirBytes)
          continue
        }
        if (theirLogical !== null && theirLogical === baseLogical) {
          fromLocal.add(name)
          merged.set(name, mineBytes)
          continue
        }
        const result = mergeNoteStrict(baseBytes, mineBytes, theirBytes, why)
        if (!result) return null
        why.reason = 'archive-entry'
        fromLocal.add(name)
        merged.set(name, result)
      } else {
        return null
      }
    }
    // Every entry came from the remote archive (or is identical there): everything this device had is in it already.
    why.reason = 'check-failed'
    if (fromLocal.size === 0 && [...merged.keys()].length === rightPrints.size) return { kind: 'remote' }
    // The preview is rendering, not content: either side's, kept with its old source so it stays stale.
    const previewFrom = previewSide(left, local, right, remote, holdsContent(new Map([...merged].map(([name, bytes]) => [name, bytes.byteLength])), contentSizes(right)))
    if (previewFrom) merged.set(ENTRY_PREVIEW_PDF, extract(previewFrom.bytes, previewFrom.archive, ENTRY_PREVIEW_PDF))
    const title = left.manifest.title !== base.title ? left.manifest.title : right.manifest.title
    const unknownKeys = { ...right.unknownKeys, ...left.unknownKeys }
    const legacyExtension = typeof left.manifest.legacyExtension === 'string' ? left.manifest.legacyExtension : typeof right.manifest.legacyExtension === 'string' ? right.manifest.legacyExtension : undefined
    const write = (modified: string) => writeFanote({
      kind: left.kind!,
      title,
      created: base.created,
      modified,
      generator: input.generator,
      entries: merged,
      preview: previewFrom ? { source: previewFrom.archive.manifest.preview!.source } : null,
      ...(legacyExtension ? { legacyExtension } : {}),
      unknownKeys,
    })
    let written = await write(input.now.toISOString())
    if (previewFrom && written.bytes.byteLength > (input.maxBytes ?? Infinity) && hasRenderedPreview(previewFrom.archive)) {
      merged.set(ENTRY_PREVIEW_PDF, placeholderPage())
      written = await write(input.now.toISOString())
    }
    const inkRecord = firstInk?.record ?? (fromLocal.has(ENTRY_NOTE_FAMD) ? grownInkRecord(base.texts[ENTRY_NOTE_FAMD], entryOf(local, left)(ENTRY_NOTE_FAMD), entryOf(remote, right)(ENTRY_NOTE_FAMD), merged) : null)
    const record = inkRecord ? { inkRecord } : {}
    // Keep the timestamp of a side whose content the merge did not change: `modified` moves only with the content.
    for (const side of [left, right]) {
      if (side.manifest.contentHash === written.manifest.contentHash && side.manifest.modified !== written.manifest.modified) {
        const again = await write(side.manifest.modified)
        return { kind: 'merged', bytes: again.bytes, ...record }
      }
    }
    return { kind: 'merged', bytes: written.bytes, ...record }
  } catch {
    return null
  }
}
