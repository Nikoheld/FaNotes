import { SyncApiError } from '../../src/lib/sync/api.ts'

/**
 * The folder cannot be trusted right now (share not mounted, marker missing, an input/output error, no answer in
 * time). It is an "offline" error for the engine, which therefore ends the cycle at once, keeps its state and does not
 * record the file in hand as done. `kind` is the word shown in the status; the message never holds a file name.
 */
export class FolderTrouble extends SyncApiError {
  constructor(kind, detail = '') {
    super(0, `folder: ${kind}${detail ? ` (${detail})` : ''}`)
    this.name = 'FolderTrouble'
    this.kind = kind
    this.detail = detail
  }
}

/** A mistake in the setup or in how a command was called: printed as it is, without a stack. */
export class UserError extends Error {}

/** Errors about one file. Everything else a file call reports is about the share and ends the cycle. */
const ONE_FILE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'EEXIST', 'EACCES', 'EPERM', 'EBUSY', 'ETXTBSY', 'ENAMETOOLONG', 'EINVAL', 'EILSEQ', 'ELOOP', 'ENOTEMPTY'])

export const isShareError = (error) => typeof error?.code === 'string' && /^E[A-Z0-9]+$/u.test(error.code) && !ONE_FILE.has(error.code)

/** The trouble an error about the share stands for. */
export const shareTrouble = (error) => {
  if (['ENOSPC', 'EDQUOT'].includes(error.code)) return new FolderTrouble('folder-full', error.code)
  return new FolderTrouble(error.code === 'EROFS' ? 'not-writable' : 'io-error', error.code)
}

/** The state directory cannot be read or written: nothing could be recorded, so nothing more is done. */
export const stateTrouble = (error) => (typeof error?.code === 'string' && /^E[A-Z0-9]+$/u.test(error.code)
  ? new FolderTrouble(['ENOSPC', 'EDQUOT'].includes(error.code) ? 'state-full' : 'state-not-writable', error.code)
  : error)

/** EIO can come from one bad file (a damaged sector) or from the whole share; host.mjs finds out which. */
export const isFileFault = (error) => error instanceof FolderTrouble && error.kind === 'io-error' && error.detail === 'EIO'
/** So many different files with EIO in one round: that is the share. */
export const MAX_FAULTY = 5

/** The word for a log line: an error code or class, never a message (those hold paths). */
export const errorWord = (error) => {
  if (error instanceof FolderTrouble) return error.kind
  if (error instanceof SyncApiError) return error.status ? `http-${error.status}` : error.timedOut ? 'timeout' : 'offline'
  if (typeof error?.code === 'string') return error.code
  return error?.name || 'error'
}
