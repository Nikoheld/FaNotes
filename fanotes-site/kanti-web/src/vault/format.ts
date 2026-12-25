// What the account's move to the `.fanote` format means for this page.
import type { FanoteMigrationState } from '@sync/api'
import pkg from '../../package.json' with { type: 'json' }

export type FormatState = FanoteMigrationState

/**
 * `X-FaNotes-Client` of every sync request (FANOTE_FORMAT.md 11.2). `formats=fanote1` says that this page reads
 * `.fanote` archives and never writes a plain file beside one: the server then lets it sync a converted account and
 * no longer counts this browser as the device that keeps an account from converting.
 */
export const CLIENT_HEADER = `kanti-web/${pkg.version} (web); formats=fanote1`

/** While one of these lasts the files are being rewritten by another device: nothing is read or written here. */
export const isConverting = (state: FormatState) => state === 'leader-leased' || state === 'converting' || state === 'reverting'
