import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { accountFromRequest } from './account-identity.mjs'
import { RESERVED_USERNAMES, isBrandUsername } from './reserved-usernames.mjs'
import { syncAccountGone, syncAccountIdForUsername } from './sync-api.mjs'
import { RateWindows, rateClientKey } from './rate-limit.mjs'

// Public usernames and the activity overview. Not vault sync (/api/v1/sync)
// and not a note share (/api/v1/share). The record is a name, the claim time,
// and the numbers the owner published. Note text is not accepted.

const PROFILE_ROOT = resolve(process.env.FANOTES_PROFILE_DIR || '/var/lib/fanotes-profiles')
const PAGE_PATH = fileURLToPath(new URL('./public/user/index.html', import.meta.url))
const PAGE_ASSETS = new Set(['index.html', 'profile.js', 'profile.css'])
const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9]|[._-](?![._-])){1,30}[a-z0-9]$/u
const OWNER_PATTERN = /^[a-f0-9]{32}$/u
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u
const MAX_BODY_BYTES = 64 * 1024
const MAX_ACTIVE_DAYS = 1500
const THEME_IDS = new Set(['dark', 'light', 'midnight', 'forest', 'aurora', 'sepia'])
const HEX_COLOR = /^#[0-9a-f]{6}$/iu


const rateWindows = new RateWindows()
let profileTail = Promise.resolve()

const withProfileLock = (task) => {
  const run = profileTail.then(task, task)
  profileTail = run.then(() => undefined, () => undefined)
  return run
}

class ProfileApiError extends Error {
  constructor(status, publicMessage, taken = false) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
    this.taken = taken
  }
}

const fail = (status, publicMessage, taken = false) => {
  throw new ProfileApiError(status, publicMessage, taken)
}

// Keyed per client, an IPv6 /64 as one (rate-limit.mjs).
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

const safeJoin = (root, name) => {
  const target = resolve(root, name)
  if (target !== root && !target.startsWith(`${root}${sep}`)) fail(400, 'Ungültiger Pfad.')
  return target
}

const namesDir = () => safeJoin(PROFILE_ROOT, 'names')
const ownersDir = () => safeJoin(PROFILE_ROOT, 'owners')
const namePath = (username) => safeJoin(namesDir(), `${username}.json`)
const ownerPath = (ownerId) => safeJoin(ownersDir(), ownerId)

