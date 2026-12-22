'use strict'

// The desktop's list of link shares (setting `shareRecent`, JSON `{ shares: [record] }`, src/lib/sync/share.ts). A
// record holds the link and its owner key, so config.json stores the list like the API keys (secret-settings.cjs).
//
// The app never takes an open link out of the list, it only marks it stopped. Without its owner key a link cannot be
// changed or ended any more, so a save here cannot drop one, whatever copy of the list a window holds.

const read = (value) => {
  if (typeof value !== 'string' || !value) return null
  try {
    const shares = JSON.parse(value)?.shares
    return Array.isArray(shares) ? shares.filter((share) => share && typeof share === 'object') : null
  } catch {
    return null
  }
}

const NOTE_FIELDS = ['rootPath', 'source', 'paused', 'noteRev']
const noteRev = (share) => (Number.isSafeInteger(share.noteRev) ? share.noteRev : 0)

/**
 * Which note a link means, where it is and why it stands still belong together and are counted (`noteRev`, share.ts). A copy
 * brings them only when its count is higher: one without them, or an older one, would point the link at another note.
 */
const withNoteOf = (old, next) => {
  if (noteRev(next) > noteRev(old) || NOTE_FIELDS.every((key) => JSON.stringify(old[key]) === JSON.stringify(next[key]))) return next
  const rest = Object.fromEntries(Object.entries(next).filter(([key]) => !NOTE_FIELDS.includes(key)))
  return { ...rest, ...Object.fromEntries(NOTE_FIELDS.filter((key) => old[key] !== undefined).map((key) => [key, old[key]])) }
}

/** A newer copy of a record, without losing what only goes one way: the owner key, "stopped", the vault and its note. */
const newer = (old, next) => ({
  ...withNoteOf(old, next),
  ...(old.ownerKey ? { ownerKey: old.ownerKey } : {}),
  ...(old.stopped ? { stopped: true } : {}),
  ...(old.vaultId && !next.vaultId ? { vaultId: old.vaultId } : {}),
})

/**
 * `incoming` with everything of `stored` that it must not lose. `keepStopped: false` is for a copy that knows the whole
 * list: a stopped link it left out was removed on purpose.
 */
const mergeShareLists = (stored, incoming, { keepStopped = true } = {}) => {
  const old = read(stored)
  const next = read(incoming)
  if (!next) return old ? stored : incoming || stored
  if (!old) return incoming
  const byId = new Map(old.map((share) => [share.id, share]))
  const known = new Set(next.map((share) => share.id))
  const shares = next.map((share) => (byId.has(share.id) ? newer(byId.get(share.id), share) : share))
  const missing = old.filter((share) => !known.has(share.id) && (keepStopped || !share.stopped))
  if (!missing.length && JSON.stringify(shares) === JSON.stringify(next)) return incoming
  return JSON.stringify({ shares: [...shares, ...missing] })
}

/**
 * The list a settings save stores. `complete`: the saving window had received the protected settings, so its copy knows
 * the whole list.
 */
const shareListForSave = (stored, incoming, complete) => mergeShareLists(stored, incoming, { keepStopped: !complete })

/** How secret-settings.cjs treats the list: parts it cannot read yet are merged later, an empty list is not a secret. */
const SHARE_LIST_SETTING = Object.freeze({
  merge: (stored, incoming) => mergeShareLists(stored, incoming),
  isSecret: (value) => read(value)?.length !== 0,
})

module.exports = { SHARE_LIST_SETTING, mergeShareLists, shareListForSave }
