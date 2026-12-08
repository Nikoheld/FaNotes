/**
 * Small pure guards for the writing editor's save paths (kept out of WritingMode.tsx so they can be tested alone).
 */

/**
 * What the crash journal holds once a save finished: nothing when the editor is clean, otherwise the current
 * state. The writer may have typed while the save was in flight; clearing the journal then would leave those
 * keystrokes only in memory until the next autosave.
 */
export const journalAfterSave = <J>(stillDirty: boolean, journal: () => J): J | null => (stillDirty ? journal() : null)

/** Runs every snapshot job; false when any of them failed (the caller then must not go on to change the text). */
export const snapshotsSucceeded = async (jobs: ReadonlyArray<() => Promise<unknown>>): Promise<boolean> => {
  try {
    await Promise.all(jobs.map((job) => job()))
    return true
  } catch {
    return false
  }
}
