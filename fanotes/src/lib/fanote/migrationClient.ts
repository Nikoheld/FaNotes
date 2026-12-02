// Renderer side of the .fanote conversion (docs/FANOTE_FORMAT.md 11, server steps in FANOTE-SERVER-API.md).
// The files are converted in the main process (electron/fanote-convert.cjs) in batches of 50; this controller decides
// when that may start and drives the sync between batches:
//   - local vault (no account, or cloud sync off): convert on the first start with the flag on, no server involved;
//   - synced vault: only after a full sync cycle, when the server says every live device can read .fanote (claim),
//     then batches with progress/lease renewal and a sync cycle after every batch, then `done`.
// Everything is idempotent: a stopped or crashed run is continued by the next start (main resumes from its journal).
import type { FanoteBackupInfo, FanoteBatchResult, FanoteConvertError, FanoteConvertHostApi, FanoteConvertStatus } from '../../types'
import { SyncApi, SyncApiError, type FanoteBlockingDevice, type FanoteFormatView, type SyncSession } from '../sync/api'
import type { SyncEngine } from '../sync/engine'

export type FanoteMigrationPhase = 'off' | 'idle' | 'checking' | 'waiting-devices' | 'converting' | 'reverting' | 'finished' | 'error'

export type FanoteMigrationUiState = {
  phase: FanoteMigrationPhase
  /** The vault is converted without a server (no account or cloud sync off). */
  local: boolean
  progress: { done: number; total: number } | null
  /** Devices that stop the conversion (409 not-ready): "Aktualisieren oder abmelden". */
  blocking: FanoteBlockingDevice[]
  message: string | null
  status: FanoteConvertStatus | null
  server: FanoteFormatView | null
  backups: FanoteBackupInfo[]
}

const BATCH = 50
const BUSY_RETRIES = 3
const BUSY_WAIT_MS = 10_000

const isError = <T extends object>(value: T | FanoteConvertError): value is FanoteConvertError => Boolean((value as FanoteConvertError).error)
const unwrap = <T extends object>(value: T | FanoteConvertError): T => {
  if (isError(value)) throw Object.assign(new Error(value.error.message), { code: value.error.code, needed: value.error.needed, free: value.error.free })
  return value
}
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

export class FanoteMigrationController {
  private state: FanoteMigrationUiState = { phase: 'off', local: true, progress: null, blocking: [], message: null, status: null, server: null, backups: [] }
  private readonly listeners = new Set<() => void>()
  private host: FanoteConvertHostApi | null = null
  private engine: SyncEngine | null = null
  private api = new SyncApi()
  private running = false
  private enabled = false
  private lastFailureAt = 0

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.state

