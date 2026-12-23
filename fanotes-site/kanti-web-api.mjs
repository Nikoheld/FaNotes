// Kanti+ im Browser (schulnetz.fasrv.ch): browser sessions on top of the Kanti+ server.
//
// The browser holds one opaque, HttpOnly session cookie. It never receives a Schulnetz cookie, a
// FaNotes token or an app identity token. A session lists the school connections it may read:
// connections the app shared through a pairing code, or the connection of the FaNotes account the
// browser signed in with. Every read goes through the same Schulnetz runtime the app uses, so the
// browser sees the app's snapshot, change feed, alert settings and hidden grades.
//
// Layout under <schulnetz root>/web/ (0700, files 0600):
//   sessions/<sha256(token)>.json   one browser session
//   pairings/<sha256(code)>.json    one pairing code, at most ten minutes old

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { writeFileAtomic } from './atomic-file.mjs'
import { credentialOr } from './credentials.mjs'
import { CLASS_CODE, MAX_PDF_BYTES, ROOM_NAME } from './class-timetables.mjs'
import { accountAcceptsAuthKey, loadSyncAccountByEmail, syncAuthStamp, syncPreloginKdf } from './sync-api.mjs'
import { prepareGradeNotifications, unrevealedGradeIds, webGradeView, webGradeHistoryView } from './schulnetz-logic.mjs'
import { rateClientKey } from './rate-limit.mjs'
import { createServiceLog } from './service-log.mjs'
import { parsePushSubscription, pushEndpointHost } from './web-push.mjs'

export const KANTI_WEB_PREFIX = '/api/v1/kanti-web'
export const SESSION_COOKIE = '__Host-kanti'
export const PAIR_COOKIE = '__Host-kanti-pair'
const DAY_MS = 24 * 60 * 60 * 1000
export const SESSION_IDLE_MS = 30 * DAY_MS
export const SESSION_MAX_MS = 90 * DAY_MS
const SESSION_TOUCH_MS = 6 * 60 * 60 * 1000
export const PAIR_TTL_MS = 10 * 60 * 1000
export const MAX_WEB_CONNECTIONS = 6
const MAX_BODY = 16 * 1024
const ADMIN_FAIL_LIMIT = 10
const ADMIN_FAIL_WINDOW_MS = 60 * 60 * 1000
const MAX_SESSIONS = 5000
const SWEEP_MS = 15 * 60 * 1000
const LIMIT_WINDOW_MS = 15 * 60 * 1000
export const PAIRING_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u
const HASH_PATTERN = /^[a-f0-9]{64}$/u
const CONNECTION_ID = /^[a-f0-9]{12}$/u
const EMPTY_SNAPSHOT = Object.freeze({ revision: 0, grades: [], events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], kontoSaldo: '', startMessages: [] })

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex')
const webError = (status, message) => {
  const error = new Error('kanti-web')
  error.status = status
  error.publicMessage = message
  return error
}
const fail = (status, message) => { throw webError(status, message) }
// The response is sent by the caller. The request is closed after that, so the rest of the body is not read.
const failLarge = (request, message) => {
  const error = webError(413, message)
  error.releaseRequest = request
  throw error
}
const BAD_QUERY = 'Ungültige Anfrage.'
const REVEAL_ID = /^[A-Za-z0-9_-]{1,64}$/u
const ROUTE_ID = /^[a-f0-9]{12}$/u
const AT_VALUE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?$/u

/** One value. A repeated parameter is rejected so `since=1&since=9` cannot mean two different things. */
const soleParam = (params, name) => {
  const all = params.getAll(name)
  if (all.length > 1) fail(400, BAD_QUERY)
  return all.length === 1 ? all[0] : null
}

/** Missing or blank stays `fallback`. Anything else must be an integer inside the range. */
const queryInt = (params, name, { min, max, fallback }) => {
  const raw = soleParam(params, name)
  if (raw == null || raw === '') return fallback
  if (!/^(0|[1-9][0-9]{0,15})$/u.test(raw)) fail(400, BAD_QUERY)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, BAD_QUERY)
  return value
}

const queryChoice = (params, name, allowed, fallback) => {
  const raw = soleParam(params, name)
  if (raw == null || raw === '') return fallback
  if (!allowed.includes(raw)) fail(400, BAD_QUERY)
  return raw
}

const queryText = (params, name, max) => {
  const raw = soleParam(params, name)
  if (raw == null) return ''
  if (raw.length > max || /[\u0000-\u001f\u007f]/u.test(raw)) fail(400, BAD_QUERY)
  return raw
}

/** `limit` absent: the caller returns the whole list, as the web app does today. */
const pageWindow = (params) => {
  const limitGiven = soleParam(params, 'limit')
  const offsetGiven = soleParam(params, 'offset')
  if ((limitGiven == null || limitGiven === '') && (offsetGiven == null || offsetGiven === '')) return null
  if (offsetGiven != null && offsetGiven !== '' && (limitGiven == null || limitGiven === '')) fail(400, BAD_QUERY)
  const limit = queryInt(params, 'limit', { min: 1, max: 100, fallback: null })
  if (limit == null) fail(400, BAD_QUERY)
  return { limit, offset: queryInt(params, 'offset', { min: 0, max: 100_000, fallback: 0 }) }
}

const slicePage = (items, page) => {
  const pageItems = items.slice(page.offset, page.offset + page.limit)
  const next = page.offset + pageItems.length < items.length ? page.offset + pageItems.length : null
  return { pageItems, total: items.length, next }
}

