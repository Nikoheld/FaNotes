import type { DrawingSavePayload } from '../components/DrawingBoard'

// Parts of a window that keep unsaved work of their own (the open story, the ink of a subject book) register here, so
// that closing the window saves them too and knows when that failed.

export type CloseSaver = {
  /** The note, book or story the work belongs to. */
  path: string
  /** Saves everything; false when something could not be written. */
  save: () => Promise<boolean>
  /** Story files that are not on disk, complete, for the recovery store. */
  stories?: () => Array<{ path: string; content: string }>
  /** A page of handwriting that is not on disk. */
  ink?: () => { path: string; page: DrawingSavePayload } | null
}

const savers = new Set<CloseSaver>()

export const registerCloseSaver = (saver: CloseSaver) => {
  savers.add(saver)
  return () => { savers.delete(saver) }
}

/** Saves all of them. `failed` names those that could not. */
export const runCloseSavers = async (): Promise<{ failed: Array<{ path: string; message: string }> }> => {
  const failed: Array<{ path: string; message: string }> = []
  await Promise.all([...savers].map(async (saver) => {
    try {
      if (!await saver.save()) failed.push({ path: saver.path, message: '' })
    } catch (error) {
      failed.push({ path: saver.path, message: error instanceof Error ? error.message : String(error) })
    }
  }))
  return { failed }
}

export const unsavedStoryFiles = () => [...savers].flatMap((saver) => {
  try { return saver.stories?.() ?? [] } catch { return [] }
})

export const unsavedInkPages = () => [...savers].flatMap((saver) => {
  try { return saver.ink?.() ?? [] } catch { return [] }
})
