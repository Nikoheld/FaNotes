/**
 * Whether a vault ever synced with an account, from its stored sync state: the one rule for the window
 * (src/lib/sync/engine.ts) and the main process (sync.cjs). Old notes of such a vault are only converted once its account
 * is ready for the new format.
 *
 * A state alone says nothing: a renamed or deleted note leaves one that holds only the delete mark, also when nothing ever
 * synced. Everything this does not know for sure counts as synced.
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

export const stateShowsSync = (state) => !isObject(state)
  || Boolean(state.signedOutFrom || state.syncedBefore)
  // Notes that synced with another account than the one signed in now.
  || state.foreignVault !== undefined
  || Boolean(state.lastSyncAt)
  || state.cursor !== 0
  || !isObject(state.files) || Object.keys(state.files).length > 0

/** `raw`: the stored state as text; null when there is none. */
export const storedStateShowsSync = (raw) => {
  if (raw === null || raw === undefined) return false
  try { return stateShowsSync(JSON.parse(raw)) } catch { return true }
}
