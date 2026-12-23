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

const NOTE_FIELDS = ['rootPath', 'source', 'paused', 'unsent', 'noteLog']
const LOG_LENGTH = 12
const logOf = (share) => (Array.isArray(share.noteLog) ? share.noteLog.filter((id) => typeof id === 'string') : [])

const isMove = (id) => id.startsWith('m-')

/**
 * Which of two copies of a record says which note the link means (`rootPath`, `source`), with its state. Every change of the note
 * leaves its id in `noteLog` (share.ts, where the same rule is `mergeNote`): the copy that has the other's last change was made from
 * it and is newer, however many changes a window with an old copy made. Both changed it: a rename or deletion in the app counts more
 * than what a look found (a window that has not heard of the rename finds the note missing); then the archive that is known by its
 * identity; else the stored note, which has to prove itself again.
 */
const noteOf = (old, next) => {
  const [stored, incoming] = [logOf(old), logOf(next)]
  const [last, mine] = [stored.at(-1), incoming.at(-1)]
  if (last === mine) return next.source || !old.source ? next : old
  if (last === undefined || incoming.includes(last)) return next
  if (mine === undefined || stored.includes(mine)) return old
  const [storedMove, incomingMove] = [stored.some((id) => isMove(id) && !incoming.includes(id)), incoming.some((id) => isMove(id) && !stored.includes(id))]
  const wins = storedMove !== incomingMove ? (storedMove ? old : next) : [old, next].find((share) => share.source?.archive && share.source.created)
  const all = (first, second) => [...first.filter((id) => !second.includes(id)), ...second]
  // The id both copies lack makes each of them the older one.
  const noteLog = wins === old ? all(incoming, stored) : wins ? all(stored, incoming) : [...all(stored, incoming), `x-${last.slice(0, 24)}-${mine.slice(0, 24)}`]
  return { ...(wins ?? { ...old, source: { ...old.source, gone: true }, paused: 'other' }), noteLog: noteLog.slice(-LOG_LENGTH) }
}
const withNoteOf = (old, next) => {
  const from = noteOf(old, next)
  if (NOTE_FIELDS.every((key) => JSON.stringify(from[key]) === JSON.stringify(next[key]))) return next
  const rest = Object.fromEntries(Object.entries(next).filter(([key]) => !NOTE_FIELDS.includes(key)))
  return { ...rest, ...Object.fromEntries(NOTE_FIELDS.filter((key) => from[key] !== undefined).map((key) => [key, from[key]])) }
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
