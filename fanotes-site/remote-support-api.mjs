import { createHash, timingSafeEqual } from 'node:crypto'
import { RateWindows, rateClientKey } from './rate-limit.mjs'

const PUBLIC_ORIGIN = process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch'
const TOKEN_PATTERN = /^[0-9a-f]{24}$/u
const MAX_BODY_BYTES = 1024 * 1024
const MAX_PENDING = 32
const SESSION_TTL_MS = 4 * 60 * 60 * 1000
const RESULT_TTL_MS = 10 * 60 * 1000
// Everything the relay holds is bounded: sessions, the size of one command and one result, what one session
// buffers, and what all sessions together buffer (the relay shares its process with sync and the website).
const MAX_SESSIONS = 200
// Registration needs no account, so one client must not be able to fill every slot: it keeps a few sessions (its
// oldest goes first), and when the relay is full a session nobody has ever polled or commanded makes room.
const MAX_SESSIONS_PER_CLIENT = 8
const UNUSED_SESSION_GRACE_MS = 5 * 60 * 1000
const MAX_COMMAND_BYTES = 32 * 1024
const MAX_RESULT_BYTES = 256 * 1024
const MAX_RESULTS = 64
const MAX_SESSION_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const RESULT_ID = /^rs([1-9]\d{0,8})$/u

const rateWindows = new RateWindows()
const sessions = new Map()
let totalBytes = 0

class RemoteSupportApiError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
  }
}

const fail = (status, publicMessage) => {
  throw new RemoteSupportApiError(status, publicMessage)
}

const clientAddress = (request) => rateClientKey(request)

const rateLimit = (key, maximum, windowMs) => {
  const now = Date.now()
  const current = rateWindows.get(key)
  if (!current || current.until <= now) {
    rateWindows.set(key, { count: 1, until: now + windowMs })
    return
  }
  if (current.count >= maximum) fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.')
  current.count += 1
}

const normalizeToken = (value) => String(value || '').replace(/[^0-9a-fA-F]/gu, '').toLowerCase()

const tokenKey = (token) => createHash('sha256').update(normalizeToken(token)).digest('hex')

const tokensEqual = (expected, provided) => {
  const left = Buffer.from(normalizeToken(expected), 'utf8')
  const right = Buffer.from(normalizeToken(provided), 'utf8')
  if (left.length !== right.length || left.length === 0) return false
  return timingSafeEqual(left, right)
}

export const extractRemoteSupportToken = (request, body) => {
  const header = request.headers.authorization
  if (typeof header === 'string' && header.startsWith('Bearer ')) return normalizeToken(header.slice(7))
  if (typeof body?.token === 'string') return normalizeToken(body.token)
  return ''
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-FaNotes-Remote-Support',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
}

const writeJson = (response, status, value) => {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...corsHeaders,
  })
  response.end(body)
}

const readJsonBody = async (request) => {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) fail(413, 'Die Anfrage ist zu groß.')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    fail(400, 'Ungültiges JSON.')
  }
}

/** Bytes a session buffers (pending commands and stored results); `delta` may be negative. */
const charge = (session, delta) => {
  session.bytes = Math.max(0, (session.bytes ?? 0) + delta)
  totalBytes = Math.max(0, totalBytes + delta)
}

const dropSession = (key) => {
  const session = sessions.get(key)
  if (!session) return
  totalBytes = Math.max(0, totalBytes - (session.bytes ?? 0))
  sessions.delete(key)
}

const sweepResults = (session, now = Date.now()) => {
  for (const [key, entry] of session.results) {
    if (now - entry.at > RESULT_TTL_MS) {
      session.results.delete(key)
      charge(session, -(entry.bytes ?? 0))
    }
  }
}

const sweepSessions = (now = Date.now()) => {
  for (const [key, session] of sessions) {
    if (session.expiresAt <= now) dropSession(key)
    else sweepResults(session, now)
  }
}

const sweepTimer = setInterval(() => sweepSessions(), 60_000)
sweepTimer.unref?.()

export const resetRemoteSupportRelayForTests = () => {
  sessions.clear()
  rateWindows.clear()
  totalBytes = 0
}

/** Test hook: what the relay holds. */
export const remoteSupportRelayUsage = () => ({ sessions: sessions.size, bytes: totalBytes })