const readRecord = async (username) => {
  try {
    const raw = JSON.parse(await fs.readFile(namePath(username), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    return raw
  } catch {
    return null
  }
}

const readOwnerName = async (ownerId) => {
  try {
    const name = (await fs.readFile(ownerPath(ownerId), 'utf8')).trim()
    return normalizeUsername(name)
  } catch {
    return null
  }
}

const writeRecord = async (username, value) => {
  await fs.mkdir(namesDir(), { recursive: true, mode: 0o700 })
  const target = namePath(username)
  const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`
  await fs.writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  await fs.rename(temporary, target)
}

const writeOwnerName = async (ownerId, username) => {
  await fs.mkdir(ownersDir(), { recursive: true, mode: 0o700 })
  const target = ownerPath(ownerId)
  const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`
  await fs.writeFile(temporary, username, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  await fs.rename(temporary, target)
}

const readJsonBody = async (request) => {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) fail(413, 'Die Anfrage ist zu groß.')
    chunks.push(chunk)
  }
  if (!chunks.length) fail(400, 'Ungültiges Profil.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    fail(400, 'Ungültiges JSON.')
  }
}

// Names that became reserved after someone already held a profile under them (the shared list is longer than
// the one this server used to have). Such a profile keeps working; nobody can newly claim the name.
const legacyReserved = new Set()
const noteLegacyName = async (raw) => {
  if (typeof raw !== 'string') return
  const name = raw.trim().toLowerCase()
  if (!RESERVED_USERNAMES.has(name) || legacyReserved.has(name) || !USERNAME_PATTERN.test(name)) return
  if (await readRecord(name)) legacyReserved.add(name)
}

export const normalizeUsername = (raw) => {
  if (typeof raw !== 'string') return null
  const name = raw.trim().toLowerCase()
  if (!USERNAME_PATTERN.test(name) || (RESERVED_USERNAMES.has(name) && !legacyReserved.has(name))) return null
  return name
}

const removeRecordFiles = async (username, record) => {
  if (typeof record?.ownerId === 'string' && OWNER_PATTERN.test(record.ownerId) && await readOwnerName(record.ownerId) === username) {
    await fs.rm(ownerPath(record.ownerId), { force: true })
  }
  await fs.rm(namePath(username), { force: true })
}

/** Account deletion: the account's profile record goes (public page, username claim and owner link with it). */
export const removeAccountProfile = (accountId) => withProfileLock(async () => {
  if (!OWNER_PATTERN.test(String(accountId || ''))) return
  let names = []
  try { names = await fs.readdir(namesDir()) } catch { return }
  for (const file of names) {
    if (!file.endsWith('.json')) continue
    const username = file.slice(0, -'.json'.length)
    if (!USERNAME_PATTERN.test(username)) continue
    const record = await readRecord(username)
    if (record?.accountId === accountId) await removeRecordFiles(username, record)
  }
})

/** Startup heal: profiles and claims of accounts that were deleted before the hook removed them. */
export const sweepOrphanProfiles = () => withProfileLock(async () => {
  let names = []
  try { names = await fs.readdir(namesDir()) } catch { return 0 }
  let removed = 0
  for (const file of names) {
    if (!file.endsWith('.json')) continue
    const username = file.slice(0, -'.json'.length)
    if (!USERNAME_PATTERN.test(username)) continue
    const record = await readRecord(username)
    if (OWNER_PATTERN.test(String(record?.accountId || '')) && await syncAccountGone(record.accountId)) {
      await removeRecordFiles(username, record)
      removed += 1
    }
  }
  return removed
})

/**
 * True when `ownerId` is the secret that claimed `username` (the profile's owner). Lets other parts of the
 * site (an editable share's editor list) trust a username without an account or e-mail.
 */
export const verifyProfileOwner = async (username, ownerId) => {
  await noteLegacyName(username)
  const name = normalizeUsername(username)
  if (!name || typeof ownerId !== 'string' || !OWNER_PATTERN.test(ownerId)) return false
  const record = await readRecord(name)
  return Boolean(record && typeof record.ownerId === 'string' && sameSecret(record.ownerId, ownerId))
}

const publicOrigin = () => (process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch').replace(/\/$/u, '')

const profilePath = (username) => `/user/${username}`

const formatDwell = (dwellMs) => {
  const totalSeconds = Math.max(0, Math.floor(dwellMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours} h ${minutes} min`
  if (minutes > 0) return `${minutes} min ${seconds} s`
  return `${seconds} s`
}

const parseJoined = (value) => {
  if (typeof value !== 'string' || value.length > 40) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const year = new Date(ms).getUTCFullYear()
  if (year < 2000 || year > 2100) return null
  return new Date(ms).toISOString()
}

/** A later date never replaces the stored one. An earlier date may. */
const earlierJoined = (current, requested) => {
  const stored = parseJoined(current)
  const next = parseJoined(requested)
  if (stored && next) return next < stored ? next : stored
  return stored || next || (typeof current === 'string' ? current : new Date().toISOString())
}

const visibleJoinedAt = (record) => {
  let best = parseJoined(record?.joinedAt)
  const days = Array.isArray(record?.activeDays) ? record.activeDays : []
  for (const day of days) {
    if (typeof day !== 'string' || !DAY_PATTERN.test(day)) continue
    const stamp = parseJoined(`${day}T00:00:00.000Z`)
    if (stamp && (!best || stamp < best)) best = stamp
  }
  return best || record?.joinedAt
}

const sanitizeHex = (value) => (typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : '')

const sanitizeTheme = (value) => (typeof value === 'string' && THEME_IDS.has(value) ? value : '')

const sanitizeDayCounts = (raw, activeDays) => {
  const counts = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return counts
  for (const day of activeDays) {
    const value = raw[day]
    if (!Number.isSafeInteger(value) || value <= 0 || value > 10000) continue
    counts[day] = value
  }
  return counts
}

/** Same even sample as the client's capProfileDays: the first day, the last day, and the shape stay. */
const capActiveDays = (days) => {
  const unique = [...new Set(days)].sort()
  if (unique.length <= MAX_ACTIVE_DAYS) return unique
  const kept = new Set()
  const stride = (unique.length - 1) / (MAX_ACTIVE_DAYS - 1)
  for (let index = 0; index < MAX_ACTIVE_DAYS; index += 1) kept.add(unique[Math.round(index * stride)])
  return [...kept].sort()
}

const sanitizeActivity = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'Ungültige Übersicht.')
  if (!Number.isSafeInteger(raw.noteCount) || raw.noteCount < 0 || raw.noteCount > 1_000_000) fail(400, 'Ungültige Übersicht.')
  if (!Number.isSafeInteger(raw.dwellMs) || raw.dwellMs < 0 || raw.dwellMs > 100 * 365 * 24 * 60 * 60 * 1000) fail(400, 'Ungültige Übersicht.')
  if (!Array.isArray(raw.activeDays)) fail(400, 'Ungültige Übersicht.')
  const activeDays = []
  for (const day of raw.activeDays) {
    if (typeof day !== 'string' || !DAY_PATTERN.test(day)) fail(400, 'Ungültige Übersicht.')
    activeDays.push(day)
  }
  return {
    noteCount: raw.noteCount,
    dwellMs: raw.dwellMs,
    durationLabel: formatDwell(raw.dwellMs),
    activeDays: capActiveDays(activeDays),
  }
}

const requireOwner = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'Ungültiges Profil.')
  if (typeof raw.ownerId !== 'string' || !OWNER_PATTERN.test(raw.ownerId)) fail(400, 'Ungültiges Profil.')
  const username = normalizeUsername(raw.username)
  if (!username) fail(400, 'Ungültiger Benutzername.')
  return { ownerId: raw.ownerId, username }
}

const identityOf = (record, username) => ({
  schemaVersion: 1,
  username,
  ownerId: record.ownerId,
  ...(typeof record.accountId === 'string' && record.accountId ? { accountId: record.accountId } : {}),
  path: profilePath(username),
  joinedAt: record.joinedAt,
  public: false,
})

/**
 * A request signed in to a FaNotes account (`viaAccount`): its profile name is the account's username, so the
 * same name is the account's on every device. Records made before this carry only the device's ownerId; the
 * first account request that proves that ownerId links the record to the account (lazy, additive).
 */
const requireAccount = (raw, account, username) => {
  if (!account) fail(401, 'Bitte erneut anmelden.')
  if (!account.key || normalizeUsername(account.key) !== username) fail(403, 'Der öffentliche Name muss dem Benutzernamen deines Kontos entsprechen.')
  return account
}

/** The record belongs to this request: the device secret that claimed it, or the account it is linked to. */
/** The owner id is a secret: compared in constant time (over its hash, so lengths do not matter either). */
const sameSecret = (left, right) => timingSafeEqual(createHash('sha256').update(String(left)).digest(), createHash('sha256').update(String(right)).digest())

const ownsRecord = (existing, ownerId, account) => Boolean(existing && ((typeof existing.ownerId === 'string' && sameSecret(existing.ownerId, ownerId)) || (account && existing.accountId === account.id)))

/** A claim made with a device secret only (no account) that was never published: nothing worth keeping. */
const isReleasableClaim = (record) => !record.accountId && record.public !== true

const claimRecord = async (raw, account = null) => {
  const { ownerId, username } = requireOwner(raw)
  let existing = await readRecord(username)
  // A name that belongs to a FaNotes account, or looks official, cannot be taken by a bare device secret: only the
  // account itself (signed in) may publish it. Otherwise anyone could squat a registered user's public page.
  // A device-only record that already exists keeps working for its own secret.
  if (!account && (!existing || existing.ownerId !== ownerId)) {
    if (isBrandUsername(username) || await syncAccountIdForUsername(username)) fail(409, 'Dieser Benutzername ist vergeben.', true)
  }
  // A claim whose account was deleted (before deletion removed profiles) belongs to nobody: free the name.
  if (existing && existing.accountId && existing.accountId !== account?.id && existing.ownerId !== ownerId && await syncAccountGone(existing.accountId)) {
    await removeRecordFiles(username, existing)
    existing = null
  }
  if (existing && !ownsRecord(existing, ownerId, account)) {
    // An account's username wins over a bare device claim that never published anything (a pre-claimed name).
    // A published profile, or one linked to another account, is kept: that needs its secret.
    if (!account || !isReleasableClaim(existing)) fail(409, 'Dieser Benutzername ist vergeben.', true)
    if (typeof existing.ownerId === 'string' && OWNER_PATTERN.test(existing.ownerId) && await readOwnerName(existing.ownerId) === username) {
      await fs.rm(ownerPath(existing.ownerId), { force: true })
    }
    existing = null
  }
  const previousName = await readOwnerName(ownerId)
  if (previousName && previousName !== username) {
    const previous = await readRecord(previousName)
    if (previous?.ownerId === ownerId) await fs.rm(namePath(previousName), { force: true })
  }
  const joinedAt = existing
    ? earlierJoined(existing.joinedAt, raw.joinedAt)
    : parseJoined(raw.joinedAt) || new Date().toISOString()
  const record = existing
    ? { ...existing, username, path: profilePath(username), joinedAt, ...(account ? { accountId: account.id } : {}) }
    : { ...identityOf({ ownerId, joinedAt, accountId: account?.id }, username), joinedAt }
  await writeRecord(username, record)
  await writeOwnerName(existing?.ownerId ?? ownerId, username)
  return record
}

const publishRecord = async (raw, account = null) => {
  const { ownerId, username } = requireOwner(raw)
  const existing = await readRecord(username)
  if (!ownsRecord(existing, ownerId, account)) fail(409, 'Zuerst den Benutzernamen festlegen.')
  const activity = sanitizeActivity(raw)
  const previousDays = Array.isArray(existing.activeDays)
    ? existing.activeDays.filter((day) => typeof day === 'string' && DAY_PATTERN.test(day))
    : []
  activity.activeDays = capActiveDays([...previousDays, ...activity.activeDays])
  const joinedAt = earlierJoined(existing.joinedAt, raw.joinedAt)
  const theme = sanitizeTheme(raw.theme) || sanitizeTheme(existing.theme)
  const accent = sanitizeHex(raw.accent) || sanitizeHex(existing.accent)
  const accentSecondary = sanitizeHex(raw.accentSecondary) || sanitizeHex(existing.accentSecondary)
  const rememberedCounts = sanitizeDayCounts(existing.dayCounts, activity.activeDays)
  const incomingCounts = sanitizeDayCounts(raw.dayCounts, activity.activeDays)
  const dayCounts = raw.dayCounts === undefined && existing.dayCounts
    ? rememberedCounts
    : { ...rememberedCounts, ...incomingCounts }
  const record = {
    ...identityOf(existing, username),
    joinedAt,
    public: true,
    noteCount: activity.noteCount,
    dwellMs: activity.dwellMs,
    durationLabel: activity.durationLabel,
    activeDays: activity.activeDays,
    ...(theme ? { theme } : {}),
    ...(accent ? { accent } : {}),
    ...(accentSecondary ? { accentSecondary } : {}),
    ...(raw.dayCounts !== undefined || existing.dayCounts ? { dayCounts } : {}),
  }
  await writeRecord(username, record)
  return record
}

const unpublishRecord = async (raw, account = null) => {
  const { ownerId, username } = requireOwner(raw)
  const existing = await readRecord(username)
  if (!existing) return identityOf({ ownerId, joinedAt: new Date().toISOString() }, username)
  if (!ownsRecord(existing, ownerId, account)) fail(409, 'Dieser Benutzername ist vergeben.', true)
  const record = identityOf(existing, username)
  await writeRecord(username, record)
  return record
}

const claimResponse = (record) => ({
  ok: true,
  username: record.username,
  path: record.path,
  link: `${publicOrigin()}${record.path}`,
  joinedAt: record.joinedAt,
  public: record.public === true,
})

const overviewResponse = (record) => {
  const theme = sanitizeTheme(record.theme)
  const accent = sanitizeHex(record.accent)
  const accentSecondary = sanitizeHex(record.accentSecondary)
  const activeDays = Array.isArray(record.activeDays) ? record.activeDays : []
  const dayCounts = record.dayCounts ? sanitizeDayCounts(record.dayCounts, activeDays) : null
  return {
    public: true,
    username: record.username,
    path: record.path,
    link: `${publicOrigin()}${record.path}`,
    joinedAt: visibleJoinedAt(record),
    noteCount: record.noteCount,
    dwellMs: record.dwellMs,
    durationLabel: record.durationLabel,
    activeDays,
    ...(theme ? { theme } : {}),
    ...(accent ? { accent } : {}),
    ...(accentSecondary ? { accentSecondary } : {}),
    ...(dayCounts ? { dayCounts } : {}),
  }
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Accept, Content-Type, Authorization, X-FaNotes-Account',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Max-Age': '600',
}

const writeJson = (response, status, value, extraHeaders = {}) => {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...corsHeaders,
    ...extraHeaders,
  })
  response.end(body)
}

const usernameFromGet = async (pathname) => {
  const match = /^\/api\/v1\/profile\/([^/]+)$/u.exec(pathname)
  if (!match) return ''
  let decoded = match[1]
  try { decoded = decodeURIComponent(match[1]) } catch { return '' }
  await noteLegacyName(decoded)
  return normalizeUsername(decoded) || ''
}

let pageBytes = null
const profilePage = async () => {
  pageBytes ??= await fs.readFile(PAGE_PATH)
  return pageBytes
}

const serveProfilePage = async (request, response) => {
  const body = await profilePage()
  response.writeHead(request.method === 'HEAD' ? 200 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(request.method === 'HEAD' ? undefined : body)
}

export const handleProfileRequest = async (request, response, url) => {
  const { pathname } = url
  const isApi = pathname === '/api/v1/profile' || pathname.startsWith('/api/v1/profile/')
  // The page's own files (/user/profile.js, /user/profile.css) look like valid usernames; they are static assets, not profiles.
  const isPage = pathname === '/user' || (pathname.startsWith('/user/') && USERNAME_PATTERN.test(pathname.slice('/user/'.length)) && !PAGE_ASSETS.has(pathname.slice('/user/'.length)))
  if (!isApi && !isPage) return false
  try {
    if (isPage) {
      if (pathname === '/user') {
        response.writeHead(308, { Location: '/user/', 'Cache-Control': 'no-store' })
        response.end()
        return true
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        writeJson(response, 405, { error: 'Diese Profiladresse erlaubt nur GET und HEAD.' }, { Allow: 'GET, HEAD' })
        return true
      }
      await serveProfilePage(request, response)
      return true
    }

    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'Cache-Control': 'no-store', ...corsHeaders })
      response.end()
      return true
    }

    if (request.method === 'PUT' && pathname === '/api/v1/profile') {
      rateLimit(`profile-put:${clientAddress(request)}`, 60, 60_000)
      const raw = await readJsonBody(request)
      await noteLegacyName(raw?.username)
      const action = raw?.action
      const account = raw?.viaAccount === true ? requireAccount(raw, await accountFromRequest(request), normalizeUsername(raw.username)) : null
      const record = await withProfileLock(async () => {
        if (action === 'claim') return claimRecord(raw, account)
        if (action === 'publish') return publishRecord(raw, account)
        if (action === 'unpublish') return unpublishRecord(raw, account)
        fail(400, 'Ungültiges Profil.')
      })
      if (action === 'publish') writeJson(response, 200, overviewResponse(record))
      else if (action === 'unpublish') writeJson(response, 200, { ok: true, public: false, username: record.username, path: record.path })
      else writeJson(response, 200, claimResponse(record))
      return true
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && pathname.startsWith('/api/v1/profile/')) {
      rateLimit(`profile-get:${clientAddress(request)}`, 120, 60_000)
      const username = await usernameFromGet(pathname)
      if (!username) {
        writeJson(response, 404, { public: false })
        return true
      }
      const record = await readRecord(username)
      if (!record?.public) {
        writeJson(response, 404, { public: false })
        return true
      }
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...corsHeaders })
        response.end()
        return true
      }
      writeJson(response, 200, overviewResponse(record))
      return true
    }

    writeJson(response, 405, { error: 'Für Profile sind nur GET, PUT und OPTIONS erlaubt.' }, { Allow: 'GET, PUT, OPTIONS' })
    return true
  } catch (error) {
    const status = error instanceof ProfileApiError ? error.status : 500
    const message = error instanceof ProfileApiError ? error.publicMessage : 'Das Profil ist vorübergehend nicht verfügbar.'
    const body = error instanceof ProfileApiError && error.taken ? { error: message, taken: true } : { error: message }
    writeJson(response, status, body)
    return true
  }
}
