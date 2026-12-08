/** The ink document the split pane loaded, tagged with the note path it was read for. */
export type SplitInkLoaded<T> = { path: string; document: T | null }

/**
 * The board may only show (and save to) a note whose own ink has been loaded. While the split pane switches from
 * note A to note B, `loaded` still belongs to A: no board is shown for B until B's ink has arrived, so A's strokes
 * can never be paired with B's path.
 */
export function splitInkBoardFor<T>(loaded: SplitInkLoaded<T> | null, path: string): SplitInkLoaded<T> | null {
  return loaded && loaded.path === path ? loaded : null
}
