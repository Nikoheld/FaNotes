// What sync knows about one version of a file: whether it holds anything, and the hashes it is compared by. Each version
// is worked out once, off the window's thread when it is big (`noteWorkClient.ts`), and remembered by its content hash: the
// pull, the write and the next push ask about the same bytes again and again.
import { isFamdSyncPath, isFanoteSyncPath, type NoteSyncKind } from '../famd'
import { isZeroedFile } from '../zeroedFile'
import { sha256Hex } from './crypto'
import { isMetaJsonPath } from './metaMerge'
import { fromWorkError, type JudgedBytes } from './noteWork'
import { runNoteWork } from './noteWorkClient'

/** A few hashes each, no note content. */
const MAX_REMEMBERED = 1000
const remembered = new Map<string, Omit<JudgedBytes, 'canonical'>>()

export type JudgedNote = JudgedBytes & { rawSha256: string }

/** What decides how a path is judged. Null: the bytes are taken as they are, unless only zeros are left of them. */
const judgedAs = (path: string) => (isFanoteSyncPath(path) ? 'fanote' : isMetaJsonPath(path) ? 'meta' : isFamdSyncPath(path) ? 'famd' : null)

/**
 * Judges the bytes of `path`. `fresh` works them out again although they are known (the canonical bytes themselves are not
 * remembered). `rawSha256`: their SHA-256, when the caller has checked it already.
 */
export const judgeNote = async (path: string, bytes: Uint8Array, { rawSha256, fresh = false }: { rawSha256?: string; fresh?: boolean } = {}): Promise<JudgedNote> => {
  const raw = rawSha256 ?? await sha256Hex(bytes)
  const as = judgedAs(path)
  if (!as && isZeroedFile(path, bytes)) return { kind: 'unreadable', rawSha256: raw, sha256: raw, identity: '', asIs: true, canonical: null }
  if (!as) return { kind: bytes.byteLength ? 'present' : 'blank', rawSha256: raw, sha256: raw, identity: raw, asIs: true, canonical: null }
  const key = `${as}:${raw}`
  const known = fresh ? undefined : remembered.get(key)
  if (known) {
    remembered.delete(key)
    remembered.set(key, known)
    return { ...known, rawSha256: raw, canonical: null }
  }
  const { canonical, ...judged } = await runNoteWork('judge', { path, bytes, rawSha256: raw })
  remembered.set(key, judged)
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!)
  return { ...judged, rawSha256: raw, canonical }
}

export const isUnreadable = (note: { kind: NoteSyncKind; identity: string; identityError?: unknown }) => note.kind === 'unreadable' || (!note.identity && !note.identityError)

/** The identity hash, '' for an unreadable file. Throws what making it threw (a note over the size limit). */
export const identityOf = (note: JudgedNote): string => {
  if (note.identityError) throw fromWorkError(note.identityError)
  return note.identity
}

/** The hash of what sync sends. Throws what making it threw (a damaged payload). */
export const canonicalHashOf = (note: JudgedNote): string => {
  if (note.canonicalError) throw fromWorkError(note.canonicalError)
  return note.sha256
}

/** What sync sends for `bytes`, with its hash: always of the same run, so an upload never names a hash its bytes do not have. */
export const canonicalNote = async (path: string, bytes: Uint8Array, note: JudgedNote): Promise<{ bytes: Uint8Array; sha256: string }> => {
  const judged = note.asIs || note.canonical || note.canonicalError ? note : await judgeNote(path, bytes, { rawSha256: note.rawSha256, fresh: true })
  const sha256 = canonicalHashOf(judged)
  return { bytes: judged.canonical ?? bytes, sha256 }
}
