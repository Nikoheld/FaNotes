import { isUnreadableSidePages } from '../../electron/sidePagesMerge.mjs'

/**
 * Pages of handwriting whose board is gone and which are not in the file. A board that is on the screen says so itself and tries
 * again; one that has closed (the second pane was left, another note took its place) handed its last page to a save nobody
 * looked at any more. Those pages wait here: they are saved again until it works, a board that opens for the note meanwhile
 * begins with them, and closing the app tells of them.
 */
export type KeptInkPage = { drawingJson: string; id?: string; title: string; inkBase?: string; notePath?: string; noteTurn?: number }
/**
 * `failed`: the whole page, only its save did not work. `unread`: strokes drawn before the page of the note was read, and it
 * never was: they are not that page and are never written over it, only handed to the recovery of unsaved work.
 */
export type KeptInkReason = 'failed' | 'unread'
type Entry<Page extends KeptInkPage> = { page: Page; reason: KeptInkReason; save: (page: Page) => Promise<unknown>; shown: boolean; whole: boolean; stuck: boolean }

/** What a save answers when the note of this name is another one by now: the page is never written there, it goes to the recovery. */
export const ANOTHER_NOTE = Symbol('another note')

const RETRY_MS = 4_000
const RETRY_MAX_MS = 30_000

export class KeptInk<Page extends KeptInkPage> {
  private entries: Entry<Page>[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<boolean> | null = null
  private tries = 0
  private readonly host: {
    /** The path of the page's note now. */
    pathOf: (page: Page) => string
    /** A page began to wait. */
    onKept: (path: string, reason: KeptInkReason, stuck: boolean) => void
    /** Nothing of this note waits any more. */
    onSaved: (path: string) => void
  }

  constructor(host: KeptInk<Page>['host']) { this.host = host }

  get size() { return this.entries.length }

  /** `whole` false: only the strokes beside a PDF, which its board reads and the recovery gets on their own (usePdfSidePages.ts). `stuck`: their file cannot be read. */
  add(page: Page, reason: KeptInkReason, save: (page: Page) => Promise<unknown>, whole = true, stuck = reason === 'unread') {
    const path = this.host.pathOf(page)
    // The board that failed now began with that page: everything on it is on this one.
    if (whole) this.entries = this.entries.filter((entry) => !(entry.shown && this.host.pathOf(entry.page) === path))
    this.entries.push({ page, reason, save, shown: false, whole, stuck })
    this.tries = 0
    this.plan()
    this.host.onKept(path, reason, stuck)
  }

  /** The page a board of this note begins with instead of the file. */
  pageFor(path: string): Page | null {
    const entry = this.entries.filter((candidate) => candidate.reason === 'failed' && candidate.whole && this.host.pathOf(candidate.page) === path).at(-1)
    if (!entry) return null
    entry.shown = true
    return entry.page
  }

  /** A board of this note has saved. A page it began with is in that save, also what was erased from it since. */
  saved(path: string, page: Page) {
    this.entries = this.entries.filter((entry) => entry.page === page || !(entry.shown && this.host.pathOf(entry.page) === path))
  }

  /** Tries all of them now, one after the other. True when nothing waits any more. */
  flush(): Promise<boolean> {
    this.running ??= this.saveAll().finally(() => { this.running = null; this.plan() })
    return this.running
  }

  /** The path of a page that saving again does not bring into its note as things are: the recovery takes it. */
  get stuck(): string | null {
    const entry = this.entries.find((candidate) => candidate.stuck)
    return entry ? this.host.pathOf(entry.page) : null
  }

  /** A page of this note is still to be saved again. */
  waitsFor(path: string) { return this.entries.some((entry) => entry.reason === 'failed' && this.host.pathOf(entry.page) === path) }

  /** What waits. `page` null: strokes beside a PDF. */
  unsaved(): Array<{ path: string; page: Page | null }> {
    return this.entries.map((entry) => ({ path: this.host.pathOf(entry.page), page: entry.whole ? entry.page : null }))
  }

  private async saveAll() {
    this.tries += 1
    for (const entry of [...this.entries]) {
      if (entry.reason !== 'failed' || !this.entries.includes(entry)) continue
      let answer: unknown
      try { answer = await entry.save(entry.page) } catch (error) { entry.stuck = isUnreadableSidePages(error); continue }
      if (!this.entries.includes(entry)) continue
      if (answer === ANOTHER_NOTE) {
        entry.reason = 'unread'
        entry.stuck = true
        this.host.onKept(this.host.pathOf(entry.page), entry.reason, true)
        continue
      }
      this.entries = this.entries.filter((candidate) => candidate !== entry)
      const path = this.host.pathOf(entry.page)
      if (!this.entries.some((candidate) => this.host.pathOf(candidate.page) === path)) this.host.onSaved(path)
    }
    return this.entries.length === 0
  }

  private plan() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    if (!this.entries.some((entry) => entry.reason === 'failed')) return
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, this.tries - 3)))
  }
}
