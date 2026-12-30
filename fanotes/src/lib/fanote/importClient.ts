// Renderer side of the importer for old-format notes (electron/fanote-import.cjs, docs/FANOTE_FORMAT.md 11.6): decides
// whether this vault may be imported now, brings the sync up to date first, and marks what the importer removed.
// The conversion controller (migrationClient.ts) calls it in place of its own local run and its straggler passes, so
// there is one driver and the two never work on a vault at the same time (main refuses a second run as well).
import type { FanoteImportHostApi, FanoteImportLeft, FanoteImportResult } from '../../types'
import type { FanoteFormatView } from '../sync/api'
import type { SyncEngine } from '../sync/engine'
import { pdfOfSidePages } from './importNotice'
import { freeLooseListNames, uniteVaultLists } from './looseLists'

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
  /**
   * True when this target's physical work is still deferred: the caller must retain its hint and schedule a bounded
   * later trigger. In particular, waiting:null never means success when cooldown, unfinished work, or retryable
   * leftovers suppressed the attempt. other-vault is false for the old target; identity invalidation hands off instead.
   */
  retry: boolean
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
const RETRY_COOLDOWN_MS = 10 * 60_000
type RetrySequence = { key: string; stamp: string | null; tries: number; exhaustedAt: number | null }
const keyOf = (target: OldNotesTarget) => JSON.stringify([target.vault, target.account])
/** Never shown either: the drive is away, or the user wants it so. Trying again changes nothing. */
const SILENT = new Set([...PASSING, 'offline', 'converted-back'])
/** A PDF without its end may still be copied, and a share answers again: tried a few times before it is shown as a note that stays. */
const LATER = new Set(['incomplete', 'unreadable', 'failed'])
const LATER_TRIES = 4
const BATCH = 50
const BUSY_AGAIN_MS = 16_000

export type OldNotesImporterOptions = {
  sharedRoots?: () => Promise<string[] | null>
  /** Called once per import that did something, or that found notes which cannot be imported (each note once). */
  onImported?: (result: OldNotesImport) => void
  /** Other handwriting files than before stand in the file list as pages of their own. */
  onLooseInk?: () => void
  busyAgainMs?: number
  askMs?: number
  /** How long an exhausted unchanged sequence suppresses automatic hints (default: the ten-minute sweep). */
  retryCooldownMs?: number
  /** Clock for deterministic cooldown tests; defaults to Date.now. */
  now?: () => number
}

export class OldNotesImporter {
  private host: FanoteImportHostApi | null = null
  private engine: OldNotesEngine | null = null
  private options: OldNotesImporterOptions = {}
  private running: Promise<OldNotesOutcome> | null = null
  /** One automatic follow-up when a hint arrived while a pass was running; the pre-pass bound still applies. */
  private again = false
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Pre-pass stamp of the last pass that found nothing retryable; arrivals during a pass therefore remain visible. */
  private settled: string | null = null
  /** Pre-pass identity of the current bounded sequence. Path/size/mtime cannot distinguish same-metadata byte edits. */
  private sequence: RetrySequence | null = null
  /** A dedicated physical addition whose null-stamp reset has not met an actionable successful scan yet. */
  private physicalArrivalKey: string | null = null
  /** Independent budgets per vault and account: switching accounts cannot inherit or reset another account's bound. */
  private readonly sequences = new Map<string, RetrySequence>()
  /** How often each of the `LATER` notes was looked at in a row. */
  private looks = new Map<string, number>()
  private readonly announced = new Set<string>()
  private left: FanoteImportLeft[] = []
  /** Vault and account that `left`, `settled`, and `sequence` belong to. */
  private targetKey: string | null = null
  private readonly listeners = new Set<() => void>()

