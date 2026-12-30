import { isUnreadableSidePages } from '../../electron/sidePagesMerge.mjs'
import type { ApartWhy } from './inkStore'

/**
 * Pages of handwriting that are in no file and on no board that saves them: the board has closed and its save failed, or the
 * page belongs to none of the notes there are.
 *
 * Every page has a key of its own, from the board it was drawn on (`pageKey`). The name of a note is only its address: another
 * note can have it by the time the page is saved. So a page is replaced only by a later state of itself, and it goes only when
 * exactly this page is saved.
 */
export type UnsavedPage = { drawingJson: string; id?: string; title: string; inkBase?: string; notePath?: string; noteTurn?: number; pageKey?: string; pageHolds?: string[]; why?: ApartWhy }
/**
 * `retry`: saved again until it works; a board that opens for its note begins with it. `apart`: another note has the name, its
 * note is gone, or nobody knows which page these strokes were made on: the recovery of unsaved work makes a copy with it.
 */
export type UnsavedState = 'retry' | 'apart'
/** What the window says: it waits, it is saved, it is kept for the next start, or it is only in this window. */
export type UnsavedWord = 'waits' | 'saved' | 'stored' | 'memory'
type Entry<Page> = { key: string; page: Page; state: UnsavedState; save: (page: Page) => Promise<unknown>; whole: boolean; stuck: boolean; tries: number; stored: boolean; said: UnsavedWord | null; turn: number }

const RETRY_MS = 4_000
const RETRY_MAX_MS = 30_000
/** The error of a save that met another note under the name (electron/ink-identity.cjs), in the words for the user. */
export class AnotherNoteError extends Error {
  readonly why: ApartWhy
  constructor(message: string, why: ApartWhy = 'replaced') { super(message); this.why = why }
}
export const apartWhy = (error: unknown): ApartWhy => (error instanceof AnotherNoteError ? error.why : 'replaced')
export const isAnotherNote = (error: unknown) => error instanceof AnotherNoteError || (error instanceof Error && error.message.includes('ANOTHER_NOTE'))
/** Nobody can say whether it is. `isUnreadNote`: something is not read yet, which says nothing. The save is tried again. */
export const isUnsureNote = (error: unknown) => error instanceof Error && error.message.includes('NOTE_UNSURE')
export const isUnreadNote = (error: unknown) => error instanceof Error && error.message.includes('NOTE_WAITS')

