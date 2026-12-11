// Runs the Kanti+ refresh for the desktop app: restore the cache, refresh now and then (cheap: a status call
// first), send native notifications, and route a notification click. Does nothing on the web or without a sign-in.
import { useEffect, useRef } from 'react'
import { syncEngine } from '../sync/engine'
import type { AppSettings } from '../../types'
import { createSchoolSync, type SchoolSync } from './controller'
import { serverSchoolSource } from './source'
import { schoolStore } from './schoolStore'
import type { SchoolNotifyPrefs } from './types'

/** How often an open, visible window asks again. A refresh costs one tiny status call unless the revision moved. */
export const SCHOOL_CHECK_MS = 10 * 60_000
const FIRST_DELAY_MS = 4000

/** The school's calendar day, whatever the computer's zone is. */
export const zurichToday = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)

export const schoolPrefs = (settings: Pick<AppSettings, 'schoolNotify' | 'schoolNotifyGrades' | 'schoolNotifyTimetable' | 'schoolNotifyExams' | 'schoolNotifyShowGrade'>): SchoolNotifyPrefs => ({
  master: settings.schoolNotify !== false,
  grades: settings.schoolNotifyGrades !== false,
  timetable: settings.schoolNotifyTimetable !== false,
  exams: settings.schoolNotifyExams !== false,
  showGrade: settings.schoolNotifyShowGrade === true,
})

export type SchoolSyncHandle = { refresh: (force?: boolean) => void }

export function useSchoolSync(options: { settingsRef: { current: AppSettings }, accountId: string | null, onOpen: (target: string) => void }): SchoolSyncHandle {
  const onOpenRef = useRef(options.onOpen)
  onOpenRef.current = options.onOpen
  const syncRef = useRef<SchoolSync | null>(null)
  const { accountId, settingsRef } = options

  useEffect(() => {
    const host = typeof window === 'undefined' ? undefined : window.fanotes
    if (!host?.schoolFetch || !host.schoolNotify) return undefined
    const fetchJson = host.schoolFetch
    const notify = host.schoolNotify
    const storage = typeof localStorage === 'undefined' ? null : localStorage
    // Test seam: with FANOTES_SCHOOL_FAKE the (unpackaged) main process answers /status itself, signed in or not.
    let fake = false
    const sync = createSchoolSync({
      source: serverSchoolSource(() => syncEngine.authHeaders() ?? (fake ? { Authorization: 'Bearer fake' } : null), () => syncEngine.getSession()?.accountId ?? (fake ? 'fake-account' : ''), (route, headers) => fetchJson(route, headers)),
      storage,
      prefs: () => schoolPrefs(settingsRef.current),
      notify: (notification) => { void notify(notification).catch(() => false) },
      today: () => zurichToday(),
      onChange: (snapshot, linked, info) => schoolStore.set({ linked, snapshot, info }),
    })
    syncRef.current = sync
    let first = 0
    let timer = 0
    let disposed = false
    const begin = () => {
      if (disposed) return
      sync.restore()
      first = window.setTimeout(() => { void sync.refresh({ force: true }) }, fake ? 200 : FIRST_DELAY_MS)
      timer = window.setInterval(() => { if (!document.hidden) void sync.refresh() }, SCHOOL_CHECK_MS)
    }
    if (accountId) begin()
    else {
      sync.clear()
      void fetchJson('/status', {}).then((answer) => { fake = Boolean(answer && typeof answer === 'object' && (answer as { fake?: unknown }).fake === true); if (fake) begin() }).catch(() => undefined)
    }
    const onVisible = () => { if (!document.hidden) void sync.refresh() }
    const onRefresh = () => { void sync.refresh({ force: true }) }
    document.addEventListener('visibilitychange', onVisible)
    // Back online (school Wi-Fi joined, laptop woke up): ask now instead of up to ten minutes later.
    window.addEventListener('online', onRefresh)
    // The calendar's refresh button (and the real-app check) ask for a refresh right now.
    window.addEventListener('fanotes:school-refresh', onRefresh)
    const stopOpen = host.onSchoolOpen?.((target) => onOpenRef.current(target))
    return () => {
      disposed = true
      window.clearTimeout(first)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('fanotes:school-refresh', onRefresh)
      window.removeEventListener('online', onRefresh)
      stopOpen?.()
      syncRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, settingsRef])

  return { refresh: (force = false) => { void syncRef.current?.refresh({ force }) } }
}
