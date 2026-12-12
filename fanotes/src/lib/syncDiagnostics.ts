// Turns what the sync engine says about its cycles and conflicts into diagnostics events (opt-in, "Daten senden").
// The engine names the path; here it becomes "open or not" and "how often before", and stays. What is recorded holds
// fixed words and a number only.
import { hashText } from './diagnostics.mjs'
import { recordSync } from './diagnosticsClient'
import { ageWord, kindOfSyncPath, platformWord, type SyncDiagnosticEvent } from './sync/conflictInfo'

/** Local memory, never sent: which conflicts were seen (by a hash of the path) and which copies still wait. */
type Seen = { n: number; at: number }
type Waiting = { at: number; copyHolds: 'local' | 'remote'; entry: Record<string, string | number> }
type Memory = { version: string; first: 'no' | 'sign-in' | 'update'; seen: Record<string, Seen>; waiting: Record<string, Waiting> }
type Deps = {
  platform: string
  appVersion: string
  noteState: (path: string) => 'editing' | 'open' | 'closed'
  record?: typeof recordSync
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  now?: () => number
}

const KEY = 'fanotes.diagnostics.sync'
const MAX_REMEMBERED = 200
/** Cycles run every minute (every 30 s while offline): they are passed on in groups, or when the outcome changes. */
const CYCLE_GROUP = 15

const newest = <T extends { at: number }>(items: Record<string, T>) => Object.fromEntries(Object.entries(items).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_REMEMBERED))

export const createSyncDiagnostics = (deps: Deps) => {
  const record = deps.record ?? recordSync
  const now = deps.now ?? Date.now
  const storage = () => deps.storage ?? window.localStorage
  let memory: Memory | null = null
  /** Cycles with the same outcome that are not passed on yet. The first of a session is told at once. */
  let waiting = { count: 0, error: undefined as string | undefined }
  let told = false

  const load = (): Memory => {
    if (memory) return memory
    let saved: Partial<Memory> = {}
    try { saved = JSON.parse(storage().getItem(KEY) ?? '{}') as Partial<Memory> } catch { /* starts again */ }
    const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
    memory = { version: String(saved?.version ?? ''), first: saved?.first ?? 'no', seen: object(saved?.seen) as Memory['seen'], waiting: object(saved?.waiting) as Memory['waiting'] }
    if (memory.version && memory.version !== deps.appVersion && memory.first === 'no') memory.first = 'update'
    memory.version = deps.appVersion
    return memory
  }
  const save = () => { try { storage().setItem(KEY, JSON.stringify(memory)) } catch { /* private mode: counted as new next time */ } }

  return (event: SyncDiagnosticEvent) => {
    const known = load()
    if (event.event === 'sign-in') {
      known.first = 'sign-in'
      save()
      return
    }
    if (event.event === 'cycle') {
      const flush = () => {
        if (waiting.count) record({ k: 'sync-cycle', count: waiting.count, ...(waiting.error ? { error: waiting.error } : {}) })
        waiting = { count: 0, error: event.error }
      }
      const changed = !told || event.error !== waiting.error
      if (changed) flush()
      waiting.count += 1
      if (changed || waiting.count >= CYCLE_GROUP) flush()
      told = true
      // The first cycle that came through ends "the first sync after a sign-in or an update".
      if ((!event.error || event.error === 'files-left') && (known.first !== 'no' || changed)) {
        known.first = 'no'
        save()
      }
      return
    }
    if (event.event === 'conflict') {
      const { event: _event, path, copyPath, copyHolds = 'local', ...facts } = event
      const key = hashText(`${path}|${facts.type}|${facts.reason}`)
      const repeat = known.seen[key]?.n ?? 0
      known.seen = newest({ ...known.seen, [key]: { n: Math.min(99, repeat + 1), at: now() } })
      const entry = { ...facts, note: deps.noteState(path), first: known.first, resolveTime: 'none', repeat }
      if (copyPath) known.waiting = newest({ ...known.waiting, [hashText(copyPath)]: { at: now(), copyHolds, entry } })
      save()
      record({ k: 'sync-conflict', ...entry })
      return
    }
    for (const pair of event.pairs) {
      const key = hashText(pair.copyPath)
      const open = known.waiting[key]
      delete known.waiting[key]
      // Usually the copy holds this device's version and the note the other one's. A copy that came from elsewhere is theirs.
      const mine = open?.copyHolds === 'local' ? 'copy' : 'original'
      const outcome = event.keep === 'both' ? 'resolved-both' : event.keep === 'merged' ? 'resolved-merged' : event.keep === mine ? 'resolved-mine' : 'resolved-theirs'
      // A conflict another device or an earlier version recorded: only what the choice itself shows is known.
      const entry = open?.entry ?? { type: 'unknown', reason: 'unknown', kind: kindOfSyncPath(pair.path), size: 'unknown', base: 'unknown', baseAge: 'unknown', localPlatform: platformWord(deps.platform), remotePlatform: 'unknown', note: deps.noteState(pair.path), first: known.first, repeat: 0 }
      record({ k: 'sync-conflict', ...entry, outcome, resolveTime: open ? ageWord(now() - open.at) : 'unknown' })
    }
    save()
  }
}
