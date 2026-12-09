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

let board: ConstructionBoard | null = null
const listeners = new Set<() => void>()

/** Registers the board; the returned function unregisters it (only if still current). */
export const registerConstructionBoard = (next: ConstructionBoard): (() => void) => {
  board = next
  listeners.forEach((listener) => listener())
  return () => {
    if (board !== next) return
    board = null
    listeners.forEach((listener) => listener())
  }
}

export const constructionBoard = (): ConstructionBoard | null => board

export const subscribeConstructionBoard = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
