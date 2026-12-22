import { splitPath } from './sync/conflictNames'

/** `name` is where the copy would lie: what the close dialog shows, and stores under, while it is not written. */
export type AsideCopy = { path: string; text: string; name: string }

/**
 * Text typed into a shared note that may not go into it: it becomes a copy next to the note. The copies are written one after
 * another (each looks for a free name first), and one that cannot be written is kept here and tried again by `settle`.
 */
export class AsideCopies {
  private waiting: (AsideCopy & { failed?: boolean })[] = []
  private readonly names = new Set<string>()
  private last: Promise<boolean> = Promise.resolve(true)

  constructor(private readonly options: {
    /** Writes the copy, under `name` when it is free, and returns its path; null or an error: not written. */
    write: (path: string, text: string, name: string) => Promise<string | null>
    onKept: (copy: string) => void
    /** Once per copy, not for every try. */
    onFailed: () => void
    now?: () => number
  }) {}

  add(path: string, text: string) {
    const { directory, stem, extension } = splitPath(path)
    const stamp = new Date(this.options.now?.() ?? Date.now()).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')
    let name = `${directory}${stem} (Konflikt ${stamp})${extension}`
    for (let index = 2; this.names.has(name); index += 1) name = `${directory}${stem} (Konflikt ${stamp} ${index})${extension}`
    this.names.add(name)
    this.waiting.push({ path, text, name })
    void this.settle()
  }

  /** Copies that are not on the disk. */
  unwritten(): readonly AsideCopy[] { return this.waiting }

  /** Writes what waits, also what failed before. True when nothing is left. */
  settle(): Promise<boolean> {
    this.last = this.last.then(() => this.writeAll())
    return this.last
  }

  private async writeAll() {
    for (const copy of [...this.waiting]) {
      const written = await Promise.resolve().then(() => this.options.write(copy.path, copy.text, copy.name)).catch(() => null)
      if (written) {
        this.waiting = this.waiting.filter((other) => other !== copy)
        this.options.onKept(written)
      } else if (!copy.failed) {
        copy.failed = true
        this.options.onFailed()
      }
    }
    return this.waiting.length === 0
  }
}