const atParam = (params) => {
  const at = queryText(params, 'at', 40)
  if (at && !AT_VALUE.test(at)) fail(400, BAD_QUERY)
  return at
}
const sameText = (left, right) => {
  const a = Buffer.from(String(left ?? ''))
  const b = Buffer.from(String(right ?? ''))
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

/** "ab12-cd34", "AB12 CD34" and "AB12CD34" are one code. O reads as 0, I and L as 1 (Crockford). */
export const normalizePairingCode = (raw) => {
  const cleaned = String(raw ?? '').toUpperCase().replace(/[\s-]/gu, '').replace(/O/gu, '0').replace(/[IL]/gu, '1')
  if (cleaned.length !== 8) return ''
  for (const char of cleaned) if (!PAIRING_ALPHABET.includes(char)) return ''
  return cleaned
}
export const formatPairingCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`
const newPairingCode = () => Array.from({ length: 8 }, () => PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)]).join('')

/** A coarse description the app shows before the user approves: browser family and system only. */
export const browserLabel = (userAgent) => {
  const ua = String(userAgent || '').slice(0, 512)
  const browser = /Edg(e|A|iOS)?\//u.test(ua) ? 'Edge'
    : /OPR\/|Opera/u.test(ua) ? 'Opera'
      : /Firefox\/|FxiOS\//u.test(ua) ? 'Firefox'
        : /Chrome\/|CriOS\//u.test(ua) ? 'Chrome'
          : /Safari\//u.test(ua) ? 'Safari' : 'Browser'
  const system = /Windows/u.test(ua) ? 'Windows'
    : /iPhone|iPad|iPod/u.test(ua) ? 'iOS'
      : /Android/u.test(ua) ? 'Android'
        : /CrOS/u.test(ua) ? 'ChromeOS'
          : /Macintosh|Mac OS X/u.test(ua) ? 'macOS'
            : /Linux/u.test(ua) ? 'Linux' : ''
  return system ? `${browser} · ${system}` : browser
}

const cleanLabel = (raw, fallback) => {
  const text = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40)
  return text || fallback
}

// Only the fields a session connection is allowed to keep. A saved id or addedAt must not replace the new ones.
const pairedConnection = (connection) => ({
  accountId: connection.accountId,
  provider: connection.provider === 'tam' ? 'tam' : 'schulnetz',
  label: cleanLabel(connection.label, connection.provider === 'tam' ? 'TAM' : 'Schulnetz'),
  baseUrl: typeof connection.baseUrl === 'string' ? connection.baseUrl.slice(0, 200) : '',
  source: 'pair',
  // The FaNotes account's authentication stamp when the app paired it (see authorize); a guest identity has none.
  ...(typeof connection.stamp === 'string' && connection.stamp && connection.stamp.length <= 200 ? { stamp: connection.stamp } : {}),
})

export const parseCookies = (header) => {
  const out = {}
  for (const part of String(header || '').split(';')) {
    const cut = part.indexOf('=')
    if (cut <= 0) continue
    const name = part.slice(0, cut).trim()
    if (!(name in out)) out[name] = part.slice(cut + 1).trim()
  }
  return out
}

/** Sessions and pairing codes on disk. One process owns the directory; writes are serialised per key. */
export const createKantiWebStore = (options = {}) => {
  const root = resolve(options.root || process.env.FANOTES_SCHULNETZ_DIR || '/var/lib/fanotes-schulnetz', 'web')
  const now = options.now || (() => new Date())
  const stampOf = options.syncAuthStamp || syncAuthStamp
  const sessionsDir = resolve(root, 'sessions')
  const pairingsDir = resolve(root, 'pairings')
  const tails = new Map()
  const locked = (key, task) => {
    const previous = tails.get(key) || Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(() => undefined, () => undefined)
    tails.set(key, tail)
    tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
    return run
  }

  const readJson = async (file) => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (error) {
      // A missing or broken file is absent. Any other read error must not look the same, or a live session is deleted.
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }
  const writeJson = async (file, value, flag) => {
    await fs.mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 })
    if (flag === 'wx') {
      await fs.writeFile(file, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
      return
    }
    await writeFileAtomic(file, JSON.stringify(value))
  }
  const sessionPath = (hash) => {
    if (!HASH_PATTERN.test(hash)) fail(400, 'Ungültige Sitzung.')
    return resolve(sessionsDir, `${hash}.json`)
  }
  const pairingPath = (hash) => {
    if (!HASH_PATTERN.test(hash)) fail(400, 'Ungültiger Code.')
    return resolve(pairingsDir, `${hash}.json`)
  }
  const nowMs = () => now().getTime()
  const alive = (session) => Boolean(session && session.v === 1 && Date.parse(session.expiresAt) > nowMs() && Date.parse(session.maxUntil) > nowMs())
  // A missing expiry can still end the session. A value that is not a time must not look finished.
  const instantKnown = (value) => value == null || value === '' || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
  const expiryKnown = (session) => instantKnown(session?.expiresAt) && instantKnown(session?.maxUntil)
  // A missing version can go. Any other version, including one that is not a number, must not look dead.
  const otherVersion = (session) => Boolean(session) && Object.hasOwn(session, 'v') && session.v != null && session.v !== 1
  const plainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
  const ACCOUNT_ID = /^[a-f0-9]{32}$/u
  const connectionKnown = (item) => plainObject(item)
    && typeof item.id === 'string' && CONNECTION_ID.test(item.id)
    && typeof item.accountId === 'string' && ACCOUNT_ID.test(item.accountId)
    && typeof item.source === 'string' && item.source.length > 0 && item.source.length <= 32
  // An empty list is a real session with nothing left in it. A list or sign-in of another shape is not.
  const sessionShapeKnown = (session) => plainObject(session)
    && Array.isArray(session.connections)
    && session.connections.every(connectionKnown)
    && (session.fanotes == null || (
      plainObject(session.fanotes)
      && typeof session.fanotes.accountId === 'string' && ACCOUNT_ID.test(session.fanotes.accountId)
      && typeof session.fanotes.stamp === 'string' && session.fanotes.stamp.length > 0 && session.fanotes.stamp.length <= 200
    ))

  // Web Push (session.push): one browser subscription per session and the connection ids it is on
  // for. Anything that no longer matches a connection of the session is dropped whenever the session
  // is saved, so removing a connection, an account or a sign-in also removes its subscription.
  const pushedConnections = (session) => {
    const push = session.push
    if (!plainObject(push) || typeof push.endpoint !== 'string') return []
    const ids = new Set((session.connections || []).map((connection) => connection.id))
    return (Array.isArray(push.connections) ? push.connections : []).filter((id) => ids.has(id))
  }
  const pushedAccountIds = (session) => {
    const on = new Set(pushedConnections(session))
    return [...new Set((session.connections || []).filter((connection) => on.has(connection.id)).map((connection) => connection.accountId))]
  }
  const prunePush = (session) => {
    if (session.push == null) return session
    const connections = pushedConnections(session)
    if (!connections.length) {
      const { push: _gone, ...rest } = session
      return rest
    }
    return connections.length === session.push.connections.length ? session : { ...session, push: { ...session.push, connections } }
  }

  // Which sessions read which identity, so the app's status call does not scan the directory.
  let index = null
  const indexEntry = (session) => ({
    publicId: session.publicId,
    accountIds: [...new Set((session.connections || []).map((connection) => connection.accountId))],
    pushAccountIds: pushedAccountIds(session),
    expiresAt: session.expiresAt,
    maxUntil: session.maxUntil,
  })
  const loadIndex = async () => {
    if (index) return index
    const built = new Map()
    const names = await fs.readdir(sessionsDir).catch(() => [])
    for (const name of names.filter((item) => /^[a-f0-9]{64}\.json$/u.test(item)).slice(0, MAX_SESSIONS)) {
      let session
      try {
        session = await readJson(resolve(sessionsDir, name))
      } catch {
        // Leave an unreadable session out of this pass. The file stays, and a later start can read it.
        continue
      }
      // A version 1 session whose connections are not connections stays on disk and out of this index.
      if (alive(session) && sessionShapeKnown(session)) built.set(name.slice(0, 64), indexEntry(session))
    }
    index ??= built
    return index
  }

  const readSession = async (hash) => {
    const session = await readJson(sessionPath(hash))
    // A missing, broken, or expired session can go. A file of another version must not look dead, or the next request deletes it.
    if (otherVersion(session)) throw Object.assign(new Error('session'), { code: 'EBADMSG' })
    // A connection list or sign-in that is not the known shape must not look empty, or the next request deletes the session or drops that field.
    if (session && session.v === 1 && !sessionShapeKnown(session)) throw Object.assign(new Error('session'), { code: 'EBADMSG' })
    // A saved expiry that is not a time must not look finished, or the next request deletes the session.
    if (session && session.v === 1 && !expiryKnown(session)) throw Object.assign(new Error('session'), { code: 'EBADMSG' })
    return alive(session) ? session : null
  }
  const saveSession = async (hash, session) => {
    const kept = prunePush(session)
    await writeJson(sessionPath(hash), kept)
    ;(await loadIndex()).set(hash, indexEntry(kept))
  }
  const deleteSession = async (hash) => {
    await fs.rm(sessionPath(hash), { force: true })
    ;(await loadIndex()).delete(hash)
  }

  /** Read, change and write one session under its lock. The mutator returns the session, 'delete' or null (no change). */
  const updateSession = (hash, mutator) => locked(`session:${hash}`, async () => {
    const session = await readSession(hash)
    if (!session) {
      await deleteSession(hash)
      return null
    }
    const result = await mutator(session)
    if (result === 'delete') {
      await deleteSession(hash)
      return null
    }
    if (result) await saveSession(hash, result)
    return result || session
  })

  const sessionFromToken = async (token) => {
    if (!TOKEN_PATTERN.test(String(token || ''))) return null
    const hash = sha256(token)
    const session = await readSession(hash)
    if (!session) {
      await fs.rm(sessionPath(hash), { force: true }).catch(() => undefined)
      return null
    }
    return { hash, session }
  }

  const createSession = async (browser, connections, fanotes = null) => {
    const token = randomBytes(32).toString('base64url')
    const hash = sha256(token)
    const at = now()
    const session = {
      v: 1,
      publicId: randomBytes(8).toString('hex'),
      createdAt: at.toISOString(),
      lastSeenAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + SESSION_IDLE_MS).toISOString(),
      maxUntil: new Date(at.getTime() + SESSION_MAX_MS).toISOString(),
      csrf: randomBytes(24).toString('base64url'),
      browser,
      fanotes,
      connections,
    }
    await saveSession(hash, session)
    return { token, hash, session }
  }

  const newConnection = (fields) => ({ id: randomBytes(6).toString('hex'), addedAt: now().toISOString(), ...fields })

  /**
   * Adds connections an identity not yet in the session brings; keeps at most six. `added` counts what was really
   * stored. With `makeRoom`, a full session drops its oldest other connection for a FaNotes sign-in entry.
   */
  const mergeCounted = (session, incoming, { makeRoom = false } = {}) => {
    const connections = [...(session.connections || [])]
    let added = 0
    for (const item of incoming) {
      if (connections.some((connection) => connection.accountId === item.accountId)) continue
      if (connections.length >= MAX_WEB_CONNECTIONS) {
        const oldest = makeRoom && item.source === 'fanotes' ? connections.findIndex((connection) => connection.source !== 'fanotes') : -1
        if (oldest < 0) break
        connections.splice(oldest, 1)
      }
      connections.push(newConnection(item))
      added += 1
    }
    return { connections, added }
  }
  const mergeConnections = (session, incoming, options) => mergeCounted(session, incoming, options).connections

  // ── Pairing codes ─────────────────────────────────────────────────────────

  // A missing version can go. Any other version must not look unused, or the sweep deletes it once its old expiry has passed.
  const otherPairingVersion = (record) => Boolean(record) && typeof record === 'object' && Object.hasOwn(record, 'v') && record.v != null && record.v !== 1
  // A missing or unreadable expiry must not look still open, or the code never expires.
  const pairingExpiryKnown = (value) => typeof value === 'string' && value !== '' && Number.isFinite(Date.parse(value))
  // A connection list that is not a list must not be claimed, or the claim deletes the code and then fails.
  const pairingShapeKnown = (record) => Array.isArray(record?.connections)
    && record.connections.every((item) => item && typeof item === 'object' && !Array.isArray(item) && typeof item.accountId === 'string' && ACCOUNT_ID.test(item.accountId))
    && (record.finished == null || typeof record.finished === 'boolean')
    && (record.offer == null || typeof record.offer === 'boolean')
  const readPairing = async (rawCode) => {
    const code = normalizePairingCode(rawCode)
    if (!code) return null
    const file = pairingPath(sha256(`code:${code}`))
    const record = await readJson(file)
    if (!record) return null
    if (otherPairingVersion(record)) throw Object.assign(new Error('pairing'), { code: 'EBADMSG' })
    if (record.v !== 1) return null
    if (!pairingExpiryKnown(record.expiresAt)) throw Object.assign(new Error('pairing'), { code: 'EBADMSG' })
    if (!pairingShapeKnown(record)) throw Object.assign(new Error('pairing'), { code: 'EBADMSG' })
    if (Date.parse(record.expiresAt) <= nowMs()) {
      await fs.rm(file, { force: true })
      return null
    }
    return { code, file, record }
  }

  const createPairing = async (browser) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = newPairingCode()
      const secret = randomBytes(32).toString('base64url')
      const expiresAt = new Date(nowMs() + PAIR_TTL_MS).toISOString()
      const record = { v: 1, secretHash: sha256(secret), browser, createdAt: now().toISOString(), expiresAt, connections: [], finished: false }
      try {
        await writeJson(pairingPath(sha256(`code:${code}`)), record, 'wx')
        return { code, cookie: `${code}.${secret}`, expiresAt }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    fail(503, 'Bitte gleich nochmals versuchen.')
  }

  /** The pairing this browser started: the cookie holds the code and a secret only that browser has. */
  const pairingFromCookie = async (cookie) => {
    const [code, secret] = String(cookie || '').split('.')
    if (!code || !secret || !TOKEN_PATTERN.test(secret)) return null
    const found = await readPairing(code)
    if (!found || !sameText(found.record.secretHash, sha256(secret))) return null
    return found
  }

  const deletePairing = async (found) => { if (found?.file) await fs.rm(found.file, { force: true }) }

  /** App side: the browser description for a code, before the user approves. */
  const lookupPairing = async (rawCode) => {
    const found = await readPairing(rawCode)
    if (!found || found.record.finished || found.record.offer === true) return null
    return { browser: found.record.browser, expiresAt: found.record.expiresAt, added: found.record.connections.length }
  }

  /** App side: one identity joins the pairing; `finish` approves it for the browser. */
  const joinPairing = async (rawCode, entry, finish) => {
    const code = normalizePairingCode(rawCode)
    if (!code) return { missing: true }
    return locked(`pair:${code}`, async () => {
      const found = await readPairing(code)
      if (!found) return { missing: true }
      const { record, file } = found
      if (record.finished) return { finished: true }
      if (!record.connections.some((connection) => connection.accountId === entry.accountId)) {
        if (record.connections.length >= MAX_WEB_CONNECTIONS) return { full: true }
        record.connections.push(entry)
      }
      if (finish) record.finished = true
      await writeJson(file, record)
      return { record }
    })
  }

  /**
   * App side, the other direction: the app shows a code and the user types it into the browser. The
   * offer has no browser secret; the app adds its connections with joinPairing and finishes it, and
   * the browser claims it with the code alone (single use, 10 minutes, failed claims rate-limited).
   */
  const createOffer = async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = newPairingCode()
      const expiresAt = new Date(nowMs() + PAIR_TTL_MS).toISOString()
      const record = { v: 1, offer: true, secretHash: '', browser: '', createdAt: now().toISOString(), expiresAt, connections: [], finished: false }
      try {
        await writeJson(pairingPath(sha256(`code:${code}`)), record, 'wx')
        return { code, expiresAt }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
    }
    fail(503, 'Bitte gleich nochmals versuchen.')
  }

  /** Browser side: the code an app showed. Only a finished offer is claimed; anything else is unknown. */
  const claimOffer = async (rawCode, browser, current) => {
    const code = normalizePairingCode(rawCode)
    if (!code) return null
    return locked(`pair:${code}`, async () => {
      const fresh = await readPairing(code)
      if (!fresh || fresh.record.offer !== true) return null
      if (!fresh.record.finished) return { waiting: true }
      await deletePairing(fresh)
      const incoming = fresh.record.connections.map(pairedConnection)
      if (!incoming.length) return null
      if (current) {
        let added = 0
        const updated = await updateSession(current.hash, (session) => {
          const merged = mergeCounted(session, incoming)
          added = merged.added
          return { ...session, connections: merged.connections }
        })
        if (updated) return { hash: current.hash, session: updated, token: null, added }
      }
      const merged = mergeCounted({ connections: [] }, incoming)
      const created = await createSession(browser, merged.connections)
      return { ...created, added: merged.added }
    })
  }

  /** Browser side: an approved pairing becomes (or extends) this browser's session. Single use. */
  const claimPairing = async (found, current) => locked(`pair:${found.code}`, async () => {
    const fresh = await readPairing(found.code)
    if (!fresh || !fresh.record.finished || !sameText(fresh.record.secretHash, found.record.secretHash)) return null
    await deletePairing(fresh)
    const incoming = fresh.record.connections.map(pairedConnection)
    if (!incoming.length) return null
    if (current) {
      let added = 0
      const updated = await updateSession(current.hash, (session) => {
        const merged = mergeCounted(session, incoming)
        added = merged.added
        return { ...session, connections: merged.connections }
      })
      if (updated) return { hash: current.hash, session: updated, token: null, added }
    }
    const merged = mergeCounted({ connections: [] }, incoming)
    const created = await createSession(fresh.record.browser, merged.connections)
    return { ...created, added: merged.added }
  })

  // ── Per identity (the app's view) ───────────────────────────────────────

  const sessionsReading = async (accountId) => {
    const out = []
    for (const [hash, entry] of await loadIndex()) {
      if (!entry.accountIds.includes(accountId)) continue
      if (Date.parse(entry.expiresAt) <= nowMs() || Date.parse(entry.maxUntil) <= nowMs()) continue
      out.push(hash)
    }
    return out
  }

  const sessionsFor = async (accountId) => {
    const out = []
    for (const hash of await sessionsReading(accountId)) {
      const session = await readSession(hash)
      if (!session) continue
      out.push({ id: session.publicId, browser: session.browser, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt })
    }
    return out.sort((left, right) => String(right.lastSeenAt).localeCompare(String(left.lastSeenAt)))
  }

  const countFor = async (accountId) => (await sessionsReading(accountId)).length

  /** The app takes its identity back from one browser. The session ends when nothing is left in it. */
  const revoke = async (accountId, publicId) => {
    for (const hash of await sessionsReading(accountId)) {
      if ((await loadIndex()).get(hash)?.publicId !== publicId) continue
      let removed = false
      await updateSession(hash, (session) => {
        const connections = (session.connections || []).filter((connection) => connection.accountId !== accountId)
        removed = connections.length !== (session.connections || []).length
        if (!connections.length) return 'delete'
        const fanotes = session.fanotes?.accountId === accountId ? null : session.fanotes
        return { ...session, connections, fanotes }
      })
      return removed
    }
    return false
  }

  /** An identity or FaNotes account was deleted: every browser session loses it at once. */
  const forgetAccount = async (accountId) => {
    for (const hash of await sessionsReading(accountId)) {
      await updateSession(hash, (session) => {
        const connections = (session.connections || []).filter((connection) => connection.accountId !== accountId)
        if (!connections.length) return 'delete'
        return { ...session, connections, fanotes: session.fanotes?.accountId === accountId ? null : session.fanotes }
      })
    }
  }

  // ── Web Push subscriptions ──────────────────────────────────────────────

  /** Switch the connection on for this browser's subscription (a new endpoint replaces the old one). */
  const addPush = (hash, subscription, connectionId, lang) => updateSession(hash, (session) => {
    if (!(session.connections || []).some((connection) => connection.id === connectionId)) return null
    const same = session.push?.endpoint === subscription.endpoint
    const connections = same ? [...new Set([...pushedConnections(session), connectionId])] : [connectionId]
    return {
      ...session,
      push: {
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        lang: lang === 'en' ? 'en' : 'de',
        connections,
        createdAt: same && session.push.createdAt ? session.push.createdAt : now().toISOString(),
      },
    }
  })

  /** Switch one connection off, or the whole subscription when no connection is named. */
  const removePush = (hash, connectionId = '') => updateSession(hash, (session) => {
    if (!session.push) return null
    if (!connectionId) {
      const { push: _gone, ...rest } = session
      return rest
    }
    return { ...session, push: { ...session.push, connections: (session.push.connections || []).filter((id) => id !== connectionId) } }
  })

  /** The subscription of exactly this endpoint is gone at the push service (404/410). */
  const dropPush = (hash, endpoint) => updateSession(hash, (session) => {
    if (session.push?.endpoint !== endpoint) return null
    const { push: _gone, ...rest } = session
    return rest
  })

  // What a password change ended in this session, by the accounts' current stamps (fetched once per account).
  // `signIn`: the FaNotes sign-in is over, so its `source: 'fanotes'` connections are too. `ids`: every ended
  // connection, whatever its source. A connection without a stamp (a guest identity, or a pairing older than
  // stamps) is judged only by the sign-in, as authorize does. An account missing from `stamps` (added since
  // they were read) has not ended.
  const endedBy = (session, stamps) => {
    const over = (id, stamp) => stamps.has(id) && !sameText(stamps.get(id) || '', stamp)
    const signIn = Boolean(session.fanotes) && over(session.fanotes.accountId, session.fanotes.stamp)
    const ids = new Set()
    for (const connection of session.connections || []) {
      if (signIn && connection.source === 'fanotes') ids.add(connection.id)
      else if (connection.stamp && over(connection.accountId, connection.stamp)) ids.add(connection.id)
    }
    return { signIn, ids }
  }
  const endedIn = async (session) => {
    const stamps = new Map()
    const want = [session.fanotes?.accountId, ...(session.connections || []).filter((item) => item.stamp).map((item) => item.accountId)]
    for (const id of want) {
      if (id && !stamps.has(id)) stamps.set(id, await stampOf(id))
    }
    return { ...endedBy(session, stamps), stamps }
  }
  // Removes what a password change ended, as authorize would on the browser's next request; a session left
  // with no connection goes. Judged again under the session lock, against the session as it is then.
  const pruneEnded = (hash, stamps) => updateSession(hash, (current) => {
    const { signIn, ids } = endedBy(current, stamps)
    if (!signIn && !ids.size) return null
    const connections = (current.connections || []).filter((connection) => !ids.has(connection.id))
    if (!connections.length) return 'delete'
    return { ...current, fanotes: signIn ? null : current.fanotes, connections }
  })

  /** Who gets a push for this identity: every live session whose subscription is on for it. */
  const pushTargets = async (accountId) => {
    const out = []
    const seen = new Set()
    for (const [hash, entry] of await loadIndex()) {
      if (!entry.pushAccountIds?.includes(accountId)) continue
      if (Date.parse(entry.expiresAt) <= nowMs() || Date.parse(entry.maxUntil) <= nowMs()) continue
      let session
      try { session = await readSession(hash) } catch { continue }
      if (!session?.push) continue
      // A FaNotes sign-in, and a connection the app paired from a FaNotes account (its `stamp`), end with that
      // account's password change (see authorize). The browser may not have asked since, so its session still
      // holds them: they must not keep receiving the account's grades. A stamp that cannot be read skips the
      // session for this push and changes nothing.
      let ended
      try { ended = await endedIn(session) } catch { continue }
      if (ended.signIn || ended.ids.size) await pruneEnded(hash, ended.stamps).catch(() => undefined)
      const on = new Set(pushedConnections(session))
      for (const connection of session.connections || []) {
        if (connection.accountId !== accountId || !on.has(connection.id)) continue
        if (ended.ids.has(connection.id)) continue
        const key = `${session.push.endpoint}\n${connection.id}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push({
          hash,
          subscription: { endpoint: session.push.endpoint, p256dh: session.push.p256dh, auth: session.push.auth },
          lang: session.push.lang === 'en' ? 'en' : 'de',
          connectionId: connection.id,
          label: (session.connections || []).length > 1 ? String(connection.label || '') : '',
        })
      }
    }
    return out
  }

  let lastSweep = 0
  /** Drops expired sessions and pairing codes. Cheap enough to run every quarter hour on a request. */
  const sweep = async (force = false) => {
    if (!force && nowMs() - lastSweep < SWEEP_MS) return
    lastSweep = nowMs()
    for (const name of await fs.readdir(pairingsDir).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue
      let record
      try {
        record = await readJson(resolve(pairingsDir, name))
      } catch {
        continue
      }
      if (otherPairingVersion(record)) continue
      // A version 1 expiry that is not a time, or a connection list that is not a list, stays. Sweep only removes a missing, broken, or expired code.
      if (record?.v === 1 && (!pairingExpiryKnown(record.expiresAt) || !pairingShapeKnown(record))) continue
      if (!record || Date.parse(record.expiresAt) <= nowMs()) await fs.rm(resolve(pairingsDir, name), { force: true })
    }
    for (const name of await fs.readdir(sessionsDir).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue
      const hash = name.slice(0, 64)
      let session
      try {
        session = await readJson(resolve(sessionsDir, name))
      } catch {
        continue
      }
      // A session of another version stays. A version 1 expiry that is not a time stays. Sweep only removes a missing, broken, or expired version 1 file.
      if (otherVersion(session)) continue
      if (session && session.v === 1 && !expiryKnown(session)) continue
      if (!alive(session)) await locked(`session:${hash}`, () => deleteSession(hash))
    }
  }

  return {
    root,
    sessionFromToken,
    createSession,
    updateSession,
    deleteSession,
    mergeConnections,
    newConnection,
    createPairing,
    pairingFromCookie,
    deletePairing,
    claimPairing,
    createOffer,
    claimOffer,
    lookupPairing,
    joinPairing,
    sessionsFor,
    countFor,
    revoke,
    forgetAccount,
    addPush,
    removePush,
    dropPush,
    pushTargets,
    sweep,
  }
}

