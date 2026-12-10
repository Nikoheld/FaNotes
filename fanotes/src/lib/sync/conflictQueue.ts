import type { ConflictGroup, ConflictKeep } from './conflicts'
import type { SyncEngine } from './engine'

/**
 * Resolutions that run in the background, one after another, and outlive the conflicts page.
 *
 * Every entry still goes through `engine.resolveConflict`, so its safety checks (fingerprints of the versions that were
 * shown, upload before any local change) decide whether the choice is applied. The queue only decides *when*. An entry
 * belongs to the account and vault it was made in: after a sign-out, a vault switch or a disposed engine it fails with
 * a message and is never run against whatever is open then.
 */
export type ConflictEntryState = 'queued' | 'running' | 'done' | 'changed' | 'failed'
export type ConflictEntry = {
  id: string
  group: ConflictGroup
  title: string
  keep: ConflictKeep
  expected: Record<string, string | null>
  state: ConflictEntryState
  /** Failure text ('failed'), or the engine's note ('changed'). */
  message: string | null
}
/** What the queue needs from the engine (a stub in the checks). */
export type ConflictQueueEngine = Pick<SyncEngine, 'subscribe' | 'getState' | 'resolveConflict'> & { isDisposed?: () => boolean }

const SIGNED_OUT = 'Der Sync wurde beendet, bevor die Entscheidung angewendet werden konnte. Beide Fassungen sind noch da.'
const OTHER_VAULT = 'Der Vault oder das Konto wurde gewechselt, bevor die Entscheidung angewendet werden konnte. Beide Fassungen sind noch da.'

export class ConflictQueue {
  private entries: ConflictEntry[] = []
  private snapshot: readonly ConflictEntry[] = []
  private readonly listeners = new Set<() => void>()
  private running = false
  private readonly owners = new Map<string, string>()
  private seq = 0

  constructor(private readonly engine: ConflictQueueEngine) {
    engine.subscribe(() => this.failForeign())
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = () => this.snapshot

  /** Account and vault the engine is in right now; null when signed out. */
  private owner() {
    const state = this.engine.getState()
    return state.account ? `${state.account.accountId}|${state.vaultId ?? ''}` : null
  }

  private publish() {
    this.snapshot = [...this.entries]
    for (const listener of [...this.listeners]) {
      try { listener() } catch (error) { console.error('[conflicts] listener failed', error) }
    }
  }

  private patch(entry: ConflictEntry, change: Partial<ConflictEntry>) {
    const next = { ...entry, ...change }
    this.entries = this.entries.map((candidate) => (candidate.id === entry.id ? next : candidate))
    this.publish()
    return next
  }

  isPending(groupId: string) {
    return this.entries.some((entry) => entry.group.id === groupId && (entry.state === 'queued' || entry.state === 'running'))
  }

  /** Queues a choice. Returns false when that conflict is already waiting or running. */
  enqueue(group: ConflictGroup, keep: ConflictKeep, expected: Record<string, string | null>, title = group.title): boolean {
    if (this.isPending(group.id)) return false
    const owner = this.owner()
    const id = `q${++this.seq}`
    // An older result for the same conflict is replaced by this attempt.
    this.entries = this.entries.filter((entry) => entry.group.id !== group.id)
    const entry: ConflictEntry = { id, group, title, keep, expected, state: 'queued', message: null }
    this.entries.push(entry)
    if (owner) this.owners.set(id, owner)
    this.publish()
    if (!owner) this.patch(entry, { state: 'failed', message: SIGNED_OUT })
    else void this.pump()
    return true
  }

  /**
   * Runs a failed entry once more, with the same choice and the versions that were shown (the user pressed
   * "Erneut versuchen"). A failure is never retried on its own: it stays one notice until the user acts.
   */
  retry(id: string): boolean {
    const entry = this.entries.find((candidate) => candidate.id === id)
    if (!entry || entry.state !== 'failed') return false
    return this.enqueue(entry.group, entry.keep, entry.expected, entry.title)
  }

  /** Removes a finished entry (its notice was read). Pending entries stay. */
  dismiss(id: string) {
    const before = this.entries.length
    this.entries = this.entries.filter((entry) => entry.id !== id || entry.state === 'queued' || entry.state === 'running')
    this.owners.delete(id)
    if (this.entries.length !== before) this.publish()
  }

  pendingCount() {
    return this.entries.filter((entry) => entry.state === 'queued' || entry.state === 'running').length
  }

  /** Called on every engine change: queued entries of another account or vault, or of a dead engine, fail. */
  private failForeign() {
    const owner = this.owner()
    const dead = this.engine.isDisposed?.() === true
    for (const entry of this.entries) {
      if (entry.state !== 'queued') continue
      if (this.owners.get(entry.id) === owner && !dead) continue
      this.patch(entry, { state: 'failed', message: owner === null || dead ? SIGNED_OUT : OTHER_VAULT })
    }
  }

  private async pump() {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const next = this.entries.find((entry) => entry.state === 'queued')
        if (!next) return
        this.failForeign()
        const entry = this.entries.find((candidate) => candidate.id === next.id)
        if (!entry || entry.state !== 'queued') continue
        const running = this.patch(entry, { state: 'running' })
        try {
          const result = await this.engine.resolveConflict(running.group, running.keep, running.expected)
          this.patch(running, result.status === 'changed' ? { state: 'changed', message: result.message } : { state: 'done', message: result.message })
        } catch (error) {
          this.patch(running, { state: 'failed', message: error instanceof Error ? error.message : 'Der Konflikt konnte nicht gelöst werden. Beide Fassungen sind noch da.' })
        }
      }
    } finally {
      this.running = false
    }
  }
}

const queues = new WeakMap<object, ConflictQueue>()
/** One queue per engine, shared by every page that shows its conflicts. */
export function conflictQueueFor(engine: ConflictQueueEngine): ConflictQueue {
  let queue = queues.get(engine)
  if (!queue) {
    queue = new ConflictQueue(engine)
    queues.set(engine, queue)
  }
  return queue
}