let pages = 0
/** The key of a board's page. */
export const newPageKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${(pages += 1).toString(36)}`

/** Pages whose board has given way to another note. A save of them that was still on its way is refused as well: that says nothing about the next board. */
const setAsidePages = new Set<string>()
export const pageSetAside = (key: string) => { setAsidePages.add(key) }
export const wasSetAside = (key: string | undefined) => key !== undefined && setAsidePages.has(key)

export class UnsavedInk<Page extends UnsavedPage> {
  private entries: Entry<Page>[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<boolean> | null = null
  /** Saves of a page, one after the other: an older state never lands after a later one. */
  private readonly writing = new Map<string, Promise<unknown>>()
  /** Where a page went when it was saved from here: a board that still has it goes on from that version. */
  private readonly savedAs = new Map<string, { from: string | undefined; to: string }>()
  private readonly host: {
    /** The path of the page's note now. */
    pathOf: (page: Page) => string
    /** What waits for this note has changed: whoever shows it looks again. */
    onChange: (path: string) => void
    onSay: (path: string, word: UnsavedWord) => void
    /** Puts a page into the recovery of unsaved work, or takes it out (null). True: it is on this device. */
    keep: (key: string, entry: { page: Page; apart: boolean; whole: boolean } | null) => Promise<boolean>
  }

  constructor(host: UnsavedInk<Page>['host']) { this.host = host }

  get size() { return this.entries.length }

  /** `whole` false: only the strokes beside a PDF, which its board reads and the recovery gets on their own (usePdfSidePages.ts). `stuck`: their file cannot be read. */
  put(page: Page, state: UnsavedState, save: (page: Page) => Promise<unknown>, { whole = true, stuck = false, key = page.pageKey ?? newPageKey() }: { whole?: boolean; stuck?: boolean; key?: string } = {}) {
    const earlier = this.entries.find((entry) => entry.key === key)
    const holds = new Set([key, ...(whole ? page.pageHolds ?? [] : [])])
    const covered = this.entries.filter((entry) => holds.has(entry.key))
    this.entries = this.entries.filter((entry) => !covered.includes(entry))
    // Once it belongs to no note, a later state of it does not either.
    const entry: Entry<Page> = { key, page, state: earlier?.state === 'apart' ? 'apart' : state, save, whole, stuck, tries: earlier?.tries ?? 0, stored: false, said: earlier?.said ?? null, turn: 0 }
    this.entries.push(entry)
    void this.keep(entry).then(() => { for (const one of covered) if (one.key !== key) void this.host.keep(one.key, null).catch(() => false) })
    this.plan()
    this.host.onChange(this.host.pathOf(page))
  }

  get(key: string): Page | null { return this.entries.find((entry) => entry.key === key)?.page ?? null }

  /** The page a board of this note can begin with instead of the file, once somebody has made sure that it is this note's. */
  pageFor(path: string): { key: string; page: Page } | null {
    return this.entries.filter((entry) => entry.state === 'retry' && entry.whole && this.host.pathOf(entry.page) === path).at(-1) ?? null
  }

  setApart(key: string, why: ApartWhy = 'replaced') {
    const entry = this.entries.find((one) => one.key === key)
    if (!entry || entry.state === 'apart') return
    entry.state = 'apart'
    entry.page = { ...entry.page, why }
    entry.stored = false
    const stored = this.keep(entry)
    this.host.onChange(this.host.pathOf(entry.page))
    return stored
  }

  /**
   * Every save of a page goes through here. `run` gets the version it starts from: when this very page was saved meanwhile by a
   * retry, that is the one, or what a board has erased from it since would come back.
   */
  async write<Result>(page: Page, run: (inkBase: string | undefined) => Promise<Result>): Promise<Result> {
    const keys = page.pageKey === undefined ? [] : [page.pageKey, ...page.pageHolds ?? []]
    const before = Promise.all(keys.map((key) => this.writing.get(key)))
    const task = before.then(async () => {
      let base = page.inkBase
      for (const key of keys) { const saved = this.savedAs.get(key); if (saved && saved.from === base) base = saved.to }
      const result = await run(base)
      const to = result && typeof result === 'object' && 'inkVersion' in result && typeof result.inkVersion === 'string' ? result.inkVersion : null
      if (to && page.pageKey !== undefined) this.savedAs.set(page.pageKey, { from: page.inkBase, to })
      if (this.savedAs.size > 60) this.savedAs.delete(this.savedAs.keys().next().value as string)
      this.saved(keys)
      return result
    })
    const settled = task.then(() => undefined, () => undefined)
    for (const key of keys) this.writing.set(key, settled)
    try { return await task } finally { for (const key of keys) if (this.writing.get(key) === settled) this.writing.delete(key) }
  }

  /** Exactly these pages are in the file of their note. */
  private saved(keys: readonly string[]) {
    const gone = this.entries.filter((entry) => entry.whole && keys.includes(entry.key))
    for (const entry of gone) this.drop(entry)
  }

  private drop(entry: Entry<Page>) {
    if (!this.entries.includes(entry)) return
    this.entries = this.entries.filter((one) => one !== entry)
    void this.host.keep(entry.key, null).catch(() => false)
    const path = this.host.pathOf(entry.page)
    if (!this.entries.some((one) => this.host.pathOf(one.page) === path)) this.host.onSay(path, 'saved')
    this.host.onChange(path)
  }

  /** Tries all of them now, one after the other. True when nothing waits any more. */
  flush(): Promise<boolean> {
    this.running ??= this.saveAll().finally(() => { this.running = null; this.plan() })
    return this.running
  }

  /** The path of a page that saving again does not bring into its note as things are: the recovery takes it. */
  get stuck(): string | null {
    const entry = this.entries.find((one) => one.state === 'apart' || one.stuck)
    return entry ? this.host.pathOf(entry.page) : null
  }

  /** A page of this note is still to be saved again. */
  waitsFor(path: string) { return this.entries.some((entry) => entry.state === 'retry' && this.host.pathOf(entry.page) === path) }

  unsaved(): Array<{ key: string; path: string; page: Page; apart: boolean; whole: boolean }> {
    return this.entries.map((entry) => ({ key: entry.key, path: this.host.pathOf(entry.page), page: entry.page, apart: entry.state === 'apart', whole: entry.whole }))
  }

  /**
   * What is set apart has no other place than the recovery and goes there at once; what may still be saved, after the second try.
   * Nothing is said to be kept before it is.
   */
  private async keep(entry: Entry<Page>) {
    const turn = entry.turn += 1
    const wanted = entry.state === 'apart' || entry.tries >= 2
    const stored = wanted ? await this.host.keep(entry.key, { page: entry.page, apart: entry.state === 'apart', whole: entry.whole }).catch(() => false) : false
    if (!this.entries.includes(entry)) { if (wanted && !this.entries.some((one) => one.key === entry.key)) void this.host.keep(entry.key, null).catch(() => false); return }
    if (turn !== entry.turn) return
    entry.stored = stored
    const word: UnsavedWord = entry.state === 'retry' && !entry.stuck ? 'waits' : stored ? 'stored' : 'memory'
    if (entry.said === word) return
    entry.said = word
    this.host.onSay(this.host.pathOf(entry.page), word)
  }

  private async saveAll() {
    for (const entry of [...this.entries]) {
      if (!this.entries.includes(entry)) continue
      if (entry.state === 'apart') { if (!entry.stored) await this.keep(entry); continue }
      try { await entry.save(entry.page) } catch (error) {
        if (!this.entries.includes(entry)) continue
        entry.tries += 1
        entry.stuck = isUnreadableSidePages(error)
        // The close report replaces this recovery batch. A keep arriving after the report would store the same page twice.
        if (isAnotherNote(error)) await this.setApart(entry.key, apartWhy(error))
        else if (!entry.stored) await this.keep(entry)
        continue
      }
      this.drop(entry)
    }
    return this.entries.length === 0
  }

  private plan() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    // Also what is only in this window: the disk of the recovery can have room again.
    const open = this.entries.filter((entry) => entry.state === 'retry' || !entry.stored)
    if (!open.length) return
    const tries = Math.min(...open.map((entry) => entry.tries))
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, tries - 3)))
  }
}