/**
 * The app-facing half (mounted inside /api/v1/schulnetz, where the app identity is already checked).
 * Failed code lookups are limited per address so codes cannot be walked.
 */
export const createKantiWebAppRoutes = (store, options = {}) => {
  const misses = new Map()
  const now = options.now || (() => new Date())
  const noteMiss = (address) => {
    const key = String(address || 'unknown').slice(0, 80)
    const at = now().getTime()
    const recent = (misses.get(key) || []).filter((stamp) => at - stamp < LIMIT_WINDOW_MS)
    recent.push(at)
    misses.set(key, recent)
    if (misses.size > 10_000) misses.clear()
  }
  const assertNotWalking = (address) => {
    const key = String(address || 'unknown').slice(0, 80)
    const at = now().getTime()
    const recent = (misses.get(key) || []).filter((stamp) => at - stamp < LIMIT_WINDOW_MS)
    if (recent.length >= 20) fail(429, 'Zu viele falsche Codes. Bitte später erneut versuchen.')
  }
  const unknownCode = () => fail(404, 'Dieser Code ist unbekannt oder abgelaufen.')

  return {
    /** The app shows this code; the user types it into the browser (POST /pair/claim). */
    createOffer: async () => store.createOffer(),
    lookupPairing: async (accountId, rawCode, address) => {
      assertNotWalking(address)
      const found = await store.lookupPairing(rawCode)
      if (!found) {
        noteMiss(address)
        unknownCode()
      }
      return found
    },
    joinPairing: async (accountId, body, address, link = {}) => {
      assertNotWalking(address)
      const provider = link.provider === 'tam' ? 'tam' : 'schulnetz'
      const entry = {
        accountId,
        provider,
        label: cleanLabel(body?.label, provider === 'tam' ? 'TAM' : 'Schulnetz'),
        baseUrl: String(link.baseUrl || '').slice(0, 200),
        ...(typeof link.stamp === 'string' && link.stamp ? { stamp: link.stamp.slice(0, 200) } : {}),
      }
      const result = await store.joinPairing(body?.code, entry, body?.finish === true)
      if (result.missing) {
        noteMiss(address)
        unknownCode()
      }
      if (result.finished) fail(409, 'Diese Kopplung ist schon abgeschlossen.')
      if (result.full) fail(400, 'Ein Browser kann höchstens sechs Verbindungen zeigen.')
      return { ok: true, browser: result.record.browser, added: result.record.connections.length, finished: result.record.finished }
    },
    sessionsFor: (accountId) => store.sessionsFor(accountId),
    countFor: (accountId) => store.countFor(accountId),
    revoke: (accountId, publicId) => store.revoke(accountId, publicId),
    forgetAccount: (accountId) => store.forgetAccount(accountId),
    pushTargets: (accountId) => store.pushTargets(accountId),
    dropPush: (hash, endpoint) => store.dropPush(hash, endpoint),
  }
}