const requireSession = (token) => {
  const session = sessions.get(tokenKey(token))
  if (!session || !tokensEqual(session.token, token)) fail(401, 'Anmeldung fehlgeschlagen.')
  if (session.expiresAt <= Date.now()) {
    dropSession(tokenKey(token))
    fail(401, 'Anmeldung fehlgeschlagen.')
  }
  session.used = true
  sweepResults(session)
  return session
}

/** Drops the oldest session for which `matches` holds; true when one was dropped. */
const evictOldest = (matches) => {
  let oldestKey = null
  let oldestAt = Infinity
  for (const [key, session] of sessions) {
    if (matches(session) && session.createdAt < oldestAt) {
      oldestKey = key
      oldestAt = session.createdAt
    }
  }
  if (oldestKey === null) return false
  dropSession(oldestKey)
  return true
}

const registerSession = (token, owner = '') => {
  if (!TOKEN_PATTERN.test(token)) fail(400, 'Der Sitzungscode ist ungültig.')
  const now = Date.now()
  const key = tokenKey(token)
  const existing = sessions.get(key)
  if (!existing && owner) {
    let held = 0
    for (const session of sessions.values()) if (session.owner === owner) held += 1
    if (held >= MAX_SESSIONS_PER_CLIENT) evictOldest((session) => session.owner === owner)
  }
  if (!existing && sessions.size >= MAX_SESSIONS) {
    sweepSessions(now)
    if (sessions.size >= MAX_SESSIONS) evictOldest((session) => !session.used && now - session.createdAt > UNUSED_SESSION_GRACE_MS)
    if (sessions.size >= MAX_SESSIONS) fail(503, 'Remote Support ist gerade ausgelastet. Bitte später erneut versuchen.')
  }
  const next = {
    token,
    owner: existing?.owner ?? owner,
    used: existing?.used ?? false,
    createdAt: existing?.createdAt || now,
    expiresAt: now + SESSION_TTL_MS,
    pending: existing?.pending || [],
    results: existing?.results || new Map(),
    nextId: existing?.nextId || 1,
    bytes: existing?.bytes ?? 0,
  }
  sessions.set(key, next)
  return next
}

export const enqueueRemoteSupportCommand = (session, command) => {
  if (!command || typeof command !== 'object' || typeof command.kind !== 'string') fail(400, 'Ungültiger Befehl.')
  const bytes = Buffer.byteLength(JSON.stringify(command))
  if (bytes > MAX_COMMAND_BYTES) fail(413, 'Der Befehl ist zu groß.')
  if ((session.bytes ?? 0) + bytes > MAX_SESSION_BYTES || totalBytes + bytes > MAX_TOTAL_BYTES) fail(503, 'Remote Support ist gerade ausgelastet. Bitte später erneut versuchen.')
  const id = `rs${session.nextId}`
  session.nextId += 1
  session.pending.push({ id, command, queuedAt: Date.now(), bytes })
  charge(session, bytes)
  if (session.pending.length > MAX_PENDING) charge(session, -(session.pending.shift().bytes ?? 0))
  return id
}

export const takeRemoteSupportPending = (session) => {
  const pending = session.pending
  session.pending = []
  charge(session, -pending.reduce((sum, item) => sum + (item.bytes ?? 0), 0))
  return pending.map(({ bytes: _bytes, ...item }) => item)
}

const SECRET_RESULT_KEY = /(?:apikey|api_key|token|secret|password|passwd|credential|cookie|authorization|customcss)/iu

const redactRemoteSupportValue = (value, depth = 0) => {
  if (depth > 6 || value == null) return value == null ? value : null
  if (typeof value === 'string') {
    if (value.startsWith('data:') || value.length > 2_000) return ''
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 200).map((entry) => redactRemoteSupportValue(entry, depth + 1))
  if (typeof value !== 'object') return null
  const redacted = {}
  for (const [key, entry] of Object.entries(value).slice(0, 200)) {
    if (key.length > 128 || SECRET_RESULT_KEY.test(key) || key === 'snapshot' || key === '__proto__') continue
    redacted[key] = redactRemoteSupportValue(entry, depth + 1)
  }
  return redacted
}

