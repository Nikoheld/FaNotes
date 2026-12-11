// The data source behind the linked FaNotes account, and the cached, cheap refresh around it.
import type { SchoolDataSource, SchoolEvent, SchoolGrade, SchoolSnapshot } from './types'

export const SCHULNETZ_API_PATH = '/api/v1/schulnetz'

const asText = (value: unknown) => (typeof value === 'string' ? value : '')

const cleanEvent = (raw: unknown): SchoolEvent | null => {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = asText(item.id)
  const start = asText(item.start)
  if (!id || !start) return null
  return {
    id, start, end: asText(item.end), text: asText(item.text), comment: asText(item.comment), room: asText(item.room),
    teachers: Array.isArray(item.teachers) ? item.teachers.filter((name): name is string => typeof name === 'string').slice(0, 8) : [],
    courseId: asText(item.courseId), courseName: asText(item.courseName), status: asText(item.status), eventType: asText(item.eventType),
    timetableText: asText(item.timetableText), marker: asText(item.marker), substitute: asText(item.substitute),
  }
}

const cleanGrade = (raw: unknown): SchoolGrade | null => {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = asText(item.id)
  if (!id) return null
  return {
    id, course: asText(item.course), courseId: asText(item.courseId), subject: asText(item.subject), title: asText(item.title), date: asText(item.date),
    mark: typeof item.mark === 'number' && Number.isFinite(item.mark) ? item.mark : null,
    weight: typeof item.weight === 'number' && Number.isFinite(item.weight) ? item.weight : 1,
    hidden: item.hidden === true, withheld: item.withheld === true,
  }
}

/** Defensive parse of the server's snapshot: anything unexpected is dropped, never thrown. */
export const parseSchoolSnapshot = (raw: unknown): SchoolSnapshot | null => {
  if (!raw || typeof raw !== 'object') return null
  const body = raw as Record<string, unknown>
  const list = <T,>(value: unknown, clean: (item: unknown) => T | null): T[] => (Array.isArray(value) ? value.map(clean).filter((item): item is T => item !== null) : [])
  return {
    revision: typeof body.revision === 'number' ? body.revision : 0,
    fetchedAt: asText(body.fetchedAt),
    grades: list(body.grades, cleanGrade),
    events: list(body.events, cleanEvent),
    exams: list(body.exams, cleanEvent),
  }
}

/**
 * How a request reaches the server. The desktop app sends it through the main process (`window.fanotes.schoolFetch`):
 * the Kanti+ routes carry no CORS headers, so the renderer could not read them itself.
 */
export type SchoolFetch = (path: '/status' | '/snapshot', headers: Record<string, string>) => Promise<unknown | null>

/** The real source: the account's Kanti+ link on the FaNotes server, with the account's bearer token. */
export const serverSchoolSource = (authHeaders: () => Record<string, string> | null, accountId: () => string, fetchJson: SchoolFetch): SchoolDataSource => {
  const get = async (path: '/status' | '/snapshot', extra: Record<string, string> = {}) => {
    const headers = authHeaders()
    if (!headers) return null
    try { return await fetchJson(path, { ...headers, ...extra }) } catch { return null }
  }
  return {
    linked: async () => {
      if (!authHeaders()) return { linked: false, account: '', reachable: true }
      const status = await get('/status') as { linked?: unknown, needsReauth?: unknown, revision?: unknown, lastPollAt?: unknown, lastError?: unknown } | null
      if (!status || typeof status !== 'object') return { linked: false, account: accountId(), reachable: false }
      const lastPollAt = asText(status.lastPollAt)
      const lastError = asText(status.lastError)
      // An expired link (needsReauth) is not an unlink: like offline, the cached schedule and the compared state stay
      // until the user signs in again, so nothing that changed meanwhile is lost and the calendar does not go blank.
      if (status.linked === true && status.needsReauth === true) return { linked: true, account: accountId(), reachable: false, reauth: true, lastPollAt, lastError }
      return { linked: status.linked === true, account: accountId(), reachable: true, revision: typeof status.revision === 'number' ? status.revision : undefined, lastPollAt, lastError }
    },
    // `weeks` makes the server send every timetable week it has, not just this one.
    snapshot: async () => parseSchoolSnapshot(await get('/snapshot', { 'X-Kanti-Timetable': 'weeks' })),
  }
}

export type SchoolStorage = { getItem: (key: string) => string | null, setItem: (key: string, value: string) => void, removeItem: (key: string) => void }
