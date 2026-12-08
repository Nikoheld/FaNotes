/**
 * The desktop side of the account statistics (format and rules: `accountStats.ts`). Activity is collected in memory
 * (`pending`) and added to this device's file `.fanotes/stats/<device>.json` every two minutes, when the window is
 * hidden and before a vault switch. Every write reads the stored file first, so nothing a sync brought in is lost.
 *
 * While signed in, a device that has no file of its own yet waits for the first finished sync cycle before it
 * creates one: the account may already hold this device's file (a re-synced vault), and a second, fresh file
 * would end up as a conflict copy instead of continuing the first.
 */
import { writerId } from '../writing/model/ids'
import {
  applyPendingAccountStats,
  buildAccountBaseline,
  compactAccountStats,
  emptyAccountStats,
  isAccountStatsDevice,
  parseAccountStats,
  recordAccountActivity,
  recordAccountMove,
  serializeAccountStats,
  settledPendingAccountStats,
  type AccountStatsDoc,
  type ActivityInput,
  type LegacyPageStats,
} from './accountStats'

export type AccountStatsHost = {
  /** `unreadable`: the file exists but the host could not read it (locked, too big, a link): its text is not here. */
  readAccountStats?: () => Promise<Array<{ device: string; text: string; unreadable?: boolean }>>
  writeAccountStats?: (device: string, text: string) => Promise<boolean>
  getTree?: () => Promise<unknown[]>
  readNotePageStats?: (path: string) => Promise<unknown>
}

export type AccountStatsStore = ReturnType<typeof createAccountStatsStore>

const FLUSH_DELAY_MS = 2 * 60_000
const MIGRATION_NOTE = /\.(?:md|markdown|pdf|famd)$/iu

const notePathsOf = (tree: unknown[]) => {
  const out: string[] = []
  const walk = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const entry = node as { kind?: string; relativePath?: string; children?: unknown }
      if (entry.kind === 'folder') walk(entry.children)
      else if (typeof entry.relativePath === 'string' && MIGRATION_NOTE.test(entry.relativePath)) out.push(entry.relativePath)
    }
  }
  walk(tree)
  return out
}

const clone = (doc: AccountStatsDoc) => parseAccountStats(serializeAccountStats(doc), doc.device)!

