// A list of entries with an `id` (links of a note, its backups, marks in a PDF) that is saved as a whole. The file can hold
// entries of another device, window or program that the window never saw: `base` is the list the window knew before it changed
// something, `mine` the list it wants, `stored` what the file holds now. Only what changed from `base` to `mine` is done to
// `stored`. The renderer (web vault, PDF marks) and the main process use it.

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
const byId = (list) => new Map((Array.isArray(list) ? list : []).map((entry) => [entry.id, entry]))

/** `theirs` with the fields that changed from `was` to `own`. Every other field stays exactly as it is stored. */
const withChanges = (was, own, theirs) => {
  const next = { ...theirs }
  for (const key of new Set([...Object.keys(was), ...Object.keys(own)])) {
    if (same(was[key], own[key])) continue
    if (own[key] === undefined) delete next[key]
    else next[key] = own[key]
  }
  return next
}

const without = (entry, fields) => Object.fromEntries(Object.entries(entry).filter(([key]) => !fields.includes(key)))

/**
 * An entry added or changed here is there, one removed here is gone, and everything else stays as the file has it: entries
 * added there, changed there or removed there. Removed on one side and changed on the other: it stays. Without `base` nothing
 * is removed: an entry that is missing in `mine` may only be unknown there. `moves`: fields that change by themselves (the
 * places of links when a page grows) and make no entry a changed one.
 */
export const mergeListById = (base, mine, stored, { moves = [] } = {}) => {
  const [known, here, there] = [byId(base), byId(mine), byId(stored)]
  const kept = [...there.values()].flatMap((theirs) => {
    const [was, own] = [known.get(theirs.id), here.get(theirs.id)]
    if (!own) return was && same(without(was, moves), without(theirs, moves)) ? [] : [theirs]
    return [was ? withChanges(was, own, theirs) : own]
  })
  const added = [...here.values()].filter((own) => !there.has(own.id) && !(known.has(own.id) && same(known.get(own.id), own)))
  return [...kept, ...added]
}

/** Where a link stands (see `moves`). */
export const LINK_PLACE_FIELDS = ['page', 'x', 'y', 'side', 'aspect']
