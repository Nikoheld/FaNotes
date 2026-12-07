// Keeps the Kanti+ schedule fresh, cached and compared. One instance per app window.
//  - Cheap: a refresh asks `/status` first and fetches the snapshot only when its revision moved.
//  - Offline: the last events and exams stay in local storage and are shown while the server is unreachable.
//  - Quiet: the first state of an account is only stored; later differences go to `notify` if the prefs allow.
//  - Private: grade values are never stored (only a hash-like signature), never logged.
import { diffSchool } from './diff'
import { notificationsFor, type SchoolNotification } from './messages'
import type { SchoolStorage } from './source'
import type { SchoolDataSource, SchoolEvent, SchoolNotifyPrefs, SchoolSnapshot, SchoolState } from './types'

export const SCHOOL_STORAGE_KEY = 'fanotes.school.v1'
/** Refreshes closer together than this are skipped unless forced. */
export const MIN_REFRESH_MS = 5 * 60_000
/** Lessons older than this many days are not kept in the cache. */
const KEEP_PAST_DAYS = 14

type Stored = { account: string, revision: number, fetchedAt: number, state: SchoolState | null, events: SchoolEvent[], exams: SchoolEvent[] }

export type SchoolSyncOptions = {
  source: SchoolDataSource
  storage: SchoolStorage | null
  prefs: () => SchoolNotifyPrefs
  notify: (notification: SchoolNotification) => void
  /** `YYYY-MM-DD` in the school's zone. */
  today: () => string
  now?: () => number
  onChange: (snapshot: SchoolSnapshot | null, linked: boolean) => void
}

export type SchoolSync = {
  /** Shows the cached schedule right away (offline start). */
  restore: () => void
  refresh: (options?: { force?: boolean }) => Promise<void>
  /** Drops cache and state, for sign-out or an unlinked account. */
  clear: () => void
}

const read = (storage: SchoolStorage | null): Stored | null => {
  if (!storage) return null
  try {
    const parsed = JSON.parse(storage.getItem(SCHOOL_STORAGE_KEY) || 'null') as Stored | null
    return parsed && typeof parsed.account === 'string' && Array.isArray(parsed.events) && Array.isArray(parsed.exams) ? parsed : null
  } catch { return null }
}

const write = (storage: SchoolStorage | null, value: Stored) => {
  try { storage?.setItem(SCHOOL_STORAGE_KEY, JSON.stringify(value)) } catch { /* quota or blocked: the next refresh starts over, quietly */ }
}

const dayBefore = (isoDay: string, days: number) => {
  const [year, month, date] = isoDay.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date - days)).toISOString().slice(0, 10)
}

export const createSchoolSync = (options: SchoolSyncOptions): SchoolSync => {
  const now = options.now ?? Date.now
  let running: Promise<void> | null = null
  let lastRun = 0

  const asSnapshot = (stored: Stored): SchoolSnapshot => ({ revision: stored.revision, grades: [], events: stored.events, exams: stored.exams })

  const run = async (force: boolean) => {
    const { source, storage } = options
    if (!force && now() - lastRun < MIN_REFRESH_MS) return
    lastRun = now()
    const link = await source.linked()
    if (!link.reachable) {
      const offline = read(storage)
      if (offline) options.onChange(asSnapshot(offline), true)
      return
    }
    if (!link.linked) {
      // Not linked (or signed out): nothing is shown and nothing stays behind.
      storage?.removeItem(SCHOOL_STORAGE_KEY)
      options.onChange(null, false)
      return
    }
    let stored = read(storage)
    if (stored && stored.account !== link.account) { storage?.removeItem(SCHOOL_STORAGE_KEY); stored = null }
    if (stored && link.revision !== undefined && link.revision === stored.revision) {
      write(storage, { ...stored, fetchedAt: now() })
      options.onChange(asSnapshot(stored), true)
      return
    }
    const snapshot = await source.snapshot()
    if (!snapshot) { if (stored) options.onChange(asSnapshot(stored), true); return }
    const today = options.today()
    const { alerts, next } = diffSchool(stored?.state ?? null, snapshot, today)
    const cutoff = dayBefore(today, KEEP_PAST_DAYS)
    const keep = (event: SchoolEvent) => event.start.slice(0, 10) >= cutoff
    const revision = link.revision ?? snapshot.revision
    const saved: Stored = { account: link.account, revision, fetchedAt: now(), state: next, events: snapshot.events.filter(keep), exams: snapshot.exams.filter(keep) }
    write(storage, saved)
    options.onChange(asSnapshot(saved), true)
    for (const notification of notificationsFor(alerts, options.prefs())) options.notify(notification)
  }

  return {
    restore: () => {
      const stored = read(options.storage)
      if (stored) options.onChange(asSnapshot(stored), true)
    },
    refresh: (refreshOptions = {}) => {
      if (running) return running
      running = run(refreshOptions.force === true).catch(() => undefined).finally(() => { running = null })
      return running
    },
    clear: () => {
      options.storage?.removeItem(SCHOOL_STORAGE_KEY)
      lastRun = 0
      options.onChange(null, false)
    },
  }
}
