// Renderer side of the importer for old-format notes (electron/fanote-import.cjs, docs/FANOTE_FORMAT.md 11.6): decides
// whether this vault may be imported now, brings the sync up to date first, and marks what the importer removed.
// The conversion controller (migrationClient.ts) calls it in place of its own local run and its straggler passes, so
// there is one driver and the two never work on a vault at the same time (main refuses a second run as well).
import type { FanoteImportHostApi, FanoteImportLeft, FanoteImportResult } from '../../types'
import type { FanoteFormatView } from '../sync/api'
import type { SyncEngine } from '../sync/engine'

export type OldNotesEngine = Pick<SyncEngine, 'getState' | 'getSession' | 'syncNow' | 'markDeleted' | 'fanoteFormatState' | 'vaultHasSyncHistory' | 'whileQuiet' | 'heldLegacyPaths' | 'uploadLimitBytes'>

export type OldNotesPermission = { allowed: true; synced: boolean } | { allowed: false; reason: 'starting' | 'signed-out' | 'account-not-ready' | 'unknown' }

/** Every device of the account can read `.fanote`: its conversion finished, and the server refuses older apps. */
const accountTakesArchives = (view: FanoteFormatView) => view.state === 'converted'

/**
 * THE condition for importing old-format notes, asked before every batch. Allowed in a vault that never synced, and in
 * one whose account is ready for archives. Never in an account that still has an old device: it could not read the
 * archives and would lose sight of its notes. Not knowing (offline, signed out, sync off) counts as no.
 * Once the server requires `fanote2` from every device, `accountTakesArchives` asks for that instead.
 */
export const oldNotesMayBeImported = async (engine: OldNotesEngine): Promise<OldNotesPermission> => {
  const snapshot = engine.getState()
  if (snapshot.status === 'unavailable') return { allowed: false, reason: 'starting' }
  if (snapshot.account && snapshot.vaultSync && engine.getSession()) {
    try {
      return accountTakesArchives(await engine.fanoteFormatState()) ? { allowed: true, synced: true } : { allowed: false, reason: 'account-not-ready' }
    } catch { return { allowed: false, reason: 'unknown' } }
  }
  // Signed out or sync switched off: the vault may still belong to an account with old devices.
  return await engine.vaultHasSyncHistory() ? { allowed: false, reason: 'signed-out' } : { allowed: true, synced: false }
}

export type OldNotesImport = {
  imported: number
  /** Notes that stay in the old format until something about them changes. */
  left: FanoteImportLeft[]
  /** Vault path of the folder with the originals. */
  backup: string | null
}
export type OldNotesOutcome = OldNotesImport & {
  /** 'conversion-open': an unfinished conversion or undo of the old kind has to finish first. */
  waiting: 'conversion-open' | 'not-allowed' | 'sync' | 'shares' | 'disabled' | null
}

/** Reasons that pass by themselves: tried again soon, each time after twice the wait, then left to the next trigger. */
const PASSING = new Set(['busy', 'changed', 'locked'])
const TRIES = 5
/** Never shown either: the drive is away, or the user wants it so. Trying again changes nothing. */
const SILENT = new Set([...PASSING, 'offline', 'converted-back'])
/** A PDF without its end may still be copied: looked at this many times before it is shown as a note that stays. */
const INCOMPLETE_TRIES = 4
const BATCH = 50
const BUSY_AGAIN_MS = 16_000

export type OldNotesImporterOptions = {
  sharedRoots?: () => Promise<string[] | null>
  /** Called once per import that did something, or that found notes which cannot be imported (each note once). */
  onImported?: (result: OldNotesImport) => void
  busyAgainMs?: number
}

export class OldNotesImporter {
  private host: FanoteImportHostApi | null = null
  private engine: OldNotesEngine | null = null
  private options: OldNotesImporterOptions = {}
  private running: Promise<OldNotesOutcome> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The loose notes as the last pass left them, when nothing but a change to them can make a difference. */
  private settled: string | null = null
  /** Passes in a row that only the retry timer started. Any other trigger starts again with the short wait. */
  private tries = 0
  private retrying = false
  private incomplete = new Map<string, number>()
  private readonly announced = new Set<string>()
  private left: FanoteImportLeft[] = []
  private readonly listeners = new Set<() => void>()

