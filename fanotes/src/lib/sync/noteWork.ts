// The heavy parts of the sync as plain functions from values to values: judging a note (parse, serialize, hash),
// comparing and merging two versions, packing a merge base, the conflict page's preview. `noteWorkClient.ts` runs them in a
// worker (`noteWorker.ts`) when a file is big, and right here when it is small or the worker fails: the same code
// either way, so the result never depends on where it ran. No DOM, no engine state, nothing is written from here.
import { judgeNoteBytes, withLocalPageStats, type NoteSyncKind } from '../famd'
import type { MergeWhy } from './conflictInfo'
import { mergeManagedNote, mergeNoteStrict, sameNoteContent, sameTextIgnoringLineEndings } from './autoMerge'
import { previewOfVersion, type ConflictFileBytes, type ConflictPreview } from './conflictPreview'
import { decryptBytes, encryptBytes, fromBase64, sha256Hex, toBase64 } from './crypto'
import { fanoteKindOf, mergeFanote, packFanoteBase, parseFanoteBase, sameFanoteContent, withDate, withNoteText, withPreviewOf, type FanoteBaseParts, type InkRecord } from './fanoteMerge'
import { extractZipEntry, openFanote, type FanoteGenerator } from '../fanote'
import { hasUndecidedTask, isWrittenAnew, managedKindOfPath, withoutStandardCalendars } from './managedMerge'
import { canonicalMetaBytes, mergeMetaJson, type MetaMergeTie } from './metaMerge'

/** An error that can cross to another thread. */
export type WorkError = { name: string; message: string }
export const toWorkError = (error: unknown): WorkError => (error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) })
export const fromWorkError = ({ name, message }: WorkError): Error => Object.assign(new Error(message), { name })

