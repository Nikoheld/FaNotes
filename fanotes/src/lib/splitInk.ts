import { externalInkRetryDelay } from './inkExternalReload'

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

/** Reads until it works or `wanted` ends. A read that failed says nothing about the page: the caller keeps what it shows. */
export async function readUntilItWorks<T>(load: () => Promise<T>, wanted: () => boolean): Promise<{ value: T } | null> {
  for (let attempt = 0; wanted(); attempt += 1) {
    try {
      const value = await load()
      return wanted() ? { value } : null
    } catch {
      await new Promise((resolve) => { window.setTimeout(resolve, externalInkRetryDelay(attempt)) })
    }
  }
  return null
}