export const storeRemoteSupportResult = (session, id, result) => {
  if (typeof id !== 'string' || !id) fail(400, 'Die Ergebnis-ID fehlt.')
  // Only the id of a command this session queued: no free-form keys.
  const number = RESULT_ID.exec(id)
  if (!number || Number(number[1]) >= (session.nextId || 1)) fail(400, 'Die Ergebnis-ID ist ungültig.')
  const redacted = redactRemoteSupportValue(result)
  const bytes = Buffer.byteLength(JSON.stringify(redacted ?? null))
  if (bytes > MAX_RESULT_BYTES) fail(413, 'Das Ergebnis ist zu groß.')
  sweepResults(session)
  const previous = session.results.get(id)
  const growth = bytes - (previous?.bytes ?? 0)
  if (!previous && session.results.size >= MAX_RESULTS) fail(503, 'Remote Support ist gerade ausgelastet. Bitte später erneut versuchen.')
  if ((session.bytes ?? 0) + growth > MAX_SESSION_BYTES || totalBytes + growth > MAX_TOTAL_BYTES) fail(503, 'Remote Support ist gerade ausgelastet. Bitte später erneut versuchen.')
  session.results.set(id, { result: redacted, at: Date.now(), bytes })
  charge(session, growth)
}

export const readRemoteSupportResult = (session, id) => {
  const entry = session.results.get(id)
  if (!entry) return { ready: false }
  return { ready: true, result: entry.result }
}

export const handleRemoteSupportRequest = async (request, response, url) => {
  if (url.pathname !== '/api/v1/remote-support' && !url.pathname.startsWith('/api/v1/remote-support/')) return false
  if (request.method === 'OPTIONS') {
    response.writeHead(204, { ...corsHeaders, 'Access-Control-Max-Age': '600' })
    response.end()
    return true
  }

  try {
    if (url.pathname === '/api/v1/remote-support/session' && request.method === 'PUT') {
      rateLimit(`rs-reg:${clientAddress(request)}`, 20, 60_000)
      const body = await readJsonBody(request)
      const token = extractRemoteSupportToken(request, body)
      registerSession(token, clientAddress(request))
      writeJson(response, 200, { ok: true })
      return true
    }

    if (url.pathname === '/api/v1/remote-support/session' && request.method === 'DELETE') {
      rateLimit(`rs-end:${clientAddress(request)}`, 60, 60_000)
      const token = extractRemoteSupportToken(request, {})
      dropSession(tokenKey(token))
      writeJson(response, 200, { ok: true })
      return true
    }

    if (url.pathname === '/api/v1/remote-support/poll' && request.method === 'GET') {
      rateLimit(`rs-poll:${clientAddress(request)}`, 90, 60_000)
      const token = extractRemoteSupportToken(request, {})
      const session = requireSession(token)
      writeJson(response, 200, { commands: takeRemoteSupportPending(session) })
      return true
    }

    if (url.pathname === '/api/v1/remote-support/command' && request.method === 'POST') {
      rateLimit(`rs-cmd:${clientAddress(request)}`, 40, 60_000)
      const body = await readJsonBody(request)
      const token = extractRemoteSupportToken(request, body)
      const session = requireSession(token)
      const id = enqueueRemoteSupportCommand(session, body.command)
      writeJson(response, 202, { id })
      return true
    }

    if (url.pathname === '/api/v1/remote-support/result' && request.method === 'POST') {
      rateLimit(`rs-result:${clientAddress(request)}`, 120, 60_000)
      const body = await readJsonBody(request)
      const token = extractRemoteSupportToken(request, body)
      const session = requireSession(token)
      storeRemoteSupportResult(session, body.id, body.result)
      writeJson(response, 200, { ok: true })
      return true
    }

    const resultMatch = /^\/api\/v1\/remote-support\/result\/([^/]+)$/u.exec(url.pathname)
    if (resultMatch && request.method === 'GET') {
      rateLimit(`rs-read:${clientAddress(request)}`, 240, 60_000)
      const token = extractRemoteSupportToken(request, {})
      const session = requireSession(token)
      writeJson(response, 200, readRemoteSupportResult(session, resultMatch[1]))
      return true
    }

    writeJson(response, 404, { error: 'Remote-Support-Endpunkt nicht gefunden.' })
    return true
  } catch (error) {
    const status = error instanceof RemoteSupportApiError ? error.status : 500
    writeJson(response, status, { error: error.publicMessage || 'Remote Support ist nicht verfügbar.' })
    return true
  }
}

void PUBLIC_ORIGIN
