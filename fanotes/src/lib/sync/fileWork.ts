// Checksum, decryption and encryption of a whole file for the sync. A 60 MB PDF stood in the window's way for 50 to 80 ms at each
// of these steps, several times in a row (the browser copies the bytes in one go before it starts). Files over 4 MB go to the note
// worker in parts of 4 MB instead (`noteWorkClient.ts`); smaller ones cost nothing noticeable and stay here.
//
// Nothing else changes: the same SHA-256 over the same bytes, compared in the same places by the caller. When the worker does not
// start, dies, hangs or has no memory, the same function runs here on the same bytes. Bytes it finds damaged are damaged: that
// comes back as the error, never as a second try.
//
// The key goes along only as a handle that cannot be read out (`extractable: false`), and `dropKeyWork` ends the worker with it.
import { randomBytes, sha256Hex, type SyncKeys } from './crypto'
import { noteWork, type OpenedFile, type SealedFile } from './noteWork'
import { NoteWorkerTrouble, runInWorker } from './noteWorkClient'

const WORKER_FROM_BYTES = 4 * 1024 * 1024
const NONCE_BYTES = 12
/** For the checks: `fanotesSyncInlineBytes` 0 sends everything through the worker, `fanotesFileWorkFrom` decides for whole files alone. */
const workerFrom = () => {
  const { fanotesFileWorkFrom, fanotesSyncInlineBytes } = globalThis as { fanotesFileWorkFrom?: number; fanotesSyncInlineBytes?: number }
  return fanotesFileWorkFrom ?? fanotesSyncInlineBytes ?? WORKER_FROM_BYTES
}
/** How long the worker may give no sign of life. 60 MB take it well under a second; a weak or busy computer gets a hundred times that. */
const limitFor = (bytes: Uint8Array) => ((globalThis as { fanotesFileWorkLimitMs?: number }).fanotesFileWorkLimitMs ?? 20_000) + Math.ceil(bytes.byteLength / 1024)

const beside = async <T>(bytes: Uint8Array, there: () => Promise<T>, here: () => Promise<T>): Promise<T> => {
  if (bytes.byteLength <= workerFrom()) return here()
  try {
    return await there()
  } catch (error) {
    if (error instanceof NoteWorkerTrouble) return here()
    throw error
  }
}

export const hashFile = (bytes: Uint8Array): Promise<string> => beside(bytes,
  () => runInWorker('sha256', { bytes }, { limitMs: limitFor(bytes) }),
  () => sha256Hex(bytes))

/** Only a key nobody can read out leaves the window. */
const keyFor = (keys: Pick<SyncKeys, 'data'>) => {
  if (keys.data.extractable !== false) throw new NoteWorkerTrouble('the key stays here')
  return keys.data
}

/** Opens a download whose ciphertext must have the hash `blobSha256`. The caller compares both hashes of the answer. */
export const openFile = (keys: Pick<SyncKeys, 'data'>, fileId: string, blob: Uint8Array, blobSha256: string): Promise<OpenedFile> => beside(blob,
  async () => runInWorker('openFile', { key: keyFor(keys), fileId, blob, blobSha256 }, { limitMs: limitFor(blob), withKey: true }),
  () => noteWork.openFile({ key: keys.data, fileId, blob, blobSha256 }))

/**
 * Encrypts a file for upload. `resume`: the nonce of an interrupted upload and the hash of the plaintext it was for, so the
 * ciphertext is the one the server holds part of. Without it every attempt has a fresh nonce, also the second one here after
 * the worker failed: what the worker made of the first one is never sent, and nobody knows how far it came.
 */
export const sealFile = (keys: Pick<SyncKeys, 'data'>, fileId: string, plain: Uint8Array, resume?: { iv: Uint8Array; plainSha256: string }): Promise<SealedFile> => {
  const input = () => ({ key: keys.data, fileId, plain, ...(resume ? { iv: resume.iv, resumes: resume.plainSha256 } : { iv: randomBytes(NONCE_BYTES) }) })
  return beside(plain,
    async () => runInWorker('sealFile', { ...input(), key: keyFor(keys) }, { limitMs: limitFor(plain), withKey: true }),
    () => noteWork.sealFile(input()))
}
