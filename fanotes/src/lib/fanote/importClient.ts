// Renderer side of the importer for old-format notes (electron/fanote-import.cjs, docs/FANOTE_FORMAT.md 11.6): decides
// whether this vault may be imported now, brings the sync up to date first, and marks what the importer removed.
// The conversion controller (migrationClient.ts) calls it in place of its own local run and its straggler passes, so
// there is one driver and the two never work on a vault at the same time (main refuses a second run as well).
import type { FanoteImportHostApi, FanoteImportLeft, FanoteImportResult } from '../../types'
import type { FanoteFormatView } from '../sync/api'
import type { SyncEngine } from '../sync/engine'

export type OldNotesEngine = Pick<SyncEngine, 'getState' | 'getSession' | 'syncNow' | 'markDeleted' | 'fanoteFormatState' | 'vaultHasSyncHistory' | 'whileQuiet' | 'heldLegacyPaths' | 'uploadLimitBytes'>

/** What a permission was given for: this vault (the id the sync and main know it by) with this account (null: none). */
export type OldNotesTarget = { vault: string; account: string | null }
export type OldNotesPermission = { allowed: true; synced: boolean; target: OldNotesTarget } | { allowed: false; reason: 'starting' | 'signed-out' | 'account-not-ready' | 'unknown' }

const targetOf = (engine: OldNotesEngine): OldNotesTarget | null => {
  const { vaultId } = engine.getState()
  return vaultId ? { vault: vaultId, account: engine.getSession()?.accountId ?? null } : null
}
/** Still the same vault and account as when `target` was looked at. No waiting: true right now. */
const isTarget = (engine: OldNotesEngine, target: OldNotesTarget) => {
  const now = targetOf(engine)
  return now !== null && now.vault === target.vault && now.account === target.account
}

/** Every device of the account can read `.fanote`: its conversion finished, and the server refuses older apps. */
const accountTakesArchives = (view: FanoteFormatView) => view.state === 'converted'

/**
 * THE condition for importing old-format notes, asked before every batch. Allowed in a vault that never synced, and in
 * one whose account is ready for archives. Never in an account that still has an old device: it could not read the
 * archives and would lose sight of its notes. Not knowing (offline, signed out, sync off) counts as no.
 * Once the server requires `fanote2` from every device, `accountTakesArchives` asks for that instead.
 * The answer holds for the vault and the account in `target` only, and only for the moment: it is asked again right
 * before each batch, while no sync runs, and main refuses a batch for a vault that is no longer open.
 */
export const oldNotesMayBeImported = async (engine: OldNotesEngine): Promise<OldNotesPermission> => {
  const snapshot = engine.getState()
  const target = targetOf(engine)
  if (snapshot.status === 'unavailable' || !target) return { allowed: false, reason: 'starting' }
  if (snapshot.account && snapshot.vaultSync && engine.getSession()) {
    try {
      const ready = accountTakesArchives(await engine.fanoteFormatState())
      if (!isTarget(engine, target)) return { allowed: false, reason: 'unknown' }
      return ready ? { allowed: true, synced: true, target } : { allowed: false, reason: 'account-not-ready' }
    } catch { return { allowed: false, reason: 'unknown' } }
  }
  // Signed out or sync switched off: the vault may still belong to an account with old devices.
  const history = await engine.vaultHasSyncHistory()
  if (!isTarget(engine, target)) return { allowed: false, reason: 'unknown' }
  return history ? { allowed: false, reason: 'signed-out' } : { allowed: true, synced: false, target }
}

export type OldNotesImport = {
  /** Archives that have the path of a removed old file now: an open note is read again. */
  reread: string[]
  imported: number
  /** Of `imported`, old versions that now stand beside their note with "Konflikt" in the name. */
  conflicts: number
  /** Old copies of notes that were archives already: only removed. */
  duplicates: number
  /** Notes whose name changed (`X.pdf` beside `X.md` is now `X (PDF).pdf`): tabs, pins and the like follow. */
  renamed: Array<{ from: string; to: string }>
  /** Notes that stay in the old format until something about them changes. */
  left: FanoteImportLeft[]
  /** Vault path of the folder with the originals. */
  backup: string | null
}
export type OldNotesOutcome = OldNotesImport & {
  /** 'conversion-open': an unfinished conversion or undo of the old kind has to finish first. */
  waiting: 'conversion-open' | 'other-vault' | 'not-allowed' | 'sync' | 'shares' | 'disabled' | null
}

/** How long the questions right before a batch may take. */
const ASK_MS = 10_000
const within = <T, F>(ms: number, answer: Promise<T>, otherwise: F): Promise<T | F> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([answer, new Promise<F>((resolve) => { timer = setTimeout(() => resolve(otherwise), ms) })]).finally(() => clearTimeout(timer))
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
  askMs?: number
}