export type JudgedBytes = {
  kind: NoteSyncKind
  /** SHA-256 of the canonical bytes (what sync sends); '' when they cannot be made (`canonicalError`). */
  sha256: string
  /** SHA-256 of the identity bytes; '' when the file is unreadable or they cannot be made (`identityError`). */
  identity: string
  /** Sync sends the file as it is. */
  asIs: boolean
  /** The canonical bytes when they differ from the file. */
  canonical: Uint8Array | null
  identityError?: WorkError
  canonicalError?: WorkError
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const strictDecoder = new TextDecoder('utf-8', { fatal: true })
/** The text of valid UTF-8, or null: two different invalid byte runs must never compare equal. */
const strictText = (bytes: Uint8Array) => { try { return strictDecoder.decode(bytes) } catch { return null } }

export const equalBytes = (left: Uint8Array, right: Uint8Array) => {
  if (left === right) return true
  const length = left.byteLength
  if (length !== right.byteLength) return false
  let index = 0
  // Four bytes at a time where both start on a word: a 14 MB note is compared before every write.
  if (left.byteOffset % 4 === 0 && right.byteOffset % 4 === 0) {
    const words = length >>> 2
    const a = new Uint32Array(left.buffer, left.byteOffset, words)
    const b = new Uint32Array(right.buffer, right.byteOffset, words)
    for (let word = 0; word < words; word += 1) if (a[word] !== b[word]) return false
    index = words * 4
  }
  for (; index < length; index += 1) if (left[index] !== right[index]) return false
  return true
}

/** What a three-way merge came to, and the fixed word for why it gave up. */
type Merged = { result: { kind: 'merged'; bytes: Uint8Array; inkRecord?: InkRecord } | { kind: 'remote' } | null; reason: string | undefined }
/** `plain` is null when the ciphertext is not the one that was asked for. */
export type OpenedFile = { blobSha256: string; plain: Uint8Array | null; plainSha256: string }
export type SealedFile = { blob: Uint8Array; sha256: string }
type BaseRecord = { id: string; revision: number; sha256: string }

export const noteWork = {
  /** `rawSha256` is the hash of `bytes`, which the caller has already. */
  async judge({ path, bytes, rawSha256 }: { path: string; bytes: Uint8Array; rawSha256: string }): Promise<JudgedBytes> {
    const { kind, identity, canonical, identityError, canonicalError } = judgeNoteBytes(path, bytes)
    const asIs = canonical === bytes
    return {
      kind,
      sha256: canonicalError ? '' : asIs ? rawSha256 : await sha256Hex(canonical),
      identity: !identity ? '' : identity === bytes ? rawSha256 : await sha256Hex(identity),
      asIs,
      canonical: asIs ? null : canonical,
      ...(identityError ? { identityError: toWorkError(identityError) } : {}),
      ...(canonicalError ? { canonicalError: toWorkError(canonicalError) } : {}),
    }
  },

  /** Two canonical versions of one note that differ only in line endings, a byte-order mark or the writer's key order. */
  sameNote({ local, remote }: { local: Uint8Array; remote: Uint8Array }): boolean {
    return sameTextIgnoringLineEndings(strictText(local) ?? '\u0000local', strictText(remote) ?? '\u0000remote') || sameNoteContent(local, remote)
  },

  /**
   * The three-way merge of canonical versions. `remote`: the merge is the remote version. `merged`: what to write
   * here, with the page statistics of `raw` (this device's file). Null: not provably lossless. `reason`: what the
   * merge left in its `MergeWhy` (for the diagnostics); it is returned, as an object filled in a worker stays there.
   * Without a `base` only the task list and the calendar can be merged (managedMerge.ts).
   */
  mergeNote({ base, local, remote, raw }: { base: Uint8Array | null; local: Uint8Array; remote: Uint8Array; raw: Uint8Array }): Merged {
    const why: MergeWhy = {}
    const merged = base ? mergeNoteStrict(base, local, remote, why) : mergeManagedNote(null, local, remote, why)
    if (!merged) return { result: null, reason: why.reason }
    if (equalBytes(merged, remote)) return { result: { kind: 'remote' }, reason: why.reason }
    return { result: { kind: 'merged', bytes: new TextEncoder().encode(withLocalPageStats(text(merged), text(raw))) }, reason: why.reason }
  },

  /** The downloaded note with this device's page statistics; null when that is exactly `downloaded`. */
  keepStats({ downloaded, local }: { downloaded: Uint8Array; local: Uint8Array }): Uint8Array | null {
    const body = new TextEncoder().encode(withLocalPageStats(text(downloaded), text(local)))
    return equalBytes(body, downloaded) ? null : body
  },

  sameFanote({ local, remote }: { local: Uint8Array; remote: Uint8Array }): boolean {
    return sameFanoteContent(local, remote)
  },

  /**
   * `base` is the stored base of the archive with the hash `baseSha256`; null when it is not that. `managed`: the task
   * list or the calendar, which can also be merged without a base (managedMerge.ts).
   */
  async mergeFanote({ base, baseSha256, managed = false, dates, local, remote, generator, now, maxBytes }: { base: Uint8Array | null; managed?: boolean; dates?: readonly string[]; baseSha256: string; local: Uint8Array; remote: Uint8Array; generator: FanoteGenerator; now: number; maxBytes?: number }): Promise<Merged> {
    const stored = base && parseFanoteBase(base, baseSha256)
    // The name belonged to a note of another kind before (a PDF called Kalender): for the two lists that is no common version.
    const record = managed && stored && stored.kind !== fanoteKindOf(local) ? null : stored
    if (!record && !managed) return { result: null, reason: 'base-unusable' }
    const why: MergeWhy = {}
    const result = await mergeFanote({ base: record, managed, dates, local, remote, generator, now: new Date(now), maxBytes }, why)
    return { result, reason: why.reason }
  },

  /** Whether `local`, a task list or calendar, was written anew or is the old one put back (`isWrittenAnew`). Null: it cannot be read. */
  listWrittenAnew({ path, base, baseSha256, local }: { path: string; base: Uint8Array | null; baseSha256: string; local: Uint8Array }): boolean | null {
    const kind = managedKindOfPath(path)
    if (!kind) return null
    if (!path.endsWith('.fanote')) return isWrittenAnew(kind, base && text(base), text(local))
    const stored = (base && parseFanoteBase(base, baseSha256))?.texts['note.md']
    let mine = ''
    try { if (local.byteLength) mine = text(extractZipEntry(local, openFanote(local).directory.byName.get('note.md')!)) } catch { return null }
    return isWrittenAnew(kind, stored === undefined ? null : text(fromBase64(stored)), mine)
  },

  /**
   * The server's task list or calendar with the entries of `local`, a list written anew under the same name (docs/MANAGED_NOTES_MERGE.md,
   * "A new list in place of a long one"). No common version, so an entry `local` lacks is not deleted. Null: not certain.
   */
  async joinNewList({ path, local, remote, generator, now, maxBytes }: { path: string; local: Uint8Array; remote: Uint8Array; generator: FanoteGenerator; now: number; maxBytes?: number }): Promise<Merged> {
    const kind = managedKindOfPath(path)
    if (!kind) return { result: null, reason: undefined }
    if (!local.byteLength) return { result: { kind: 'remote' }, reason: undefined }
    const archived = path.endsWith('.fanote')
    let mine: string, theirs: string
    try { [mine, theirs] = [local, remote].map((bytes) => text(archived ? extractZipEntry(bytes, openFanote(bytes).directory.byName.get('note.md')!) : bytes)) } catch { return { result: null, reason: 'archive-unreadable' } }
    if (hasUndecidedTask(kind, mine, theirs)) return { result: null, reason: 'archive-entry' }
    const fresh = withoutStandardCalendars(kind, mine, theirs)
    const bytes = fresh === mine ? local : archived ? await withNoteText(local, fresh, generator) : new TextEncoder().encode(fresh)
    if (!bytes) return { result: null, reason: 'archive-unreadable' }
    return archived ? noteWork.mergeFanote({ base: null, baseSha256: '', managed: true, local: bytes, remote, generator, now, maxBytes }) : noteWork.mergeNote({ base: null, local: bytes, remote, raw: bytes })
  },

  /** This device's archive with the rendered preview of the server's; null when it has one, or there is none. */
  async keepPreview({ local, remote, generator, maxBytes }: { local: Uint8Array; remote: Uint8Array; generator: FanoteGenerator; maxBytes: number }): Promise<Uint8Array | null> {
    return withPreviewOf(local, remote, generator, maxBytes)
  },

  /** `archive` with another date and nothing else changed; null when that cannot be done. */
  async withDate({ archive, created, maxBytes }: { archive: Uint8Array; created: string; maxBytes: number }): Promise<Uint8Array | null> {
    return withDate(archive, created, maxBytes)
  },

  fanoteBase({ parts }: { parts: FanoteBaseParts }): Uint8Array | null {
    return packFanoteBase(parts)
  },

  /** A `.fanotes/` data file changed on both sides. `asRemote`: the merge holds what the remote version holds. */
  mergeMeta({ base, local, remote, tie, path }: { base: Uint8Array | null; local: Uint8Array; remote: Uint8Array; tie: MetaMergeTie; path: string }): { bytes: Uint8Array; asRemote: boolean } | null {
    const merged = mergeMetaJson(base, local, remote, tie, path)
    if (!merged) return null
    if (equalBytes(merged, remote)) return { bytes: merged, asRemote: true }
    const mergedData = canonicalMetaBytes(merged)
    const remoteData = canonicalMetaBytes(remote)
    return { bytes: merged, asRemote: Boolean(mergedData && remoteData && equalBytes(mergedData, remoteData)) }
  },

  /** The stored form of a merge base (`blob` is its ciphertext) and back; null when the record is not the one asked for. */
  packBase({ id, revision, sha256, blob }: BaseRecord & { blob: Uint8Array }): string {
    return JSON.stringify({ v: 1, kind: 'merge-base', id, revision, sha256, blob: toBase64(blob) })
  },

  openBase({ raw, id, revision, sha256 }: BaseRecord & { raw: string }): Uint8Array | null {
    const record = JSON.parse(raw) as { v?: unknown; kind?: unknown; id?: unknown; revision?: unknown; sha256?: unknown; blob?: unknown }
    if (record.v !== 1 || record.kind !== 'merge-base' || record.id !== id || record.revision !== revision || record.sha256 !== sha256 || typeof record.blob !== 'string') return null
    return fromBase64(record.blob)
  },

  // ── Whole files (fileWork.ts, the only caller of these three) ──
  sha256({ bytes }: { bytes: Uint8Array }): Promise<string> {
    return sha256Hex(bytes)
  },

  /** A downloaded file. It is opened only when its ciphertext has the hash the server names; the caller compares both hashes. */
  async openFile({ key, fileId, blob, blobSha256 }: { key: CryptoKey; fileId: string; blob: Uint8Array; blobSha256: string }): Promise<OpenedFile> {
    const arrived = await sha256Hex(blob)
    if (arrived !== blobSha256) return { blobSha256: arrived, plain: null, plainSha256: '' }
    const plain = await decryptBytes({ data: key }, fileId, blob)
    return { blobSha256: arrived, plain, plainSha256: await sha256Hex(plain) }
  },

  /**
   * A file for upload, with the hash of its ciphertext. `resumes`: `iv` is the one of an interrupted upload of the plaintext with
   * this hash. The very bytes that are encrypted are compared with it here: the same nonce for other bytes would break AES-GCM.
   */
  async sealFile({ key, fileId, plain, iv, resumes }: { key: CryptoKey; fileId: string; plain: Uint8Array; iv: Uint8Array; resumes?: string }): Promise<SealedFile> {
    if (resumes !== undefined && await sha256Hex(plain) !== resumes) throw new RangeError('Not the bytes of the interrupted upload.')
    const blob = await encryptBytes({ data: key }, fileId, plain, iv)
    return { blob, sha256: await sha256Hex(blob) }
  },

  /** One version of a document as the conflicts page shows it. */
  preview({ files }: { files: ConflictFileBytes[] }): ConflictPreview {
    return previewOfVersion(files)
  },
}

export type NoteWork = typeof noteWork
export type NoteWorkName = keyof NoteWork
export type NoteWorkInput<K extends NoteWorkName> = Parameters<NoteWork[K]>[0]
export type NoteWorkResult<K extends NoteWorkName> = Awaited<ReturnType<NoteWork[K]>>