  attach(host: FanoteImportHostApi | undefined, engine: OldNotesEngine | null, options: OldNotesImporterOptions = {}) {
    if (this.engine !== engine || this.host !== (host ?? null)) {
      this.settled = null
      this.sequence = null
      this.physicalArrivalKey = null
      this.sequences.clear()
      this.targetKey = null
      this.again = false
      this.clearTimer()
    }
    this.host = host ?? null
    this.engine = engine
    this.options = options
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The notes that stay in the old format, for Settings. */
  getLeft = () => this.left

  get available() { return Boolean(this.host && this.engine) }

  /**
   * Records the dedicated physical added-only hint, never an ordinary note save or an importer callback. The reset is
   * deliberately deferred until an actionable successful pending() scan: an unknown internal page or a permission
   * error cannot clear a budget. Own rollbacks follow host.run, which always has a committed non-null stamp, so they
   * cannot use this null-stamp reset.
   */
  physicalHint() {
    if (!this.engine) return
    const target = targetOf(this.engine)
    if (!target) return
    const key = keyOf(target)
    this.useTarget(key)
    if (this.sequenceFor(key).stamp === null) this.physicalArrivalKey = key
  }

  private takePhysicalArrival(key: string) {
    const arrived = this.physicalArrivalKey === key
    if (arrived) this.physicalArrivalKey = null
    return arrived
  }

  /** One pass over the vault. Passes never overlap: a second caller gets the result of the one that runs. */
  run(explicit = false): Promise<OldNotesOutcome> {
    // The user's own request is never answered with the result of an automatic pass that skips some notes.
    if (explicit && this.running) return this.running.catch(() => undefined).then(() => this.run(true))
    if (this.running) {
      this.again = true
      // This caller's own hint still has a follow-up, even when the running pass looks definitive or that follow-up
      // is itself suppressed. Returning the current waiting:null outcome here would incorrectly clear the new hint.
      return this.running.then((outcome) => ({ ...outcome, retry: true }))
    }
    this.running = this.pass(explicit).finally(() => {
      this.running = null
      if (!this.again) return
      this.again = false
      void Promise.resolve().then(() => this.run()).catch(() => undefined)
    })
    return this.running
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private now() { return this.options.now?.() ?? Date.now() }

  private useTarget(key: string | null) {
    if (this.targetKey === key) return
    this.targetKey = key
    this.settled = null
    this.physicalArrivalKey = null // a hint never follows an account/vault change to another target
    if (key === null) this.sequences.clear()
    this.sequence = key === null ? null : this.sequences.get(key) ?? null
    this.again = false
    this.setLeft([])
  }

  private sequenceFor(key: string): RetrySequence {
    let sequence = this.sequences.get(key)
    if (!sequence) {
      sequence = { key, stamp: null, tries: 0, exhaustedAt: null }
      this.sequences.set(key, sequence)
    }
    this.sequence = sequence
    return sequence
  }

  private resetSequence(key: string | null) {
    if (key === null) this.sequences.clear()
    else this.sequences.delete(key)
    if (this.targetKey === key) this.sequence = null
    this.settled = null
  }

  private cooling(sequence: RetrySequence) {
    const cooldown = this.options.retryCooldownMs ?? RETRY_COOLDOWN_MS
    return sequence.tries > TRIES && sequence.exhaustedAt !== null && this.now() - sequence.exhaustedAt < cooldown
  }

  /** Consume one real attempt. The timestamp is set only by the sixth attempt, never by suppressed hints. */
  private consume(sequence: RetrySequence) {
    if (sequence.tries > TRIES) {
      if (this.cooling(sequence)) return false
      sequence.tries = 0
      sequence.exhaustedAt = null
    }
    sequence.tries += 1
    if (sequence.tries > TRIES) sequence.exhaustedAt = this.now()
    return true
  }

  /** Every permission/share exit consumes the same bound, so hints cannot rearm timers without spending attempts. */
  private earlyExit(key: string) {
    return this.consume(this.sequenceFor(key))
  }

  /**
   * Reconcile budget identity before any work. Changed non-null stamps bypass budget/cooldown. A dedicated physical
   * arrival can reset a null sequence, but an ordinary recovery scan cannot. The stamp is committed separately only
   * after consume() proves that a real attempt will run; suppressed and no-op scans must not invent an identity.
   */
  private reconcile(key: string, stamp: string, explicit: boolean, physicalArrival: boolean) {
    const sequence = this.sequenceFor(key)
    const arrivalReset = physicalArrival && sequence.stamp === null
    if (explicit || arrivalReset || (sequence.stamp !== null && sequence.stamp !== stamp)) {
      sequence.tries = 0
      sequence.exhaustedAt = null
      if (arrivalReset) this.settled = null
    }
    return sequence
  }

  private async pass(explicit: boolean): Promise<OldNotesOutcome> {
    const outcome: OldNotesOutcome = { imported: 0, conflicts: 0, duplicates: 0, renamed: [], reread: [], left: [], backup: null, waiting: null, retry: false }
    const host = this.host
    const engine = this.engine
    if (!host || !engine) return { ...outcome, waiting: 'not-allowed', retry: true }
    this.clearTimer()
    const tentative = targetOf(engine)
    const tentativeKey = tentative ? keyOf(tentative) : null
    this.useTarget(tentativeKey)
    if (explicit) this.resetSequence(this.targetKey)
    const permission = await oldNotesMayBeImported(engine)
    if (!permission.allowed) {
      const current = targetOf(engine)
      const currentKey = current ? keyOf(current) : null
      // A refusal that began under another vault/account must not spend or reset the new identity's budget.
      if (currentKey !== null && currentKey === tentativeKey) {
        if (explicit) this.resetSequence(currentKey)
        this.earlyExit(currentKey)
      }
      return { ...outcome, waiting: 'not-allowed', retry: true }
    }
    const { target } = permission
    const key = keyOf(target)
    this.useTarget(key)
    if (explicit) this.resetSequence(key)
    await this.markKilledRun(host, engine, target)
    const shared = await this.sharedRoots(target)
    if (!shared) {
      if (this.earlyExit(key)) this.runAgain()
      return { ...outcome, waiting: 'shares', retry: true }
    }
    const found = await host.pending({ exclude: shared, vault: target.vault })
    if ('waiting' in found || 'error' in found) {
      // Pending failures have the previous pre-pass identity too; they cannot reset the bound by returning early.
      if (!this.consume(this.sequenceFor(key))) return { ...outcome, left: this.left, retry: true }
      if ('waiting' in found) return { ...outcome, waiting: found.waiting, retry: found.waiting !== 'other-vault' }
      throw failure(found.error)
    }
    // Consume the one-shot physical hint on every successful scan, but let only actionable work use its null reset.
    const physicalArrival = this.takePhysicalArrival(key) && Boolean(found.unfinished || found.notes)
    const sequence = this.reconcile(key, found.stamp, explicit, physicalArrival)
    if (!found.unfinished && (!found.notes || (!explicit && found.stamp === this.settled))) {
      if (!found.notes) { this.settled = found.stamp; this.setLeft([]) }
      return { ...outcome, left: this.left }
    }
    // Unfinished, errors, and waiting answers all consume the same bounded pre-pass sequence.
    if (!this.consume(sequence)) return { ...outcome, left: this.left, retry: true }
    // Every host.run/rollback now has a successful non-null pre-pass identity; suppressed scans never commit one.
    sequence.stamp = found.stamp
    if (permission.synced) {
      // Right before, not some time before: archives other devices uploaded and whole note families are here first.
      await engine.syncNow('manual')
      if (!isCaughtUp(engine)) return { ...outcome, waiting: 'sync', retry: true }
    }
    await freeLooseListNames()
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
        // An old task list or calendar beside its archive goes into it first: the import would make a separate copy of it.
        const united = await uniteVaultLists()
        if (!isTarget(engine, target)) return
        for (const path of united.removed) engine.markDeleted(path)
        // A file the sync could not transfer (listed there with its reason): the note it belongs to or is shown in waits.
        const exclude = [...roots, ...(now.synced ? engine.getState().failed.map(({ path }) => path.replace(/(\.story)\/.*$/iu, '$1')) : [])]
        const answer = await host.run({ exclude, vault: target.vault, synced: now.synced, maxArchiveBytes, explicit, limit: BATCH, listCopies: united.copies })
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
    let retryable = false
    if (!outcome.waiting && isTarget(engine, target)) {
      const lookOf = ({ path, reason }: FanoteImportLeft) => `${path}\0${reason}`
      this.looks = new Map(outcome.left.filter((note) => LATER.has(note.reason)).map((note) => [lookOf(note), (this.looks.get(lookOf(note)) ?? 0) + 1]))
      const passes = (note: FanoteImportLeft) => PASSING.has(note.reason) || (LATER.has(note.reason) && this.looks.get(lookOf(note))! < LATER_TRIES)
      const passing = outcome.left.some(passes)
      retryable = passing || found.unfinished
      outcome.left = outcome.left.filter((note) => !passes(note) && !SILENT.has(note.reason))
      this.setLeft(outcome.left)
      // Only the pre-pass stamp is used here: a file arriving during this pass must differ on the next pass.
      // A file does not change when its drive answers again: the sweep tries once more.
      this.settled = retryable || outcome.left.some((note) => note.reason === 'unreadable' || note.reason === 'failed') ? null : found.stamp
      if (retryable) this.runAgain()
    } else if (outcome.waiting === 'shares') this.runAgain()
    outcome.retry = outcome.waiting ? outcome.waiting !== 'other-vault' : retryable
    this.announce(outcome, isTarget(engine, target))
    return outcome
  }

  /** Another pass after 16 s, 32 s, ..., a few times in a row. */
  private runAgain() {
    this.clearTimer()
    const tries = this.sequence?.tries ?? 0
    if (tries > TRIES) return // the sweep or a later hint can start one sequence after the cooldown
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run().catch(() => undefined)
    }, (this.options.busyAgainMs ?? BUSY_AGAIN_MS) * 2 ** Math.max(0, tries - 1))
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private setLeft(left: FanoteImportLeft[]) {
    const ink = (notes: FanoteImportLeft[]) => notes.filter((note) => note.reason === 'unclear' && !pdfOfSidePages(note.path)).map((note) => note.path).sort().join('\0')
    const moved = ink(this.left) !== ink(left)
    this.left = left
    for (const listener of [...this.listeners]) listener()
    if (moved) this.options.onLooseInk?.()
  }

  /** Asked whenever somebody is signed in, also with the sync off: a note can be shared without it. Null: not known. */
  private async sharedRoots(target: OldNotesTarget): Promise<string[] | null> {
    if (target.account === null) return []
    try { return await this.options.sharedRoots?.() ?? null } catch { return null }
  }

  private announce({ left, retry, ...done }: OldNotesOutcome, sameVault: boolean) {
    void retry // controller metadata is not part of the user-facing OldNotesImport notice
    // Paths of a vault that was closed meanwhile would be looked up in the one that is open now: only the counts remain.
    if (!sameVault) {
      if (done.imported || done.duplicates) this.options.onImported?.({ ...done, conflicts: 0, renamed: [], reread: [], left: [], backup: null })
      return
    }
    // An empty note is nothing to look at, and another device may know where handwriting belongs: Settings names them. Side pages
    // are in no list anybody sees, so they are said here too.
    const fresh = left.filter((note) => !SILENT.has(note.reason) && note.reason !== 'empty' && note.reason !== 'same-name' && (note.reason !== 'unclear' || pdfOfSidePages(note.path)) && !this.announced.has(`${note.path}\0${note.reason}`))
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