export class OldNotesImporter {
  private host: FanoteImportHostApi | null = null
  private engine: OldNotesEngine | null = null
  private options: OldNotesImporterOptions = {}
  private running: Promise<OldNotesOutcome> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The loose notes as the last pass left them, when nothing but a change to them can make a difference. */
  private settled: string | null = null
  /** Same-stamp automatic passes continue the bounded sequence; a different stamp starts a new one. Identity is the
   * importer's existing path/size/mtime stamp: same-metadata byte replacements are not distinguished (out of scope). */
  private retryStamp: string | null = null
  /** Passes already used in the current bounded sequence, whether its timer or an automatic hint started them. */
  private tries = 0
  private retrying = false
  private incomplete = new Map<string, number>()
  private readonly announced = new Set<string>()
  private left: FanoteImportLeft[] = []
  /** The vault `left` and `settled` are about. */
  private vault: string | null = null
  private readonly listeners = new Set<() => void>()

  attach(host: FanoteImportHostApi | undefined, engine: OldNotesEngine | null, options: OldNotesImporterOptions = {}) {
    if (this.engine !== engine || this.host !== (host ?? null)) { this.settled = this.retryStamp = null; this.tries = 0 }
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
    const outcome: OldNotesOutcome = { imported: 0, conflicts: 0, duplicates: 0, renamed: [], reread: [], left: [], backup: null, waiting: null }
    const host = this.host
    const engine = this.engine
    if (!host || !engine) return { ...outcome, waiting: 'not-allowed' }
    this.clearTimer()
    const { vaultId } = engine.getState()
    if (vaultId !== this.vault) {
      this.vault = vaultId
      this.settled = null
      this.retryStamp = null
      this.tries = 0
      this.retrying = false
      this.setLeft([])
    }
    const previousTries = this.tries, timerRetry = this.retrying
    this.retrying = false
    // Automatic hints keep their count until pending() proves a different stamp; timer retries tentatively consume one.
    this.tries = explicit ? 0 : timerRetry ? previousTries + 1 : previousTries
    const permission = await oldNotesMayBeImported(engine)
    if (!permission.allowed) return { ...outcome, waiting: 'not-allowed' }
    const { target } = permission
    await this.markKilledRun(host, engine, target)
    const shared = await this.sharedRoots(target)
    if (!shared) {
      // At the start of the app the list is often not there yet, and with the sync off nothing else would ask again soon.
      this.runAgain()
      return { ...outcome, waiting: 'shares' }
    }
    const found = await host.pending({ exclude: shared, vault: target.vault })
    if ('waiting' in found) return { ...outcome, waiting: found.waiting }
    if ('error' in found) throw failure(found.error)
    const sameRetry = !explicit && this.retryStamp !== null && found.stamp === this.retryStamp
    const continuing = sameRetry || (!explicit && timerRetry && this.retryStamp === null)
    if (continuing) {
      // An exhausted same-stamp hint must not run again (its rollback could hint forever); unfinished conversions still settle.
      if (previousTries >= TRIES && !found.unfinished) {
        this.tries = previousTries
        return { ...outcome, left: this.left }
      }
      this.tries = previousTries + 1
    } else {
      this.tries = 0
      this.retryStamp = null
    }
    if (!found.unfinished && (!found.notes || (!explicit && found.stamp === this.settled))) {
      if (!found.notes) this.setLeft([])
      return { ...outcome, left: this.left }
    }
    if (permission.synced) {
      // Right before, not some time before: archives other devices uploaded and whole note families are here first.
      await engine.syncNow('manual')
      if (!isCaughtUp(engine)) return { ...outcome, waiting: 'sync' }
    }
    const maxArchiveBytes = permission.synced ? await engine.uploadLimitBytes() : 0
    for (;;) {
      let result: FanoteImportResult | null = null
      let problem: Error | null = null
      await engine.whileQuiet(async () => {
        // Asked here and not before: waiting for the sync can take long, and meanwhile the user can open another vault,
        // sign in to another account, convert this one back or share a note.
        // The sync stands still meanwhile, so a server that does not answer soon counts as "not known".
        const [now, roots] = await within(this.options.askMs ?? ASK_MS, Promise.all([oldNotesMayBeImported(engine), this.sharedRoots(target)]), [null, null])
        if (!now) { outcome.waiting = 'shares'; return }
        if (!now.allowed || now.synced !== permission.synced || !isTarget(engine, target)) { outcome.waiting = 'not-allowed'; return }
        if (!roots) { outcome.waiting = 'shares'; return }
        // A file the sync could not transfer (listed there with its reason): the note it belongs to or is shown in waits.
        const exclude = [...roots, ...(now.synced ? engine.getState().failed.map(({ path }) => path.replace(/(\.story)\/.*$/iu, '$1')) : [])]
        const answer = await host.run({ exclude, vault: target.vault, synced: now.synced, maxArchiveBytes, explicit, limit: BATCH })
        if ('waiting' in answer) { outcome.waiting = answer.waiting; return }
        result = 'error' in answer ? answer.partial ?? null : answer
        if ('error' in answer) problem = failure(answer.error)
        // Before the next cycle, or the sync takes them for vanished and downloads them again.
        // Not when another vault was opened meanwhile: its files can have the same names. Main's import log keeps them.
        if (!isTarget(engine, target)) return
        for (const path of result?.removedPaths ?? []) engine.markDeleted(path)
        outcome.renamed.push(...result?.renamed ?? [])
        outcome.reread.push(...result?.reread ?? [])
      })
      const done = result as FanoteImportResult | null
      if (done) {
        outcome.imported += done.imported
        outcome.conflicts += done.conflicts
        outcome.duplicates += done.duplicates
        outcome.backup = done.backup ?? outcome.backup
        outcome.left = done.left
      }
      if (problem) {
        this.announce(outcome, isTarget(engine, target))
        throw problem
      }
      if (!done?.more) break
    }
    if (!outcome.waiting && isTarget(engine, target)) {
      this.incomplete = new Map(outcome.left.filter((note) => note.reason === 'incomplete').map((note) => [note.path, (this.incomplete.get(note.path) ?? 0) + 1]))
      const passes = (note: FanoteImportLeft) => PASSING.has(note.reason) || (note.reason === 'incomplete' && this.incomplete.get(note.path)! < INCOMPLETE_TRIES)
      const passing = outcome.left.some(passes)
      outcome.left = outcome.left.filter((note) => !passes(note) && !SILENT.has(note.reason))
      this.setLeft(outcome.left)
      const after = await host.pending({ exclude: shared, vault: target.vault })
      this.retryStamp = passing && 'stamp' in after ? after.stamp : null
      this.settled = !passing && 'stamp' in after ? after.stamp : null
      if (passing) this.runAgain()
    } else if (outcome.waiting === 'shares') this.runAgain()
    this.announce(outcome, isTarget(engine, target))
    return outcome
  }

