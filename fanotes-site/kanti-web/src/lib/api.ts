// The one way the page talks to the server: same origin, the session cookie, JSON, and the
// session's CSRF token on every request that changes something.
import type { RoomOccupancy } from './freeRooms'
import type { AdminIndex, AdminUploadResult, ClassWeek, RoomWeek, TimetableSummary } from './timetables'
import { SCHEDULE_MODES, type ConnectionsQuery } from './commute'
import type { AlertSettings, Change, CommuteBoards, CommuteConfig, CommuteRoute, CommuteSettings, Connection, LinkStatus, Reveals, Session, Snapshot, Stop, Trip, TripDetail } from '../types'
import { whileHeld } from './update'

export const API = '/api/v1/kanti-web'

export interface PushStatus { enabled: boolean; subscribed: boolean; connections: string[]; host: string }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export interface Transport {
  (input: string, init: RequestInit): Promise<Response>
}

export const createApi = (transport: Transport = (input, init) => fetch(input, init)) => {
  let csrf = ''
  const send = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json'
      if (csrf) headers['X-Kanti-CSRF'] = csrf
    }
    let response: Response
    try {
      response = await transport(`${API}${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
      })
    } catch {
      throw new ApiError(0, 'offline')
    }
    const text = await response.text()
    let value: unknown = null
    try { value = text ? JSON.parse(text) : null } catch { value = null }
    if (!response.ok) {
      const message = value && typeof value === 'object' && 'error' in value ? String((value as { error: unknown }).error) : `HTTP ${response.status}`
      throw new ApiError(response.status, message)
    }
    return value as T
  }
  // A change on its way: no reload until the answer is here.
  const call = <T>(method: string, path: string, body?: unknown): Promise<T> => (method === 'GET' ? send<T>(method, path, body) : whileHeld(() => send<T>(method, path, body)))
  const connection = (id: string) => `/connections/${encodeURIComponent(id)}`
  return {
    setCsrf(value: string) { csrf = value },
    /** The session, or null when this browser is not signed in. */
    session: async (): Promise<Session | null> => {
      const answer = await call<Session & { signedIn: boolean }>('GET', '/session')
      if (!answer?.signedIn) {
        csrf = ''
        return null
      }
      csrf = answer.csrf
      return answer
    },
    /** Today's Mensa menu; public, same body as the app gets. */
    mensa: () => call<unknown>('GET', '/mensa'),
    logout: () => call<{ signedOut: boolean }>('POST', '/logout'),
    /** Web Push (notifications with the tab closed): the server's public VAPID key, this session's subscription state. */
    pushKey: () => call<{ enabled: boolean; publicKey: string }>('GET', '/push/key'),
    pushStatus: () => call<PushStatus>('GET', '/push/status'),
    pushSubscribe: (connectionId: string, subscription: PushSubscriptionJSON, lang: string) => call<PushStatus>('POST', '/push/subscribe', { connectionId, subscription, lang }),
    pushUnsubscribe: (connectionId?: string) => call<PushStatus>('POST', '/push/unsubscribe', connectionId ? { connectionId } : {}),
    prelogin: (email: string) => call<{ kdf: { algorithm: string; iterations: number; salt: string } }>('POST', '/prelogin', { email }),
    login: (email: string, authKey: string) => call<{ ok: boolean }>('POST', '/login', { email, authKey }),
    startPairing: () => call<{ code: string; expiresAt: string }>('POST', '/pair'),
    pairingStatus: () => call<{ status: 'waiting' | 'approved' | 'expired'; added?: number; expiresAt?: string; browser?: string }>('GET', '/pair'),
    cancelPairing: () => call<{ status: string }>('DELETE', '/pair'),
    /** A code the Kanti+ app showed (the other direction). */
    claimPairing: (code: string) => call<{ status: 'approved'; added: number }>('POST', '/pair/claim', { code }),
    snapshot: (id: string) => call<Snapshot>('GET', `${connection(id)}/snapshot`),
    status: (id: string) => call<LinkStatus>('GET', `${connection(id)}/status`),
    saveSettings: (id: string, settings: Partial<AlertSettings>) => call<LinkStatus>('PUT', `${connection(id)}/settings`, settings),
    changes: (id: string, since: number) => call<{ changes: Change[] }>('GET', `${connection(id)}/changes?since=${Math.max(0, Math.floor(since))}`),
    reveals: (id: string) => call<Reveals>('GET', `${connection(id)}/reveals`),
    reveal: (id: string, ids: string[]) => call<Reveals>('POST', `${connection(id)}/reveal`, { ids }),
    /** Other classes' and rooms' timetables; 404 when the connection is not the Alte Kanti. */
    timetables: (id: string) => call<TimetableSummary>('GET', `${connection(id)}/timetables`),
    timetableRoom: (id: string, room: string) => call<RoomWeek>('GET', `${connection(id)}/timetables/room/${encodeURIComponent(room)}`),
    /** Every room's week in one answer, for the free-room finder. */
    timetableRooms: (id: string) => call<RoomOccupancy>('GET', `${connection(id)}/timetables/rooms`),
    timetableClass: (id: string, code: string) => call<ClassWeek>('GET', `${connection(id)}/timetables/class/${encodeURIComponent(code)}`),
    /** Pendelstrecken: the stored routes and settings. */
    commute: (id: string) => call<CommuteConfig>('GET', `${connection(id)}/commute`),
    /** Saves the full list (the server drops or resets invalid fields and answers with what it kept). */
    saveCommute: (id: string, routes: CommuteRoute[], settings: Partial<CommuteSettings>) => call<CommuteConfig>('PUT', `${connection(id)}/commute`, { routes, settings, modes: [...SCHEDULE_MODES] }),
    commuteStops: (id: string, query: string) => call<{ stops: Stop[] }>('GET', `${connection(id)}/commute/stops?q=${encodeURIComponent(query)}`),
    commuteBoard: (id: string, route = '') => call<CommuteBoards>('GET', `${connection(id)}/commute/board${route ? `?route=${encodeURIComponent(route)}` : ''}`),
    commuteTrips: (id: string, route: string, at: string, timeType: 'depart' | 'arrive') => call<{ trips: Trip[] }>('GET', `${connection(id)}/commute/trips?route=${encodeURIComponent(route)}&at=${encodeURIComponent(at)}&timeType=${timeType}`),
    /** The connection detail: every stop of the trip with real times and the vehicle position. */
    commuteTrip: (id: string, route: string, trip: string, at: string, back = false) => call<TripDetail>('GET', `${connection(id)}/commute/trip?route=${encodeURIComponent(route)}&trip=${encodeURIComponent(trip)}&at=${encodeURIComponent(at)}${back ? '&dir=back' : ''}`),
    /** The connection picker of the route editor: up to 8 trips from `at`, before the route is saved. */
    commuteConnections: (id: string, query: ConnectionsQuery) => call<{ trips: Trip[]; stale?: boolean }>('GET', `${connection(id)}/commute/connections?${[
      `from=${encodeURIComponent(query.from)}`, `to=${encodeURIComponent(query.to)}`, ...query.vias.map((via) => `via=${encodeURIComponent(via)}`), `at=${encodeURIComponent(query.at)}`, `timeType=${query.timeType}`,
    ].join('&')}`),
    rename: (id: string, label: string) => call<Connection>('PATCH', connection(id), { label }),
    remove: (id: string) => call<{ removed: boolean; signedOut: boolean }>('DELETE', connection(id)),
  }
}

export type Api = ReturnType<typeof createApi>

/** The operator's upload: its own bearer token (kept in memory only), no session and no CSRF token. */
export const createAdminApi = (transport: Transport = (input, init) => fetch(input, init)) => {
  const call = async <T>(method: 'GET' | 'POST', token: string, body?: Blob): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token.trim()}` }
    if (body) headers['Content-Type'] = 'application/pdf'
    let response: Response
    try {
      response = await transport(`${API}/admin/timetable-pdf`, { method, headers, credentials: 'omit', cache: 'no-store', redirect: 'error', body })
    } catch {
      throw new ApiError(0, 'offline')
    }
    const text = await response.text()
    let value: unknown = null
    try { value = text ? JSON.parse(text) : null } catch { value = null }
    if (!response.ok) throw new ApiError(response.status, value && typeof value === 'object' && 'error' in value ? String((value as { error: unknown }).error) : `HTTP ${response.status}`)
    return value as T
  }
  return {
    index: (token: string) => call<AdminIndex>('GET', token),
    upload: (token: string, file: Blob) => whileHeld(() => call<AdminUploadResult>('POST', token, file)),
  }
}
