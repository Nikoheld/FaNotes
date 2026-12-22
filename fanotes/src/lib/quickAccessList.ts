export type QuickAccessEntry = { path: string; title: string }

/**
 * The list shown while a changed "recent" list is held back (the sidebar must not reorder under the pointer).
 * A note that was renamed meanwhile keeps its row, with the new path and title; one that is gone stays until the
 * person clicks it or leaves the sidebar (then the current list is applied and nothing is opened). One the person
 * trashed is known to be no rename: no other note takes its place.
 */
export function reconcileHeldList(
  held: QuickAccessEntry[],
  current: QuickAccessEntry[],
  exists: (path: string) => boolean,
  trashed: (path: string) => boolean = () => false,
): QuickAccessEntry[] {
  const heldPaths = new Set(held.map((note) => note.path))
  const currentByPath = new Map(current.map((note) => [note.path, note]))
  return held.map((note, index) => {
    if (exists(note.path)) return currentByPath.get(note.path) ?? note
    if (trashed(note.path)) return note
    const candidate = current[index]
    // The same position in the current list holds a note the held list does not have: the renamed one.
    if (candidate && !heldPaths.has(candidate.path) && exists(candidate.path)) return candidate
    return note
  })
}