  private set(patch: Partial<FanoteMigrationUiState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  /** Desktop only: `host` is `window.fanotes.fanoteConvert`. The flag decides whether anything is converted. */
  attach(host: FanoteConvertHostApi | undefined, engine: SyncEngine | null, enabled: boolean) {
    this.host = host ?? null
    this.engine = engine
    this.enabled = enabled
    if (!this.host) { this.set({ phase: 'off' }); return }
    if (!enabled && !this.running) this.set({ phase: 'off' })
    void this.refresh()
  }

  /** Called when the flag changes or the sync account changes: starts the conversion when it is due. */
  async maybeStart() {
    if (!this.host || this.running) return
    // FANOTES_FANOTE_FORMAT=1 turns the feature on in the main process without the setting.
    if (!this.enabled && !this.state.status?.enabled) return
    // Until the sync engine knows whether this vault has an account, it must not be taken for a local one.
    if (!this.engine || this.engine.getState().status === 'unavailable') return
    // A failed attempt is not repeated in a loop; the user can press "Erneut prüfen" or restart the app.
    if (Date.now() - this.lastFailureAt < 10 * 60_000) return
    await this.start()
  }

  async refresh() {
    if (!this.host) return
    try {
      const status = unwrap(await this.host.status())
      this.set({ status, backups: status.backups, local: !this.isSynced() })
    } catch (error) {
      this.set({ message: error instanceof Error ? error.message : String(error) })
    }
  }

  private isSynced() {
    const snapshot = this.engine?.getState()
    return Boolean(snapshot?.account && snapshot.vaultSync && this.engine?.getSession())
  }

  private session(): SyncSession {
    const session = this.engine?.getSession()
    if (!session) throw new Error('Nicht angemeldet.')
    return session
  }

  /** One full sync cycle; refuses to go on while anything is pending or held (11.3 precondition 1). */
  private async fullSync() {
    if (!this.engine) return
    await this.engine.syncNow('manual')
    const snapshot = this.engine.getState()
    if (snapshot.status !== 'idle' || snapshot.pendingLocal > 0 || snapshot.heldRemote > 0 || snapshot.failed.length > 0) {
      throw new Error('Die Synchronisierung ist noch nicht abgeschlossen. Die Umwandlung wartet.')
    }
  }

  async start() {
    const host = this.host
    if (!host || this.running) return
    this.running = true
    try {
      this.set({ phase: 'checking', message: null, blocking: [], progress: null, local: !this.isSynced() })
      if (!this.isSynced()) await this.convertLocal(host)
      else await this.convertSynced(host)
      this.lastFailureAt = 0
    } catch (error) {
      if (error instanceof StopSilently) { this.set({ phase: error.phase, message: error.message }); return }
      this.lastFailureAt = Date.now()
      this.set({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      this.running = false
      await this.refresh()
    }
  }

  private async convertLocal(host: FanoteConvertHostApi) {
    this.set({ phase: 'converting' })
    await this.runBatches(host, async () => {})
    this.set({ phase: 'finished', progress: null })
  }

  /** Batches until the migration is finished; `afterBatch` runs between them (sync + lease renewal when synced). */
  private async runBatches(host: FanoteConvertHostApi, afterBatch: (result: FanoteBatchResult) => Promise<void>) {
    let busyRetries = 0
    for (;;) {
      const result = unwrap(await host.batch({ limit: BATCH }))
      this.set({ progress: { done: result.done, total: result.total } })
      await afterBatch(result)
      if (result.empty || result.finished) return
      if (result.stopped) throw new StopSilently('idle', 'Die Umwandlung wurde angehalten.')
      if (result.converted === 0) {
        if (result.failed > 0 && result.pending === 0) return
        // Open or edited notes are skipped and tried again.
        busyRetries += 1
        if (busyRetries > BUSY_RETRIES) throw new StopSilently('idle', 'Einige Notizen sind geöffnet. Die Umwandlung wird später fortgesetzt.')
        await sleep(BUSY_WAIT_MS)
      } else busyRetries = 0
    }
  }

  private async convertSynced(host: FanoteConvertHostApi) {
    const session = this.session()
    let view = await this.api.fanoteFormatState(session)
    this.set({ server: view })
    if (view.state === 'converted') {
      await this.stragglers(host)
      this.set({ phase: 'finished' })
      return
    }
    if (view.state === 'reverting') throw new StopSilently('idle', 'Ein Gerät macht die Umwandlung gerade rückgängig.')
    if ((view.state === 'converting' || view.state === 'leader-leased') && view.leaseActive && !view.youAreLeader) {
      await this.stragglers(host)
      throw new StopSilently('idle', `Das Gerät „${view.leader?.name ?? 'unbekannt'}“ wandelt die Notizen gerade um.`)
    }
    if ((view.state === 'none' || view.state === 'pending') && !view.enabled) throw new StopSilently('idle', 'Der Server hat das neue Notizformat noch nicht freigegeben.')
    if ((view.state === 'none' || view.state === 'pending') && !view.ready) {
      this.set({ phase: 'waiting-devices', blocking: view.blocking })
      return
    }
    await this.fullSync()
    try {
      view = await this.api.fanoteFormatStep(session, 'claim')
    } catch (error) {
      if (error instanceof SyncApiError && error.status === 409) {
        const body = error.body ?? {}
        if (body.reason === 'not-ready') {
          this.set({ phase: 'waiting-devices', blocking: (body.blocking as FanoteBlockingDevice[]) ?? [], message: null })
          return
        }
        if (body.reason === 'lease-held') throw new StopSilently('idle', 'Ein anderes Gerät wandelt die Notizen gerade um.')
      }
      throw error
    }
    this.set({ server: view, phase: 'converting', blocking: [] })
    // The gate is closed now: old clients get 426, so nothing new arrives from them. One more cycle, then plan.
    await this.fullSync()
    const plan = unwrap(await host.batch({ limit: 0 }))
    view = await this.api.fanoteFormatStep(session, 'progress', { done: plan.done, total: plan.total })
    const beat = setInterval(() => { void this.api.fanoteFormatStep(session, 'heartbeat').catch(() => {}) }, Math.max(30_000, Math.floor(view.leaseMs / 3)))
    try {
      await this.runBatches(host, async (result) => {
        view = await this.api.fanoteFormatStep(session, 'progress', { done: result.done, total: result.total })
        this.set({ server: view })
        await this.fullSync()
      })
    } catch (error) {
      if (error instanceof SyncApiError && error.status === 409 && ['not-leader', 'no-lease'].includes(String(error.body?.reason))) {
        throw new StopSilently('idle', 'Ein anderes Gerät hat die Umwandlung übernommen.')
      }
      throw error
    } finally {
      clearInterval(beat)
    }
    await this.fullSync()
    view = await this.api.fanoteFormatStep(session, 'done')
    this.set({ server: view, phase: 'finished', progress: null })
  }

  /** Legacy notes that show up after the conversion (11.4); never while the account is reverting. */
  private async stragglers(host: FanoteConvertHostApi) {
    try { unwrap(await host.stragglers()) } catch { /* retried on the next start */ }
  }

  /** "Umwandlung rückgängig machen": the server first (old clients may sync again after `done`), then the files. */
  async revert() {
    const host = this.host
    if (!host || this.running) return
    this.running = true
    try {
      this.set({ phase: 'reverting', message: null, progress: null })
      if (this.isSynced()) {
        const session = this.session()
        const view = await this.api.fanoteFormatState(session)
        if (view.state === 'converted' || view.state === 'converting' || view.state === 'reverting') {
          await this.fullSync()
          await this.api.fanoteFormatStep(session, view.state === 'reverting' ? 'claim' : 'revert')
          const beat = setInterval(() => { void this.api.fanoteFormatStep(session, 'heartbeat').catch(() => {}) }, 120_000)
          try {
            const result = unwrap(await host.revert(null))
            if (result.failed.length) throw new Error(`${result.failed.length} Notizen konnten nicht zurückgewandelt werden.`)
            await this.fullSync()
          } finally { clearInterval(beat) }
          await this.api.fanoteFormatStep(session, 'done')
        } else {
          const result = unwrap(await host.revert(null))
          if (result.failed.length) throw new Error(`${result.failed.length} Notizen konnten nicht zurückgewandelt werden.`)
        }
      } else {
        const result = unwrap(await host.revert(null))
        if (result.failed.length) throw new Error(`${result.failed.length} Notizen konnten nicht zurückgewandelt werden.`)
      }
      this.set({ phase: 'idle', message: null })
    } catch (error) {
      this.set({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      this.running = false
      await this.refresh()
    }
  }

  /** Restores one backup (whole vault, same undo as above when it belongs to the last conversion). */
  async restoreBackup(id: string) {
    const host = this.host
    if (!host || this.running) return
    this.running = true
    try {
      this.set({ phase: 'reverting', message: null })
      const result = unwrap(await host.revert(id))
      if (result.failed.length) throw new Error(`${result.failed.length} Notizen konnten nicht wiederhergestellt werden.`)
      this.set({ phase: 'idle' })
    } catch (error) {
      this.set({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      this.running = false
      await this.refresh()
    }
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

  /** Retry now (also after a failed attempt). */
  async retry() {
    this.lastFailureAt = 0
    await this.maybeStart()
  }
}

class StopSilently extends Error {
  constructor(public phase: FanoteMigrationPhase, message: string) {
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
