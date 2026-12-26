// The note text inside `Hausaufgaben.fanote` or `Kalender.fanote` (fanotes/docs/FANOTE_FORMAT.md, Kotlin
// vault/FanoteManagedNotes.kt). A save replaces `note.md` and the manifest; every other entry keeps its bytes.
import { DEFAULT_FANOTE_LIMITS, openFanote, writeFanote, type FanoteArchive, type FanoteLimits } from '@fanote/archive'
import { FanoteError } from '@fanote/errors'
import { ENTRY_NOTE_MD, ENTRY_PREVIEW_PDF, FANOTE_FORMAT_VERSION, type FanoteGenerator } from '@fanote/manifest'
import { placeholderPage } from '@fanote/placeholderPreview'
import pkg from '../../package.json' with { type: 'json' }

/** `other`: a note of another kind (a converted `Kalender.pdf`) has the name the list or calendar would have. */
export type ArchiveProblem = 'damaged' | 'too-large' | 'newer' | 'other'

export class ManagedArchiveError extends Error {
  constructor(readonly problem: ArchiveProblem, message: string = problem) {
    super(message)
    this.name = 'ManagedArchiveError'
  }
}

/** A task list or calendar is text and a preview: far below this, and a tab can hold it several times over. */
export const MANAGED_LIMITS: FanoteLimits = { ...DEFAULT_FANOTE_LIMITS, maxArchiveBytes: 32 * 1024 * 1024, maxEntryBytes: 32 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 }

const GENERATOR: FanoteGenerator = { app: 'kanti-web', version: pkg.version, platform: 'web' }
/** `preview.source` of a preview that was not rendered from any content. */
const UNRENDERED = '0'.repeat(64)

const decoder = new TextDecoder('utf-8', { fatal: true })
const encoder = new TextEncoder()

const problemOf = (error: unknown): ManagedArchiveError => {
  if (error instanceof ManagedArchiveError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new ManagedArchiveError(error instanceof FanoteError && (error.code === 'too-large' || error.code === 'too-many-entries') ? 'too-large' : 'damaged', message)
}

/** The archive with every entry read and checked, or the reason it must not be written. */
const openManaged = async (bytes: Uint8Array): Promise<{ archive: FanoteArchive; entries: Map<string, Uint8Array>; text: string }> => {
  try {
    const archive = openFanote(bytes, MANAGED_LIMITS)
    // A newer format may hold things this writer would drop (it writes format version 1).
    if (archive.readOnly || archive.manifest.formatVersion > FANOTE_FORMAT_VERSION) throw new ManagedArchiveError('newer')
    // A listed entry that is gone is lost data; rewriting would also drop the trace of it.
    if (archive.kind !== 'markdown') throw new ManagedArchiveError('other')
    if (archive.warnings.some((warning) => warning.code === 'listed-entry-missing')) throw new ManagedArchiveError('damaged')
    const entries = await archive.readAll()
    return { archive, entries, text: decoder.decode(entries.get(ENTRY_NOTE_MD)) }
  } catch (error) { throw problemOf(error) }
}

export const readArchiveNote = async (bytes: Uint8Array): Promise<string> => (await openManaged(bytes)).text

const same = (a: Uint8Array, b: Uint8Array | undefined) => Boolean(b) && a.length === b!.length && a.every((value, index) => value === b![index])

/** What was built is read back before it may replace the archive. */
const verified = async (bytes: Uint8Array, expected: Map<string, Uint8Array>): Promise<Uint8Array> => {
  try {
    const archive = openFanote(bytes, MANAGED_LIMITS)
    const entries = await archive.readAll()
    if (await archive.actualContentHash() !== archive.manifest.contentHash || archive.warnings.length
      || entries.size !== expected.size || [...expected].some(([name, data]) => !same(data, entries.get(name)))) throw new ManagedArchiveError('damaged', 'The new archive does not read back.')
    return bytes
  } catch (error) { throw problemOf(error) }
}

/** `bytes` with `change` applied to `note.md`, or null when `change` leaves the text. */
export const changeArchiveNote = async (bytes: Uint8Array, change: (text: string) => string | null, now: Date): Promise<Uint8Array | null> => {
  const { archive, entries, text } = await openManaged(bytes)
  const next = change(text)
  if (next === null || next === text) return null
  const { manifest } = archive
  entries.set(ENTRY_NOTE_MD, encoder.encode(next))
  // Every archive holds a preview. One that is there stays, marked stale (a browser renders none); only one without gets
  // the placeholder, as not rendered from anything.
  const hadPreview = entries.has(ENTRY_PREVIEW_PDF)
  if (!hadPreview) entries.set(ENTRY_PREVIEW_PDF, placeholderPage())
  try {
    const written = await writeFanote({
      kind: 'markdown', title: manifest.title, created: manifest.created, modified: now.toISOString(), generator: GENERATOR, entries,
      preview: { source: (hadPreview ? manifest.preview?.source : undefined) ?? UNRENDERED },
      legacyExtension: manifest.legacyExtension, unknownKeys: archive.unknownKeys,
    })
    return await verified(written.bytes, entries)
  } catch (error) { throw problemOf(error) }
}

/** A new task list or calendar in a converted account, with the placeholder preview: a browser renders none. */
export const newArchiveNote = async (title: string, text: string, now: Date): Promise<Uint8Array> => {
  const entries = new Map([[ENTRY_NOTE_MD, encoder.encode(text)], [ENTRY_PREVIEW_PDF, placeholderPage()]])
  const stamp = now.toISOString()
  const written = await writeFanote({ kind: 'markdown', title, created: stamp, modified: stamp, generator: GENERATOR, entries, preview: { source: UNRENDERED } })
  return verified(written.bytes, entries)
}