/** The browser-facing API: /api/v1/kanti-web/... on the web host only. */
export const createKantiWebApi = (options = {}) => {
  const { store, access } = options
  const now = options.now || (() => new Date())
  const hosts = (options.hosts || String(process.env.KANTI_WEB_HOSTS || 'schulnetz.fasrv.ch').split(','))
    .map((host) => host.trim().toLowerCase()).filter(Boolean)
  const origins = options.origins || hosts.map((host) => `https://${host}`)
  const log = options.log || ((level, message) => console.log(`${now().toISOString()} kanti-web ${level} ${message}`))
  // Production emits one JSON line per request. Tests pass jsonLog when they want the lines.
  const events = options.jsonLog || createServiceLog('kanti-web', (line) => {
    if (process.env.NODE_ENV === 'production') console.log(line)
  }, now)
  const webLogRoute = (pathname) => String(pathname || '').split('?')[0]
    .replace(/\/connections\/[^/]+/gu, '/connections/:id')
    .replace(/\/timetables\/(class|room)\/[^/]+/gu, '/timetables/$1/:name')
  const authStamp = options.syncAuthStamp || syncAuthStamp
  const findAccount = options.loadSyncAccountByEmail || loadSyncAccountByEmail
  const acceptsKey = options.accountAcceptsAuthKey || accountAcceptsAuthKey
  const preloginKdf = options.syncPreloginKdf || syncPreloginKdf
  const readVersion = options.readVersion || (async () => null)
  // Web Push sender (web-push.mjs). Without it, or without its key file, the feature is off.
  const webPush = options.webPush || null
  const pushEnabled = async () => {
    try { return Boolean(webPush) && await webPush.enabled() } catch { return false }
  }
  // The operator's timetable upload: the server holds only the SHA-256 (hex) of the admin token.
  const timetables = options.timetables || null
  const adminTokenFile = options.adminTokenFile || credentialOr('kanti-admin-token', '/etc/fanotes/kanti-admin-token.sha256')
  const readAdminHash = options.readAdminHash || (async () => {
    try {
      const text = (await readFile(adminTokenFile, 'utf8')).trim().toLowerCase()
      return HASH_PATTERN.test(text) ? text : null
    } catch {
      return null
    }
  })
  const adminFailures = new Map()

  const windows = new Map()
  // Failed code claims per address: a code is 40 random bits, valid 10 minutes; 20 misses per window.
  const claimMisses = new Map()
  const recentClaimMisses = (address) => {
    const key = String(address || 'unknown').slice(0, 80)
    const at = now().getTime()
    const recent = (claimMisses.get(key) || []).filter((stamp) => at - stamp < LIMIT_WINDOW_MS)
    claimMisses.set(key, recent)
    if (claimMisses.size > 10_000) claimMisses.clear()
    return recent
  }
  const noteClaimMiss = (address) => { recentClaimMisses(address).push(now().getTime()) }
  const assertClaimNotWalking = (address) => {
    if (recentClaimMisses(address).length >= 20) fail(429, 'Zu viele falsche Codes. Bitte später erneut versuchen.')
  }

  const rate = (key, maximum, windowMs = LIMIT_WINDOW_MS) => {
    const at = now().getTime()
    if (windows.size > 50_000) for (const [name, window] of windows) if (window.until <= at) windows.delete(name)
    const current = windows.get(key)
    if (!current || current.until <= at) {
      windows.set(key, { count: 1, until: at + windowMs })
      return
    }
    if (current.count >= maximum) fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.')
    current.count += 1
  }

  const requestHost = (request) => String(request.headers['x-forwarded-host'] || request.headers.host || '')
    .split(',')[0].trim().toLowerCase().replace(/:\d+$/u, '')
  // The same key every other API limits by: an IPv6 client is its /64, X-Real-IP counts only from the local proxy.
  const clientAddress = (request) => rateClientKey(request)

  const cookie = (name, value, maxAgeSeconds) => `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`
  const clearCookie = (name) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
  // The cookie lives as long as the session may; the server ends it earlier after 30 idle days.
  const sessionCookie = (token, session) => cookie(SESSION_COOKIE, token, Math.max(60, Math.floor((Date.parse(session.maxUntil) - now().getTime()) / 1000)))

  const send = (response, status, value, cookies = []) => {
    const payload = JSON.stringify(value)
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }
    if (cookies.length) headers['Set-Cookie'] = cookies
    response.writeHead(status, headers)
    response.end(payload)
  }

  const readBody = async (request) => {
    if (Number(request.headers['content-length']) > MAX_BODY) failLarge(request, 'Die Anfrage ist zu gross.')
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > MAX_BODY) failLarge(request, 'Die Anfrage ist zu gross.')
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch {
      fail(400, 'Ungültiges JSON.')
    }
  }


  const readRaw = async (request, limit) => {
    if (Number(request.headers['content-length']) > limit) failLarge(request, 'Die Datei ist zu gross (höchstens 25 MB).')
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > limit) failLarge(request, 'Die Datei ist zu gross (höchstens 25 MB).')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }

  /** Admin-only: Bearer token whose SHA-256 matches the configured hash; 10 misses per address and hour. */
  const assertAdmin = async (request, address) => {
    const configured = String((await readAdminHash()) || '').trim().toLowerCase()
    const expected = HASH_PATTERN.test(configured) ? configured : ''
    if (!timetables || !expected) fail(503, 'Der Admin-Zugang ist auf diesem Server nicht eingerichtet.')
    const at = now().getTime()
    const key = String(address || 'unknown').slice(0, 80)
    const recent = (adminFailures.get(key) || []).filter((stamp) => at - stamp < ADMIN_FAIL_WINDOW_MS)
    adminFailures.set(key, recent)
    if (adminFailures.size > 10_000) adminFailures.clear()
    if (recent.length >= ADMIN_FAIL_LIMIT) fail(429, 'Zu viele falsche Versuche. Bitte später erneut versuchen.')
    const header = String(request.headers.authorization || '')
    const token = /^Bearer\s+(\S{1,512})$/iu.exec(header)?.[1] || ''
    const given = Buffer.from(sha256(token), 'hex')
    const wanted = Buffer.from(expected, 'hex')
    if (!token || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      recent.push(at)
      fail(401, 'Das Admin-Token stimmt nicht.')
    }
  }

  const adminTimetable = async (request, response, method, address) => {
    if (method === 'POST') {
      const origin = String(request.headers.origin || '')
      if (!origins.includes(origin)) fail(403, 'Diese Anfrage ist nicht erlaubt.')
      const site = request.headers['sec-fetch-site']
      if (site && site !== 'same-origin') fail(403, 'Diese Anfrage ist nicht erlaubt.')
      if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/pdf') fail(415, 'Bitte eine PDF-Datei senden.')
    } else if (method !== 'GET') fail(405, 'Diese Methode ist hier nicht erlaubt.')
    await assertAdmin(request, address)
    if (method === 'GET') {
      const index = await timetables.readIndex()
      send(response, 200, index
        ? { available: true, uploadedAt: index.uploadedAt, semester: index.semester || '', classes: index.classes, rooms: index.rooms.length, warnings: (index.warnings || []).slice(0, 20), warningCount: (index.warnings || []).length }
        : { available: false })
      return
    }
    const result = await timetables.ingest(await readRaw(request, MAX_PDF_BYTES + 1024))
    send(response, 200, { ...result, warningCount: result.warnings.length, warnings: result.warnings.slice(0, 20) })
  }

  /** Other classes' and rooms' timetables, per connection; only for Alte Kanti (/aksa) links. */
  const commuteRoute = async (request, response, url, session, id, part, method) => {
    const connection = connectionOf(session, id)
    const commute = access.commuteFor ? await access.commuteFor(connection.accountId) : null
    if (!commute) fail(404, 'Diesen Endpunkt gibt es nicht.')
    rate(`commute:${connection.accountId}`, 240, 60 * 60 * 1000)
    const accountId = connection.accountId
    if (!part && method === 'GET') { send(response, 200, await commute.view(accountId)); return }
    if (!part && method === 'PUT') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      send(response, 200, await commute.save(accountId, await readBody(request)))
      return
    }
    if (part === 'stops' && method === 'GET') {
      send(response, 200, await commute.stops(queryText(url.searchParams, 'q', 60)))
      return
    }
    if (part === 'board' && method === 'GET') {
      const route = queryText(url.searchParams, 'route', 12)
      if (route && !ROUTE_ID.test(route)) fail(400, BAD_QUERY)
      send(response, 200, await commute.board(accountId, route))
      return
    }
    if (part === 'trip' && method === 'GET') {
      const params = url.searchParams
      const route = queryText(params, 'route', 12)
      const trip = queryText(params, 'trip', 200)
      if (!ROUTE_ID.test(route) || !trip) fail(400, BAD_QUERY)
      const found = await commute.tripDetail(accountId, route, trip, atParam(params), queryChoice(params, 'dir', ['back'], ''))
      if (!found) fail(404, 'Diese Pendelstrecke gibt es nicht.')
      send(response, 200, found)
      return
    }
    if (part === 'connections' && method === 'GET') {
      const params = url.searchParams
      const vias = params.getAll('via')
      if (vias.length > 2) fail(400, BAD_QUERY)
      for (const via of vias) if (via.length > 80 || /[\u0000-\u001f\u007f]/u.test(via)) fail(400, BAD_QUERY)
      const found = await commute.connections({
        from: queryText(params, 'from', 80),
        to: queryText(params, 'to', 80),
        vias,
        at: atParam(params),
        timeType: queryChoice(params, 'timeType', ['depart', 'arrive'], 'depart'),
      })
      if (!found) fail(400, 'Start und Ziel fehlen.')
      send(response, 200, found)
      return
    }
    if (part === 'trips' && method === 'GET') {
      const params = url.searchParams
      const route = queryText(params, 'route', 12)
      if (!ROUTE_ID.test(route)) fail(400, BAD_QUERY)
      const found = await commute.tripsFor(accountId, route, atParam(params), queryChoice(params, 'timeType', ['depart', 'arrive'], 'depart'))
      if (!found) fail(404, 'Diese Pendelstrecke gibt es nicht.')
      send(response, 200, found)
      return
    }
    fail(404, 'Diesen Endpunkt gibt es nicht.')
  }

  const timetableRoute = async (response, session, id, kind, rawName, url) => {
    const connection = connectionOf(session, id)
    const status = await access.readStatus(connection.accountId)
    const store = status.linked ? await access.timetablesFor(connection.accountId) : null
    if (!kind) {
      const page = pageWindow(url.searchParams)
      // Asking whether there is anything is an answer, not an error (the page asks for every connection).
      if (!store) { send(response, 200, { available: false }); return }
      const summary = await store.summary()
      // No limit: the picker still receives every class and every room.
      if (!page || summary?.available !== true) { send(response, 200, summary); return }
      const classes = slicePage(Array.isArray(summary.classes) ? summary.classes : [], page)
      const rooms = slicePage(Array.isArray(summary.rooms) ? summary.rooms : [], page)
      const nexts = [classes.next, rooms.next].filter((value) => value != null)
      send(response, 200, {
        ...summary,
        classes: classes.pageItems,
        rooms: rooms.pageItems,
        classTotal: classes.total,
        roomTotal: rooms.total,
        next: nexts.length ? Math.max(...nexts) : null,
      })
      return
    }
    if (!store) fail(404, 'Diesen Endpunkt gibt es nicht.')
    if (kind === 'rooms') {
      const all = await store.allRooms()
      if (!all) fail(404, 'Diese Räume gibt es nicht.')
      send(response, 200, all)
      return
    }
    let name = ''
    try { name = decodeURIComponent(rawName) } catch { fail(404, 'Diesen Stundenplan gibt es nicht.') }
    if (kind === 'class' && !name.endsWith('.png')) {
      const week = CLASS_CODE.test(name) ? await store.classWeek(name) : null
      if (!week) fail(404, 'Diesen Stundenplan gibt es nicht.')
      send(response, 200, week)
      return
    }
    if (kind === 'class') {
      const code = name.endsWith('.png') ? name.slice(0, -4) : ''
      const png = CLASS_CODE.test(code) ? await store.classPng(code) : null
      if (!png) fail(404, 'Diesen Stundenplan gibt es nicht.')
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
      response.end(png)
      return
    }
    const found = ROOM_NAME.test(name) ? await store.room(name) : null
    if (!found) fail(404, 'Diesen Raum gibt es nicht.')
    send(response, 200, found)
  }

  /** Every request that changes something: our own origin, a JSON body, no cross-site fetch. */
  const assertSameOrigin = (request) => {
    const origin = String(request.headers.origin || '')
    if (!origins.includes(origin)) fail(403, 'Diese Anfrage ist nicht erlaubt.')
    const site = request.headers['sec-fetch-site']
    if (site && site !== 'same-origin') fail(403, 'Diese Anfrage ist nicht erlaubt.')
    const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') fail(415, 'Bitte JSON senden.')
  }
  const assertCsrf = (request, session) => {
    if (!sameText(request.headers['x-kanti-csrf'], session.csrf)) fail(403, 'Die Sitzung ist abgelaufen. Bitte die Seite neu laden.')
  }

  /**
   * The session behind the cookie, checked against what it borrows: a FaNotes sign-in ends when the
   * password changes or the account goes; a shared connection ends when its app identity goes.
   */
  const authorize = async (request) => {
    const found = await store.sessionFromToken(parseCookies(request.headers.cookie)[SESSION_COOKIE])
    if (!found) fail(401, 'Bitte erneut anmelden.')
    const stamp = found.session.fanotes ? await authStamp(found.session.fanotes.accountId) : ''
    const owners = new Map()
    const pairStamps = new Map()
    for (const connection of found.session.connections || []) {
      if (connection.source !== 'fanotes') owners.set(connection.accountId, await access.ownerExists(connection.accountId))
      if (connection.stamp && !pairStamps.has(connection.accountId)) pairStamps.set(connection.accountId, await authStamp(connection.accountId))
    }
    const session = await store.updateSession(found.hash, (current) => {
      let changed = false
      let { fanotes } = current
      let connections = current.connections || []
      if (fanotes && (!stamp || !sameText(stamp, fanotes.stamp))) {
        connections = connections.filter((connection) => connection.source !== 'fanotes')
        fanotes = null
        changed = true
      }
      // A connection the app paired from a FaNotes account ends with that account's password change, like a sign-in does.
      const kept = connections.filter((connection) => (connection.source === 'fanotes' || owners.get(connection.accountId) !== false)
        && !(connection.stamp && !sameText(pairStamps.get(connection.accountId), connection.stamp)))
      if (kept.length !== connections.length) changed = true
      if (!kept.length) return 'delete'
      const at = now().getTime()
      let { lastSeenAt, expiresAt } = current
      if (at - Date.parse(lastSeenAt) >= SESSION_TOUCH_MS) {
        lastSeenAt = new Date(at).toISOString()
        expiresAt = new Date(Math.min(at + SESSION_IDLE_MS, Date.parse(current.maxUntil))).toISOString()
        changed = true
      }
      return changed ? { ...current, fanotes, connections: kept, lastSeenAt, expiresAt } : null
    })
    if (!session) fail(401, 'Bitte erneut anmelden.')
    return { hash: found.hash, session }
  }

  const optionalSession = async (request) => {
    try {
      return await authorize(request)
    } catch (error) {
      // A refused sign-in is "no session". A read error must keep the cookie so the browser can try again.
      if (error?.status) return null
      throw error
    }
  }

  const connectionOf = (session, id) => {
    if (!CONNECTION_ID.test(String(id || ''))) fail(404, 'Diese Verbindung gibt es in diesem Browser nicht.')
    const connection = (session.connections || []).find((item) => item.id === id)
    if (!connection) fail(404, 'Diese Verbindung gibt es in diesem Browser nicht.')
    return connection
  }

  const connectionView = async (connection) => {
    const status = await access.readStatus(connection.accountId)
    return {
      id: connection.id,
      provider: status.linked ? status.provider || connection.provider : connection.provider,
      label: connection.label,
      source: connection.source,
      linked: status.linked === true,
      baseUrl: status.baseUrl || connection.baseUrl || '',
      needsReauth: status.needsReauth === true,
      lastPollAt: status.lastPollAt || '',
      lastError: status.lastError || '',
      mode: status.linked ? status.mode : '',
    }
  }

  const sessionView = async (session) => ({
    csrf: session.csrf,
    browser: session.browser,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    account: session.fanotes ? 'fanotes' : null,
    // The UI offers notifications with a closed tab only when this is true.
    webPush: await pushEnabled(),
    connections: await Promise.all((session.connections || []).map(connectionView)),
  })

  const statusView = (status) => ({
    linked: status.linked === true,
    provider: status.provider || 'schulnetz',
    baseUrl: status.baseUrl || '',
    needsReauth: status.needsReauth === true,
    lastPollAt: status.lastPollAt || '',
    lastError: status.lastError || '',
    revision: status.revision || 0,
    settings: status.settings || {},
    settingsUpdatedAt: status.settingsUpdatedAt || '',
    mode: status.mode || '',
  })

  /** Reads of one account that belong together: a disconnect cannot take the hiding away between them. */
  const together = (accountId, task) => (access.consistent ? access.consistent(accountId, task) : task())

  const revealView = async (accountId) => {
    const [status, ledger] = await Promise.all([access.readStatus(accountId), access.readReveals(accountId)])
    const guessGrades = status.settings?.guessGrades === true
    return { guessGrades, hidden: guessGrades ? unrevealedGradeIds(ledger) : [] }
  }

  const changeView = (change) => ({
    id: String(change.id || ''),
    revision: Number(change.revision) || 0,
    category: String(change.category || ''),
    title: String(change.title || ''),
    body: String(change.body || ''),
    at: String(change.at || change.serverAt || ''),
    target: String(change.target || ''),
    targetId: String(change.targetId || ''),
    courseId: String(change.courseId || ''),
  })

  const pushView = (session) => {
    const ids = new Set((session.connections || []).map((connection) => connection.id))
    const connections = (session.push && Array.isArray(session.push.connections) ? session.push.connections : []).filter((id) => ids.has(id))
    return { enabled: true, subscribed: connections.length > 0, connections, host: connections.length ? pushEndpointHost(session.push.endpoint) : '' }
  }

  /** Subscriptions for notifications with the tab closed (retention: see fanotes-site/README.md). */
  const pushRoute = async (request, response, session, hash, name, method) => {
    if (!(await pushEnabled())) fail(404, 'Benachrichtigungen bei geschlossenem Tab sind hier nicht eingerichtet.')
    if (name === 'status' && method === 'GET') {
      send(response, 200, pushView(session))
      return
    }
    if (name === 'subscribe' && method === 'POST') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      rate(`push:${hash}`, 30)
      const body = await readBody(request)
      const subscription = parsePushSubscription(body.subscription)
      if (!subscription) fail(400, 'Dieses Abonnement wird nicht unterstützt.')
      const connection = connectionOf(session, body.connectionId)
      const updated = await store.addPush(hash, subscription, connection.id, body.lang)
      send(response, 200, pushView(updated || session))
      return
    }
    if (name === 'unsubscribe' && method === 'POST') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      rate(`push:${hash}`, 30)
      const body = await readBody(request)
      if (body.connectionId != null) connectionOf(session, body.connectionId)
      const updated = await store.removePush(hash, body.connectionId == null ? '' : String(body.connectionId))
      send(response, 200, pushView(updated || session))
      return
    }
    fail(404, 'Diesen Endpunkt gibt es nicht.')
  }

  const connectionRoute = async (request, response, url, session, hash, id, tail, method) => {
    const connection = connectionOf(session, id)
    const accountId = connection.accountId
    if (tail === '' && method === 'PATCH') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      const body = await readBody(request)
      const updated = await store.updateSession(hash, (current) => ({
        ...current,
        connections: current.connections.map((item) => (item.id === id ? { ...item, label: cleanLabel(body.label, item.label) } : item)),
      }))
      const renamed = updated?.connections.find((item) => item.id === id)
      send(response, 200, renamed ? await connectionView(renamed) : { removed: true })
      return
    }
    if (tail === '' && method === 'DELETE') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      const updated = await store.updateSession(hash, (current) => {
        const connections = current.connections.filter((item) => item.id !== id)
        if (!connections.length) return 'delete'
        return { ...current, connections, fanotes: connection.source === 'fanotes' ? null : current.fanotes }
      })
      send(response, 200, { removed: true, signedOut: !updated }, updated ? [] : [clearCookie(SESSION_COOKIE)])
      return
    }
    if (tail === '/snapshot' && method === 'GET') {
      const [snapshot, reveals, history] = await together(accountId, () => Promise.all([access.readSnapshot(accountId), revealView(accountId), access.readGradeHistory ? access.readGradeHistory(accountId) : []]))
      const base = snapshot && typeof snapshot === 'object' ? snapshot : EMPTY_SNAPSHOT
      send(response, 200, {
        ...base,
        grades: webGradeView(base.grades, reveals.hidden, reveals.guessGrades),
        // Earlier versions and removed grades; an unrevealed grade's marks are withheld in every version.
        gradeHistory: webGradeHistoryView(history, reveals.hidden, reveals.guessGrades),
      })
      return
    }
    if (tail === '/status' && method === 'GET') {
      send(response, 200, statusView(await access.readStatus(accountId)))
      return
    }
    if (tail === '/settings' && method === 'PUT') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      rate(`settings:${hash}`, 120)
      const status = await access.readStatus(accountId)
      if (!status.linked) fail(404, 'Diese Verbindung ist noch nicht mit der Schule verbunden.')
      send(response, 200, statusView(await access.updateSettings(accountId, await readBody(request))))
      return
    }
    if (tail === '/changes' && method === 'GET') {
      const since = queryInt(url.searchParams, 'since', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 })
      const page = pageWindow(url.searchParams)
      const [{ changes }, reveals] = await together(accountId, () => Promise.all([access.changesSince(accountId, since), revealView(accountId)]))
      const visible = prepareGradeNotifications(changes, reveals.guessGrades).map(changeView)
      if (!page) { send(response, 200, { changes: visible }); return }
      const sliced = slicePage(visible, page)
      send(response, 200, { changes: sliced.pageItems, total: sliced.total, next: sliced.next })
      return
    }
    if (tail === '/reveals' && method === 'GET') {
      send(response, 200, await revealView(accountId))
      return
    }
    if (tail === '/reveal' && method === 'POST') {
      assertSameOrigin(request)
      assertCsrf(request, session)
      const body = await readBody(request)
      const ids = body.ids == null ? [] : body.ids
      if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== 'string' || !REVEAL_ID.test(id))) fail(400, BAD_QUERY)
      await access.mergeReveals(accountId, { revealed: ids })
      send(response, 200, await revealView(accountId))
      return
    }
    fail(404, 'Diesen Endpunkt gibt es nicht.')
  }

  const handle = async (request, response, url) => {
    if (url.pathname !== KANTI_WEB_PREFIX && !url.pathname.startsWith(`${KANTI_WEB_PREFIX}/`)) return false
    if (!hosts.includes(requestHost(request))) return false
    const requestId = events.requestId(request.headers['x-request-id'])
    const started = now().getTime()
    let logged = false
    response.setHeader('X-Request-Id', requestId)
    const writeHead = response.writeHead
    response.writeHead = (status, ...args) => {
      if (!logged) {
        logged = true
        const code = Number(status) || 0
        const fields = {
          requestId,
          method: request.method || 'GET',
          route: webLogRoute(url.pathname),
          status: code,
          ms: Math.max(0, now().getTime() - started),
        }
        if (code >= 500) events.warn(fields)
        else events.info(fields)
      }
      return writeHead.call(response, status, ...args)
    }
    const route = url.pathname.slice(KANTI_WEB_PREFIX.length).replace(/\/+$/u, '') || '/'
    const method = request.method || 'GET'
    const address = clientAddress(request)
    try {
      store.sweep().catch(() => undefined)
      if (route === '/health' && method === 'GET') {
        send(response, 200, { status: 'ok', web: await readVersion() })
        return true
      }
      if (route === '/prelogin' && method === 'POST') {
        assertSameOrigin(request)
        rate(`prelogin:${address}`, 60)
        const body = await readBody(request)
        const kdf = await preloginKdf(body.email)
        if (!kdf) fail(400, 'Bitte eine gültige E-Mail-Adresse angeben.')
        send(response, 200, { kdf })
        return true
      }
      if (route === '/login' && method === 'POST') {
        assertSameOrigin(request)
        rate(`login:${address}`, 20)
        const body = await readBody(request)
        const email = String(body.email || '').trim().toLowerCase()
        rate(`login-email:${createHash('sha256').update(email).digest('hex')}`, 10)
        const account = await findAccount(email)
        const ok = account
          ? await acceptsKey(account, body.authKey)
          // Burn the same time as a real check so timing does not reveal unknown addresses.
          : (await acceptsKey({ auth: { salt: randomBytes(16).toString('base64'), hash: randomBytes(32).toString('base64') } }, body.authKey), false)
        if (!ok) fail(401, 'E-Mail-Adresse oder Passwort stimmen nicht.')
        const stamp = await authStamp(account.id)
        if (!stamp) fail(401, 'E-Mail-Adresse oder Passwort stimmen nicht.')
        const fanotes = { accountId: account.id, stamp }
        const entry = { accountId: account.id, provider: 'schulnetz', label: 'Schulnetz', baseUrl: '', source: 'fanotes' }
        const current = await optionalSession(request)
        if (current) {
          const updated = await store.updateSession(current.hash, (session) => ({
            ...session,
            fanotes,
            connections: store.mergeConnections({ connections: (session.connections || []).filter((item) => !(item.source === 'fanotes' && item.accountId !== account.id)) }, [entry], { makeRoom: true }),
          }))
          if (updated) {
            send(response, 200, { ok: true })
            return true
          }
        }
        const created = await store.createSession(browserLabel(request.headers['user-agent']), [store.newConnection(entry)], fanotes)
        send(response, 200, { ok: true }, [sessionCookie(created.token, created.session)])
        return true
      }
      if (route === '/pair' && method === 'POST') {
        assertSameOrigin(request)
        rate(`pair:${address}`, 20)
        await readBody(request)
        const pairing = await store.createPairing(browserLabel(request.headers['user-agent']))
        send(response, 200, { code: formatPairingCode(pairing.code), expiresAt: pairing.expiresAt }, [cookie(PAIR_COOKIE, pairing.cookie, Math.floor(PAIR_TTL_MS / 1000))])
        return true
      }
      if (route === '/pair' && method === 'GET') {
        rate(`pair-poll:${address}`, 900)
        const found = await store.pairingFromCookie(parseCookies(request.headers.cookie)[PAIR_COOKIE])
        if (!found) {
          send(response, 200, { status: 'expired' }, [clearCookie(PAIR_COOKIE)])
          return true
        }
        if (!found.record.finished) {
          send(response, 200, { status: 'waiting', browser: found.record.browser, added: found.record.connections.length, expiresAt: found.record.expiresAt })
          return true
        }
        const claimed = await store.claimPairing(found, await optionalSession(request))
        if (!claimed) {
          send(response, 200, { status: 'expired' }, [clearCookie(PAIR_COOKIE)])
          return true
        }
        const cookies = [clearCookie(PAIR_COOKIE)]
        if (claimed.token) cookies.push(sessionCookie(claimed.token, claimed.session))
        send(response, 200, { status: 'approved', added: claimed.added }, cookies)
        return true
      }
      // The other direction: a code the app showed, typed into this browser.
      if (route === '/pair/claim' && method === 'POST') {
        assertSameOrigin(request)
        rate(`pair-claim:${address}`, 20)
        assertClaimNotWalking(address)
        const body = await readBody(request)
        const claimed = await store.claimOffer(body?.code, browserLabel(request.headers['user-agent']), await optionalSession(request))
        if (!claimed) {
          noteClaimMiss(address)
          fail(404, 'Dieser Code ist unbekannt oder abgelaufen. Zeige in der App einen neuen Code an.')
        }
        if (claimed.waiting) fail(409, 'Bestätige die Freigabe zuerst in der App.')
        send(response, 200, { status: 'approved', added: claimed.added }, claimed.token ? [sessionCookie(claimed.token, claimed.session)] : [])
        return true
      }
      if (route === '/pair' && method === 'DELETE') {
        assertSameOrigin(request)
        const found = await store.pairingFromCookie(parseCookies(request.headers.cookie)[PAIR_COOKIE])
        await store.deletePairing(found)
        send(response, 200, { status: 'cancelled' }, [clearCookie(PAIR_COOKIE)])
        return true
      }

      // The operator's upload of the school's timetable PDF: its own token, no browser session.
      if (route === '/admin/timetable-pdf') {
        await adminTimetable(request, response, method, address)
        return true
      }

      // The page asks this first; a browser without a session is an answer, not an error.
      if (route === '/session' && method === 'GET') {
        const current = await optionalSession(request)
        if (!current) {
          const sent = Boolean(parseCookies(request.headers.cookie)[SESSION_COOKIE])
          send(response, 200, { signedIn: false }, sent ? [clearCookie(SESSION_COOKIE)] : [])
          return true
        }
        rate(`session:${current.hash}`, 900, 60 * 1000)
        send(response, 200, { signedIn: true, ...(await sessionView(current.session)) })
        return true
      }
      // The public half of the VAPID key: the browser needs it to subscribe.
      if (route === '/push/key' && method === 'GET') {
        const publicKey = (await pushEnabled()) ? await webPush.publicKey() : ''
        send(response, 200, { enabled: Boolean(publicKey), publicKey })
        return true
      }
      const { hash, session } = await authorize(request)
      rate(`session:${hash}`, 900, 60 * 1000)
      if (route === '/logout' && method === 'POST') {
        assertSameOrigin(request)
        assertCsrf(request, session)
        await store.updateSession(hash, () => 'delete')
        send(response, 200, { signedOut: true }, [clearCookie(SESSION_COOKIE)])
        return true
      }
      const pushMatch = /^\/push\/(status|subscribe|unsubscribe)$/u.exec(route)
      if (pushMatch) {
        await pushRoute(request, response, session, hash, pushMatch[1], method)
        return true
      }
      const timetableMatch = /^\/connections\/([^/]+)\/timetables(?:\/(class|room)\/([^/]+)|\/(rooms))?$/u.exec(route)
      if (timetableMatch && method === 'GET') {
        await timetableRoute(response, session, timetableMatch[1], timetableMatch[2] || timetableMatch[4] || '', timetableMatch[3] || '', url)
        return true
      }
      // Pendelstrecken (commute-api.md): the same routes, boards and alerts the app uses.
      const commuteMatch = /^\/connections\/([^/]+)\/commute(?:\/(stops|board|trips|connections|trip))?$/u.exec(route)
      if (commuteMatch) {
        await commuteRoute(request, response, url, session, commuteMatch[1], commuteMatch[2] || '', method)
        return true
      }
      const match = /^\/connections\/([^/]+)(\/[a-z]+)?$/u.exec(route)
      if (match) {
        await connectionRoute(request, response, url, session, hash, match[1], match[2] || '', method)
        return true
      }
      fail(404, 'Diesen Endpunkt gibt es nicht.')
    } catch (error) {
      const status = Number(error?.status) || 500
      if (status >= 500) log('warn', `Anfrage fehlgeschlagen (${error?.name || 'error'})`)
      const cookies = status === 401 ? [clearCookie(SESSION_COOKIE)] : []
      send(response, status, { error: error?.publicMessage || 'Kanti+ ist vorübergehend nicht erreichbar.' }, cookies)
      const release = error?.releaseRequest
      if (release && typeof release.destroy === 'function') response.on('finish', () => release.destroy())
    }
    return true
  }

  return { handle }
}
