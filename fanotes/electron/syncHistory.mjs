/**
 * Whether a vault ever synced with an account, from its stored sync state: the one rule for the window
 * (src/lib/sync/engine.ts) and the main process (sync.cjs). Old notes of such a vault are only converted once its account
 * is ready for the new format.
 *
 * A vault that never synced can have a state too: a renamed or deleted note leaves one that holds the delete mark. Only
 * exactly such a state says "never". Any other value, a field this does not know and a missing one count as synced.
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const emptyObject = (value) => isObject(value) && Object.keys(value).length === 0
const emptyList = (value) => Array.isArray(value) && value.length === 0
const texts = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')

const NEVER_SYNCED = {
  version: (value) => value === 1,
  accountId: (value) => typeof value === 'string',
  cursor: (value) => value === 0,
  lastSyncAt: (value) => value === null,
  files: emptyObject,
  conflicts: emptyList,
  pendingDeletes: texts,
  skipped: emptyList,
}
/** Fields such a state may also have. */
const NEVER_SYNCED_OPTIONAL = {
  ctimes: emptyObject,
  pendingRenames: emptyList,
  unsupported: emptyList,
  uploads: emptyObject,
  excluded: texts,
  withoutAttachments: (value) => typeof value === 'boolean',
}

export const stateShowsSync = (state) => {
  if (!isObject(state)) return true
  const rules = { ...NEVER_SYNCED, ...NEVER_SYNCED_OPTIONAL }
  return Object.entries(NEVER_SYNCED).some(([field, holds]) => !holds(state[field]))
    || Object.entries(state).some(([field, value]) => value !== undefined && !(Object.hasOwn(rules, field) && rules[field](value)))
}

/** `raw`: the stored state as text; null when there is none, '' when there is one that cannot be read. */
export const storedStateShowsSync = (raw) => {
  if (raw === null || raw === undefined) return false
  try { return stateShowsSync(JSON.parse(raw)) } catch { return true }
}
