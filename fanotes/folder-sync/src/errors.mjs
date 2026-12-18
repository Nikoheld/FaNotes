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

/** The word for a log line: an error code or class, never a message (those hold paths). */
export const errorWord = (error) => {
  if (error instanceof FolderTrouble) return error.kind
  if (error instanceof SyncApiError) return error.status ? `http-${error.status}` : error.timedOut ? 'timeout' : 'offline'
  if (typeof error?.code === 'string') return error.code
  return error?.name || 'error'
}
