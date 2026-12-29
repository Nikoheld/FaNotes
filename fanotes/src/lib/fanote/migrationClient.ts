// Renderer side of the .fanote conversion (docs/FANOTE_FORMAT.md 11, server steps in FANOTE-SERVER-API.md).
// The files are converted in the main process (electron/fanote-convert.cjs) in batches of 50; this controller decides
// when that may start and drives the sync between batches:
//   - local vault (no account ever, cloud sync never on): convert on the first start with the flag on, no server;
//   - a vault that ever synced: only with a session and cloud sync on (never "as local", review 1 blocker 8), after
//     a full sync cycle, when the server says every live device can read .fanote: shares, free space and sizes are
//     checked first, then claim, batches with progress/lease renewal and a sync cycle after every batch, then
//     `done`. Any failure after the claim releases it.
// Every batch runs while no sync cycle does, and the legacy files it removed are marked deleted before the next cycle
// (otherwise sync takes them for vanished and downloads them again). Shared notes stay legacy (excluded).
// Everything is idempotent: a stopped or crashed run is continued by the next start (main resumes from its journal).
import { freeLooseListNames, uniteVaultLists } from './looseLists'
import { managedKindOfPath } from '../sync/managedMerge'
import type { FanoteBackupInfo, FanoteBatchResult, FanoteConvertError, FanoteConvertHostApi, FanoteConvertStatus, FanoteNewNotePolicy, FanoteRevertResult, FanoteRunOptions } from '../../types'
import { SyncApiError, type FanoteBlockingDevice, type FanoteFormatView, type FanoteStep } from '../sync/api'
import type { SyncEngine } from '../sync/engine'
import type { OldNotesImporter, OldNotesOutcome } from './importClient'

export type FanoteMigrationPhase = 'off' | 'idle' | 'checking' | 'waiting-devices' | 'converting' | 'reverting' | 'finished' | 'error'

export type FanoteMigrationUiState = {
  phase: FanoteMigrationPhase
  /** The vault is converted without a server (it never synced with an account). */
  local: boolean
  progress: { done: number; total: number } | null
  /** Devices that stop the conversion (409 not-ready): "Aktualisieren oder abmelden". */
  blocking: FanoteBlockingDevice[]
  message: string | null
  /** `finished`, but old notes were refused or have to wait: they are tried again. */
  deferred: boolean
  /** Notes the finished undo left out because their folder was not there. */
  leftOut: number
  status: FanoteConvertStatus | null
  server: FanoteFormatView | null
  backups: FanoteBackupInfo[]
}

/** What the controller needs from the sync engine (the app's `syncEngine`; tests pass their own). */
export type FanoteMigrationEngine = Pick<SyncEngine, 'getState' | 'getSession' | 'syncNow' | 'markDeleted' | 'fanoteFormatState' | 'fanoteFormatStep' | 'vaultHasSyncHistory' | 'whileQuiet' | 'heldLegacyPaths' | 'uploadLimitBytes'>

export type FanoteMigrationOptions = {
  /** The vault paths in a share, fresh from the server; null when not known for sure (the conversion then waits). */
  sharedRoots?: () => Promise<string[] | null>
  /** The notes open now, in every column and window: handwriting that lies beside its note is not taken from under the pen. */
  openNotes?: () => string[]
  /** Milliseconds between batches when notes are open (tests shorten it). */
  busyWaitMs?: number
  /** When a device that lost the lease looks again (another device converts or converts back). */
  recheckMs?: number
  /** Milliseconds to wait after legacy files arrived before they are converted in place (default 8 s; tests shorten it). */
  stragglerDelayMs?: number
  /** Milliseconds between sweeps for legacy files created here by something else (default 10 min; 0 turns it off). */
  sweepMs?: number
  /** First retained-hint retry delay; consecutive transient refusals back off exponentially (default: the straggler delay). */
  retryMs?: number
  /**
   * A straggler pass converted something that was new (never called for a pass that found nothing). `from` names the
   * other devices whose files arrived since the last pass, when known.
   */
  onStragglers?: (info: { converted: number; from: string[] }) => void
  /**
   * Takes over what needs no leader: a vault without an account, and old files in a converted account. It reports by
   * itself. Not used while a conversion or an undo of this controller is unfinished: that one is finished here.
   */
  importer?: OldNotesImporter
}