export const createAccountStatsStore = (options: {
  host: () => AccountStatsHost | undefined
  device?: string
  kind?: string
  now?: () => number
  onWritten?: () => void
  flushDelayMs?: number
}) => {
  const device = options.device ?? writerId()
  const kind = options.kind ?? 'desktop'
  const now = () => new Date(options.now?.() ?? Date.now())
  const enabled = isAccountStatsDevice(device)
  let pending = emptyAccountStats(device, kind, now())
  let canCreate = false
  let vault: string | null = null
  let migrated = false
  /** This device's own file was read or written in this vault: it must not be missing from a later read. */
  let ownSeen = false
  let migrating: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<unknown> = Promise.resolve()

  const pendingEmpty = () => !Object.keys(pending.days).length && !pending.moves.length && !pending.base
  const schedule = () => {
    if (timer || !enabled) return
    timer = setTimeout(() => { timer = null; void flush() }, options.flushDelayMs ?? FLUSH_DELAY_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }

  const readFiles = async () => {
    const host = options.host()
    if (!host?.readAccountStats) return null
    return host.readAccountStats()
  }

  /** Adds the pending activity to the stored file. Serialised: two writes never interleave. */
  const flush = () => {
    const run = chain.then(async () => {
      if (timer) { clearTimeout(timer); timer = null }
      const host = options.host()
      if (!enabled || !host?.readAccountStats || !host.writeAccountStats || pendingEmpty()) return
      const batch = pending
      const at = now()
      const forVault = vault
      pending = settledPendingAccountStats(batch, at)
      try {
        const files = await host.readAccountStats()
        // The vault was switched meanwhile: this activity belongs to the other vault, which the host no longer serves.
        if (vault !== forVault) return
        const ownFile = files.find((file) => file.device === device)
        // A read that silently dropped the own file must not make an empty one replace the history it holds.
        if (ownFile?.unreadable || (!ownFile && ownSeen)) throw new Error('own statistics file not readable')
        const ownText = ownFile?.text ?? null
        let stored = ownText ? parseAccountStats(ownText, device) : null
        if (!stored && !canCreate) throw new Error('waiting for the first sync cycle')
        // A damaged own file is replaced: its numbers cannot be read anyway, and nobody else writes it.
        stored ??= emptyAccountStats(device, kind, at)
        applyPendingAccountStats(stored, batch)
        compactAccountStats(stored, at)
        const text = serializeAccountStats(stored)
        if (text !== ownText && vault === forVault) {
          await host.writeAccountStats(device, text)
          ownSeen = true
          options.onWritten?.()
        } else if (ownText) ownSeen = true
      } catch {
        if (vault !== forVault) return
        // Not written: keep the batch for the next try (the activity since then is added on top).
        pending = applyPendingAccountStats(batch, pending)
        schedule()
      }
    })
    chain = run.catch(() => undefined)
    return run
  }

  /**
   * Once per vault and device: this device's page statistics from before account statistics become its baseline.
   * Idempotent: a file that already has a baseline is never given a second one, and copies of one note's history on
   * several devices count once (see `mergeAccountStats`).
   */
  const migrate = () => {
    if (migrated || migrating || !enabled || !canCreate) return migrating ?? Promise.resolve()
    const forVault = vault
    migrating = (async () => {
      const host = options.host()
      if (!host?.readAccountStats || !host.writeAccountStats || !host.getTree || !host.readNotePageStats) return
      const files = await host.readAccountStats()
      const own = files.find((file) => file.device === device)
      if (own?.unreadable || (!own && ownSeen)) return
      if ((own && parseAccountStats(own.text, device)?.base) || pending.base) { migrated = true; return }
      const paths = notePathsOf(await host.getTree())
      const entries: Array<{ path: string; stats: LegacyPageStats }> = []
      for (let index = 0; index < paths.length; index += 1) {
        if (vault !== forVault) return
        try {
          const raw = await host.readNotePageStats(paths[index])
          if (raw && typeof raw === 'object') entries.push({ path: paths[index], stats: raw as LegacyPageStats })
        } catch { /* one unreadable note does not stop the import */ }
        if (index % 25 === 24) await new Promise((resolve) => setTimeout(resolve, 0))
      }
      if (vault !== forVault) return
      pending.base = buildAccountBaseline(entries, now(), { from: 'desktop-page-stats' })
      migrated = true
      await flush()
    })().catch(() => undefined).finally(() => { migrating = null })
    return migrating
  }

  return {
    device,
    enabled,
    record(input: ActivityInput) {
      if (!enabled || !vault) return
      recordAccountActivity(pending, input, now())
      if (!pendingEmpty()) schedule()
    },
    move(from: string, to: string) {
      if (!enabled || !vault) return
      recordAccountMove(pending, from, to, now())
      schedule()
    },
    /**
     * The vault the app shows now. The host already serves the new vault, so activity not written yet is dropped
     * (the app flushes before it switches); the new vault waits for its own first sync cycle.
     */
    setVault(path: string | null) {
      if (path === vault) return
      vault = path
      migrated = false
      ownSeen = false
      canCreate = false
      if (timer) { clearTimeout(timer); timer = null }
      pending = emptyAccountStats(device, kind, now())
    },
    /** True when this device may create its own file (signed out, sync off, or the first cycle has finished). */
    setCanCreate(value: boolean) {
      if (canCreate === value) return
      canCreate = value
      if (value) {
        void migrate()
        if (!pendingEmpty()) schedule()
      }
    },
    flush,
    migrate,
    /** Every device file of the vault, with this device's unsaved activity added to its own. */
    async snapshot(): Promise<{ docs: AccountStatsDoc[]; device: string } | null> {
      if (!enabled) return null
      const files = await readFiles()
      if (!files) return null
      const docs: AccountStatsDoc[] = []
      let own: AccountStatsDoc | null = null
      for (const file of files) {
        const doc = parseAccountStats(file.text, file.device)
        if (!doc) continue
        if (doc.device === device) own = doc
        else docs.push(doc)
      }
      const withPending = applyPendingAccountStats(own ?? emptyAccountStats(device, kind, now()), clone(pending))
      docs.push(withPending)
      return { docs, device }
    },
  }
}

let shared: AccountStatsStore | null = null

/** The app's store (desktop); null in the web build and in tests that do not set one. */
export const getAccountStatsStore = () => shared
export const setAccountStatsStore = (store: AccountStatsStore | null) => { shared = store }