  attach(host: FanoteImportHostApi | undefined, engine: OldNotesEngine | null, options: OldNotesImporterOptions = {}) {
    if (this.engine !== engine || this.host !== (host ?? null)) this.settled = null
    this.host = host ?? null
    this.engine = engine
    this.options = options
    if (!this.host) this.clearTimer()
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The notes that stay in the old format, for Settings. */
  getLeft = () => this.left

  get available() { return Boolean(this.host && this.engine) }

  /** One pass over the vault. Passes never overlap: a second caller gets the result of the one that runs. */
  run(explicit = false): Promise<OldNotesOutcome> {
    // The user's own request is never answered with the result of an automatic pass that skips some notes.
    if (explicit && this.running) return this.running.catch(() => undefined).then(() => this.run(true))
    this.running ??= this.pass(explicit).finally(() => { this.running = null })
    return this.running
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private async pass(explicit: boolean): Promise<OldNotesOutcome> {
    const outcome: OldNotesOutcome = { imported: 0, left: [], backup: null, waiting: null }
    const host = this.host
    const engine = this.engine
    if (!host || !engine) return { ...outcome, waiting: 'not-allowed' }
    this.clearTimer()
    this.tries = this.retrying ? this.tries + 1 : 0
    this.retrying = false
    let permission = await oldNotesMayBeImported(engine)
    if (!permission.allowed) return { ...outcome, waiting: 'not-allowed' }
    await this.markKilledRun(host, engine)
    const shared = permission.synced ? await this.options.sharedRoots?.() ?? null : []
    if (!shared) return { ...outcome, waiting: 'shares' }
    const found = await host.pending({ exclude: shared })
    if ('waiting' in found) return { ...outcome, waiting: found.waiting }
    if ('error' in found) throw failure(found.error)
    if (!found.unfinished && (!found.notes || (!explicit && found.stamp === this.settled))) {
      if (!found.notes) this.setLeft([])
      return { ...outcome, left: this.left }
    }
    if (permission.synced) {
      // Right before, not some time before: archives other devices uploaded and whole note families are here first.
      await engine.syncNow('manual')
      if (!isCaughtUp(engine)) return { ...outcome, waiting: 'sync' }
    }
    // A file the sync could not transfer (listed there with its reason): the note it belongs to or is shown in waits.
    const exclude = [...shared, ...(permission.synced ? engine.getState().failed.map(({ path }) => path.replace(/(\.story)\/.*$/iu, '$1')) : [])]
    const maxArchiveBytes = permission.synced ? await engine.uploadLimitBytes() : 0
    for (;;) {
      // Asked again for every batch: an account can be signed in, or converted back, while a big vault is imported.
      const now = await oldNotesMayBeImported(engine)
      if (!now.allowed || now.synced !== permission.synced) { outcome.waiting = 'not-allowed'; break }
      permission = now
      let result: FanoteImportResult | null = null
      let problem: Error | null = null
      await engine.whileQuiet(async () => {
        const answer = await host.run({ exclude, synced: now.synced, maxArchiveBytes, explicit, limit: BATCH })
        if ('waiting' in answer) { outcome.waiting = answer.waiting; return }
        result = 'error' in answer ? answer.partial ?? null : answer
        if ('error' in answer) problem = failure(answer.error)
        // Before the next cycle, or the sync takes them for vanished and downloads them again.
        for (const path of result?.removedPaths ?? []) engine.markDeleted(path)
      })
      const done = result as FanoteImportResult | null
      if (done) {
        outcome.imported += done.imported
        outcome.backup = done.backup ?? outcome.backup
        outcome.left = done.left
      }
      if (problem) {
        this.announce(outcome)
        throw problem
      }
      if (!done?.more) break
    }
    if (!outcome.waiting) {
      this.incomplete = new Map(outcome.left.filter((note) => note.reason === 'incomplete').map((note) => [note.path, (this.incomplete.get(note.path) ?? 0) + 1]))
      const passes = (note: FanoteImportLeft) => PASSING.has(note.reason) || (note.reason === 'incomplete' && this.incomplete.get(note.path)! < INCOMPLETE_TRIES)
      const passing = outcome.left.some(passes)
      outcome.left = outcome.left.filter((note) => !passes(note) && !SILENT.has(note.reason))
      this.setLeft(outcome.left)
      const after = await host.pending({ exclude: shared })
      this.settled = !passing && 'stamp' in after ? after.stamp : null
      if (passing && this.tries < TRIES) {
        this.timer = setTimeout(() => {
          this.timer = null
          this.retrying = this.running === null
          void this.run().catch(() => undefined)
        }, (this.options.busyAgainMs ?? BUSY_AGAIN_MS) * 2 ** this.tries)
      }
      ;(this.timer as { unref?: () => void } | null)?.unref?.()
    }
    this.announce(outcome)
    return outcome
  }

  private setLeft(left: FanoteImportLeft[]) {
    this.left = left
    for (const listener of [...this.listeners]) listener()
  }

  private announce({ imported, left, backup }: OldNotesOutcome) {
    const fresh = left.filter((note) => !SILENT.has(note.reason) && !this.announced.has(`${note.path}\0${note.reason}`))
    for (const note of fresh) this.announced.add(`${note.path}\0${note.reason}`)
    if (imported || fresh.length) this.options.onImported?.({ imported, left: fresh, backup })
  }

  /** Files a killed run removed before it could mark them: the sync holds them back, main's import log knows them. */
  private async markKilledRun(host: FanoteImportHostApi, engine: OldNotesEngine) {
    const held = engine.heldLegacyPaths()
    if (!held.length) return
    const answer = await host.removed(held)
    if ('paths' in answer) for (const path of answer.paths) engine.markDeleted(path)
  }
}

/** The last cycle finished, and nothing waits on either side. */
const isCaughtUp = (engine: OldNotesEngine) => {
  const { status, pendingLocal, heldRemote } = engine.getState()
  return status === 'idle' && pendingLocal === 0 && heldRemote === 0
}

const failure = (error: { code: string; message: string }) => Object.assign(new Error(error.message), { code: error.code })

export const oldNotesImporter = new OldNotesImporter()