const STRAGGLER_DELAY_MS = 8_000
const SWEEP_MS = 10 * 60_000
const ARCHIVE_HINT_SPACING_MS = 60_000
/** A file a pass can convert: a legacy note file (never `.fanote`, never the app's own `.fanotes/` data). */
export const isLegacyNotePath = (path: string) => !path.startsWith('.fanotes/') && (/\.(?:md|markdown|famd|pdf)$/iu.test(path) || /\.story\//iu.test(path))

const BATCH = 50
const BUSY_RETRIES = 3
const BUSY_WAIT_MS = 10_000
const RECHECK_MS = 15 * 60_000
const FAILURE_PAUSE_MS = 10 * 60_000
/** Refusals that can clear without another physical arrival. Other-vault is handled by the vault-generation reset. */
const transientImportWaiting = (waiting: OldNotesOutcome['waiting']) => waiting === 'not-allowed' || waiting === 'sync' || waiting === 'shares' || waiting === 'disabled'
/** Explicit importer metadata wins over waiting:null; the waiting fallback keeps older callers/mocks unambiguous. */
const importOutcomeRetry = (outcome: OldNotesOutcome) => outcome.retry === true || transientImportWaiting(outcome.waiting) || outcome.waiting === 'conversion-open'
type MigrationAttachment = { readonly key: string }

const isError = <T extends object>(value: T | FanoteConvertError): value is FanoteConvertError => Boolean((value as FanoteConvertError).error)
const unwrap = <T extends object>(value: T | FanoteConvertError): T => {
  if (isError(value)) throw Object.assign(new Error(value.error.message), { code: value.error.code, needed: value.error.needed, free: value.error.free })
  return value
}
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

export const SYNC_HISTORY_MESSAGE = 'Diese Notizen wurden mit einem Konto synchronisiert. Melde dich an und schalte den Sync ein, um sie umzuwandeln.'
const SHARES_UNKNOWN_MESSAGE = 'Die Freigaben konnten nicht geladen werden. Die Umwandlung wartet, damit geteilte Notizen im alten Format bleiben.'
export const REVERTED_MESSAGE = 'Die Umwandlung wurde rückgängig gemacht. Sie startet erst wieder, wenn du das neue Format einschaltest oder „Erneut prüfen“ wählst.'
/** How often the new-note policy asks the server for the account's state (it also follows every run and undo). */
const POLICY_MAX_AGE_MS = 60_000

/** What an undo says about folders that are not there: a folder in one of them says nothing more, and three names are enough. */
export const foldersAwayMessage = (all: string[]) => {
  const folders = [...new Set(all)].filter((folder, _index, each) => !each.some((other) => folder.startsWith(`${other}/`)))
  const [first, second, third] = folders
  if (folders.length === 1) return `Der Ordner „${first}“ ist gerade nicht da. Liegt er auf einem anderen Laufwerk, dieses verbinden und es noch einmal versuchen. Wurde er gelöscht oder umbenannt, es einfach noch einmal versuchen: Seine Notizen werden dann ausgelassen.`
  if (folders.length === 2) return `Die Ordner „${first}“ und „${second}“ sind gerade nicht da. Liegen sie auf einem anderen Laufwerk, dieses verbinden und es noch einmal versuchen. Wurden sie gelöscht oder umbenannt, es einfach noch einmal versuchen: Ihre Notizen werden dann ausgelassen.`
  if (folders.length === 3) return `Die Ordner „${first}“, „${second}“ und „${third}“ sind gerade nicht da. Liegen sie auf einem anderen Laufwerk, dieses verbinden und es noch einmal versuchen. Wurden sie gelöscht oder umbenannt, es einfach noch einmal versuchen: Ihre Notizen werden dann ausgelassen.`
  if (folders.length === 4) return `Die Ordner „${first}“, „${second}“, „${third}“ und 1 weiterer sind gerade nicht da. Liegen sie auf einem anderen Laufwerk, dieses verbinden und es noch einmal versuchen. Wurden sie gelöscht oder umbenannt, es einfach noch einmal versuchen: Ihre Notizen werden dann ausgelassen.`
  return `Die Ordner „${first}“, „${second}“, „${third}“ und ${folders.length - 3} weitere sind gerade nicht da. Liegen sie auf einem anderen Laufwerk, dieses verbinden und es noch einmal versuchen. Wurden sie gelöscht oder umbenannt, es einfach noch einmal versuchen: Ihre Notizen werden dann ausgelassen.`
}

export class FanoteMigrationController {
  private state: FanoteMigrationUiState = { phase: 'off', local: true, progress: null, blocking: [], message: null, deferred: false, leftOut: 0, status: null, server: null, backups: [] }
  private readonly listeners = new Set<() => void>()
  private host: FanoteConvertHostApi | null = null
  private engine: FanoteMigrationEngine | null = null
  private options: FanoteMigrationOptions = {}
  private running = false
  /** One coalesced eligible maybeStart() request that met a running start and must hand off afterward. */
  private startWanted = false
  private enabled = false
  private lastFailureAt = 0
  /**
   * The user's open request (turned the flag on, "Erneut prüfen"): notes converted back or given up are included. Only
   * retry() and userTurnedOn() set it, each to a new symbol, so that a completed start clears the request it served and
   * never a newer one. An undo or a change of the vault/account drops it.
   */
  private explicit: symbol | null = null
  /** The request that the running start serves: the one it began with, or a newer one it still took in. */
  private explicitServed: symbol | null = null
  private recheckTimer: ReturnType<typeof setTimeout> | null = null
  private stragglerTimer: ReturnType<typeof setTimeout> | null = null
  private sweepTimer: ReturnType<typeof setTimeout> | null = null
  private stragglerBusy = false
  /** An arrival hint whose pass has not finished; unlike a one-shot timer, this survives busy/unfinished states. */
  private stragglerPending = false
  /** Identifies the newest hint, so an older pass cannot clear an arrival that happened while it ran. */
  private stragglerGeneration = 0
  /** Vault AND account (including null) whose hints are retained. Replacing this object invalidates every old pass. */
  private attached: MigrationAttachment | null = null
  /** Consecutive transient completions. New hint generations keep this backoff; definitive passes and identity changes reset it. */
  private stragglerRetries = 0
  private lastPassAt = 0
  private stragglerDueAt = 0
  /** Devices whose legacy files arrived since the last straggler pass. */
  private arrivedFrom = new Set<string>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.state

  private set(patch: Partial<FanoteMigrationUiState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  private identityOf(engine: FanoteMigrationEngine | null) {
    return JSON.stringify([engine?.getState().vaultId ?? null, engine?.getSession()?.accountId ?? null])
  }

  /** Drops what belongs to the vault/account until now: the user's open request and the arrival hints. */
  private resetIdentity() {
    this.explicit = null
    this.leftOut = 0
    if (this.state.leftOut) this.set({ leftOut: 0 })
    this.stragglerPending = false
    this.stragglerGeneration += 1 // an older pass must not recreate the cleared hint
    this.stragglerRetries = 0
    this.arrivedFrom.clear()
    if (this.stragglerTimer !== null) clearTimeout(this.stragglerTimer)
    this.stragglerTimer = null
  }

  /** Reject an old vault/account event even before the React attach effect has run. */
  private reidentify() {
    if (!this.attached) return false
    const key = this.identityOf(this.engine)
    if (this.attached.key === key) return false
    this.attached = { key }
    this.resetIdentity()
    return true
  }

  /** Check the live engine identity as well as the token; an old completion invalidates itself even before App attach. */
  private attachmentCurrent(attachment: MigrationAttachment | null) {
    return !this.reidentify() && this.attached === attachment
  }

  /** Desktop only: `host` is `window.fanotes.fanoteConvert`. The flag decides whether anything is converted. */
  attach(host: FanoteConvertHostApi | undefined, engine: FanoteMigrationEngine | null, enabled: boolean, options: FanoteMigrationOptions = {}) {
    // Turning on here is not a user request: the app attaches with its defaults and again with the saved settings, and
    // a default may be on. Only `userTurnedOn()` (the Settings toggle) converts notes converted back before.
    const key = this.identityOf(engine)
    if (host && this.attached?.key !== key) {
      this.attached = { key }
      this.resetIdentity()
    }
    this.host = host ?? null
    this.engine = engine
    this.enabled = enabled
    this.options = options
    if (!this.host) {
      this.attached = null // invalidate old passes even if the same vault/account is attached again later
      this.startWanted = false
      this.set({ phase: 'off' })
      this.resetIdentity()
      this.clearSweep()
      return
    }
    if (!enabled && !this.running) this.set({ phase: 'off' })
    this.scheduleSweep()
    void this.refresh()
  }

  /**
   * Legacy note files that arrive from another device (an older client, a device with the format off) or that something
   * else wrote here are converted in place a few seconds later, silently: nothing is shown unless something was converted.
   * Without this they waited for the next app start, and every start converted (and announced) them again.
   * `importHint` reports a physical first addition: existing-file changes/autosaves do not set it; creation can set it once.
   */
  noteApplied(change: { written: readonly string[]; removed?: readonly string[]; from?: readonly string[]; importHint?: boolean }) {
    if (this.reidentify()) return // an event from the old identity must not hint or run under the new one
    // Only the main process's physical added-only path may reset null-stamp arrival identity. Recording it even while
    // disabled lets re-enabling/start consume a genuine arrival; ordinary noteApplied/autosave notifications never do.
    if (change.importHint === true) this.options.importer?.physicalHint?.()
    if (!this.host || !(this.enabled || this.state.status?.enabled)) return
    const legacy = change.importHint === true || change.written.some(isLegacyNotePath)
    // A converted note arriving can meet a legacy file edited here (the other device deleted its old name): that file
    // is merged into the archive by the next pass. Archives are frequent, so these hints are spaced out.
    const archive = !legacy && change.written.some((path) => /\.fanote$/iu.test(path))
    if (!legacy && !archive) return
    let delay = this.options.stragglerDelayMs ?? STRAGGLER_DELAY_MS
    const spacing = archive ? ARCHIVE_HINT_SPACING_MS - (Date.now() - this.lastPassAt) : 0
    if (spacing > 0) {
      // Not the task list or the calendar: an old file beside it hides its entries until the pass has put them together.
      if (!change.written.some((path) => managedKindOfPath(path) !== null)) return
      delay = Math.max(delay, spacing)
      if (this.stragglerTimer !== null && this.stragglerDueAt <= Date.now() + delay) return // the pass that is due sees it
    }
    for (const name of legacy ? change.from ?? [] : []) this.arrivedFrom.add(name)
    this.stragglerGeneration += 1
    this.stragglerPending = true
    this.scheduleStragglerPass(delay)
  }

  private scheduleStragglerPass(delayMs: number) {
    if (this.stragglerTimer !== null) clearTimeout(this.stragglerTimer)
    this.stragglerDueAt = Date.now() + delayMs
    this.stragglerTimer = setTimeout(() => {
      this.stragglerTimer = null
      void this.stragglerPass()
    }, delayMs)
  }

  private flushStragglerPass() {
    if (!this.stragglerPending || this.running || this.stragglerBusy || this.state.phase !== 'finished') return
    this.scheduleStragglerPass(0)
  }

  /**
   * Keep a concrete later trigger without an immediate spin. Same-generation refusals apply capped exponential
   * backoff. An older pass finishing after a newer hint leaves that generation responsive at the base straggler delay
   * and does not increment its count; the newer pass applies the retained backoff if it refuses too.
   */
  private deferStragglerPass(transient = false, generation = this.stragglerGeneration) {
    if (!this.stragglerPending || (this.stragglerTimer !== null && !transient)) return
    let delay: number
    if (transient) {
      const configured = this.options.retryMs ?? this.options.stragglerDelayMs ?? STRAGGLER_DELAY_MS
      const base = configured > 0 ? configured : STRAGGLER_DELAY_MS
      const sweep = this.options.sweepMs ?? SWEEP_MS
      const cap = Math.max(base, sweep > 0 ? sweep : SWEEP_MS)
      if (generation !== this.stragglerGeneration) {
        const straggler = this.options.stragglerDelayMs ?? STRAGGLER_DELAY_MS
        delay = straggler > 0 ? straggler : STRAGGLER_DELAY_MS
      } else {
        delay = Math.min(cap, base * 2 ** Math.min(this.stragglerRetries, 30))
        this.stragglerRetries += 1
      }
    } else {
      delay = this.options.retryMs ?? this.options.sweepMs ?? SWEEP_MS
    }
    this.scheduleStragglerPass(delay > 0 ? delay : SWEEP_MS)
    ;(this.stragglerTimer as { unref?: () => void } | null)?.unref?.()
  }

  private scheduleSweep() {
    this.clearSweep()
    const every = this.options.sweepMs ?? SWEEP_MS
    if (!(every > 0)) return
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null
      void this.stragglerPass().finally(() => { if (this.host) this.scheduleSweep() })
    }, every)
    ;(this.sweepTimer as { unref?: () => void }).unref?.()
  }

  private clearSweep() {
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer)
    this.sweepTimer = null
  }

  /** One pass over the vault for legacy notes, once the account is converted (or the vault is local and converted). */
  async stragglerPass(): Promise<number> {
    const host = this.host
    if (!host || this.reidentify()) return 0
    const attachment = this.attached
    if (this.running || this.stragglerBusy || !(this.enabled || this.state.status?.enabled) || !this.engine || this.engine.getState().status === 'unavailable' || this.state.phase !== 'finished') {
      this.deferStragglerPass()
      return 0
    }
    this.stragglerBusy = true
    this.lastPassAt = Date.now()
    let ran = false, retry = false, generation = this.stragglerGeneration
    try {
      const mode = await this.mode()
      if (mode === 'blocked') return 0
      if (mode === 'synced') {
        const view = await this.engine.fanoteFormatState()
        if (view.state !== 'converted') return 0
      }
      if (!this.attachmentCurrent(attachment)) return 0 // the account/vault changed during either await above
      generation = this.stragglerGeneration
      const hadPending = this.stragglerPending
      const from = [...this.arrivedFrom]
      this.arrivedFrom.clear()
      if (this.stragglerTimer !== null) clearTimeout(this.stragglerTimer)
      this.stragglerTimer = null
      ran = true
      const result = await this.stragglers(host).catch(() => ({ converted: 0, retry: true }))
      if (!this.attachmentCurrent(attachment)) return 0
      retry = result.retry
      this.set({ deferred: retry })
      if (!retry) this.stragglerRetries = 0
      // Keep the current hint while it runs. Only the newest generation may be cleared by this pass; a bare sweep
      // with no hint must not manufacture one merely because the importer refused transiently.
      if (generation === this.stragglerGeneration) this.stragglerPending = hadPending && retry
      const converted = result.converted
      if (converted > 0) {
        await this.refresh()
        if (!this.attachmentCurrent(attachment)) return 0
        this.options.onStragglers?.({ converted, from })
      }
      return converted
    } finally {
      this.stragglerBusy = false
      if (this.attachmentCurrent(attachment)) {
        if (retry) this.deferStragglerPass(true, generation)
        else if (ran) this.flushStragglerPass()
        else this.deferStragglerPass()
      }
    }
  }

  /** Called when the flag changes or the sync account changes: starts the conversion when it is due. */
  async maybeStart() {
    // Like direct start(), a fresh call adopts the current identity; noteApplied/stragglerPass still reject stale events.
    this.reidentify()
    if (!this.host) return
    // FANOTES_FANOTE_FORMAT=1 turns the feature on in the main process without the setting.
    if (!this.enabled && !this.state.status?.enabled) return
    // Until the sync engine knows whether this vault has an account, it must not be taken for a local one.
    if (!this.engine || this.engine.getState().status === 'unavailable') return
    // A failed attempt is not repeated in a loop; the user can press "Erneut prüfen" or restart the app.
    if (!this.explicit && Date.now() - this.lastFailureAt < FAILURE_PAUSE_MS) return
    if (this.running) {
      this.startWanted = true // coalesce requests; the running start hands off to this current identity in finally
      return
    }
    const attachment = this.attached
    // The account's state is fetched once for this pass: its policy refresh, the start and the refresh after it use
    // the answer fetched since the pass began (before, each asked the server again within the same moment).
    const pass = Date.now()
    this.passSince = pass
    try {
      await this.refresh()
      if (!this.attachmentCurrent(attachment)) return // identity changed during refresh; the new attach effect gets its own call
      // An undo that did not finish: nothing converts again by itself (the user finishes the undo or asks).
      if (!this.explicit && this.state.status?.revertPending) {
        this.set({ phase: 'idle', message: 'Das Rückgängigmachen ist nicht abgeschlossen. Die Umwandlung startet nicht von selbst.' })
        return
      }
      await this.start()
    } finally {
      if (this.passSince === pass) this.passSince = 0
    }
  }

  /** When the running automatic pass began (0: none), see `maybeStart`. */
  private passSince = 0

  /**
   * For a step that must not act on an account state from before this pass: accept one fetched since the pass began
   * (by moment, not by age: an age of 0 ms, a pass within one millisecond, would ask again). No pass: ask.
   */
  private passView() {
    return this.passSince ? { fetchedSince: this.passSince } : { maxAgeMs: 0 }
  }

  async refresh() {
    if (!this.host) return
    try {
      const status = unwrap(await this.host.status())
      this.set({ status, backups: status.backups, local: !this.isSynced() })
    } catch (error) {
      this.set({ message: error instanceof Error ? error.message : String(error) })
    }
    await this.updateNotePolicy(true)
  }

  private policyAt = 0
  /** Of an undo that needs several tries: a note is left out in one of them, and the last one says how many. */
  private leftOut = 0

  /**
   * Tells main whether new notes may be archives (review 2, H1): only with the flag on, and only in a vault that
   * never synced or once the account is `converted`; never in a shared root or "Mit mir geteilt/" (main checks that
   * too). Before, a new archive in a synced vault waited unsynced (the gate) or went out through a share.
   */
  async updateNotePolicy(force = false) {
    const host = this.host
    if (!host?.setNewNotePolicy) return
    if (!force && Date.now() - this.policyAt < POLICY_MAX_AGE_MS) return
    this.policyAt = Date.now()
    // `unknown`: the server could not be asked (offline, signed out). Main keeps the policy it had (and, before it ever
    // had one, the vault's own journal decides) instead of turning new notes into legacy files.
    let policy: FanoteNewNotePolicy = { archives: false, excluded: [], unknown: true }
    try {
      if (!(this.enabled || this.state.status?.enabled)) policy = { archives: false, excluded: [] }
      else {
        const mode = await this.mode()
        if (mode === 'local') policy = { archives: true, excluded: [] }
        else if (mode === 'synced' && this.engine) {
          // Asked at most once a minute (the engine's archive gate shares the answer); a forced refresh asks again,
          // unless this automatic pass already did.
          const view = await this.engine.fanoteFormatState(force ? this.passView() : { maxAgeMs: POLICY_MAX_AGE_MS })
          this.set({ server: view })
          if (view.state !== 'converted') policy = { archives: false, excluded: [] }
          else {
            const shared = this.options.sharedRoots ? await this.options.sharedRoots() : []
            if (shared !== null) policy = { archives: true, excluded: shared }
          }
        }
      }
    } catch { /* unknown: main keeps its policy */ }
    try { unwrap(await host.setNewNotePolicy(policy)) } catch { /* main keeps creating legacy notes */ }
  }

  private isSynced() {
    const snapshot = this.engine?.getState()
    return Boolean(snapshot?.account && snapshot.vaultSync && this.engine?.getSession())
  }

  /** synced: with the server; local: never had an account; blocked: had one, but no session or sync is off now. */
  private async mode(): Promise<'synced' | 'local' | 'blocked'> {
    if (this.isSynced()) return 'synced'
    if (!this.engine || await this.engine.vaultHasSyncHistory()) return 'blocked'
    return 'local'
  }

  private step(step: FanoteStep, body: { done?: number; total?: number } = {}) {
    if (!this.engine) throw new Error('Nicht angemeldet.')
    return this.engine.fanoteFormatStep(step, body)
  }

  /**
   * One full sync cycle; refuses to go on while anything is pending or held (11.3 precondition 1). Once the gate is
   * closed (`format`), archives and their legacy deletes must be through too: one that waits (a refused archive) would
   * otherwise let `done` pass with notes that never reached the other devices.
   */
  private async fullSync({ format = false } = {}) {
    if (!this.engine) return
    await this.engine.syncNow('manual')
    const snapshot = this.engine.getState()
    if (snapshot.status !== 'idle' || snapshot.pendingLocal > 0 || snapshot.heldRemote > 0 || snapshot.failed.length > 0 || (format && (snapshot.formatHeld ?? 0) > 0)) {
      throw new Error('Die Synchronisierung ist noch nicht abgeschlossen. Die Umwandlung wartet.')
    }
  }

  /** Marks what main removed as deleted for sync (a no-op without an account). */
  private markRemoved(paths: readonly string[] | undefined) {
    for (const path of paths ?? []) this.engine?.markDeleted(path)
  }

  /**
   * Legacy notes a killed run removed before it could mark them: sync holds them back (they vanished next to their
   * archive); main's journal confirms which ones the conversion removed.
   */
  private async markLeftovers(host: FanoteConvertHostApi) {
    const held = this.engine?.heldLegacyPaths() ?? []
    if (!held.length || !host.removed) return
    try { this.markRemoved(unwrap(await host.removed(held)).paths) } catch { /* asked again next time */ }
  }

  /** One batch in main while no sync cycle runs; its removed files are marked before the next cycle. */
  private async batch(host: FanoteConvertHostApi, options: { limit?: number } & FanoteRunOptions): Promise<FanoteBatchResult> {
    const run = async () => {
      const result = unwrap(await host.batch({ ...options, open: this.options.openNotes?.() ?? [] }))
      this.markRemoved(result.removedPaths)
      return result
    }
    return this.engine ? this.engine.whileQuiet(run) : run()
  }

  /** For the running start only: takes in the user's open request, also one made since the start began. */
  private serveExplicit() {
    this.explicitServed = this.explicit
    return this.explicit !== null
  }

  /** `activeStart`: for the running start, which serves the user's request; a straggler pass never does. */
  private async runOptions(synced: boolean, activeStart = true): Promise<FanoteRunOptions> {
    // Signed in with the sync off, notes of this vault can be shared all the same.
    const exclude = this.options.sharedRoots && (synced || this.engine?.getSession()) ? await this.options.sharedRoots() : []
    if (exclude === null) throw new StopSilently('idle', SHARES_UNKNOWN_MESSAGE)
    return {
      exclude,
      // A note bigger than the server's per-file limit stays legacy: as an archive it could never sync.
      ...(synced && this.engine ? { maxArchiveBytes: await this.engine.uploadLimitBytes() } : {}),
      explicit: activeStart && this.serveExplicit(),
    }
  }

  async start() {
    const host = this.host
    // Fresh direct start/maybeStart calls adopt the current identity; watcher-driven passes reject stale events.
    // The App attach effect normally performs this update before calling maybeStart().
    this.reidentify()
    if (!host || this.running) return
    this.startWanted = false // a direct start that wins the race consumes any older wanted request
    this.explicitServed = this.explicit
    const attachment = this.attached
    const generation = this.stragglerGeneration
    this.running = true
    this.clearRecheck()
    let retry = false
    try {
      this.set({ phase: 'checking', message: null, leftOut: 0, blocking: [], progress: null, local: !this.isSynced() })
      const mode = await this.mode()
      if (!this.attachmentCurrent(attachment)) return
      if (mode === 'blocked') throw new StopSilently('idle', SYNC_HISTORY_MESSAGE)
      await this.markLeftovers(host)
      if (!this.attachmentCurrent(attachment)) return
      // A real active attempt may retain recovery after a transient importer outcome, even without an earlier hint.
      retry = mode === 'local' ? (await this.convertLocal(host, attachment)) === true : (await this.convertSynced(host, attachment)) === true
      if (!this.attachmentCurrent(attachment)) return
      this.set({ deferred: retry })
      this.lastFailureAt = 0
      if (this.explicit === this.explicitServed) this.explicit = null // a newer request stays open for the handoff
    } catch (error) {
      if (!this.attachmentCurrent(attachment)) return
      if (error instanceof StopSilently) {
        this.set({ phase: error.phase, message: error.message })
        if (error.recheck) this.scheduleRecheck()
        return
      }
      this.lastFailureAt = Date.now()
      // The failed request stays open, but an automatic request does not repeat it at once: only a newer one hands off.
      if (this.explicit === this.explicitServed) this.startWanted = false
      this.set({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      this.running = false
      const wanted = this.startWanted
      this.startWanted = false
      const identityChanged = !this.attachmentCurrent(attachment)
      if (identityChanged && (this.state.phase === 'checking' || this.state.phase === 'converting')) {
        this.set({ phase: 'idle', message: null, blocking: [], progress: null })
      }
      try {
        if (!identityChanged) {
          try { await this.refresh() } finally {
            if (retry) {
              this.stragglerPending = true
              this.deferStragglerPass(true, generation)
            } else this.flushStragglerPass()
          }
        }
      } finally {
        // Hand off through maybeStart(), never direct start(): current enablement, explicit and failure-pause checks
        // still apply. The running guard serializes actual starts and the rejection handler prevents an unhandled rejection.
        // The handoff is explicit only if a request is open now, so one dropped during the refresh above stays dropped.
        if (wanted || identityChanged) void this.maybeStart().catch(() => undefined)
      }
    }
  }

  private scheduleRecheck() {
    this.clearRecheck()
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null
      void this.maybeStart()
    }, this.options.recheckMs ?? RECHECK_MS)
  }

  private clearRecheck() {
    if (this.recheckTimer !== null) clearTimeout(this.recheckTimer)
    this.recheckTimer = null
  }

  private async convertLocal(host: FanoteConvertHostApi, attachment: MigrationAttachment | null) {
    this.set({ phase: 'converting' })
    const imported = await this.importOldNotes()
    if (!this.attachmentCurrent(attachment)) return false
    if (imported && imported.waiting !== 'conversion-open') {
      this.set({ phase: 'finished', progress: null })
      return importOutcomeRetry(imported)
    }
    const options = await this.runOptions(false)
    if (!this.attachmentCurrent(attachment)) return false
    if (host.preflight) unwrap(await host.preflight(options))
    if (!this.attachmentCurrent(attachment)) return false
    await this.runBatches(host, options, async () => {})
    if (!this.attachmentCurrent(attachment)) return false
    this.set({ phase: 'finished', progress: null })
    return false // a successful active conversion-open handoff is definitive for this start
  }

  /** The importer's complete outcome; null means that this controller has no importer and must use its own conversion. */
  private async importOldNotes(activeStart = true): Promise<OldNotesOutcome | null> {
    const importer = this.options.importer
    return importer?.available ? await importer.run(activeStart && this.serveExplicit()) : null
  }

  /** Batches until the migration is finished; `afterBatch` runs between them (sync + lease renewal when synced). */
  private async runBatches(host: FanoteConvertHostApi, options: FanoteRunOptions, afterBatch: (result: FanoteBatchResult) => Promise<void>) {
    let idleRounds = 0
    for (;;) {
      const result = await this.batch(host, { ...options, limit: BATCH })
      this.set({ progress: { done: result.done, total: result.total } })
      await afterBatch(result)
      if (result.empty || result.finished) return
      if (result.stopped) throw new StopSilently('idle', 'Die Umwandlung wurde angehalten.')
      if (result.converted === 0) {
        if (result.failed > 0 && result.pending === 0) return
        // No progress: open or edited notes are skipped and tried again a few times, then the run ends (no loop).
        idleRounds += 1
        if (idleRounds > BUSY_RETRIES) throw new StopSilently('idle', 'Einige Notizen sind geöffnet. Die Umwandlung wird später fortgesetzt.')
        await sleep(this.options.busyWaitMs ?? BUSY_WAIT_MS)
      } else idleRounds = 0
    }
  }

  private async convertSynced(host: FanoteConvertHostApi, attachment: MigrationAttachment | null) {
    if (!this.engine) throw new Error('Nicht angemeldet.')
    // An automatic start uses the state its pass fetched (never one from before it); a request of the user asks again.
    let view = await this.engine.fanoteFormatState(this.explicit ? { maxAgeMs: 0 } : this.passView())
    if (!this.attachmentCurrent(attachment)) return false
    this.set({ server: view })
    if (view.state === 'converted') {
      const { converted, retry } = await this.stragglers(host, true)
      if (!this.attachmentCurrent(attachment)) return false
      this.set({ phase: 'finished' })
      if (converted > 0) this.options.onStragglers?.({ converted, from: [] })
      return retry
    }
    if (view.state === 'reverting' && !view.youAreLeader) throw new StopSilently('idle', 'Ein Gerät macht die Umwandlung gerade rückgängig.', true)
    if (view.state === 'reverting') throw new StopSilently('idle', 'Das Rückgängigmachen ist nicht abgeschlossen. Starte es in den Einstellungen erneut.')
    // Another device converts: this one waits (its own notes are converted by that run or as stragglers afterwards).
    if ((view.state === 'converting' || view.state === 'leader-leased') && view.leaseActive && !view.youAreLeader) {
      throw new StopSilently('idle', `Das Gerät „${view.leader?.name ?? 'unbekannt'}“ wandelt die Notizen gerade um.`, true)
    }
    if ((view.state === 'none' || view.state === 'pending') && !view.enabled) throw new StopSilently('idle', 'Der Server hat das neue Notizformat noch nicht freigegeben.')
    // Converted back (on this or another device): only the user starts it again, never a device with the flag on.
    if ((view.state === 'none' || view.state === 'pending') && view.revertedAt && !this.explicit) throw new StopSilently('idle', REVERTED_MESSAGE)
    if ((view.state === 'none' || view.state === 'pending') && !view.ready) {
      this.set({ phase: 'waiting-devices', blocking: view.blocking })
      return
    }
    await this.fullSync()
    // Everything that can fail without the server goes first: shares, free space, sizes. Only then the claim.
    const options = await this.runOptions(true)
    if (host.preflight) unwrap(await host.preflight(options))
    try {
      view = await this.step('claim')
    } catch (error) {
      if (error instanceof SyncApiError && error.status === 409) {
        const body = error.body ?? {}
        if (body.reason === 'not-ready') {
          this.set({ phase: 'waiting-devices', blocking: (body.blocking as FanoteBlockingDevice[]) ?? [], message: null })
          return
        }
        if (body.reason === 'lease-held') throw new StopSilently('idle', 'Ein anderes Gerät wandelt die Notizen gerade um.', true)
      }
      throw error
    }
    let beat: ReturnType<typeof setInterval> | null = null
    try {
      this.set({ server: view, phase: 'converting', blocking: [] })
      // The gate is closed now: old clients get 426, so nothing new arrives from them. One more cycle, then plan.
      await this.fullSync({ format: true })
      const plan = await this.batch(host, { ...options, limit: 0 })
      view = await this.step('progress', { done: plan.done, total: plan.total })
      beat = setInterval(() => { void this.step('heartbeat').catch(() => {}) }, Math.max(30_000, Math.floor(view.leaseMs / 3)))
      await this.runBatches(host, options, async (result) => {
        view = await this.step('progress', { done: result.done, total: result.total })
        this.set({ server: view })
        await this.fullSync({ format: true })
      })
      await this.fullSync({ format: true })
      view = await this.step('done')
      this.set({ server: view, phase: 'finished', progress: null })
    } catch (error) {
      // Never leave the account claimed with nobody converting: before any note was converted the gate opens again
      // (leader-leased -> pending); after, the lease is free for this or another device to go on.
      await this.step('release').catch(() => {})
      if (error instanceof SyncApiError && error.status === 409 && ['not-leader', 'no-lease'].includes(String(error.body?.reason))) {
        throw new StopSilently('idle', 'Ein anderes Gerät hat die Umwandlung übernommen.', true)
      }
      throw error
    } finally {
      if (beat !== null) clearInterval(beat)
    }
  }

  /** Legacy notes that show up after the conversion (11.4); never while the account is reverting. */
  private async stragglers(host: FanoteConvertHostApi, activeStart = false): Promise<{ converted: number; retry: boolean }> {
    let converted = 0, retry = false, activeHandoff = false, activeSkipped: string | undefined
    try {
      const imported = await this.importOldNotes(activeStart)
      if (imported?.waiting === 'conversion-open') {
        // A standalone pass retains the hint. An active start attempts the handoff, but the converter can answer
        // skipped:in-progress while the old run is still open. Only a non-skipped answer completes that handoff;
        // errors, skipped work, and newer physical hints keep recovery pending.
        retry = !activeStart
        activeHandoff = activeStart
      } else if (imported) return { converted, retry: importOutcomeRetry(imported) }
      const options = await this.runOptions(this.isSynced(), activeStart)
      await freeLooseListNames()
      const run = async () => {
        // The importer does this itself, before each of its batches. Here right before the pass, in the same standstill of the sync.
        const lists = await uniteVaultLists()
        this.markRemoved(lists.removed)
        const result = unwrap(await host.stragglers({ ...options, listCopies: lists.copies, open: this.options.openNotes?.() ?? [] }))
        activeSkipped = result.skipped
        if (activeSkipped) retry = true
        this.markRemoved(result.removedPaths)
        // A legacy copy of a note that is an archive already is only removed: nothing new, so nothing to announce.
        converted = Math.max(0, (Number(result.converted) || 0) - (Number(result.duplicates) || 0))
      }
      await (this.engine ? this.engine.whileQuiet(run) : run())
      if (activeHandoff && !activeSkipped) retry = false
    } catch { retry = true }
    return { converted, retry }
  }

  /**
   * "Umwandlung rückgängig machen": every run (`migrationId` null) or one backup. With an account, the server first
   * (old clients may sync again after `done`), then the files; the feature flag stays on until this returned true
   * (the steps need the capability). Returns whether everything was converted back.
   */
  async revert(migrationId: string | null = null): Promise<boolean> {
    const host = this.host
    if (!host || this.running) return false
    this.running = true
    this.explicit = null // the undo replaces an older request, even if it fails
    this.clearRecheck()
    try {
      this.set({ phase: 'reverting', message: null, leftOut: 0, progress: null })
      // Only a run of this device can be restored from its backup. Anything else (a folder that is no run) would undo
      // nothing, and with an account the steps below would still move it back to the old format.
      if (migrationId && host.backups) {
        const backup = unwrap(await host.backups()).find((item) => item.id === migrationId)
        if (!backup || backup.revertible === false) throw new Error('Diese Sicherung gehört zu keiner Umwandlung und kann nicht wiederhergestellt werden.')
      }
      const accountWide = !migrationId && this.isSynced()
      const revertFiles = async () => {
        const run = async () => {
          const result = unwrap(await host.revert(migrationId, accountWide ? { allArchives: true } : undefined))
          this.markRemoved(result.removedPaths)
          return result
        }
        const result: FanoteRevertResult = this.engine ? await this.engine.whileQuiet(run) : await run()
        this.leftOut += result.goneFolders ?? 0
        const away = result.failed.flatMap((item) => item.folder ?? [])
        if (away.length) throw new Error(foldersAwayMessage(away))
        if (result.failed.length) throw new Error(result.failed.length === 1 ? `„${result.failed[0].path}“ konnte nicht zurückgewandelt werden.` : `${result.failed.length} Notizen konnten nicht zurückgewandelt werden.`)
        return result
      }
      // The whole account (review 2, H2): every archive in the vault goes back, also those of other devices' runs and
      // new archive notes, and those a sync cycle brings in meanwhile. `done` (old clients sync again) only once none
      // is left: an archive left behind would wait unsynced on every device.
      const revertAll = async () => {
        for (let round = 0; ; round += 1) {
          await revertFiles()
          await this.fullSync()
          const left = host.archives ? unwrap(await host.archives()).paths : []
          if (!left.length) return
          if (round >= 2) throw new Error(left.length === 1 ? `„${left[0]}“ ist noch im neuen Format. Das Rückgängigmachen wird erst abgeschlossen, wenn keine Notiz mehr im neuen Format ist.` : `${left.length} Notizen sind noch im neuen Format. Das Rückgängigmachen wird erst abgeschlossen, wenn keine Notiz mehr im neuen Format ist.`)
        }
      }
      if (this.isSynced() && this.engine) {
        const view = await this.engine.fanoteFormatState()
        if (view.state === 'converted' || view.state === 'converting' || view.state === 'reverting' || view.state === 'leader-leased') {
          // One backup alone would leave this device apart from the server and the other devices.
          if (migrationId && (this.state.status?.runsToRevert ?? 1) > 1) throw new Error('Mit Sync lässt sich nur die ganze Umwandlung rückgängig machen.')
          await this.fullSync()
          await this.step(view.state === 'reverting' ? 'claim' : 'revert')
          const beat = setInterval(() => { void this.step('heartbeat').catch(() => {}) }, 120_000)
          try {
            if (migrationId) {
              const result = await revertFiles()
              await this.fullSync()
              // Nothing was converted back while archives remain: `done` would put the account in the old format with
              // every device still holding archives. The account stays in `reverting` until a full undo.
              const left = host.archives ? unwrap(await host.archives()).paths : []
              if (result.restored + result.rewritten === 0 && left.length) throw new Error(left.length === 1 ? `„${left[0]}“ ist noch im neuen Format. Das Rückgängigmachen wird erst abgeschlossen, wenn keine Notiz mehr im neuen Format ist.` : `${left.length} Notizen sind noch im neuen Format. Das Rückgängigmachen wird erst abgeschlossen, wenn keine Notiz mehr im neuen Format ist.`)
            } else await revertAll()
          } finally { clearInterval(beat) }
          await this.step('done')
        } else await revertFiles()
      } else await revertFiles()
      this.explicit = null // also a request made while the undo ran
      this.set({ phase: 'idle', message: null, leftOut: this.leftOut })
      this.leftOut = 0
      return true
    } catch (error) {
      this.set({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
      return false
    } finally {
      this.running = false
      await this.refresh()
    }
  }

  /** Restores one backup (one run; with an account only when it is the last one left, see revert). */
  async restoreBackup(id: string): Promise<boolean> {
    return this.revert(id)
  }

  async deleteBackup(id: string) {
    if (!this.host) return
    try {
      unwrap(await this.host.deleteBackup(id))
      this.set({ message: null })
    } catch (error) {
      this.set({ message: error instanceof Error ? error.message : String(error) })
    }
    await this.refresh()
  }

  /**
   * The user switched the format on in Settings (a click, not a settings load): notes converted back before, and an
   * account whose conversion was undone (`revertedAt`), are converted again by the next start.
   */
  userTurnedOn() {
    this.reidentify()
    this.explicit = Symbol('explicit')
    this.lastFailureAt = 0
  }

  /** Retry now (also after a failed attempt), including notes that failed before or were converted back. */
  async retry() {
    this.reidentify()
    this.lastFailureAt = 0
    this.explicit = Symbol('explicit')
    await this.maybeStart()
  }
}

class StopSilently extends Error {
  constructor(public phase: FanoteMigrationPhase, message: string, public recheck = false) {
    super(message)
    this.name = 'StopSilently'
  }
}

export const fanoteMigration = new FanoteMigrationController()

/** "Im alten Format exportieren": asks for a folder in the main process and writes the legacy family there. */
export const exportNoteLegacy = async (archivePath: string): Promise<{ canceled: boolean; directory?: string; written?: number; message?: string }> => {
  const host = window.fanotes?.fanoteConvert
  if (!host) return { canceled: true, message: 'Nur in der Desktop-App verfügbar.' }
  const result = await host.exportLegacy(archivePath)
  if ('error' in result) return { canceled: false, message: result.error.message }
  if ('canceled' in result) return { canceled: true }
  return { canceled: false, directory: result.directory, written: result.written.length }
}
