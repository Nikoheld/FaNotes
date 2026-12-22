// What the window says to the tools of the audit access, while it is on and only when one of them asks (bridge.ts). It
// only looks: nothing here changes a note, a setting or the sync.
import { syncEngine } from '../sync/engine'
import { afterPicture, beforePicture, describeWindow } from './windowView'

const ROWS = 5000

/** Names are given as they are; the main process and the tool decide what of them goes out. Of the account nothing is given. */
const syncState = (open: unknown) => {
  const state = syncEngine.getState()
  return {
    status: state.status, signedIn: state.account !== null, vaultSync: state.vaultSync, lastSyncAt: state.lastSyncAt, error: state.error, progress: state.progress, pausedUntil: state.pausedUntil,
    pendingLocal: state.pendingLocal, trackedFiles: state.trackedFiles, heldRemote: state.heldRemote, openConflicts: state.openConflicts, formatHeld: state.formatHeld ?? 0,
    failedCount: state.failed.length, failed: state.failed.slice(0, 50), otherAccountsVault: typeof state.foreignVault === 'string',
    openWork: typeof open === 'string' && open ? syncEngine.openWork(open) : null,
  }
}

export const answer = async (what: string, wish: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
  if (what === 'state') return { hidden: document.hidden, focused: document.hasFocus(), bar: Boolean(document.querySelector('.audit-bar')), sync: syncState(wish.open) }
  if (what === 'compare') {
    const found = await syncEngine.compareWithServer({ full: wish.full === true, signal })
    return found.ok ? { ...found, rows: found.rows.slice(0, ROWS), left: Math.max(0, found.rows.length - ROWS) } : found
  }
  if (what === 'window') return describeWindow({ text: wish.text === true })
  if (what === 'before-picture') return beforePicture(wish.mark as number[][])
  if (what === 'after-picture') return afterPicture()
  throw new Error('Unknown question.')
}
