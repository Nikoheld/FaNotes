const isAt = (path: string, entry: string) => path === entry || path.startsWith(`${entry}/`)

/**
 * Saves and renames of the same note never overlap: a save that begins while the file is being renamed or moved waits, and the
 * rename waits for saves that have begun. Either would bring the file back under its old name.
 */
export class PlaceChanges {
  private readonly changes = new Map<string, Promise<void>>()
  private readonly saves = new Map<Promise<unknown>, string>()

  /** The rename or move of this path that is under way, if any. */
  of(path: string) { return [...this.changes].find(([entry]) => isAt(path, entry))?.[1] }

  /** A save that has begun. */
  async saving<T>(path: string, save: Promise<T>): Promise<T> {
    this.saves.set(save, path)
    try { return await save } finally { this.saves.delete(save) }
  }

  /** The entry is about to be renamed or moved; waits for its saves, but not longer than `patience`. Returns how it ends. */
  async begin(path: string, patience: number): Promise<() => void> {
    let end = () => {}
    const change = new Promise<void>((resolve) => { end = resolve })
    this.changes.set(path, change)
    const saves = [...this.saves].filter(([, saved]) => isAt(saved, path)).map(([save]) => save)
    if (saves.length) await Promise.race([Promise.allSettled(saves), new Promise((resolve) => { setTimeout(resolve, patience) })])
    return () => {
      if (this.changes.get(path) === change) this.changes.delete(path)
      end()
    }
  }
}
