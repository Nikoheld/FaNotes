/**
 * The open drawing board offers itself as the target of an AI construction (like lib/constructionCommands.ts):
 * the AI card only knows this small interface, not the board.
 */
import type { ConstructionDrawing } from './drawing'

export type PlacementResult = { placed: true; strokes: number; undo: () => boolean } | { placed: false }

export type ConstructionBoard = {
  /** Usable room of the page in paper millimetres (width without margins; height of the sheet). */
  room: () => { width: number; height: number }
  /** Shows the ghost that follows the pointer; a click places it as one undo step, Esc cancels. */
  place: (drawing: ConstructionDrawing, options: { scale: number }) => Promise<PlacementResult>
}

/**
 * Whether the board may take a placement now, with the same guards as pen input: a page that could not be read stays
 * read-only (placed ink would never be saved), and a page still restoring or being exported would drop it.
 */
export const placementBlock = (board: { loadFailed: boolean; ready: boolean; busy: boolean }): 'read-only' | 'loading' | null => (
  board.loadFailed ? 'read-only' : !board.ready || board.busy ? 'loading' : null
)

/** Every open board, the most recently registered or focused last: that one is the target. */
const boards: ConstructionBoard[] = []
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

/**
 * Registers the board as the active one; the returned function unregisters it. With two boards open (split view)
 * closing either one leaves the other registered, and the most recently focused one stays the target.
 */
export const registerConstructionBoard = (next: ConstructionBoard): (() => void) => {
  const index = boards.indexOf(next)
  if (index >= 0) boards.splice(index, 1)
  boards.push(next)
  notify()
  return () => {
    const at = boards.indexOf(next)
    if (at < 0) return
    const wasActive = at === boards.length - 1
    boards.splice(at, 1)
    if (wasActive) notify()
  }
}

/** Makes a registered board the target (it was focused or touched); unknown boards are ignored. */
export const activateConstructionBoard = (target: ConstructionBoard) => {
  const index = boards.indexOf(target)
  if (index < 0 || index === boards.length - 1) return
  boards.splice(index, 1)
  boards.push(target)
  notify()
}

export const constructionBoard = (): ConstructionBoard | null => boards.at(-1) ?? null

export const subscribeConstructionBoard = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