  /** Another pass after 16 s, 32 s, ..., a few times in a row. */
  private runAgain() {
    this.clearTimer()
    if (this.tries >= TRIES) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.retrying = this.running === null
      void this.run().catch(() => undefined)
    }, (this.options.busyAgainMs ?? BUSY_AGAIN_MS) * 2 ** this.tries)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private setLeft(left: FanoteImportLeft[]) {
    this.left = left
    for (const listener of [...this.listeners]) listener()
  }

  /** Asked whenever somebody is signed in, also with the sync off: a note can be shared without it. Null: not known. */
  private async sharedRoots(target: OldNotesTarget): Promise<string[] | null> {
    if (target.account === null) return []
    try { return await this.options.sharedRoots?.() ?? null } catch { return null }
  }

  private announce({ left, ...done }: OldNotesOutcome, sameVault: boolean) {
    // Paths of a vault that was closed meanwhile would be looked up in the one that is open now: only the counts remain.
    if (!sameVault) {
      if (done.imported || done.duplicates) this.options.onImported?.({ ...done, conflicts: 0, renamed: [], reread: [], left: [], backup: null })
      return
    }
    // An empty note is nothing to look at, and another device may know where handwriting belongs: Settings names them.
    const fresh = left.filter((note) => !SILENT.has(note.reason) && note.reason !== 'empty' && note.reason !== 'unclear' && !this.announced.has(`${note.path}\0${note.reason}`))
    for (const note of fresh) this.announced.add(`${note.path}\0${note.reason}`)
    if (done.imported || done.duplicates || fresh.length) this.options.onImported?.({ ...done, left: fresh })
  }

  /** Files a killed run removed before it could mark them: the sync holds them back, main's import log knows them. */
  private async markKilledRun(host: FanoteImportHostApi, engine: OldNotesEngine, target: OldNotesTarget) {
    const held = engine.heldLegacyPaths()
    if (!held.length) return
    const answer = await host.removed(held, target.vault)
    if ('paths' in answer && isTarget(engine, target)) for (const path of answer.paths) engine.markDeleted(path)
  }
}

/** The last cycle finished, and nothing waits on either side. */
const isCaughtUp = (engine: OldNotesEngine) => {
  const { status, pendingLocal, heldRemote } = engine.getState()
  return status === 'idle' && pendingLocal === 0 && heldRemote === 0
}

const failure = (error: { code: string; message: string }) => Object.assign(new Error(error.message), { code: error.code })

export const oldNotesImporter = new OldNotesImporter()
