// What the account's move to the `.fanote` format means for this page.
import type { FanoteMigrationState } from '@sync/api'
import pkg from '../../package.json' with { type: 'json' }

/** `unknown`: the server did not say, so nothing may be written. */
export type FormatState = FanoteMigrationState | 'unknown'

const STATES: readonly string[] = ['none', 'pending', 'leader-leased', 'converting', 'converted', 'reverting'] satisfies FanoteMigrationState[]

/** The account's place in the move, with `epoch`: the number of the conversion run, which goes up with every run. */
export interface FormatAnswer { state: FormatState; epoch: number }

/**
 * `fanote` of a `/changes` answer. The state comes with the change feed because this page's server name forwards
 * only sign-in, `/changes` and `/files/<id>` of the sync API (fanotes-site/deploy/schulnetz-fasrv.conf).
 */
export const formatOf = (answer: unknown): FormatAnswer => {
  const { fanote, exactBase } = (answer ?? {}) as { fanote?: { state?: unknown; epoch?: unknown }; exactBase?: unknown }
  const state = fanote?.state
  const epoch = fanote?.epoch
  if (typeof state !== 'string' || !STATES.includes(state) || !Number.isInteger(epoch)) return { state: 'unknown', epoch: -1 }
  // A server that does not know `X-FaNotes-Exact-Base` would take an upload over a deleted file: nothing is written.
  if (exactBase !== true && !isConverting(state as FormatState)) return { state: 'unknown', epoch: epoch as number }
  return { state: state as FormatState, epoch: epoch as number }
}

/** Two answers with the same stamp speak of the same files. */
export const stampOf = ({ state, epoch }: FormatAnswer) => `${state}/${epoch}`

/**
 * `X-FaNotes-Client` of every sync request (FANOTE_FORMAT.md 11.2). `formats=fanote1` says that this page reads
 * `.fanote` archives and never writes a plain file beside one: the server then lets it sync a converted account and
 * no longer counts this browser as the device that keeps an account from converting.
 */
export const CLIENT_HEADER = `kanti-web/${pkg.version} (web); formats=fanote1`

/**
 * Sent with every upload: the server then takes it only over exactly the revision it names, also over a deleted
 * entry (else 409 `stale`). Without it, a save that crosses a deletion or a conversion brings the old file back.
 */
export const EXACT_BASE_HEADER = 'X-FaNotes-Exact-Base'

/** While one of these lasts the files are being rewritten by another device: nothing is read or written here. */
export const isConverting = (state: FormatState) => state === 'leader-leased' || state === 'converting' || state === 'reverting'
