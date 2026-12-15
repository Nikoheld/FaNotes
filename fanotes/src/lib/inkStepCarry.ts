// The undo and redo steps of the ink board are arrays of strokes, and some steps carry more than strokes: a section
// resize, the construction layers, a foreign erase. That is kept in WeakMaps keyed by the step's array, so an array that is
// made again (the strokes another device added are put into every step) has to take its entries along.

/** Gives `to` the entries `from` has in each map, and returns `to`. */
export const carryStepEntries = <T>(from: T[], to: T[], maps: ReadonlyArray<WeakMap<T[], unknown>>): T[] => {
  for (const map of maps) {
    if (map.has(from)) map.set(to, map.get(from))
  }
  return to
}
