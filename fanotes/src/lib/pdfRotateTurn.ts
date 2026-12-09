/**
 * A quarter turn of a PDF note's pages. With side pages the ink board is saved first, which awaits; the viewer
 * stays mounted when another note opens, so the note on screen after the await may not be the one the user turned.
 * Returns the new turn for `path`, or null when the user left that note (or the save was refused) and nothing
 * may be turned or stored.
 */
export const rotatePdfTurn = async (input: {
  path: string
  rotation: number
  /** The turn on screen right now; read after the await, so a second click made meanwhile is counted. */
  currentRotation?: () => number
  /** Saves the side board; false blocks the turn. Null when there is nothing to save first. */
  beforeTurn: (() => Promise<boolean>) | null
  /** The note on screen now. */
  currentPath: () => string
}): Promise<number | null> => {
  if (input.beforeTurn && !(await input.beforeTurn())) return null
  if (input.currentPath() !== input.path) return null
  return ((input.currentRotation ? input.currentRotation() : input.rotation) + 90) % 360
}
