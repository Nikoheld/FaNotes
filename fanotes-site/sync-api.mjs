// FaNotes Sync – accounts, device sessions and an end-to-end encrypted file
// store. The server never sees a password, a plaintext note, a file name or a
// vault key: clients derive an authentication key from the password (PBKDF2),
// encrypt every file and its metadata with a vault key that only they hold,
// and address files by an HMAC of their path. What is stored here per account
// is a scrypt hash of the authentication key, the wrapped vault key (opaque),
// and opaque blobs with a monotonically increasing revision so that devices
// can fetch "everything since revision N" and detect concurrent edits.
//
// Layout under FANOTES_SYNC_DIR:
//   emails/<sha256(email)>            -> accountId (optional: an account may have no e-mail)
//   usernames/<sha256(lowercase username)> -> accountId (optional on legacy accounts)
//   user-shares/<shareId>/...         -> end-to-end encrypted shares between accounts (user-shares.mjs)
//   accounts/<id>/account.json        -> credentials, kdf, wrapped key, devices, sessions
//   accounts/<id>/index.json          -> snapshot of the file table { revision, entries }
//   accounts/<id>/changes.jsonl       -> appended mutations since the snapshot
//   accounts/<id>/blobs/<fileId>      -> ciphertext
//   accounts/<id>/revisions/<fileId>/ -> the last 8 blobs, and the largest
//     older blob, so a shrink or a bad overwrite can be restored
//   accounts/<id>/quarantine/<fileId>/ -> rejected empty or truncated uploads (limited, 90 days)
//   accounts/<id>/held/<fileId>/<revision> -> a body no row could describe
//     (see releaseHeldRow), kept for good once another note replaces it
//   accounts/<id>/partials/<uploadId>/ -> a resumable upload (meta.json, body.bin)
//     that is not a live note until its size and checksum match
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { languageForRequest, localizeText } from './i18n.mjs'
import { hashFile, inspectSyncAccount } from './sync-integrity.mjs'
import { announceVaultRevision, handleUserShareRoute, pushToAccount, removeAccountShares, userShareLimits } from './user-shares.mjs'
import { RESERVED_USERNAMES, isBrandUsername } from './reserved-usernames.mjs'
import { diskHasRoom, reserveSpool } from './disk-guard.mjs'
import { ClientHeaderError, accountFanoteSummary, applyFanoteAction, clientHasFanote, clientRecord, fanoteGateActive, fanoteNow, fanoteRecord, fanoteState, parseClientHeader, publicFanote, releaseMissingLeader, sameClient } from './fanote-migration.mjs'
import { rateClientKey } from './rate-limit.mjs'

const syncRoot = () => resolve(process.env.FANOTES_SYNC_DIR || '/var/lib/fanotes-sync')
let onAccountDeleted = async () => {}
export const setAccountDeletedHook = (hook) => {
  onAccountDeleted = typeof hook === 'function' ? hook : async () => {}
}
export const notifyAccountDeleted = async (accountId) => {
  await onAccountDeleted(accountId)
}
export const syncAccountExists = async (accountId) => {
  if (!ACCOUNT_ID_PATTERN.test(String(accountId || ''))) return false
  try {
    const stat = await fs.stat(safeJoin(syncRoot(), 'accounts', accountId, 'account.json'))
    return stat.isFile()
  } catch {
    return false
  }
}
/** True only when the accounts directory is readable and this account's record is definitely absent (never on a transient fault). */
export const syncAccountGone = async (accountId) => {
  if (!ACCOUNT_ID_PATTERN.test(String(accountId || ''))) return false
  try {
    if (!(await fs.stat(safeJoin(syncRoot(), 'accounts'))).isDirectory()) return false
    await fs.stat(safeJoin(syncRoot(), 'accounts', accountId, 'account.json'))
    return false
  } catch (error) {
    return error?.code === 'ENOENT' && await fs.stat(safeJoin(syncRoot(), 'accounts')).then((stat) => stat.isDirectory(), () => false)
  }
}
const PUBLIC_ORIGIN = process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch'
const API_PREFIX = '/api/v1/sync'
const MAX_JSON_BYTES = 64 * 1024
// Ciphertext bytes of one synced file (a note's plaintext plus 28 bytes of AES-GCM). 1 GiB (256 MiB before 2026.12.1)
// lets a `.fanote` of a very large PDF (the PDF plus its preview) sync. The server itself streams every byte to disk
// (chunk spools, partial body, streamed hashes), so its limit could go higher; 1 GiB is what the clients can carry:
// a file is one AES-GCM message, so desktop holds it (plain, encrypted, decrypted copy) in memory, and Node's
// readFile stops at 2 GiB. Clients read it from GET /limits or GET /account (usage.maxFileBytes).
const DEFAULT_MAX_BLOB_BYTES = 1024 * 1024 * 1024
const MAX_BLOB_BYTES = (() => {
  const configured = Number(process.env.FANOTES_SYNC_MAX_FILE_BYTES)
  return Number.isInteger(configured) && configured >= 1024 ? configured : DEFAULT_MAX_BLOB_BYTES
})()
const byteEnv = (name, fallback, minimum) => {
  const configured = Number(process.env[name])
  return Number.isInteger(configured) && configured >= minimum ? configured : fallback
}
// The public host sits behind Cloudflare, which refuses request bodies over 100 MB with its own HTML 413. No single
// request may carry more than this; larger files go through the chunked upload (/files/:id/uploads). Clients read
// all three values from GET /limits (see FANOTE-CHUNKED-UPLOAD.md in the agents' study folder and openapi/sync-v1.json).
const MAX_REQUEST_BYTES = byteEnv('FANOTES_SYNC_MAX_REQUEST_BYTES', 90 * 1024 * 1024, 64 * 1024)
const CHUNK_BYTES = Math.min(MAX_REQUEST_BYTES, byteEnv('FANOTES_SYNC_CHUNK_BYTES', 32 * 1024 * 1024, 64 * 1024))
const CHUNKED_MIN_BYTES = Math.min(MAX_REQUEST_BYTES, byteEnv('FANOTES_SYNC_CHUNKED_MIN_BYTES', 16 * 1024 * 1024, 1024))
// Storage per account (15 GiB since 2026.12.1; it was 4 GiB before). A new account starts smaller for its first days, so registering accounts in a row cannot
// fill the disk; the store and its backups share the disk with the host. An account whose data is already above its
// quota (it was lowered) keeps reading, replacing and deleting it: only growth is refused (see requireRoom).
const QUOTA_BYTES = Number(process.env.FANOTES_SYNC_QUOTA_BYTES || 15 * 1024 * 1024 * 1024)
const NEW_ACCOUNT_QUOTA_BYTES = Number(process.env.FANOTES_SYNC_NEW_ACCOUNT_QUOTA_BYTES || 1024 * 1024 * 1024)
const NEW_ACCOUNT_MS = Number(process.env.FANOTES_SYNC_NEW_ACCOUNT_DAYS || 7) * 24 * 60 * 60 * 1000
// A large note replaced by a few hundred bytes, or by under a quarter of its
// size, is what a failed load looks like. That net holds whatever the client
// claims about the body. Short notes are not judged by size: deleting a line
// from a 600-byte note is a normal edit, and the archive keeps the previous blob.
const COLLAPSE_OLD_BYTES = 4096
const COLLAPSE_NEW_BYTES = 1024
// AES-GCM adds a 12-byte IV and a 16-byte tag; a body of this size is an empty file.
const EMPTY_CIPHERTEXT_BYTES = 28
const MAX_REVISIONS_KEPT = 8

/** Newest revisions, plus an older blob that is still the largest. The highest revision is always kept.
 * A revision earns its slot with the file a restore would publish. A short sibling must not take that slot.
 */
export const revisionNamesToKeep = (files, keep = MAX_REVISIONS_KEPT, nextSize = 0) => {
  const list = [...(files || [])].filter((file) => file && Number.isFinite(file.revision) && typeof file.name === 'string')
  const revisions = [...new Set(list.map((file) => file.revision))].sort((left, right) => left - right)
  const chosen = revisions.map((revision) => archivedRevisionFile(list, revision)).filter(Boolean)
  const names = new Set(chosen.slice(-Math.max(1, keep)).map((file) => file.name))
  if (!chosen.length) return names
  const largest = chosen.reduce((best, file) => (file.size > best.size ? file : best), chosen[0])
  if (largest.size > nextSize) names.add(largest.name)
  const keptRevisions = new Set(chosen.filter((file) => names.has(file.name)).map((file) => file.revision))
  for (const file of list) {
    if (keptRevisions.has(file.revision)) names.add(file.name)
  }
  return names
}
// Refused uploads (quarantine/): all of one account together, inside its quota, and how long one is kept.
const MAX_QUARANTINE_BYTES = byteEnv('FANOTES_SYNC_MAX_QUARANTINE_BYTES', 256 * 1024 * 1024, 1024)
const QUARANTINE_MAX_AGE_MS = Number(process.env.FANOTES_SYNC_QUARANTINE_DAYS || 90) * 24 * 60 * 60 * 1000
const MAX_FILES = Number(process.env.FANOTES_SYNC_MAX_FILES || 50_000)

// Tests set FANOTES_SYNC_FILE_CAP=1 and a per-account cap on globalThis.
// Production leaves the variable unset, so the account cap stays MAX_FILES.
const fileCap = (accountId) => {
  if (process.env.FANOTES_SYNC_FILE_CAP === '1') {
    const override = globalThis.FANOTES_SYNC_FILE_CAP
    const value = override && typeof override === 'object' ? Number(override[accountId]) : NaN
    if (Number.isInteger(value) && value > 0) return value
  }
  return MAX_FILES
}
const MAX_DEVICES = 20
const MAX_SESSIONS = 40
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000
const SESSION_TOUCH_MS = 6 * 60 * 60 * 1000
const CHANGES_PAGE = 500
const COMPACT_LOG_BYTES = Number(process.env.FANOTES_SYNC_COMPACT_BYTES || 4 * 1024 * 1024)
const MIN_KDF_ITERATIONS = 300_000
const MAX_KDF_ITERATIONS = 5_000_000
const FILE_ID_PATTERN = /^[a-f0-9]{64}$/u
const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/u
const DEVICE_ID_PATTERN = /^[a-f0-9]{24}$/u
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/u
const MAX_META_BYTES = 8 * 1024

class SyncApiError extends Error {
  constructor(status, publicMessage, extra = {}) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
    this.extra = extra
  }
}

const fail = (status, message, extra) => { throw new SyncApiError(status, message, extra) }

// ── Small utilities ─────────────────────────────────────────────────────────

const clientAddress = (request) => rateClientKey(request)

/** The quota of this account: smaller while the account is new. */
export const quotaFor = (account, now = Date.now()) => {
  const created = Date.parse(account?.createdAt ?? '')
  const young = Number.isFinite(created) && now - created < NEW_ACCOUNT_MS
  return young ? Math.min(QUOTA_BYTES, NEW_ACCOUNT_QUOTA_BYTES) : QUOTA_BYTES
}

/** Account usage before and after a write: live notes plus open uploads (`reserved`), and their archived revisions. */
const usageChange = (table, reserved, { previousBytes = 0, size = 0, historyDelta = 0 } = {}) => {
  const live = (Number(table.bytes) || 0) + (Number(reserved) || 0)
  const history = Number(table.historyBytes) || 0
  return { before: live + history, after: live - previousBytes + size + history + historyDelta, liveBefore: live, liveAfter: live - previousBytes + size }
}

/**
 * Refuses a write the account's quota or the server's disk has no room for. Over its quota (lowered after it was
 * filled), an account may still replace notes with ones of the same or smaller size (their archived revisions are
 * capped per note); only new bytes are refused. The disk reserve, too, refuses only new notes and bigger ones.
 */
const requireRoom = async (account, { before, after, liveBefore, liveAfter }) => {
  const quota = quotaFor(account)
  if (after > quota && !(before > quota && liveAfter <= liveBefore)) fail(507, 'Der Speicherplatz dieses Kontos ist voll.', { reason: 'quota' })
  if (liveAfter > liveBefore && !await diskHasRoom(syncRoot(), after - before)) fail(507, 'Der Speicher des Servers ist voll. Bitte später erneut versuchen.', { reason: 'server-full' })
}

const rateWindows = new Map()
const rateLimit = (key, maximum, windowMs) => {
  const now = Date.now()
  if (rateWindows.size > 50_000) {
    for (const [candidate, window] of rateWindows) if (window.until <= now) rateWindows.delete(candidate)
  }
  const current = rateWindows.get(key)
  if (!current || current.until <= now) {
    rateWindows.set(key, { count: 1, until: now + windowMs })
    return
  }
  // retryAfter (seconds) tells a syncing client when the window opens again, so it can wait instead of failing.
  if (current.count >= maximum) fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.', { retryAfter: Math.max(1, Math.ceil((current.until - now) / 1000)) })
  current.count += 1
}

/** Throws 429 when the key already used up its failures in the live window. It does not count. */
const rateBlocked = (key, maximum) => {
  const current = rateWindows.get(key)
  const now = Date.now()
  if (current && current.until > now && current.count >= maximum) fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.', { retryAfter: Math.max(1, Math.ceil((current.until - now) / 1000)) })
}

/** Counts one failure for the key. */
const rateFailure = (key, windowMs) => {
  const now = Date.now()
  const current = rateWindows.get(key)
  if (!current || current.until <= now) rateWindows.set(key, { count: 1, until: now + windowMs })
  else current.count += 1
}

const scryptHash = (secret, salt) => new Promise((resolveHash, rejectHash) => {
  scrypt(secret, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
    if (error) rejectHash(error)
    else resolveHash(key)
  })
})

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const safeEqual = (left, right) => left.length === right.length && timingSafeEqual(left, right)
const nowIso = () => new Date().toISOString()

const isBase64 = (value, minBytes, maxBytes) => {
  if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) return false
  const bytes = Buffer.from(value, 'base64').length
  return bytes >= minBytes && bytes <= maxBytes
}

const normalizeEmail = (raw) => {
  const email = String(raw ?? '').trim().toLowerCase()
  if (!EMAIL_PATTERN.test(email) || email.length > 254) fail(400, 'Bitte eine gültige E-Mail-Adresse angeben.')
  return email
}

const USERNAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{1,30})[A-Za-z0-9]$/u

/** A FaNotes username: 3 to 32 ASCII letters, digits and . _ - (no doubled separators). Unique ignoring case; `key` is the lowercase form. */
export const parseUsername = (raw, { allowReserved = false } = {}) => {
  const display = String(raw ?? '').trim().normalize('NFKC')
  if (!USERNAME_PATTERN.test(display) || /[._-]{2}/u.test(display)) fail(400, 'Der Benutzername braucht 3 bis 32 Zeichen: Buchstaben, Ziffern, Punkt, Unterstrich oder Bindestrich.')
  const key = display.toLowerCase()
  // A reserved name cannot be taken any more, but an account that already holds it must still find itself (login, lookups).
  if (!allowReserved && (RESERVED_USERNAMES.has(key) || isBrandUsername(key))) fail(400, 'Dieser Benutzername ist nicht verfügbar.')
  return { display, key }
}

const parseUserKey = (publicKey, wrap) => {
  if (!isBase64(publicKey, 65, 65)) fail(400, 'Der öffentliche Schlüssel ist ungültig.')
  if (!wrap || typeof wrap !== 'object' || !isBase64(wrap.iv, 12, 16) || !isBase64(wrap.data, 32, 512)) fail(400, 'Der verpackte Konto-Schlüssel ist ungültig.')
  return { publicKey, wrap: { iv: wrap.iv, data: wrap.data } }
}

/** `username` or `email` in a request body (or `identifier`: an `@` means e-mail). */
const parseIdentifier = (body) => {
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : ''
  const email = typeof body.email === 'string' && body.email.trim() ? body.email : identifier.includes('@') ? identifier : ''
  if (email) return { kind: 'email', value: normalizeEmail(email) }
  const username = typeof body.username === 'string' && body.username.trim() ? body.username : identifier
  return { kind: 'username', value: parseUsername(username, { allowReserved: true }).key }
}

const parseAuthKey = (raw) => {
  if (!isBase64(raw, 32, 64)) fail(400, 'Der Anmeldeschlüssel ist ungültig.')
  return Buffer.from(raw, 'base64')
}

const parseKdf = (raw) => {
  if (!raw || typeof raw !== 'object') fail(400, 'Die Schlüsselableitung fehlt.')
  const iterations = Number(raw.iterations)
  if (raw.algorithm !== 'pbkdf2-sha256' || !Number.isInteger(iterations) || iterations < MIN_KDF_ITERATIONS || iterations > MAX_KDF_ITERATIONS) {
    fail(400, 'Die Schlüsselableitung wird nicht unterstützt.')
  }
  if (!isBase64(raw.salt, 16, 64)) fail(400, 'Das Salt der Schlüsselableitung ist ungültig.')
  return { algorithm: 'pbkdf2-sha256', iterations, salt: raw.salt }
}

const parseKeyWrap = (raw) => {
  if (!raw || typeof raw !== 'object' || !isBase64(raw.iv, 12, 16) || !isBase64(raw.data, 32, 256)) fail(400, 'Der verpackte Vault-Schlüssel ist ungültig.')
  return { iv: raw.iv, data: raw.data }
}

// Desktop sends linux, win32, or darwin. The website sends web. The Android
// tablet client sends android. Any other short token is stored as given so a
// new client is not rejected; a missing or unsafe value becomes unknown.
export const normalizeSyncPlatform = (value) => {
  const platform = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return /^[a-z0-9-]{1,24}$/u.test(platform) ? platform : 'unknown'
}

const parseDevice = (raw) => {
  const name = typeof raw?.name === 'string' ? raw.name.trim().replace(/[\0-\x1f\x7f]/gu, '').slice(0, 80) : ''
  return { name: name || 'Gerät', platform: normalizeSyncPlatform(raw?.platform) }
}

const safeJoin = (root, ...segments) => {
  const target = resolve(root, ...segments)
  if (target !== root && !target.startsWith(`${root}${sep}`)) fail(400, 'Ungültiger Pfad.')
  return target
}

const readJsonBody = async (request) => {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_JSON_BYTES) fail(413, 'Die Anfrage ist zu groß.')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    fail(400, 'Ungültiges JSON.')
  }
}

// The body is hashed and written as it arrives. A 100 MB note must not sit in
// the heap, and a short or extra-long body is deleted before it can replace one.
// While the body arrives, its declared size is reserved on the disk (disk-guard.mjs), so many large uploads at once
// cannot fill it before any of them is judged.
const spoolUpload = async (directory, request, limit) => {
  const declared = Number(request.headers['content-length'])
  if (!Number.isInteger(declared) || declared < 0) fail(400, 'Die Datei kam unvollständig an.')
  if (declared > limit) fail(413, 'Die Datei ist zu groß für den Sync.')
  const release = await reserveSpool(syncRoot(), declared)
  if (!release) fail(507, 'Der Speicher des Servers ist voll. Bitte später erneut versuchen.', { reason: 'server-full' })
  try {
    return await spoolBody(directory, request, declared)
  } finally {
    release()
  }
}

const spoolBody = async (directory, request, declared) => {
  const existing = await fs.lstat(directory).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (!existing) {
    // Link the new incoming directory before a spool is created in it. A crash
    // must not drop the directory that holds this upload.
    await syncDirectory(dirname(directory))
  }
  const target = safeJoin(directory, `${process.pid}.${randomBytes(6).toString('hex')}.part`)
  const handle = await fs.open(target, 'wx', 0o600)
  const hash = createHash('sha256')
  let size = 0
  try {
    for await (const chunk of request) {
      size += chunk.length
      if (size > declared) fail(400, 'Die Datei kam unvollständig an.')
      hash.update(chunk)
      let offset = 0
      while (offset < chunk.length) {
        const result = await handle.write(chunk.subarray(offset))
        if (!result.bytesWritten) fail(400, 'Die Datei kam unvollständig an.')
        offset += result.bytesWritten
      }
    }
    if (size !== declared) fail(400, 'Die Datei kam unvollständig an.')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await fs.rm(target, { force: true })
    // A rejected spool name has to be durable. A crash must not bring that
    // file back beside the notes.
    await syncDirectory(directory)
    if (error instanceof SyncApiError) throw error
    fail(400, 'Die Datei kam unvollständig an.')
  }
  await handle.close()
  // The spool name has to be durable before the caller renames it onto a note.
  await syncDirectory(directory)
  return { path: target, size, sha256: hash.digest('hex') }
}

const atomicWrite = async (target, data) => {
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await fs.rm(temporary, { force: true })
    // A failed write must not leave its temporary name beside the real file.
    await syncDirectory(dirname(target))
    throw error
  }
  await handle.close()
  await fs.rename(temporary, target)
  // The new directory entry has to be durable. A crash after the rename and
  // before this sync can lose the file the caller just replaced.
  await syncDirectory(dirname(target))
}

const syncDirectory = async (directory) => {
  const handle = await fs.open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// Copy a durable archive onto a blob without holding the ciphertext in the heap.
// The temporary file is renamed only after fsync, so a crash keeps the live note.
const copyDurable = async (source, destination) => {
  const temporary = `${destination}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const input = await fs.open(source, 'r')
  let output
  try {
    output = await fs.open(temporary, 'wx', 0o600)
  } catch (error) {
    await input.close().catch(() => {})
    throw error
  }
  const buffer = Buffer.alloc(64 * 1024)
  try {
    let position = 0
    while (true) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, position)
      if (!bytesRead) break
      let written = 0
      while (written < bytesRead) {
        const result = await output.write(buffer, written, bytesRead - written, position + written)
        if (!result.bytesWritten) fail(400, 'Die Datei kam unvollständig an.')
        written += result.bytesWritten
      }
      position += bytesRead
    }
    await output.sync()
  } catch (error) {
    await output.close().catch(() => {})
    await input.close().catch(() => {})
    await fs.rm(temporary, { force: true })
    // A failed copy must not leave its temporary name beside the live note.
    await syncDirectory(dirname(destination))
    throw error
  }
  await output.close()
  await input.close()
  await fs.rename(temporary, destination)
  await syncDirectory(dirname(destination))
}

// The original file stays until the live name is durable. Renaming the only
// name across directories can drop both if the process stops first.
export const placeDurable = async (source, destination) => {
  // Tests set this after the previous note was archived. Production leaves it unset.
  if (process.env.FANOTES_SYNC_PLACE_FAIL === '1') throw new Error('live note was not replaced')
  const directory = dirname(destination)
  const held = await fs.open(source, 'r')
  try {
    await held.sync()
  } finally {
    await held.close()
  }
  const temporary = `${destination}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  let linked = false
  try {
    await fs.link(source, temporary)
    linked = true
  } catch (error) {
    if (error?.code !== 'EXDEV' && error?.code !== 'EPERM' && error?.code !== 'ENOTSUP' && error?.code !== 'EOPNOTSUPP') throw error
  }
  if (!linked) {
    await copyDurable(source, destination)
    return
  }
  try {
    await syncDirectory(directory)
    await fs.rename(temporary, destination)
    await syncDirectory(directory)
  } catch (error) {
    await fs.rm(temporary, { force: true })
    await syncDirectory(directory)
    throw error
  }
}

const readJsonFile = async (target, fallback = null) => {
  try {
    return JSON.parse(await fs.readFile(target, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    throw error
  }
}

// Per-account serialisation: every mutation of one account runs alone.
const locks = new Map()
const withAccountLock = async (accountId, task) => {
  const previous = locks.get(accountId) ?? Promise.resolve()
  let release
  const current = new Promise((resolveLock) => { release = resolveLock })
  // The map holds the tail of the queue; the entry goes when nobody queued behind this task (it used to compare with
  // `current`, never equal to the stored tail, so every account that ever synced kept an entry).
  const tail = previous.then(() => current)
  locks.set(accountId, tail)
  await previous
  try {
    return await task()
  } finally {
    release()
    if (locks.get(accountId) === tail) locks.delete(accountId)
  }
}

/** Test hook: accounts that currently hold or wait for their lock. */
export const accountLockCountForTests = () => locks.size

// ── Storage ─────────────────────────────────────────────────────────────────

const accountDirectory = (accountId) => safeJoin(syncRoot(), 'accounts', accountId)
const emailIndexPath = (email) => safeJoin(syncRoot(), 'emails', sha256(email))
const usernameIndexPath = (key) => safeJoin(syncRoot(), 'usernames', sha256(key))

let serverSecretPromise = null
/** Random per-installation secret used to answer pre-login requests for unknown e-mails with a stable, fake salt. */
const serverSecret = () => {
  serverSecretPromise ??= (async () => {
    await fs.mkdir(syncRoot(), { recursive: true, mode: 0o700 })
    const target = safeJoin(syncRoot(), 'server-secret')
    try {
      return await fs.readFile(target)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const secret = randomBytes(32)
      await atomicWrite(target, secret)
      return secret
    }
  })()
  return serverSecretPromise
}

const loadAccountById = async (accountId) => {
  if (!ACCOUNT_ID_PATTERN.test(accountId)) return null
  return readJsonFile(safeJoin(accountDirectory(accountId), 'account.json'))
}

const loadAccountByEmail = async (email) => {
  const accountId = (await fs.readFile(emailIndexPath(email), 'utf8').catch(() => '')).trim()
  return accountId ? loadAccountById(accountId) : null
}

const loadAccountByUsername = async (key) => {
  const accountId = (await fs.readFile(usernameIndexPath(key), 'utf8').catch(() => '')).trim()
  return accountId ? loadAccountById(accountId) : null
}

/** The account id that owns this username (lowercase key), or null. Read only; used by the public profile pages. */
export const syncAccountIdForUsername = async (key) => {
  const account = await loadAccountByUsername(String(key || '').toLowerCase()).catch(() => null)
  return account?.id ?? null
}

const loadAccountByIdentifier = (identifier) => (identifier.kind === 'email' ? loadAccountByEmail(identifier.value) : loadAccountByUsername(identifier.value))

const saveAccount = async (account) => {
  await atomicWrite(safeJoin(accountDirectory(account.id), 'account.json'), `${JSON.stringify(account, null, 2)}\n`)
}

// The file table lives in memory per account (loaded lazily): a JSON snapshot
// plus an append-only log of mutations, compacted once the log grows.
const tables = new Map()

const loadTable = async (accountId) => {
  const cached = tables.get(accountId)
  if (cached) return cached
  const directory = accountDirectory(accountId)
  const snapshot = await readJsonFile(safeJoin(directory, 'index.json'), { revision: 0, entries: {} })
  const table = { revision: Number(snapshot.revision) || 0, entries: new Map(Object.entries(snapshot.entries ?? {})), bytes: 0, logBytes: 0 }
  const logPath = safeJoin(directory, 'changes.jsonl')
  try {
    const log = await fs.readFile(logPath, 'utf8')
    table.logBytes = Buffer.byteLength(log)
    for (const line of log.split('\n')) {
      if (!line.trim()) continue
      let entry
      try { entry = JSON.parse(line) } catch { continue }
      if (!entry || typeof entry.id !== 'string' || !(Number(entry.revision) > table.revision)) continue
      table.entries.set(entry.id, entry)
      table.revision = Number(entry.revision)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  for (const entry of table.entries.values()) if (!entry.deleted) table.bytes += Number(entry.size) || 0
  table.historyBytes = await measureHistory(accountId)
  // Tests hold the load here so a changes read can finish beside a write.
  // Production leaves this unset.
  const hold = process.env.FANOTES_SYNC_LOAD_HOLD === '1' ? globalThis.FANOTES_SYNC_LOAD_HOLD : null
  if (typeof hold === 'function') await hold(accountId)
  // A second load must not replace a table this process has already published.
  // The changes feed does not take the account lock, so it can finish a load
  // that started earlier and drop a revision the client has already accepted.
  const published = tables.get(accountId)
  if (published) return published
  tables.set(accountId, table)
  return table
}

const revisionsDirectory = (accountId, fileId) => safeJoin(accountDirectory(accountId), 'revisions', fileId)

const measureHistory = async (accountId) => {
  const root = safeJoin(accountDirectory(accountId), 'revisions')
  let total = 0
  let fileIds
  try {
    fileIds = await fs.readdir(root)
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
  for (const fileId of fileIds) {
    if (!FILE_ID_PATTERN.test(fileId)) continue
    let names
    try {
      names = await fs.readdir(revisionsDirectory(accountId, fileId))
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    for (const name of names) {
      if (!/^(?:c-)?\d+$/u.test(name)) continue
      const stat = await fs.lstat(safeJoin(revisionsDirectory(accountId, fileId), name)).catch(() => null)
      if (stat?.isFile()) total += stat.size
    }
  }
  return total
}

const applyLoggedEntry = (table, entry) => {
  const previous = table.entries.get(entry.id)
  const previousBytes = previous && !previous.deleted ? Number(previous.size) || 0 : 0
  const nextBytes = entry.deleted ? 0 : Number(entry.size) || 0
  table.entries.set(entry.id, entry)
  table.revision = Number(entry.revision)
  table.bytes += nextBytes - previousBytes
}

// A crash can leave a partial last line. Appending onto it joins the two into
// one invalid line, so a restart skips the revision that was just accepted.
const repairLogTail = async (handle) => {
  let size = (await handle.stat()).size
  if (size === 0) return 0
  const last = Buffer.alloc(1)
  const readLast = await handle.read(last, 0, 1, size - 1)
  if (readLast.bytesRead === 1 && last[0] === 0x0a) return size
  const chunk = Buffer.alloc(64 * 1024)
  let pos = size
  let newlineAt = -1
  while (pos > 0) {
    const start = Math.max(0, pos - chunk.length)
    const length = pos - start
    const read = await handle.read(chunk, 0, length, start)
    if (!read.bytesRead) break
    for (let index = read.bytesRead - 1; index >= 0; index -= 1) {
      if (chunk[index] === 0x0a) {
        newlineAt = start + index
        break
      }
    }
    if (newlineAt >= 0 || start === 0) break
    pos = start
  }
  const tailStart = newlineAt + 1
  const tailLength = size - tailStart
  let keep = false
  if (tailLength > 0 && tailLength <= 1024 * 1024) {
    const tail = Buffer.alloc(tailLength)
    const readTail = await handle.read(tail, 0, tailLength, tailStart)
    if (readTail.bytesRead === tailLength) {
      try {
        const parsed = JSON.parse(tail.toString('utf8'))
        const revision = Number(parsed?.revision)
        keep = Boolean(parsed && FILE_ID_PATTERN.test(parsed.id) && Number.isInteger(revision) && revision >= 0)
      } catch {
        keep = false
      }
    }
  }
  if (keep) {
    const newline = Buffer.from('\n')
    const written = await handle.write(newline, 0, 1, size)
    if (written.bytesWritten !== 1) throw new Error('change log was not written')
    return size + 1
  }
  // A torn log tail must not swallow the next revision.
  await handle.truncate(tailStart)
  return tailStart
}

const writeAt = async (handle, payload, position) => {
  let written = 0
  while (written < payload.length) {
    const result = await handle.write(payload, written, payload.length - written, position + written)
    if (!result.bytesWritten) throw new Error('change log was not written')
    written += result.bytesWritten
  }
}

// The rollback could not remove this line. Keep the revision it already holds.
const adoptWrittenLine = async (table, handle, offset, entry, line) => {
  const size = (await handle.stat()).size
  if (size < offset + line.length) return false
  const present = Buffer.alloc(line.length)
  const read = await handle.read(present, 0, line.length, offset)
  if (read.bytesRead !== line.length || !present.equals(line)) return false
  // A log line that stays on disk has to stay in the table. A later compaction
  // would otherwise drop it, and the next write could reuse its revision number.
  applyLoggedEntry(table, entry)
  table.logBytes = size
  return true
}

const appendChange = async (accountId, table, entry, { by = entry.deviceId } = {}) => {
  // Tests set this so a failed log write cannot publish a revision. Production
  // leaves it unset. A thrown error here must leave the in-memory table as it was.
  if (process.env.FANOTES_SYNC_APPEND_FAIL === '1') throw new Error('change log was not written')
  const directory = accountDirectory(accountId)
  const logPath = safeJoin(directory, 'changes.jsonl')
  const line = Buffer.from(`${JSON.stringify(entry)}\n`)
  let handle
  try {
    handle = await fs.open(logPath, 'r+')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    handle = await fs.open(logPath, 'wx', 0o600)
  }
  let offset = 0
  let appended = false
  try {
    offset = await repairLogTail(handle)
    appended = true
    await writeAt(handle, line, offset)
    await handle.sync()
    // The first append creates the log. The file sync does not make that new
    // name durable, and the response is sent only after this returns.
    // Tests set this after the bytes are in the file. Production leaves it unset.
    if (process.env.FANOTES_SYNC_DIRSYNC_FAIL === '1') throw new Error('change log directory was not synced')
    await syncDirectory(directory)
    appended = false
  } catch (error) {
    if (appended) {
      // A directory sync that fails takes that log line back. Leaving it in
      // the file would let a later compaction drop a revision this request
      // rejects, or let a restart skip the retry that reused its number.
      try {
        // Tests set this after the line is in the file. Production leaves it unset.
        if (process.env.FANOTES_SYNC_TRUNCATE_FAIL === '1') throw new Error('change log was not truncated')
        await handle.truncate(offset)
        await handle.sync()
      } catch {
        try {
          await adoptWrittenLine(table, handle, offset, entry, line)
        } catch {
          // A partial tail is not this revision. Memory stays as it was.
        }
      }
    }
    throw error
  } finally {
    // A close error must not hide a synced revision. The bytes and the
    // directory entry are already durable. Tests set this after that sync.
    // Production leaves it unset.
    try {
      if (process.env.FANOTES_SYNC_CLOSE_FAIL === '1') throw new Error('change log handle was not closed')
      await handle.close()
    } catch {
      await handle.close().catch(() => {})
    }
  }
  // The revision becomes visible only after the log line is durable.
  applyLoggedEntry(table, entry)
  table.logBytes = offset + line.length
  // The revision is durable and visible. A failed compaction only leaves the log long; the next write retries it. It must not turn a committed write into a 500 that the client retries into a conflict.
  if (table.logBytes > COMPACT_LOG_BYTES) {
    try { await compactTable(accountId, table) } catch (error) { console.warn('Sync log compaction failed:', error?.message ?? error) }
  }
  // The other devices of the account pull now instead of at their next poll. `by` wrote it and knows already.
  announceVaultRevision(accountId, by, entry.revision)
}

const compactTable = async (accountId, table) => {
  const directory = accountDirectory(accountId)
  await atomicWrite(safeJoin(directory, 'index.json'), JSON.stringify({ revision: table.revision, entries: Object.fromEntries(table.entries) }))
  // The index rename has to be durable before the log is replaced. A crash
  // that kept the new index and lost the log would drop every revision that
  // lived only in the log.
  const directoryHandle = await fs.open(directory, 'r')
  try {
    await directoryHandle.sync()
  } finally {
    await directoryHandle.close()
  }
  // Replace the log by rename. A crash must not tear the log in place after
  // the index is saved.
  await atomicWrite(safeJoin(directory, 'changes.jsonl'), '')
  table.logBytes = 0
}

const publicEntry = (entry) => ({
  id: entry.id,
  revision: entry.revision,
  deleted: Boolean(entry.deleted),
  size: entry.deleted ? 0 : entry.size,
  sha256: entry.deleted ? null : entry.sha256,
  // Copied metadata still names the previous note. A device that has that note would adopt this revision and could overwrite the body.
  meta: entry.deleted || entry.metaHeld === true ? null : entry.meta,
  updatedAt: entry.updatedAt,
  deviceId: entry.deviceId,
})

// ── Sessions ────────────────────────────────────────────────────────────────

const issueSession = (account, deviceId) => {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  account.sessions[sha256(token)] = { deviceId, createdAt: new Date(now).toISOString(), lastSeenAt: new Date(now).toISOString(), expiresAt: new Date(now + SESSION_TTL_MS).toISOString() }
  // Oldest sessions fall off; a device list that grows without bound is a smell.
  const ordered = Object.entries(account.sessions).sort(([, a], [, b]) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt))
  for (const [hash] of ordered.slice(0, Math.max(0, ordered.length - MAX_SESSIONS))) delete account.sessions[hash]
  return { token, expiresAt: account.sessions[sha256(token)].expiresAt }
}

const registerDevice = (account, device) => {
  const existing = Object.values(account.devices)
  if (existing.length >= MAX_DEVICES) {
    const stale = existing.sort((a, b) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt))[0]
    for (const [hash, session] of Object.entries(account.sessions)) if (session.deviceId === stale.id) delete account.sessions[hash]
    delete account.devices[stale.id]
  }
  const id = randomBytes(12).toString('hex')
  account.devices[id] = { id, name: device.name, platform: device.platform, createdAt: nowIso(), lastSeenAt: nowIso() }
  return id
}

const authenticate = async (request) => {
  const header = request.headers.authorization
  const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!/^[A-Za-z0-9_-]{40,50}$/u.test(token)) fail(401, 'Bitte erneut anmelden.')
  const accountHeader = request.headers['x-fanotes-account']
  if (typeof accountHeader !== 'string' || !ACCOUNT_ID_PATTERN.test(accountHeader)) fail(401, 'Bitte erneut anmelden.')
  const account = await loadAccountById(accountHeader)
  if (!account) fail(401, 'Bitte erneut anmelden.')
  const tokenHash = sha256(token)
  const session = account.sessions[tokenHash]
  if (!session || Date.parse(session.expiresAt) <= Date.now() || !account.devices[session.deviceId]) fail(401, 'Die Anmeldung ist abgelaufen. Bitte erneut anmelden.')
  return { account, session, tokenHash, deviceId: session.deviceId }
}

const touchSession = async (account, tokenHash) => {
  const session = account.sessions[tokenHash]
  const now = Date.now()
  if (!session || now - Date.parse(session.lastSeenAt) < SESSION_TOUCH_MS) return
  // The object from authenticate can be older than a password change or a
  // logout that already saved. Writing that object back would drop the new
  // vault wrap or bring a signed-out session back. Reload under the lock and
  // update only the current record.
  await withAccountLock(account.id, async () => {
    const fresh = await loadAccountById(account.id)
    const current = fresh?.sessions?.[tokenHash]
    if (!current || Date.parse(current.expiresAt) <= now) return
    const device = fresh.devices?.[current.deviceId]
    if (!device) return
    if (now - Date.parse(current.lastSeenAt) < SESSION_TOUCH_MS) return
    const seen = new Date(now).toISOString()
    current.lastSeenAt = seen
    current.expiresAt = new Date(now + SESSION_TTL_MS).toISOString()
    device.lastSeenAt = seen
    await saveAccount(fresh)
  })
}

// ── Responses ───────────────────────────────────────────────────────────────

const corsHeaders = (request) => {
  // Bearer tokens carry the authorisation, so CORS only decides which browser
  // contexts may talk to the API at all: the web app's own origin and the
  // desktop renderer (file://, which Chromium reports as "null").
  const origin = request.headers.origin
  const allowed = origin === 'null' || origin === PUBLIC_ORIGIN
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, Upload-Offset, X-Request-Id, X-FaNotes-Account, X-FaNotes-Client, X-Kanti-Guest, X-FaNotes-Meta, X-FaNotes-Sha256, X-FaNotes-Blank, X-FaNotes-Clear, X-FaNotes-Exact-Base, X-FaNotes-Delete',
    'Access-Control-Expose-Headers': 'ETag, Upload-Offset, X-Request-Id, X-FaNotes-Meta, X-FaNotes-Revision, X-FaNotes-Deleted, X-FaNotes-Rejected',
    'Access-Control-Max-Age': '600',
  }
}

const baseHeaders = (request) => ({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  ...(request.syncRequestId ? { 'X-Request-Id': request.syncRequestId } : {}),
  ...corsHeaders(request),
})

// ── Refused uploads (409) ───────────────────────────────────────────────────
// Every 409 that names a file is logged with an anonymised file key and the two revisions involved, so a device
// that keeps sending the same stale upload can be told from real edits on two devices. The key is a hash of the
// account and the (already opaque) file id: an operator can match it against the account's own file table, but a
// log line alone does not name a file. One file refused over and over within an hour also gets its own warning.
const CONFLICT_WINDOW_MS = 60 * 60 * 1000
const CONFLICT_REPEAT_LOG = [10, 100, 1000, 10_000]
const MAX_CONFLICT_COUNTERS = 20_000
const conflictCounters = new Map()

export const syncConflictFileKey = (accountId, fileId) => sha256(`fanotes-sync-conflict\n${accountId}\n${fileId}`).slice(0, 16)

const parseBaseRevision = (request) => {
  const value = Number(request.headers['if-match'])
  return Number.isInteger(value) && value >= 0 ? value : null
}

/** Remembered on the request by sendJson and written by the request log, which knows the account. */
const noteConflict = (request, body) => {
  const entry = body?.entry
  if (!entry || typeof entry.id !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.id)) return
  request.syncConflict = {
    fileId: entry.id,
    reason: body.reason === 'guard' ? 'guard' : 'stale',
    base: parseBaseRevision(request),
    current: Number.isInteger(entry.revision) ? entry.revision : null,
    deleted: Boolean(entry.deleted),
  }
}

/** Counts one refused upload per account and file; returns the count when it reached a step worth a warning. */
const countConflict = (accountId, fileKey, now = Date.now()) => {
  const key = `${accountId}:${fileKey}`
  let counter = conflictCounters.get(key)
  if (!counter || now - counter.since > CONFLICT_WINDOW_MS) {
    if (!counter && conflictCounters.size >= MAX_CONFLICT_COUNTERS) {
      for (const [candidate, value] of conflictCounters) if (now - value.since > CONFLICT_WINDOW_MS) conflictCounters.delete(candidate)
      if (conflictCounters.size >= MAX_CONFLICT_COUNTERS) conflictCounters.delete(conflictCounters.keys().next().value)
    }
    counter = { since: now, count: 0 }
    conflictCounters.set(key, counter)
  }
  counter.count += 1
  return CONFLICT_REPEAT_LOG.includes(counter.count) ? counter.count : 0
}

/** Refused uploads per account in the current window (tests, diagnostics): `{ [accountId]: { files, refused, top } }`. */
export const syncConflictSummary = (now = Date.now()) => {
  const out = {}
  for (const [key, counter] of conflictCounters) {
    if (now - counter.since > CONFLICT_WINDOW_MS) continue
    const [accountId, fileKey] = key.split(':')
    const account = (out[accountId] ??= { files: 0, refused: 0, top: null })
    account.files += 1
    account.refused += counter.count
    if (!account.top || counter.count > account.top.count) account.top = { fileKey, count: counter.count }
  }
  return out
}

export const resetSyncConflictCounters = () => conflictCounters.clear()

const sendJson = (request, response, status, body, extra = {}) => {
  if (status === 409) noteConflict(request, body)
  // Only the human-readable error text is localised; ids, base64 and revisions pass through untouched.
  const localized = typeof body?.error === 'string' ? { ...body, error: localizeText(body.error, languageForRequest(request)) } : body
  const payload = JSON.stringify(localized)
  response.writeHead(status, { ...baseHeaders(request), 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), ...extra })
  response.end(payload)
}

const sendEmpty = (request, response, status, extra = {}) => {
  response.writeHead(status, { ...baseHeaders(request), ...extra })
  response.end()
}

// ── Handlers ────────────────────────────────────────────────────────────────

const handlePrelogin = async (request, response) => {
  // A class behind one school address must be able to sign in together: this is only a flood net.
  rateLimit(`sync:prelogin:${clientAddress(request)}`, Number(process.env.FANOTES_SYNC_PRELOGIN_PER_15MIN || 600), 15 * 60 * 1000)
  const body = await readJsonBody(request)
  sendJson(request, response, 200, { kdf: await preloginKdf(parseIdentifier(body)) })
}

const preloginKdf = async (identifier) => {
  const account = await loadAccountByIdentifier(identifier)
  if (account) return account.kdf
  // Unknown addresses and usernames get a deterministic salt so the response does not reveal whether an account exists.
  // The e-mail form keeps its original HMAC input so fake salts stay stable across this upgrade.
  const label = identifier.kind === 'email' ? `salt:${identifier.value}` : `salt:user:${identifier.value}`
  const fakeSalt = createHmac('sha256', await serverSecret()).update(label).digest().subarray(0, 16).toString('base64')
  return { algorithm: 'pbkdf2-sha256', iterations: 600_000, salt: fakeSalt }
}

const wrongCredentials = (kind) => (kind === 'email' ? 'E-Mail-Adresse oder Passwort stimmen nicht.' : 'Benutzername oder Passwort stimmen nicht.')

/** The identity fields every sign-in and /account answer carries. */
const identityFields = (account) => ({
  username: account.username ?? null,
  email: account.email ?? null,
  credential: account.credential === 'device-key' ? 'device-key' : 'password',
  userKey: account.userKey ? { publicKey: account.userKey.publicKey, wrap: account.userKey.wrap } : null,
})

/** Atomically publish `id` under an index path; false when the name is taken. Written so a crash never leaves an empty index file. */
const claimIndex = async (path, id) => {
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(id)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    // A hard link fails with EEXIST when the name is taken, so the index is the uniqueness check.
    await fs.link(temporary, path)
  } catch (error) {
    if (error?.code === 'EEXIST') return false
    throw error
  } finally {
    await fs.rm(temporary, { force: true })
  }
  await syncDirectory(dirname(path))
  return true
}

const releaseIndex = async (path) => {
  await fs.rm(path, { force: true })
  await syncDirectory(dirname(path)).catch(() => {})
}

const handleRegister = async (request, response) => {
  const perClient = Number(process.env.FANOTES_SYNC_REGISTER_PER_HOUR || 100)
  rateLimit(`sync:register:${clientAddress(request)}`, perClient, 60 * 60 * 1000)
  // All clients together: a script rotating addresses cannot open accounts (and their storage) without end.
  rateLimit('sync:register-all', Number(process.env.FANOTES_SYNC_REGISTER_ALL_PER_HOUR || Math.max(300, perClient)), 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const hasEmail = typeof body.email === 'string' && body.email.trim() !== ''
  const hasUsername = typeof body.username === 'string' && body.username.trim() !== ''
  if (!hasEmail && !hasUsername) fail(400, 'Bitte einen Benutzernamen angeben.')
  const email = hasEmail ? normalizeEmail(body.email) : null
  const username = hasUsername ? parseUsername(body.username) : null
  if (email) rateLimit(`sync:register-email:${clientAddress(request)}:${sha256(email)}`, 8, 60 * 60 * 1000)
  if (username) rateLimit(`sync:register-username:${clientAddress(request)}:${sha256(username.key)}`, 8, 60 * 60 * 1000)
  const authKey = parseAuthKey(body.authKey)
  const kdf = parseKdf(body.kdf)
  const vaultKeyWrap = parseKeyWrap(body.vaultKeyWrap)
  const device = parseDevice(body.device)
  // A device-key account has no password: the client derives its keys from a random key held in the OS keychain.
  const credential = body.credential === 'device-key' ? 'device-key' : 'password'
  const userKey = body.publicKey || body.userKeyWrap ? parseUserKey(body.publicKey, body.userKeyWrap) : null
  if (username && !userKey) fail(400, 'Der öffentliche Schlüssel fehlt.')
  await serverSecret()
  const id = randomBytes(16).toString('hex')
  const salt = randomBytes(16)
  const account = {
    version: 2,
    id,
    email,
    username: username?.display ?? null,
    usernameKey: username?.key ?? null,
    credential,
    ...(userKey ? { userKey } : {}),
    createdAt: nowIso(),
    auth: { salt: salt.toString('base64'), hash: (await scryptHash(authKey, salt)).toString('base64') },
    kdf,
    vaultKeyWrap,
    devices: {},
    sessions: {},
  }
  const deviceId = registerDevice(account, device)
  if (request.fanoteClient) account.devices[deviceId].client = clientRecord(request.fanoteClient, nowIso())
  const session = issueSession(account, deviceId)
  await fs.mkdir(safeJoin(accountDirectory(id), 'blobs'), { recursive: true, mode: 0o700 })
  // Link the new account before an index points at it. A crash must not reserve
  // a name with no account behind it.
  await syncDirectory(syncRoot())
  await syncDirectory(dirname(accountDirectory(id)))
  await syncDirectory(accountDirectory(id))
  const claimed = []
  const rollback = async () => {
    for (const path of claimed) await releaseIndex(path).catch(() => {})
    await fs.rm(accountDirectory(id), { recursive: true, force: true })
    await syncDirectory(dirname(accountDirectory(id)))
  }
  try {
    await saveAccount(account)
    if (username) {
      const path = usernameIndexPath(username.key)
      if (!await claimIndex(path, id)) {
        await rollback()
        await scryptHash(authKey, randomBytes(16))
        fail(409, 'Dieser Benutzername ist bereits vergeben.')
      }
      claimed.push(path)
    }
    if (email) {
      const path = emailIndexPath(email)
      if (!await claimIndex(path, id)) {
        await rollback()
        const existing = await loadAccountByEmail(email)
        if (existing?.auth?.hash && existing?.auth?.salt) {
          const expected = Buffer.from(existing.auth.hash, 'base64')
          const actual = await scryptHash(authKey, Buffer.from(existing.auth.salt, 'base64'))
          if (expected.length === actual.length) safeEqual(expected, actual)
        } else {
          await scryptHash(authKey, randomBytes(16))
        }
        fail(401, 'E-Mail-Adresse oder Passwort stimmen nicht.')
      }
      claimed.push(path)
    }
  } catch (error) {
    if (!(error instanceof SyncApiError)) await rollback().catch(() => {})
    throw error
  }
  await scryptHash(authKey, randomBytes(16))
  sendJson(request, response, 201, { accountId: id, deviceId, token: session.token, expiresAt: session.expiresAt, revision: 0, ...identityFields(account) })
}

const handleLogin = async (request, response) => {
  const address = clientAddress(request)
  // Successful logins from a shared school address must not lock the class out: this is a flood net only.
  // Guessing is limited by the failure counters below (per identifier and client, and per client overall).
  rateLimit(`sync:login:${address}`, Number(process.env.FANOTES_SYNC_LOGIN_PER_15MIN || 600), 15 * 60 * 1000)
  const addressFailureKey = `sync:login-fail-address:${address}`
  rateBlocked(addressFailureKey, 200)
  const body = await readJsonBody(request)
  const identifier = parseIdentifier(body)
  // Only failed attempts count, and per identifier AND client. A stranger who guesses wrong passwords for someone else's name locks out their own address, not the owner.
  const failureKey = `sync:login-fail:${sha256(identifier.value)}:${address}`
  rateBlocked(failureKey, 12)
  const authKey = parseAuthKey(body.authKey)
  const device = parseDevice(body.device)
  const account = await loadAccountByIdentifier(identifier)
  const verify = async (record) => {
    const expected = Buffer.from(record.auth.hash, 'base64')
    const actual = await scryptHash(authKey, Buffer.from(record.auth.salt, 'base64'))
    return safeEqual(expected, actual)
  }
  const wrong = wrongCredentials(identifier.kind)
  if (!account) {
    // Burn the same time as a real check so timing does not reveal unknown names.
    await scryptHash(authKey, randomBytes(16))
    rateFailure(failureKey, 15 * 60 * 1000)
    rateFailure(addressFailureKey, 15 * 60 * 1000)
    fail(401, wrong)
  }
  if (!await verify(account)) {
    rateFailure(failureKey, 15 * 60 * 1000)
    rateFailure(addressFailureKey, 15 * 60 * 1000)
    fail(401, wrong)
  }
  rateWindows.delete(failureKey)
  await withAccountLock(account.id, async () => {
    const fresh = await loadAccountById(account.id)
    // The key was checked on the account from before this lock. A password
    // change can save a new hash in between. Signing that stale check in
    // would open a session for the old key.
    if (!fresh?.auth?.hash || !fresh?.auth?.salt) fail(401, wrong)
    const unchanged = fresh.auth.salt === account.auth.salt && fresh.auth.hash === account.auth.hash
    if (!unchanged && !await verify(fresh)) fail(401, wrong)
    const deviceId = registerDevice(fresh, device)
    if (request.fanoteClient) fresh.devices[deviceId].client = clientRecord(request.fanoteClient, nowIso())
    // Signing in can evict the oldest device; when that was the .fanote leader, its lease is dropped at once.
    releaseMissingLeader(fresh, fanoteNow())
    const session = issueSession(fresh, deviceId)
    await saveAccount(fresh)
    const table = await loadTable(fresh.id)
    sendJson(request, response, 200, { accountId: fresh.id, deviceId, token: session.token, expiresAt: session.expiresAt, kdf: fresh.kdf, vaultKeyWrap: fresh.vaultKeyWrap, revision: table.revision, ...identityFields(fresh) })
  })
}

const handleAccount = async (request, response, auth) => {
  const table = await loadTable(auth.account.id)
  const files = [...table.entries.values()].filter((entry) => !entry.deleted).length
  sendJson(request, response, 200, {
    accountId: auth.account.id,
    ...identityFields(auth.account),
    createdAt: auth.account.createdAt,
    revision: table.revision,
    usage: { files, bytes: table.bytes + (table.historyBytes || 0), quotaBytes: quotaFor(auth.account), maxFiles: MAX_FILES, maxFileBytes: MAX_BLOB_BYTES },
    devices: Object.values(auth.account.devices).map((device) => ({ ...device, current: device.id === auth.deviceId })),
    formats: { fanote: accountFanoteSummary(auth.account, auth.deviceId, fanoteNow()) },
  })
}

// ── .fanote capability and migration (fanote-migration.mjs) ─────────────────

/** The limits a client needs before it signs in. Ciphertext bytes: a file's plaintext may be 28 bytes smaller. */
const handleLimits = async (request, response) => {
  rateLimit(`sync:limits:${clientAddress(request)}`, 120, 60 * 1000)
  sendJson(request, response, 200, {
    maxFileBytes: MAX_BLOB_BYTES,
    encryptionOverheadBytes: EMPTY_CIPHERTEXT_BYTES,
    maxFiles: MAX_FILES,
    quotaBytes: QUOTA_BYTES,
    newAccountQuotaBytes: Math.min(QUOTA_BYTES, NEW_ACCOUNT_QUOTA_BYTES),
    shareMaxFileBytes: userShareLimits.maxFileBytes,
    maxSingleRequestBytes: MAX_REQUEST_BYTES,
    chunkedUpload: {
      minBytes: CHUNKED_MIN_BYTES,
      chunkBytes: CHUNK_BYTES,
      maxChunkBytes: MAX_REQUEST_BYTES,
      maxBytes: MAX_BLOB_BYTES,
      idleExpiryMs: PARTIAL_MAX_IDLE_MS,
      maxSessions: MAX_PARTIALS,
    },
  })
}

/** Parsed X-FaNotes-Client of this request: null without the header, 400 when it is malformed. */
const parseRequestClient = (request) => {
  try {
    return parseClientHeader(request.headers['x-fanotes-client'])
  } catch (error) {
    if (error instanceof ClientHeaderError) fail(400, 'Die Client-Kennung (X-FaNotes-Client) ist ungültig.', { reason: 'client-header' })
    throw error
  }
}

/** Keeps the device's client record in step with its header. Writes only when product, version, platform or formats change. */
const recordDeviceClient = async (auth, client) => {
  if (!client || sameClient(auth.account.devices[auth.deviceId]?.client, client)) return
  await withAccountLock(auth.account.id, async () => {
    const fresh = await loadAccountById(auth.account.id)
    const device = fresh?.devices?.[auth.deviceId]
    if (!device || sameClient(device.client, client)) return
    device.client = clientRecord(client, nowIso())
    await saveAccount(fresh)
    auth.account.devices[auth.deviceId] = { ...auth.account.devices[auth.deviceId], client: device.client }
  })
}

// File sync of an account whose conversion has started is for .fanote-capable clients only. An old app gets 426 with
// a sentence it shows as its sync error ("please update"); its files stay untouched. /account, sign-in, sign-out,
// devices and shares are not gated, so the old app can still show the account and remove devices.
const requireFanoteClient = (request, auth) => {
  if (!fanoteGateActive(auth.account) || clientHasFanote(request.fanoteClient)) return
  fail(426, 'Dieses Konto verwendet das neue Notizformat. Bitte FaNotes aktualisieren, um weiter zu synchronisieren.', {
    reason: 'format',
    required: 'fanote1',
    state: fanoteState(auth.account),
  })
}

const handleFanoteState = async (request, response, auth) => {
  sendJson(request, response, 200, publicFanote(auth.account, auth.deviceId, fanoteNow()))
}

// Heartbeats every 5 minutes plus one progress call per batch of 50 notes: generous for a vault of 50 000 notes.
const FANOTE_RATE = 1200

const handleFanoteAction = async (request, response, auth, action) => {
  rateLimit(`sync:fanote:${auth.account.id}`, FANOTE_RATE, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    if (!account?.devices?.[auth.deviceId]) fail(401, 'Bitte erneut anmelden.')
    const now = fanoteNow()
    const before = fanoteState(account)
    const changed = applyFanoteAction({ account, deviceId: auth.deviceId, action, body, capable: clientHasFanote(request.fanoteClient), fail, now })
    if (changed) await saveAccount(account)
    const view = publicFanote(account, auth.deviceId, now)
    // The account's other devices learn a new state at once over their share event stream (GET /events).
    if (view.state !== before || (changed && action !== 'heartbeat' && action !== 'progress')) pushToAccount(account.id, 'formats', { fanote: { state: view.state, leader: view.leader?.deviceId ?? null, epoch: view.epoch } })
    sendJson(request, response, 200, view)
  })
}

/** Claim a username for an account that has none (accounts made before usernames). It cannot be changed afterwards. */
const handleSetUsername = async (request, response, auth) => {
  rateLimit(`sync:username:${auth.account.id}`, 10, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const username = parseUsername(body.username)
  const userKey = parseUserKey(body.publicKey, body.userKeyWrap)
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    if (account.username) fail(409, 'Dieses Konto hat schon einen Benutzernamen.')
    if (account.userKey) fail(409, 'Dieses Konto hat schon einen Freigabe-Schlüssel.')
    const path = usernameIndexPath(username.key)
    if (!await claimIndex(path, account.id)) fail(409, 'Dieser Benutzername ist bereits vergeben.')
    try {
      account.username = username.display
      account.usernameKey = username.key
      account.userKey = userKey
      account.version = 2
      await saveAccount(account)
    } catch (error) {
      await releaseIndex(path).catch(() => {})
      throw error
    }
    sendJson(request, response, 200, identityFields(account))
  })
}

/** Publish the per-user sharing key pair once (accounts that already have a username but no key). The private half stays wrapped by the vault secret. */
const handleSetUserKey = async (request, response, auth) => {
  rateLimit(`sync:userkey:${auth.account.id}`, 10, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const userKey = parseUserKey(body.publicKey, body.userKeyWrap)
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    if (account.userKey) fail(409, 'Dieses Konto hat schon einen Freigabe-Schlüssel.')
    account.userKey = userKey
    account.version = 2
    await saveAccount(account)
    sendJson(request, response, 200, identityFields(account))
  })
}

/** Add or replace the optional recovery e-mail. The current auth key must be sent again. */
const handleSetEmail = async (request, response, auth) => {
  rateLimit(`sync:email:${auth.account.id}`, 10, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const email = normalizeEmail(body.email)
  const authKey = parseAuthKey(body.authKey)
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    const expected = Buffer.from(account.auth.hash, 'base64')
    if (!safeEqual(expected, await scryptHash(authKey, Buffer.from(account.auth.salt, 'base64')))) fail(403, 'Das aktuelle Passwort stimmt nicht.')
    if (account.email === email) {
      sendJson(request, response, 200, identityFields(account))
      return
    }
    // Same neutral answer as register and login: a taken address must not reveal that it has an account.
    // The address simply stays unchanged and the answer shows the account's current e-mail.
    if (!await claimIndex(emailIndexPath(email), account.id)) {
      sendJson(request, response, 200, identityFields(account))
      return
    }
    const previous = account.email
    try {
      account.email = email
      account.version = 2
      await saveAccount(account)
    } catch (error) {
      await releaseIndex(emailIndexPath(email)).catch(() => {})
      throw error
    }
    if (previous) await releaseIndex(emailIndexPath(previous)).catch(() => {})
    sendJson(request, response, 200, identityFields(account))
  })
}

const handleLogout = async (request, response, auth) => {
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    delete account.sessions[auth.tokenHash]
    if (!Object.values(account.sessions).some((session) => session.deviceId === auth.deviceId)) delete account.devices[auth.deviceId]
    releaseMissingLeader(account, fanoteNow())
    await saveAccount(account)
  })
  sendEmpty(request, response, 204)
}

const handleRemoveDevice = async (request, response, auth, deviceId) => {
  if (!DEVICE_ID_PATTERN.test(deviceId)) fail(404, 'Dieses Gerät ist nicht bekannt.')
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    if (!account.devices[deviceId]) fail(404, 'Dieses Gerät ist nicht bekannt.')
    delete account.devices[deviceId]
    for (const [hash, session] of Object.entries(account.sessions)) if (session.deviceId === deviceId) delete account.sessions[hash]
    releaseMissingLeader(account, fanoteNow())
    await saveAccount(account)
  })
  sendEmpty(request, response, 204)
}

/** Password change: new auth key, new KDF parameters and the vault key re-wrapped by the client; every other session is signed out. */
const handlePassword = async (request, response, auth) => {
  rateLimit(`sync:password:${auth.account.id}`, 10, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const currentKey = parseAuthKey(body.authKey)
  const nextKey = parseAuthKey(body.newAuthKey)
  const kdf = parseKdf(body.kdf)
  const vaultKeyWrap = parseKeyWrap(body.vaultKeyWrap)
  // The same password with today's key derivation (an app does that by itself after a sign-in): nobody is signed out.
  // The current key is needed all the same, and anything but the literal true is a password change.
  const keepSessions = body.keepSessions === true
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    const expected = Buffer.from(account.auth.hash, 'base64')
    if (!safeEqual(expected, await scryptHash(currentKey, Buffer.from(account.auth.salt, 'base64')))) fail(403, 'Das aktuelle Passwort stimmt nicht.')
    const salt = randomBytes(16)
    // Kanti+ web sessions hold this stamp and end when it changes.
    if (keepSessions) account.authStamp = authStampOf(account)
    else delete account.authStamp
    account.auth = { salt: salt.toString('base64'), hash: (await scryptHash(nextKey, salt)).toString('base64') }
    account.kdf = kdf
    account.vaultKeyWrap = vaultKeyWrap
    // Setting a password turns a device-key account into a normal one: the password now opens it on any device.
    account.credential = 'password'
    if (!keepSessions) {
      account.sessions = { [auth.tokenHash]: account.sessions[auth.tokenHash] }
      for (const id of Object.keys(account.devices)) if (id !== auth.deviceId) delete account.devices[id]
      releaseMissingLeader(account, fanoteNow())
    }
    await saveAccount(account)
  })
  sendEmpty(request, response, 204)
}

const handleDeleteAccount = async (request, response, auth) => {
  rateLimit(`sync:delete:${auth.account.id}`, 5, 60 * 60 * 1000)
  const body = await readJsonBody(request)
  const authKey = parseAuthKey(body.authKey)
  await withAccountLock(auth.account.id, async () => {
    const account = await loadAccountById(auth.account.id)
    const expected = Buffer.from(account.auth.hash, 'base64')
    if (!safeEqual(expected, await scryptHash(authKey, Buffer.from(account.auth.salt, 'base64')))) fail(403, 'Das Passwort stimmt nicht.')
    if (account.email) await fs.rm(emailIndexPath(account.email), { force: true })
    if (account.usernameKey) await fs.rm(usernameIndexPath(account.usernameKey), { force: true })
    await removeAccountShares(account.id)
    await fs.rm(accountDirectory(account.id), { recursive: true, force: true })
    tables.delete(account.id)
    await notifyAccountDeleted(account.id)
  })
  sendEmpty(request, response, 204)
}

// A caught-up cursor still has to notice a revision the table number has not reached.
// A consistent table has none, so that poll does not copy or sort every note.
// A shared revision must stay on one changes page, or the cursor would skip the note left on the next page.
export const changesSince = (entries, since, tableRevision) => {
  const tableRevisionNumber = Number(tableRevision) || 0
  const list = []
  for (const entry of entries) {
    if (Number(entry?.revision) > since) list.push(entry)
  }
  if (!list.length) return { entries: [], more: false, nextSince: tableRevisionNumber }
  list.sort((left, right) => left.revision - right.revision || String(left.id).localeCompare(String(right.id)))
  let end = Math.min(CHANGES_PAGE, list.length)
  if (end < list.length && list[end].revision === list[end - 1].revision) {
    const shared = list[end - 1].revision
    while (end < list.length && list[end].revision === shared) end += 1
  }
  const page = list.slice(0, end)
  return { entries: page, more: end < list.length, nextSince: page[page.length - 1].revision }
}

const handleChanges = async (request, response, auth, url) => {
  const since = Number(url.searchParams.get('since') || 0)
  if (!Number.isInteger(since) || since < 0) fail(400, 'Der Parameter „since“ muss eine Revisionsnummer sein.')
  // Every device reads this feed on every cycle, older builds included: a held
  // row nobody claimed is released here (see releaseHeldRow).
  try {
    await releaseExpiredHeldRows(auth.account.id)
  } catch (error) {
    console.warn('Sync held row release failed:', error?.code ?? error?.message ?? 'unknown')
  }
  const table = await loadTable(auth.account.id)
  const page = changesSince(table.entries.values(), since, table.revision)
  // Read after the table, so a conversion that began meanwhile is never reported as `none`. A client behind a proxy
  // that lets only a few sync paths through (Kanti+ web) learns the state here, in the same answer as its file list.
  const account = await loadAccountById(auth.account.id)
  if (!account) fail(401, 'Bitte erneut anmelden.')
  sendJson(request, response, 200, {
    revision: table.revision,
    entries: page.entries.map(publicEntry),
    more: page.more,
    nextSince: page.nextSince,
    fanote: { state: fanoteState(account), epoch: fanoteRecord(account).epoch },
    // This server knows X-FaNotes-Exact-Base.
    exactBase: true,
  })
}

const parseFileId = (raw) => {
  if (!FILE_ID_PATTERN.test(raw)) fail(400, 'Die Datei-ID ist ungültig.')
  return raw
}

const parseIfMatch = (request) => {
  const raw = request.headers['if-match']
  if (typeof raw !== 'string') fail(428, 'Die Anfrage braucht die Basis-Revision im If-Match-Header.')
  const value = Number(raw.replaceAll('"', '').trim())
  if (!Number.isInteger(value) || value < 0) fail(400, 'If-Match muss eine Revisionsnummer sein.')
  return value
}

const exactBase = (request) => request.headers['x-fanotes-exact-base'] === '1'

const parseMeta = (request) => {
  const raw = request.headers['x-fanotes-meta']
  if (!isBase64(raw, 28, MAX_META_BYTES)) fail(400, 'Die verschlüsselten Metadaten fehlen oder sind ungültig.')
  return raw
}

const handleGetFile = async (request, response, auth, fileId) => {
  const blobPath = safeJoin(accountDirectory(auth.account.id), 'blobs', fileId)
  // Open the inode while the account lock is held, then stream it after the
  // lock is released. A replace renames a new inode into place, so this
  // descriptor keeps the revision named in the headers, and Content-Length
  // is the size of that same inode. O_NOFOLLOW refuses a symlink.
  const opened = await withAccountLock(auth.account.id, async () => {
    const table = await loadTable(auth.account.id)
    const entry = table.entries.get(fileId)
    if (!entry) fail(404, 'Diese Datei gibt es im Sync nicht.')
    if (entry.deleted) return { entry, handle: null, size: 0 }
    let handle
    try {
      handle = await fs.open(blobPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
    } catch (error) {
      // The live name can be lost after the note was archived and before the
      // replacement was durable. Copy the matching archive back. A symlink
      // stays where it is and is not followed.
      if (error?.code === 'ENOENT' && await restoreLiveBlob(auth.account.id, fileId, entry)) {
        try {
          handle = await fs.open(blobPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
        } catch (openError) {
          if (openError?.code === 'ENOENT' || openError?.code === 'ELOOP') fail(404, 'Die Datei ist auf dem Server nicht mehr vorhanden.')
          throw openError
        }
      } else if (error?.code === 'ENOENT' || error?.code === 'ELOOP') {
        fail(404, 'Die Datei ist auf dem Server nicht mehr vorhanden.')
      } else {
        throw error
      }
    }
    try {
      const info = await handle.stat()
      if (!info.isFile()) fail(404, 'Die Datei ist auf dem Server nicht mehr vorhanden.')
      // The headers would name this revision's checksum. A different size is
      // not sent under that checksum. A full ciphertext is recorded first, so
      // the download names the body that is actually on disk.
      if (info.size !== (Number(entry.size) || 0)) {
        await handle.close()
        if (info.size >= EMPTY_CIPHERTEXT_BYTES) {
          const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, entry, null)
          if (settled) {
            const reopened = await fs.open(blobPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
            try {
              const again = await reopened.stat()
              if (!again.isFile() || again.size !== settled.entry.size) {
                await reopened.close()
                return { entry: settled.entry, handle: null, size: again.size, mismatch: true }
              }
              return { entry: settled.entry, handle: reopened, size: again.size }
            } catch (error) {
              await reopened.close()
              throw error
            }
          }
        } else if (await restoreLiveBlob(auth.account.id, fileId, entry)) {
          const reopened = await fs.open(blobPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
          try {
            const again = await reopened.stat()
            if (!again.isFile() || again.size !== (Number(entry.size) || 0)) {
              await reopened.close()
              return { entry, handle: null, size: again.size, mismatch: true }
            }
            return { entry, handle: reopened, size: again.size }
          } catch (error) {
            await reopened.close()
            throw error
          }
        }
        return { entry, handle: null, size: info.size, mismatch: true }
      }
      return { entry, handle, size: info.size }
    } catch (error) {
      await handle.close()
      throw error
    }
  })
  if (opened.entry.deleted) {
    sendEmpty(request, response, 204, { 'X-FaNotes-Revision': String(opened.entry.revision), 'X-FaNotes-Deleted': '1', ETag: `"${opened.entry.revision}"` })
    return
  }
  if (opened.mismatch) {
    sendJson(request, response, 409, {
      error: 'Die gespeicherte Datei stimmt nicht mit dieser Fassung überein.',
      entry: publicEntry(opened.entry),
      reason: 'guard',
    }, { 'X-FaNotes-Rejected': 'guard' })
    return
  }
  const { entry, handle, size } = opened
  let handedOff = false
  const closeHandle = () => {
    if (handedOff) return
    handedOff = true
    handle.close().catch(() => {})
  }
  const etag = `"${entry.revision}"`
  const fileHeaders = {
    'Content-Type': 'application/octet-stream',
    ETag: etag,
    'X-FaNotes-Revision': String(entry.revision),
    'X-FaNotes-Meta': entry.meta,
    'X-FaNotes-Sha256': entry.sha256,
  }
  // One range only (bytes=START- or bytes=START-END); anything else is ignored.
  // A stale If-Range (not the current ETag) also ignores the range: the blob changed.
  let range = null
  const rangeMatch = /^\s*bytes\s*=\s*(\d{1,15})\s*-\s*(\d{0,15})\s*$/u.exec(String(request.headers.range ?? ''))
  const ifRange = request.headers['if-range']
  if (rangeMatch && (ifRange === undefined || String(ifRange).trim() === etag)) {
    const start = Number(rangeMatch[1])
    const end = Math.min(rangeMatch[2] === '' ? size - 1 : Number(rangeMatch[2]), size - 1)
    range = { start, end, satisfiable: start < size && end >= start }
  }
  try {
    if (range && !range.satisfiable) {
      response.writeHead(416, { ...baseHeaders(request), ...fileHeaders, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 })
      response.end()
      return
    }
    if (range) {
      response.writeHead(206, {
        ...baseHeaders(request),
        ...fileHeaders,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': range.end - range.start + 1,
      })
    } else {
      response.writeHead(200, { ...baseHeaders(request), ...fileHeaders, 'Accept-Ranges': 'bytes', 'Content-Length': size })
    }
    if (request.method === 'HEAD' || size === 0) {
      response.end()
      return
    }
    const stream = handle.createReadStream({ start: range ? range.start : 0, end: range ? range.end : size - 1 })
    handedOff = true
    stream.on('error', () => { if (!response.destroyed) response.destroy() })
    // pipe() does not destroy the source when the client aborts: close the file handle with the response.
    response.once('close', () => stream.destroy())
    stream.pipe(response)
  } finally {
    closeHandle()
  }
}

// `reason` tells a client which 409 this is. "stale": the base is not the current
// revision, so apply `entry` (it may be older than the client's pull cursor).
// "guard": the base was current but the body was refused as empty or collapsed,
// so keep the local file beside the note instead of sending it again.
const conflict = (request, response, entry) => {
  sendJson(request, response, 409, { error: 'Die Datei wurde inzwischen von einem anderen Gerät geändert.', entry: publicEntry(entry), reason: 'stale' })
}

// The live blob stays, and the caller must not replace it. A missing row is
// reported as a tombstone so the client keeps its copy and retries.
const preservedConflict = (request, response, fileId, current) => conflict(
  request,
  response,
  current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null },
)

const guardRejected = (request, response, entry) => {
  sendJson(request, response, 409, { error: 'Die leere oder stark gekürzte Fassung wurde nicht über die vorhandene Notiz gelegt.', entry: publicEntry(entry), reason: 'guard' }, { 'X-FaNotes-Rejected': 'guard' })
}

// '1' / '0' are the new client. No header means an older client.
const headerFlag = (value) => (value === '1' ? true : value === '0' ? false : null)

/**
 * Empty, blank, or severely truncated ciphertext must not replace a note that
 * still has content. X-FaNotes-Clear is the only bypass. A client that claims
 * the short body still has content (`X-FaNotes-Blank: 0`) is not trusted:
 * a failed load can look like a tiny note. The previous blob stays, and the
 * response is the same 409 the client already treats as "keep the server copy".
 */
export const rejectsBlankOverwrite = (current, nextSize, blank, clear) => {
  if (clear || !current || current.deleted) return false
  const previous = Number(current.size) || 0
  if (previous <= EMPTY_CIPHERTEXT_BYTES) return false
  // The client parsed the note and found no strokes and no text.
  if (blank === true) return true
  // A zero-byte file never replaces content without an explicit clear.
  if (nextSize <= EMPTY_CIPHERTEXT_BYTES) return true
  const collapse = previous >= COLLAPSE_OLD_BYTES && (nextSize <= COLLAPSE_NEW_BYTES || nextSize * 4 < previous)
  return collapse
}

/** Byte size of the newest archived blob. A tombstone's live size is 0, so this is the content a resurrection must not shrink away. */
export const newestArchivedBytes = (files) => {
  const list = (files || []).filter((file) => file && Number.isFinite(file.revision) && Number.isFinite(file.size))
  if (!list.length) return 0
  const newestRevision = list.reduce((max, file) => Math.max(max, file.revision), 0)
  return list.filter((file) => file.revision === newestRevision).reduce((max, file) => Math.max(max, file.size), 0)
}

/**
 * Whether a PUT may become the live blob.
 * `stale`: the base revision is not current, and this body is not a real note
 * being put back over a tombstone. `guard`: the body is empty, blank, or a
 * collapse of the live note — or of the archived note a tombstone still points
 * at. Client clocks never enter this decision; only the revision and the sizes do.
 * `archivedSize` is the newest archived blob and is consulted only for a tombstone.
 * `exact` (X-FaNotes-Exact-Base): the client wants no resurrection from an older base. It chose this file because it
 * was there, and has to choose again when it was deleted or converted meanwhile (Kanti+ web).
 */
export const evaluateSyncWrite = ({ current, base, nextSize, blank, clear, exact = false, archivedSize = 0 }) => {
  const currentRevision = current ? Number(current.revision) || 0 : 0
  if (exact && currentRevision !== base) return 'stale'
  if (current?.deleted) {
    const protectedSize = Number(archivedSize) || 0
    // An empty or blank body must not turn a deletion back into a live note.
    if (!clear && (blank === true || nextSize <= EMPTY_CIPHERTEXT_BYTES)) return 'guard'
    if (rejectsBlankOverwrite({ deleted: false, size: protectedSize }, nextSize, blank, clear)) return 'guard'
    const recreates = base < currentRevision && nextSize > EMPTY_CIPHERTEXT_BYTES && blank !== true
    if (currentRevision !== base && !recreates) return 'stale'
    return 'accept'
  }
  if (currentRevision !== base) return 'stale'
  if (rejectsBlankOverwrite(current, nextSize, blank, clear)) return 'guard'
  return 'accept'
}

// The row was recorded from bytes that were already on disk. Its metadata was
// copied, so only this same body may replace that metadata. A blank claim is
// still refused, and a different body stays stale.
const heldMetaCanReplace = (current, nextSize, sha) => Boolean(
  current && !current.deleted && current.metaHeld === true
  && current.sha256 === sha
  && (Number(current.size) || 0) === nextSize
)

const decisionForHeldMeta = (decision, current, nextSize, sha, blank, clear) => {
  if (decision !== 'stale' || !heldMetaCanReplace(current, nextSize, sha)) return decision
  return rejectsBlankOverwrite(current, nextSize, blank, clear) ? 'guard' : 'accept'
}

const listRevisionFiles = async (directory) => {
  let names
  try {
    names = await fs.readdir(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const files = []
  for (const name of names) {
    if (!/^(?:c-)?\d+$/u.test(name)) continue
    const stat = await fs.lstat(safeJoin(directory, name)).catch(() => null)
    if (!stat?.isFile()) continue
    files.push({ name, size: stat.size, revision: Number(name.slice(name.startsWith('c-') ? 2 : 0)) })
  }
  return files
}

// A revision can have a plain name and a collapse name. A short torn copy
// must not be published while a larger sibling of that revision is still there.
const archivedRevisionFile = (files, revision) => {
  const matches = (files || []).filter((file) => file.revision === revision)
  matches.sort((left, right) => right.size - left.size || Number(left.name.startsWith('c-')) - Number(right.name.startsWith('c-')))
  return matches[0] ?? null
}

// Register creates this directory. A later write can still find it gone.
const ensureBlobDirectory = async (accountId) => {
  const blobDirectory = safeJoin(accountDirectory(accountId), 'blobs')
  const existing = await fs.lstat(blobDirectory).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  await fs.mkdir(blobDirectory, { recursive: true, mode: 0o700 })
  if (!existing) {
    // Link the blobs directory before a note is written into it. A crash must
    // not drop the directory that holds the live note.
    await syncDirectory(accountDirectory(accountId))
  }
  return blobDirectory
}

// The live name can disappear after this revision was copied into the archive.
// Copy that body back when its size and checksum match the table. The archive
// stays, a tombstone is not revived, and the change log is not rewritten.
const restoreLiveBlob = async (accountId, fileId, entry) => {
  if (!entry || entry.deleted) return false
  const expectedSize = Number(entry.size) || 0
  const expectedSha = entry.sha256
  if (typeof expectedSha !== 'string' || !expectedSha || expectedSize < EMPTY_CIPHERTEXT_BYTES) return false
  const blobDirectory = safeJoin(accountDirectory(accountId), 'blobs')
  const blobPath = safeJoin(blobDirectory, fileId)
  const live = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  // A short remnant must not hide the archived note. It is not a ciphertext.
  // A full live file stays where it is, and a symlink is not followed.
  if (live && !(live.isFile() && live.size < EMPTY_CIPHERTEXT_BYTES)) return false
  const directory = revisionsDirectory(accountId, fileId)
  const candidates = (await listRevisionFiles(directory)).filter((file) => file.size === expectedSize)
  const revision = Number(entry.revision)
  const preferred = candidates.find((file) => file.revision === revision && !file.name.startsWith('c-'))
    ?? candidates.find((file) => file.revision === revision)
  const ordered = preferred ? [preferred, ...candidates.filter((file) => file.name !== preferred.name)] : candidates
  let source = null
  for (const file of ordered) {
    const path = safeJoin(directory, file.name)
    if (await hashFile(path) === expectedSha) {
      source = path
      break
    }
  }
  if (!source) return false
  // Link the blobs directory before the archived note is copied back into it.
  await ensureBlobDirectory(accountId)
  await copyDurable(source, blobPath)
  return true
}

const revisionArchiveName = (current, nextSize) => {
  const currentSize = Number(current.size) || 0
  const collapse = currentSize >= COLLAPSE_OLD_BYTES && (nextSize <= COLLAPSE_NEW_BYTES || nextSize * 4 < currentSize)
  return `${collapse ? 'c-' : ''}${current.revision}`
}

// Bytes this replace still has to reserve for the previous note.
// The oldest archived copies are dropped once eight revisions are kept, so a
// full window does not reserve those bytes again.
const unarchivedBytes = async (accountId, fileId, current, nextSize) => {
  if (!current || current.deleted) return 0
  const currentSize = Number(current.size) || 0
  const blobPath = safeJoin(accountDirectory(accountId), 'blobs', fileId)
  const live = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!live?.isFile()) return 0
  // A torn live file is not archived, so its table size is not reserved again.
  if (live.size < EMPTY_CIPHERTEXT_BYTES && live.size !== currentSize) return 0
  const files = await listRevisionFiles(revisionsDirectory(accountId, fileId))
  const name = revisionArchiveName(current, nextSize)
  const simulated = files.map((file) => ({ name: file.name, size: file.size, revision: file.revision }))
  const slot = simulated.find((file) => file.name === name)
  if (!slot) simulated.push({ name, size: currentSize, revision: Number(current.revision) || 0 })
  else if (slot.size === currentSize) {
    // The archived copy of this revision is already counted.
  } else slot.size = currentSize
  const before = files.reduce((sum, file) => sum + file.size, 0)
  const keep = revisionNamesToKeep(simulated, MAX_REVISIONS_KEPT, nextSize)
  return simulated.reduce((sum, file) => sum + (keep.has(file.name) ? file.size : 0), 0) - before
}

/**
 * A held body has no metadata, so no device may ever have it, and the revision
 * archive drops it after eight more versions. Before anything replaces it, a
 * copy goes to held/, which nothing prunes. Only a live file that is exactly
 * the held body is copied.
 */
const keepHeldBody = async (accountId, fileId, held, blobPath) => {
  const size = Number(held.size) || 0
  const directory = safeJoin(accountDirectory(accountId), 'held', fileId)
  const dest = safeJoin(directory, String(Number(held.revision) || 0))
  const existing = await fs.lstat(dest).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (existing?.isFile() && existing.size === size && await hashFile(dest) === held.sha256) return
  const live = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!live?.isFile() || live.size !== size || await hashFile(blobPath) !== held.sha256) return
  const created = await fs.lstat(directory).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (!created) {
    // Link the new directories before the body is copied into them.
    await syncDirectory(dirname(dirname(directory)))
    await syncDirectory(dirname(directory))
  }
  if (existing) await fs.rm(dest, { force: true })
  await copyDurable(blobPath, dest)
}

/** Copy the live blob aside before it is replaced. Returns the byte delta of the archive. */
const retainPreviousBlob = async (accountId, fileId, current, nextSize, move) => {
  if (!current || current.deleted) return 0
  const blobPath = safeJoin(accountDirectory(accountId), 'blobs', fileId)
  const stat = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!stat?.isFile()) return 0
  if (current.metaHeld === true) await keepHeldBody(accountId, fileId, current, blobPath)
  // Name the slot from the table's size, not the live file. After a crash the
  // live file can already be the newer body, and the archived name must stay
  // the one written on the first attempt.
  const currentSize = Number(current.size) || 0
  const directory = revisionsDirectory(accountId, fileId)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  // Link the new archive directory before the previous note is copied into it.
  // A crash after the live blob is replaced must not drop that directory.
  await syncDirectory(dirname(dirname(directory)))
  await syncDirectory(dirname(directory))
  const before = (await listRevisionFiles(directory)).reduce((sum, file) => sum + file.size, 0)
  const name = revisionArchiveName(current, nextSize)
  const dest = safeJoin(directory, name)
  const holdsCurrent = async (path, size) => size === currentSize && await hashFile(path) === current.sha256
  // A crash can replace the live blob before the change log records it. The
  // retry still believes this revision is current, so copying the live blob
  // again would overwrite the archived copy with the newer body.
  if (move) {
    await fs.rename(blobPath, dest)
  } else {
    const existing = await fs.lstat(dest).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    // Copy into a temporary name and rename it. A crash must not leave a torn
    // file under the revision name, or a later restore would publish that copy.
    if (!existing) {
      // A torn live file must not take the archive slot of this note.
      if (!(stat.size < EMPTY_CIPHERTEXT_BYTES && stat.size !== currentSize)) await copyDurable(blobPath, dest)
    } else if (existing.isFile()) {
      if (!await holdsCurrent(dest, existing.size) && await holdsCurrent(blobPath, stat.size)) await copyDurable(blobPath, dest)
    } else if (await holdsCurrent(blobPath, stat.size)) {
      await fs.unlink(dest)
      await copyDurable(blobPath, dest)
    }
  }
  // The caller replaces the live blob after this returns. The copy has to be
  // on disk first, or a crash loses the only copy of the note. A non-file
  // left in the slot is not opened, so a symlink is not followed.
  const archivedStat = await fs.lstat(dest).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (archivedStat?.isFile()) {
    const archived = await fs.open(dest, 'r+')
    try {
      await archived.sync()
    } finally {
      await archived.close()
    }
    const directoryHandle = await fs.open(directory, 'r')
    try {
      await directoryHandle.sync()
    } finally {
      await directoryHandle.close()
    }
  }
  const files = await listRevisionFiles(directory)
  const keep = revisionNamesToKeep(files, MAX_REVISIONS_KEPT, nextSize)
  for (const file of files) {
    if (!keep.has(file.name)) await fs.rm(safeJoin(directory, file.name), { force: true })
  }
  // Dropped archive names have to be durable before historyBytes is recorded.
  // A crash that brings those files back would count them again after restart.
  await syncDirectory(directory)
  const after = (await listRevisionFiles(directory)).reduce((sum, file) => sum + file.size, 0)
  return after - before
}

// A crash can rename the live blob and stop before that directory entry is
// durable. The change log names the file only after the directory is synced.
const recordLiveBlob = async (accountId, table, entry) => {
  await syncDirectory(safeJoin(accountDirectory(accountId), 'blobs'))
  // The server repaired its own record: no device knows this revision yet, the one named in it included.
  await appendChange(accountId, table, entry, { by: null })
}

/** Hash of the archived copy a restore of the newest revision would publish. */
const newestArchivedIdentity = async (accountId, fileId) => {
  const directory = revisionsDirectory(accountId, fileId)
  const files = await listRevisionFiles(directory)
  if (!files.length) return null
  const newestRevision = files.reduce((max, file) => Math.max(max, file.revision), 0)
  // The same file a restore would publish. A short torn sibling must not hide
  // the archived delete, or the leftover live copy stays in the way.
  const exact = archivedRevisionFile(files, newestRevision)
  if (!exact) return null
  return { size: exact.size, sha256: await hashFile(safeJoin(directory, exact.name)) }
}

/**
 * A crash after the live blob is replaced, and before the change log records
 * it, leaves a newer body in the live slot. Copying that slot onto the archive
 * name of the old revision, or replacing it, would drop the only copy.
 * The bytes are already on disk, so this records them and does not copy them.
 * Returns null when the live file matches the table entry. A tombstone whose
 * live file still matches the archived delete is a duplicate of that delete,
 * not a new note. Only the idempotent delete removes the duplicate.
 * A full ciphertext with no logged row is recorded only when this request's
 * bytes and metadata are that file; anything else is left in place.
 */
const settleDivergentLiveBlob = async (accountId, table, fileId, current, incoming) => {
  const blobPath = safeJoin(accountDirectory(accountId), 'blobs', fileId)
  const stat = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!stat?.isFile()) return null
  if (!current || current.deleted) {
    // A short remnant is not a ciphertext. A logged delete can also leave the
    // archived body in the live slot; publishing that would undo the delete.
    if (stat.size < EMPTY_CIPHERTEXT_BYTES) return null
    const liveSha = await hashFile(blobPath)
    if (current?.deleted) {
      const archived = await newestArchivedIdentity(accountId, fileId)
      // Same bytes as the archived delete. Callers must not publish them, and
      // only the idempotent delete may remove this copy.
      if (archived && archived.size === stat.size && archived.sha256 === liveSha) return { duplicate: true }
    }
    const matchesRequest = Boolean(incoming)
      && incoming.size === stat.size
      && incoming.sha256 === liveSha
      && typeof incoming.meta === 'string'
      && incoming.meta
    // The previous meta describes the deleted note, not these bytes. Keep the
    // file until a request that actually wrote it arrives with its own meta.
    if (!matchesRequest) return { preserved: true }
    const entry = {
      id: fileId,
      revision: table.revision + 1,
      deleted: false,
      size: stat.size,
      sha256: liveSha,
      meta: incoming.meta,
      updatedAt: nowIso(),
      deviceId: incoming.deviceId,
    }
    await recordLiveBlob(accountId, table, entry)
    return { matchesRequest: true, entry }
  }
  const currentSize = Number(current.size) || 0
  // A short remnant is not a newer note. Publishing it would replace the
  // table row, and the device that still has the note would be told its copy
  // is stale.
  if (stat.size < EMPTY_CIPHERTEXT_BYTES && stat.size !== currentSize) return null
  const liveSha = await hashFile(blobPath)
  if (stat.size === currentSize && liveSha === current.sha256) return null
  const matchesRequest = Boolean(incoming) && incoming.size === stat.size && incoming.sha256 === liveSha
  // A release of a held row can stop after the previous note was copied back
  // into the live slot. Finish it; recording that copy as one more held body
  // would bury the previous note under copied metadata again.
  if (current.metaHeld === true && !matchesRequest) {
    const previous = await heldPrevious(accountId, fileId, current)
    if (previous?.name && previous.size === stat.size && previous.sha256 === liveSha) {
      const released = await releaseHeldRow(accountId, table, fileId, current)
      if (released) return { matchesRequest: false, entry: released }
    }
  }
  const entry = {
    id: fileId,
    revision: table.revision + 1,
    deleted: false,
    size: stat.size,
    sha256: liveSha,
    meta: matchesRequest ? incoming.meta : current.meta,
    updatedAt: nowIso(),
    deviceId: matchesRequest ? incoming.deviceId : current.deviceId,
  }
  // Metadata copied from the previous note does not describe this body.
  if (!matchesRequest) {
    entry.metaHeld = true
    // The note every device still has, so a write from it can replace this
    // body and a release can put it back (see releaseHeldRow).
    const from = current.metaHeld === true ? await heldPrevious(accountId, fileId, current) : { revision: Number(current.revision) || 0, size: currentSize, sha256: current.sha256 }
    if (from && validHeldFrom(from)) entry.heldFrom = { revision: from.revision, size: from.size, sha256: from.sha256 }
  }
  await recordLiveBlob(accountId, table, entry)
  return { matchesRequest, entry }
}

// True when the live file is already the body this request would write.
// Replacing that inode can drop the only copy: a same-byte update does not
// archive the note first. A missing file, a symlink, or a different body is
// not a match, so those still go through the normal write.
const liveBlobMatches = async (accountId, fileId, current, size, sha) => {
  if (!current || current.deleted || current.sha256 !== sha || (Number(current.size) || 0) !== size) return false
  const info = await fs.lstat(safeJoin(accountDirectory(accountId), 'blobs', fileId)).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  return Boolean(info?.isFile() && info.size === size)
}

// ── Held metadata ───────────────────────────────────────────────────────────
// A crash, or a failed log write, between placeDurable and appendChange leaves
// a body in the live slot that no row describes. settleDivergentLiveBlob
// records it with the previous row's metadata copied and `metaHeld` set, and
// the feed hides that metadata: it names the previous note, not this body.
// Only the writer's retry with exactly these bytes can name it. When that retry
// never comes (the writer edited the note again, or is gone), every device
// waited on that revision for good. Two rules end the wait; neither drops a byte:
// - A write based on the revision the held body displaced (the one every device
//   still has) replaces it. The held body is archived first under its own
//   revision, like any replaced note.
// - A held row older than the grace period gives way to the previous note,
//   put back as a new revision with its own metadata. The held body is archived
//   first. Its writer still has it locally and uploads it again on top.
// Older clients need no change: they see an ordinary new revision.

const heldGraceMs = () => {
  const value = Number(process.env.FANOTES_SYNC_HELD_GRACE_MS)
  return process.env.FANOTES_SYNC_HELD_GRACE_MS !== undefined && Number.isFinite(value) && value >= 0 ? value : 15 * 60 * 1000
}

const validHeldFrom = (value) => Boolean(value)
  && Number.isInteger(value.revision) && value.revision >= 0
  && Number.isInteger(value.size) && value.size >= EMPTY_CIPHERTEXT_BYTES
  && typeof value.sha256 === 'string' && FILE_ID_PATTERN.test(value.sha256)

// The newest logged row of this file before `before` that describes its own
// body. Held rows are skipped (their predecessor is what they displaced); a
// delete ends the search, there is no body to go back to.
const loggedPrevious = async (accountId, fileId, before) => {
  let text = ''
  try {
    text = await fs.readFile(safeJoin(accountDirectory(accountId), 'changes.jsonl'), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index]) continue
    let entry
    try { entry = JSON.parse(lines[index]) } catch { continue }
    if (!entry || entry.id !== fileId || !(Number(entry.revision) < before)) continue
    if (entry.deleted) return null
    if (entry.metaHeld === true) {
      if (validHeldFrom(entry.heldFrom)) return entry.heldFrom
      continue
    }
    const found = { revision: Number(entry.revision), size: Number(entry.size), sha256: entry.sha256 }
    return validHeldFrom(found) ? found : null
  }
  return null
}

const archivedCopyName = async (accountId, fileId, revision, size, sha) => {
  const directory = revisionsDirectory(accountId, fileId)
  for (const file of await listRevisionFiles(directory)) {
    if (file.revision !== revision || file.size !== size) continue
    if (await hashFile(safeJoin(directory, file.name)) === sha) return file.name
  }
  return null
}

/**
 * The note a held row displaced: `{ revision, size, sha256, name }`, where
 * `name` is its archived copy (null when that copy is not there). The record
 * written with the row comes first, then the change log. A row from an older
 * server after a compaction has neither; then it is the newest archived
 * revision before the held one, which is the copy the crashed write archived
 * before it replaced the live slot. Null when nothing is known.
 */
const heldPrevious = async (accountId, fileId, held) => {
  const heldRevision = Number(held.revision) || 0
  const identity = validHeldFrom(held.heldFrom) ? held.heldFrom : await loggedPrevious(accountId, fileId, heldRevision)
  if (identity) return { ...identity, name: await archivedCopyName(accountId, fileId, identity.revision, identity.size, identity.sha256) }
  const directory = revisionsDirectory(accountId, fileId)
  const older = (await listRevisionFiles(directory)).filter((file) => file.revision < heldRevision)
  if (!older.length) return null
  const newest = older.reduce((max, file) => Math.max(max, file.revision), 0)
  const file = archivedRevisionFile(older, newest)
  if (!file || file.size < EMPTY_CIPHERTEXT_BYTES) return null
  return { revision: newest, size: file.size, sha256: await hashFile(safeJoin(directory, file.name)), name: file.name }
}

/**
 * The row and base a write is judged by. A write from the revision a held body
 * displaced counts as based on the held row: that body is archived (and kept
 * under held/) before it is replaced. The shrink guard compares with the note
 * that writer had, not with a body it never saw. Everything else is unchanged.
 */
const heldAwareJudgement = async (accountId, fileId, current, base) => {
  if (current?.metaHeld !== true || current.deleted || base === current.revision) return { current, base }
  const previous = await heldPrevious(accountId, fileId, current)
  if (!previous || previous.revision !== base) return { current, base }
  return { current: { ...current, size: previous.size }, base: current.revision }
}

/** The base revision a write may name to replace this held body, or null. */
const heldBaseRevision = async (accountId, fileId, current) => {
  if (!current || current.deleted || current.metaHeld !== true) return null
  const previous = await heldPrevious(accountId, fileId, current)
  return previous ? previous.revision : null
}

/**
 * Puts the note a held row displaced back as a new revision with its own
 * metadata. The held body is archived under its revision first and the live
 * slot is only replaced once that copy is durable; a slot that holds neither
 * body is left alone. Returns the new entry, or null when nothing changed.
 */
const releaseHeldRow = async (accountId, table, fileId, held) => {
  if (!held || held.deleted || held.metaHeld !== true || typeof held.meta !== 'string' || !held.meta) return null
  const previous = await heldPrevious(accountId, fileId, held)
  if (!previous?.name) return null
  const heldSize = Number(held.size) || 0
  const blobPath = safeJoin(accountDirectory(accountId), 'blobs', fileId)
  const live = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!live?.isFile()) return null
  const liveSha = await hashFile(blobPath)
  const liveIsHeld = live.size === heldSize && liveSha === held.sha256
  const liveIsPrevious = live.size === previous.size && liveSha === previous.sha256
  if (!liveIsHeld && !liveIsPrevious) return null
  // Same bytes on both sides: nothing to archive or copy, only the metadata is wrong.
  const same = liveIsHeld && liveIsPrevious
  if (liveIsHeld && !same) {
    table.historyBytes = (table.historyBytes || 0) + await retainPreviousBlob(accountId, fileId, held, previous.size, false)
  }
  // The held body has to be in the archive before the live slot changes, and
  // also when an earlier release already put the previous note back.
  if (!same && !await archivedCopyName(accountId, fileId, Number(held.revision) || 0, heldSize, held.sha256)) return null
  if (!liveIsPrevious) {
    await ensureBlobDirectory(accountId)
    await copyDurable(safeJoin(revisionsDirectory(accountId, fileId), previous.name), blobPath)
  }
  const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: previous.size, sha256: previous.sha256, meta: held.meta, updatedAt: nowIso(), deviceId: held.deviceId ?? null }
  await recordLiveBlob(accountId, table, entry)
  return entry
}

// One failed release is not tried again on every changes read.
const releaseAttempts = new Map()
const MAX_RELEASE_ATTEMPTS = 2000

/** Releases the held rows of this account that are older than the grace period. Never fails the caller. */
const releaseExpiredHeldRows = async (accountId) => {
  const table = await loadTable(accountId)
  const now = Date.now()
  const grace = heldGraceMs()
  const due = []
  for (const entry of table.entries.values()) {
    if (entry.metaHeld !== true || entry.deleted) continue
    if (Date.parse(entry.updatedAt) > now - grace) continue
    const key = `${accountId}:${entry.id}:${entry.revision}`
    if (now - (releaseAttempts.get(key) ?? -Infinity) < Math.max(grace, 60_000)) continue
    due.push({ id: entry.id, revision: entry.revision, key })
  }
  if (!due.length) return
  await withAccountLock(accountId, async () => {
    const locked = await loadTable(accountId)
    for (const { id, revision, key } of due) {
      const current = locked.entries.get(id)
      if (!current || current.metaHeld !== true || current.revision !== revision) continue
      try {
        const released = await releaseHeldRow(accountId, locked, id, current)
        if (released) {
          releaseAttempts.delete(key)
          continue
        }
      } catch (error) {
        console.warn('Sync held row release failed:', error?.code ?? error?.message ?? 'unknown')
      }
      if (releaseAttempts.size >= MAX_RELEASE_ATTEMPTS) releaseAttempts.delete(releaseAttempts.keys().next().value)
      releaseAttempts.set(key, Date.now())
    }
  })
}

const handlePutFile = async (request, response, auth, fileId) => {
  const base = parseIfMatch(request)
  const meta = parseMeta(request)
  const declaredSha = request.headers['x-fanotes-sha256']
  if (typeof declaredSha !== 'string' || !FILE_ID_PATTERN.test(declaredSha)) fail(400, 'Die Prüfsumme der Datei fehlt.')
  let incoming
  try {
    incoming = await spoolUpload(safeJoin(accountDirectory(auth.account.id), 'incoming'), request, MAX_BLOB_BYTES)
  } catch (error) {
    // The account was deleted while the body arrived: the spool had nowhere to go. Say so, and leave no directory behind.
    if (await syncAccountGone(auth.account.id)) {
      await removeOrphanAccountDirectory(auth.account.id)
      fail(401, 'Bitte erneut anmelden.')
    }
    throw error
  }
  let committed = false
  try {
    if (incoming.size < 28) fail(400, 'Der verschlüsselte Inhalt ist zu kurz.')
    if (incoming.sha256 !== declaredSha) fail(400, 'Die Datei kam beschädigt an. Bitte erneut versuchen.')
    const blank = headerFlag(request.headers['x-fanotes-blank'])
    const clear = request.headers['x-fanotes-clear'] === '1'
    const exact = exactBase(request)
    await withAccountLock(auth.account.id, async () => {
    // The upload was spooled before this lock. A delete may have run in between: never write into (or recreate) that account.
    if (!await loadAccountById(auth.account.id)) fail(401, 'Bitte erneut anmelden.')
    const table = await loadTable(auth.account.id)
    let current = table.entries.get(fileId)
    const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, current, {
      size: incoming.size,
      sha256: declaredSha,
      meta,
      deviceId: auth.deviceId,
    })
    if (settled?.matchesRequest) {
      sendJson(request, response, 200, { revision: settled.entry.revision, tableRevision: table.revision }, { ETag: `"${settled.entry.revision}"` })
      return
    }
    if (settled?.preserved) return preservedConflict(request, response, fileId, current)
    if (settled?.entry) {
      // The body found in the live slot was just recorded. A write from the
      // revision it displaced replaces it below; anything else is stale.
      const held = table.entries.get(fileId)
      if (held !== settled.entry || await heldBaseRevision(auth.account.id, fileId, held) !== base) return conflict(request, response, settled.entry)
      current = held
    }
    // A tombstone's live size is zero. The blob that was deleted is the newest
    // file in the revision archive; a short or empty upload must not become the
    // live note in its place. A device that still has the note puts that copy
    // back from any older base. Client clocks are not part of the decision.
    const archivedSize = current?.deleted
      ? newestArchivedBytes(await listRevisionFiles(revisionsDirectory(auth.account.id, fileId)))
      : 0
    const judged = await heldAwareJudgement(auth.account.id, fileId, current, base)
    const decision = decisionForHeldMeta(evaluateSyncWrite({ current: judged.current ?? null, base: judged.base, nextSize: incoming.size, blank, clear, exact, archivedSize }), current, incoming.size, declaredSha, blank, clear)
    if (decision === 'stale') return conflict(request, response, current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null })
    if (decision === 'guard') {
      if (await quarantineHasRoom(auth.account, table, fileId, base, incoming.size)) committed = await moveToQuarantine(auth.account.id, fileId, base, incoming.path)
      return guardRejected(request, response, current)
    }
    const previousBytes = current && !current.deleted ? Number(current.size) || 0 : 0
    const historyDelta = current && !current.deleted && current.sha256 !== declaredSha
      ? await unarchivedBytes(auth.account.id, fileId, current, incoming.size)
      : 0
    // Partials already reserved their declared size. A direct PUT must not
    // spend that space a second time.
    const reserved = await reservedPartialBytes(auth.account.id)
    await requireRoom(auth.account, usageChange(table, reserved, { previousBytes, size: incoming.size, historyDelta }))
    // A partial that will become a different note already holds that slot.
    if (!await anotherFileFits(auth.account.id, table, current ?? null, fileId)) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
    if (current && !current.deleted && current.sha256 !== declaredSha) {
      table.historyBytes = (table.historyBytes || 0) + await retainPreviousBlob(auth.account.id, fileId, current, incoming.size, false)
    }
    const blobDirectory = safeJoin(accountDirectory(auth.account.id), 'blobs')
    const blobPath = safeJoin(blobDirectory, fileId)
    if (await liveBlobMatches(auth.account.id, fileId, current, incoming.size, declaredSha)) {
      // The live file is already this body. Leave that inode in place and
      // drop the spool. The new revision still records a metadata change.
      await fs.rm(incoming.path, { force: true })
      await syncDirectory(dirname(incoming.path))
    } else {
      await ensureBlobDirectory(auth.account.id)
      await placeDurable(incoming.path, blobPath)
      // The new name has to be durable before the change log records it.
      await syncDirectory(blobDirectory)
      await fs.rm(incoming.path, { force: true })
      // The old spool name has to be gone too. A crash must not bring it back
      // as a second link to this note.
      await syncDirectory(dirname(incoming.path))
    }
    committed = true
    const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: incoming.size, sha256: declaredSha, meta, updatedAt: nowIso(), deviceId: auth.deviceId }
    await appendChange(auth.account.id, table, entry)
    sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision }, { ETag: `"${entry.revision}"` })
  })
  } finally {
    if (!committed) {
      try {
        await fs.rm(incoming.path, { force: true })
        // The spool was not stored as the note. Dropping the name has to be
        // durable, or a crash brings that file back.
        await syncDirectory(dirname(incoming.path))
      } catch (error) {
        // A deleted account's directory is already gone; anything else is a real fault.
        if (!await syncAccountGone(auth.account.id)) throw error
      }
      await removeOrphanAccountDirectory(auth.account.id)
    }
  }
}

/** What a deleted account's racing upload leaves behind (accounts/<id>/incoming and the like) holds no account record: remove it. */
const removeOrphanAccountDirectory = async (accountId) => {
  try {
    if (await syncAccountGone(accountId)) await fs.rm(accountDirectory(accountId), { recursive: true, force: true })
  } catch (error) {
    console.warn('Sync orphan account directory cleanup failed:', error?.code ?? 'unknown')
  }
}

/** Every refused upload of this account that is still kept. */
const listQuarantine = async (accountId) => {
  const root = safeJoin(accountDirectory(accountId), 'quarantine')
  const names = async (directory) => fs.readdir(directory).catch((error) => (error?.code === 'ENOENT' ? [] : Promise.reject(error)))
  const found = []
  for (const fileId of await names(root)) {
    if (!FILE_ID_PATTERN.test(fileId)) continue
    for (const name of await names(safeJoin(root, fileId))) {
      if (!/^\d+$/u.test(name)) continue
      const path = safeJoin(root, fileId, name)
      const stat = await fs.lstat(path).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
      if (stat?.isFile()) found.push({ fileId, name, path, size: stat.size, mtimeMs: stat.mtimeMs })
    }
  }
  return found
}

/**
 * Refused uploads count: together with the notes they stay inside the account's quota, and inside a limit of their own.
 * They never take room from a note (an accepted write does not count them), and a refused upload without room is
 * refused the same way, only not kept: the device that sent it still has it.
 */
const quarantineHasRoom = async (account, table, fileId, base, size, exceptUploadId = '') => {
  const kept = (await listQuarantine(account.id)).reduce((sum, item) => sum + (item.fileId === fileId && item.name === String(base) ? 0 : item.size), 0)
  if (kept + size > MAX_QUARANTINE_BYTES) return false
  const { before } = usageChange(table, await reservedPartialBytes(account.id, exceptUploadId))
  return before + kept + size <= quotaFor(account) && diskHasRoom(syncRoot(), size)
}

const INCOMING_MAX_IDLE_MS = 24 * 60 * 60 * 1000

/**
 * Uploads that were never confirmed and that nothing names: refused ones after QUARANTINE_MAX_AGE_MS, and spool files of a
 * process that died in the middle of a request. A body that is the one its note's row names stays. Caller holds the account lock.
 */
const sweepUnconfirmedUploads = async (accountId, now) => {
  const old = (await listQuarantine(accountId)).filter((item) => now - item.mtimeMs > QUARANTINE_MAX_AGE_MS)
  const table = old.length ? await loadTable(accountId) : null
  for (const item of old) {
    if (await hashFile(item.path) === table.entries.get(item.fileId)?.sha256) continue
    await fs.rm(item.path, { force: true })
    // Fails while other refused bodies of this note are still kept.
    await fs.rmdir(dirname(item.path)).catch(() => {})
  }
  const incoming = safeJoin(accountDirectory(accountId), 'incoming')
  for (const name of await fs.readdir(incoming).catch(() => [])) {
    if (!/^\d+\.[a-f0-9]{12}\.part$/u.test(name)) continue
    const path = safeJoin(incoming, name)
    const stat = await fs.lstat(path).catch(() => null)
    // A running upload writes to its file, so its time is never old.
    if (stat?.isFile() && now - stat.mtimeMs > INCOMING_MAX_IDLE_MS) await fs.rm(path, { force: true })
  }
}

/** Move a rejected spool aside. The live blob is never replaced. Returns false when the copy could not be kept. */
const moveToQuarantine = async (accountId, fileId, base, sourcePath) => {
  try {
    const directory = safeJoin(accountDirectory(accountId), 'quarantine', fileId)
    const existing = await fs.lstat(directory).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    if (!existing) {
      // Link the quarantine directory before the rejected body is renamed into
      // it. A crash must not drop the only server copy of that upload.
      await syncDirectory(dirname(dirname(directory)))
      await syncDirectory(dirname(directory))
    }
    await placeDurable(sourcePath, safeJoin(directory, String(base)))
    await syncDirectory(directory)
    await fs.rm(sourcePath, { force: true })
    await syncDirectory(dirname(sourcePath))
    const names = (await fs.readdir(directory)).filter((name) => /^\d+$/u.test(name)).sort((left, right) => Number(left) - Number(right))
    for (const name of names.slice(0, Math.max(0, names.length - MAX_REVISIONS_KEPT))) {
      await fs.rm(safeJoin(directory, name), { force: true })
    }
    // Dropped quarantine names have to be durable. A crash must not bring an
    // older rejected body back under this note.
    await syncDirectory(directory)
    return true
  } catch (error) {
    if (error instanceof SyncApiError) throw error
    return false
  }
}

const metaForRestore = async (accountId, fileId, current) => {
  // Compaction drops the log. The table row has to keep the meta, including
  // on a tombstone, or the archived note can no longer be restored.
  if (typeof current?.meta === 'string' && current.meta) return current.meta
  let text = ''
  try {
    text = await fs.readFile(safeJoin(accountDirectory(accountId), 'changes.jsonl'), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const lines = text.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index]) continue
    try {
      const entry = JSON.parse(lines[index])
      if (entry.id === fileId && !entry.deleted && typeof entry.meta === 'string' && entry.meta) return entry.meta
    } catch {
      // A damaged history line cannot name the file. Keep looking.
    }
  }
  return null
}

const handleListRevisions = async (request, response, auth, fileId) => {
  const directory = revisionsDirectory(auth.account.id, fileId)
  const files = await listRevisionFiles(directory)
  // One row per revision: the file a restore of that revision would publish.
  const revisions = [...new Set(files.map((file) => file.revision))]
    .sort((left, right) => left - right)
    .map((revision) => archivedRevisionFile(files, revision))
    .filter(Boolean)
    .map((file) => ({ revision: file.revision, size: file.size, collapse: file.name.startsWith('c-') }))
  sendJson(request, response, 200, { revisions })
}

/** Deleted files whose archived versions still take space: what "delete permanently" offers. Names are in `meta`, encrypted. */
const handleListDeleted = async (request, response, auth) => {
  rateLimit(`sync:deleted:${auth.account.id}`, 60, 60 * 1000)
  const table = await loadTable(auth.account.id)
  const deleted = []
  for (const entry of [...table.entries.values()]) {
    if (!entry.deleted) continue
    const files = await listRevisionFiles(revisionsDirectory(auth.account.id, entry.id))
    if (!files.length) continue
    deleted.push({ id: entry.id, revision: entry.revision, deletedAt: entry.updatedAt, meta: entry.meta ?? null, bytes: files.reduce((sum, file) => sum + file.size, 0) })
  }
  sendJson(request, response, 200, { deleted, bytes: deleted.reduce((sum, item) => sum + item.bytes, 0) })
}

/**
 * "Delete permanently", only ever by the user's own click: the archived versions of one file that is deleted already. The
 * mark that it is deleted stays, so a device that was away for long still learns it and does not bring the file back.
 */
const handlePurgeDeleted = async (request, response, auth, fileId) => {
  if (request.headers['x-fanotes-delete'] !== '1') fail(428, 'Eine Löschung braucht eine ausdrückliche Bestätigung.')
  const base = parseIfMatch(request)
  await withAccountLock(auth.account.id, async () => {
    const table = await loadTable(auth.account.id)
    const current = table.entries.get(fileId)
    if (!current) fail(404, 'Diese Datei gibt es nicht.')
    // Put back or changed since the list was shown.
    if (!current.deleted || current.revision !== base) return conflict(request, response, current)
    // A body in the live slot of a deleted file is an interrupted write; its archived copy may be needed to settle it.
    const live = await fs.lstat(safeJoin(accountDirectory(auth.account.id), 'blobs', fileId)).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    if (live) return conflict(request, response, current)
    const directory = revisionsDirectory(auth.account.id, fileId)
    const before = (await listRevisionFiles(directory)).reduce((sum, file) => sum + file.size, 0)
    try {
      await fs.rm(directory, { recursive: true, force: true })
    } finally {
      const after = (await listRevisionFiles(directory)).reduce((sum, file) => sum + file.size, 0)
      table.historyBytes = Math.max(0, (table.historyBytes || 0) - before + after)
    }
    await syncDirectory(dirname(directory))
    sendJson(request, response, 200, { freedBytes: before })
  })
}

const handleRestoreFile = async (request, response, auth, fileId) => {
  const base = parseIfMatch(request)
  const payload = await readJsonBody(request)
  const archivedRevision = Number(payload.revision)
  if (!Number.isInteger(archivedRevision) || archivedRevision < 0) fail(400, 'Diese Fassung liegt nicht im Archiv.')
  await withAccountLock(auth.account.id, async () => {
    const table = await loadTable(auth.account.id)
    const current = table.entries.get(fileId)
    const currentRevision = current ? current.revision : 0
    if (currentRevision !== base) return conflict(request, response, current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null })
    const directory = revisionsDirectory(auth.account.id, fileId)
    const archived = archivedRevisionFile(await listRevisionFiles(directory), archivedRevision)
    if (!archived) fail(404, 'Diese Fassung liegt nicht im Archiv.')
    const source = safeJoin(directory, archived.name)
    const info = await fs.lstat(source).catch(() => null)
    if (!info?.isFile()) fail(404, 'Diese Fassung liegt nicht im Archiv.')
    if (info.size > MAX_BLOB_BYTES) fail(413, 'Die Datei ist zu groß für den Sync.')
    if (info.size < 28) fail(400, 'Der verschlüsselte Inhalt ist zu kurz.')
    const digest = await hashFile(source)
    const meta = await metaForRestore(auth.account.id, fileId, current)
    if (!meta) fail(404, 'Diese Fassung liegt nicht im Archiv.')
    const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, current, {
      size: info.size,
      sha256: digest,
      meta,
      deviceId: auth.deviceId,
    })
    if (settled?.matchesRequest) {
      sendJson(request, response, 200, { revision: settled.entry.revision, tableRevision: table.revision, size: info.size }, { ETag: `"${settled.entry.revision}"` })
      return
    }
    if (settled?.entry) return conflict(request, response, settled.entry)
    if (settled?.preserved) return preservedConflict(request, response, fileId, current)
    const previousBytes = current && !current.deleted ? Number(current.size) || 0 : 0
    const replaces = Boolean(current && !current.deleted && current.sha256 !== digest)
    const historyDelta = replaces ? await unarchivedBytes(auth.account.id, fileId, current, info.size) : 0
    const reserved = await reservedPartialBytes(auth.account.id)
    await requireRoom(auth.account, usageChange(table, reserved, { previousBytes, size: info.size, historyDelta }))
    if (!await anotherFileFits(auth.account.id, table, current ?? null, fileId)) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
    if (replaces) {
      table.historyBytes = (table.historyBytes || 0) + await retainPreviousBlob(auth.account.id, fileId, current, info.size, false)
    }
    await ensureBlobDirectory(auth.account.id)
    await copyDurable(source, safeJoin(accountDirectory(auth.account.id), 'blobs', fileId))
    const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: info.size, sha256: digest, meta, updatedAt: nowIso(), deviceId: auth.deviceId }
    await appendChange(auth.account.id, table, entry)
    sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision, size: info.size }, { ETag: `"${entry.revision}"` })
  })
}

const handleDeleteFile = async (request, response, auth, fileId) => {
  if (request.headers['x-fanotes-delete'] !== '1') fail(428, 'Eine Löschung braucht eine ausdrückliche Bestätigung.')
  const base = parseIfMatch(request)
  await withAccountLock(auth.account.id, async () => {
    const table = await loadTable(auth.account.id)
    const current = table.entries.get(fileId)
    const currentRevision = current ? current.revision : 0
    if (currentRevision !== base) return conflict(request, response, current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null })
    if (!current || current.deleted) {
      // A resurrection can be renamed into place before its log line. Leave
      // that body where it is, and do not report the delete as already done.
      const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, current ?? null, null)
      if (settled?.entry) return conflict(request, response, settled.entry)
      if (settled?.preserved) {
        sendJson(request, response, 409, {
          error: 'Die gespeicherte Datei gehört zu einer neueren Fassung und wurde nicht gelöscht.',
          entry: publicEntry(current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null }),
          reason: 'guard',
        }, { 'X-FaNotes-Rejected': 'guard' })
        return
      }
      // The archive was synced before the tombstone. Removing this duplicate
      // finishes that delete. A different body is left in place above.
      if (settled?.duplicate) {
        const blobPath = safeJoin(accountDirectory(auth.account.id), 'blobs', fileId)
        const info = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
        if (info?.isFile()) {
          await fs.rm(blobPath)
          await syncDirectory(safeJoin(accountDirectory(auth.account.id), 'blobs'))
        }
      }
      sendJson(request, response, 200, { revision: currentRevision, tableRevision: table.revision })
      return
    }
    // A crash can leave a newer body in the live slot before the change log
    // records it. Deleting that file would drop the only copy of the newer note.
    const blobPath = safeJoin(accountDirectory(auth.account.id), 'blobs', fileId)
    const liveStat = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    const currentSize = Number(current.size) || 0
    if (liveStat?.isFile() && (liveStat.size !== currentSize || await hashFile(blobPath) !== current.sha256)) {
      // A full ciphertext is the newer note. Record it and leave it in place.
      // A shorter remnant is not published and is not deleted.
      if (liveStat.size >= EMPTY_CIPHERTEXT_BYTES) {
        const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, current, null)
        if (settled) return conflict(request, response, settled.entry)
      }
      sendJson(request, response, 409, {
        error: 'Die gespeicherte Datei gehört zu einer neueren Fassung und wurde nicht gelöscht.',
        entry: publicEntry(current),
        reason: 'guard',
      }, { 'X-FaNotes-Rejected': 'guard' })
      return
    }
    // Copy first. The live blob is removed only after the tombstone is durable,
    // so a crash leaves the note in the archive and still in the live slot.
    table.historyBytes = (table.historyBytes || 0) + await retainPreviousBlob(auth.account.id, fileId, current, 0, false)
    const entry = { id: fileId, revision: table.revision + 1, deleted: true, size: 0, sha256: null, meta: typeof current.meta === 'string' && current.meta ? current.meta : null, updatedAt: nowIso(), deviceId: auth.deviceId }
    await appendChange(auth.account.id, table, entry)
    await fs.rm(blobPath, { force: true })
    await syncDirectory(safeJoin(accountDirectory(auth.account.id), 'blobs'))
    sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision })
  })
}

const UPLOAD_ID_PATTERN = /^[a-f0-9]{32}$/u
const MAX_PARTIALS = 32

const partialDirectory = (accountId, uploadId) => safeJoin(accountDirectory(accountId), 'partials', uploadId)

// Drop a resumable upload and make that removal durable before the caller
// logs a revision or answers the client. A crash must not bring the partial
// back and reserve its bytes again.
const removePartial = async (accountId, uploadId) => {
  await fs.rm(partialDirectory(accountId, uploadId), { recursive: true, force: true })
  await syncDirectory(safeJoin(accountDirectory(accountId), 'partials'))
}

const readPartial = async (accountId, uploadId) => readJsonFile(safeJoin(partialDirectory(accountId, uploadId), 'meta.json'))

const writePartial = async (accountId, uploadId, meta) => {
  const directory = partialDirectory(accountId, uploadId)
  const existing = await fs.lstat(directory).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (!existing) {
    // Link the new upload directory before its metadata is written. A crash
    // must not drop a resumable upload the client will retry by id.
    await syncDirectory(dirname(dirname(directory)))
    await syncDirectory(dirname(directory))
  }
  await atomicWrite(safeJoin(directory, 'meta.json'), `${JSON.stringify(meta)}\n`)
}

const listPartialMetas = async (accountId) => {
  const root = safeJoin(accountDirectory(accountId), 'partials')
  let names
  try {
    names = await fs.readdir(root)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const metas = []
  for (const uploadId of names) {
    if (!UPLOAD_ID_PATTERN.test(uploadId)) continue
    const meta = await readPartial(accountId, uploadId)
    if (meta && meta.fileId) metas.push({ uploadId, ...meta })
  }
  return metas
}

// An abandoned resumable upload would otherwise hold a slot and its quota for ever. Last activity is the newest of the creation time, the last chunk (activeAt) and the body file's mtime (every patch rewrites it).
const PARTIAL_MAX_IDLE_MS = 24 * 60 * 60 * 1000
const partialLastActive = async (accountId, uploadId, meta) => {
  const created = Date.parse(meta.createdAt)
  const active = Date.parse(meta.activeAt ?? '')
  const body = await fs.stat(safeJoin(partialDirectory(accountId, uploadId), 'body.bin')).catch(() => null)
  return Math.max(Number.isFinite(created) ? created : 0, Number.isFinite(active) ? active : 0, body?.mtimeMs ?? 0)
}
const sweepStalePartials = async (accountId, now = Date.now()) => {
  for (const meta of await listPartialMetas(accountId)) {
    if (now - await partialLastActive(accountId, meta.uploadId, meta) > PARTIAL_MAX_IDLE_MS) await removePartial(accountId, meta.uploadId).catch(() => {})
  }
}

/** Expired uploads of every account, so an account that never uploads again does not keep them (hourly). */
export const sweepAllStalePartials = async (now = Date.now()) => {
  let names
  try {
    names = await fs.readdir(safeJoin(syncRoot(), 'accounts'))
  } catch {
    return
  }
  for (const accountId of names) {
    if (!ACCOUNT_ID_PATTERN.test(accountId)) continue
    await withAccountLock(accountId, async () => {
      await sweepStalePartials(accountId, now)
      await sweepUnconfirmedUploads(accountId, now)
    }).catch((error) => {
      console.warn('Sync upload sweep failed:', error?.code ?? 'unknown')
    })
  }
}
let partialSweeper = null
const startPartialSweeper = () => {
  if (partialSweeper) return
  partialSweeper = setInterval(() => { sweepAllStalePartials().catch(() => {}) }, 60 * 60 * 1000)
  partialSweeper.unref?.()
}

/**
 * The upload `uploadId` of this file, usable only by the device whose session created it. null when it is unknown,
 * another device's, or idle past its expiry (then it is deleted here).
 */
const openPartial = async (auth, fileId, uploadId, now = Date.now()) => {
  const meta = await readPartial(auth.account.id, uploadId)
  if (!meta || meta.fileId !== fileId) return null
  if (meta.deviceId && meta.deviceId !== auth.deviceId) return null
  if (now - await partialLastActive(auth.account.id, uploadId, meta) > PARTIAL_MAX_IDLE_MS) {
    await removePartial(auth.account.id, uploadId).catch(() => {})
    return null
  }
  return meta
}

/** SHA-256 of `size` bytes of `path` from `start`, read in slices (a chunk is never held whole). */
const regionSha256 = async (path, start, size) => {
  const handle = await fs.open(path, 'r')
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(64 * 1024)
  try {
    let done = 0
    while (done < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - done), start + done)
      if (!bytesRead) return null
      hash.update(buffer.subarray(0, bytesRead))
      done += bytesRead
    }
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

const partialDecision = async (accountId, table, meta) => {
  const size = Number(meta.size) || 0
  const current = table.entries.get(meta.fileId) ?? null
  const archivedSize = current?.deleted
    ? newestArchivedBytes(await listRevisionFiles(revisionsDirectory(accountId, meta.fileId)))
    : 0
  const base = Number(meta.base)
  const decision = evaluateSyncWrite({
    current,
    base: Number.isInteger(base) && base >= 0 ? base : -1,
    nextSize: size,
    blank: meta.blank === true || meta.blank === false ? meta.blank : null,
    clear: meta.clear === true,
    exact: meta.exact === true,
    archivedSize,
  })
  return { decision, current, size }
}

// An upload that will become a new note already holds that slot. Another
// partial of the same note does not take a second one.
const pendingNewFileCount = async (accountId, table, exceptFileId = '') => {
  const metas = await listPartialMetas(accountId)
  const ids = new Set()
  for (const meta of metas) {
    if (meta.fileId === exceptFileId) continue
    const { decision, current } = await partialDecision(accountId, table, meta)
    if (decision === 'accept' && (!current || current.deleted)) ids.add(meta.fileId)
  }
  return ids.size
}

const anotherFileFits = async (accountId, table, current, exceptFileId = '') => {
  if (current && !current.deleted) return true
  const liveFiles = [...table.entries.values()].filter((entry) => !entry.deleted).length
  const pending = await pendingNewFileCount(accountId, table, exceptFileId)
  return liveFiles + pending < fileCap(accountId)
}

const reservedPartialBytes = async (accountId, exceptUploadId = '') => {
  const table = await loadTable(accountId)
  const metas = await listPartialMetas(accountId)
  let reserved = 0
  for (const meta of metas) {
    if (meta.uploadId === exceptUploadId) continue
    const { decision, current, size } = await partialDecision(accountId, table, meta)
    // An accepted replace reserves only the bytes the finished upload still adds.
    // Space it would free by dropping an older copy stays reserved until the
    // upload finishes, because aborting it keeps that copy.
    const replaces = decision === 'accept' && current && !current.deleted
    if (!replaces) {
      reserved += size
      continue
    }
    const previousBytes = Number(current.size) || 0
    const historyDelta = current.sha256 !== meta.sha256
      ? await unarchivedBytes(accountId, meta.fileId, current, size)
      : 0
    const net = size - previousBytes + historyDelta
    if (net > 0) reserved += net
  }
  return reserved
}

const copyOnto = async (destination, source, start) => {
  // 'r+' does not create the file. A missing body.bin (a crashed create) is
  // opened with 'wx' so the next patch can still resume. Append mode would
  // ignore the write position.
  let output
  let created = false
  try {
    output = await fs.open(destination, 'r+')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    output = await fs.open(destination, 'wx', 0o600)
    created = true
  }
  const input = await fs.open(source, 'r')
  const buffer = Buffer.alloc(64 * 1024)
  try {
    await output.truncate(start)
    let position = start
    let readAt = 0
    while (true) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, readAt)
      if (!bytesRead) break
      let written = 0
      while (written < bytesRead) {
        const result = await output.write(buffer, written, bytesRead - written, position + written)
        if (!result.bytesWritten) fail(400, 'Die Datei kam unvollständig an.')
        written += result.bytesWritten
      }
      position += bytesRead
      readAt += bytesRead
    }
    await output.sync()
    // A recreated body.bin has to be linked before the client is told the
    // bytes were stored. The original create already synced this directory.
    if (created) await syncDirectory(dirname(destination))
  } finally {
    await input.close()
    await output.close()
  }
}

const publicUpload = (uploadId, meta) => {
  const created = Date.parse(meta.createdAt)
  const active = Date.parse(meta.activeAt ?? '')
  const last = Math.max(Number.isFinite(created) ? created : 0, Number.isFinite(active) ? active : 0)
  return {
    uploadId,
    fileId: meta.fileId,
    offset: Number(meta.received) || 0,
    size: Number(meta.size) || 0,
    chunkBytes: CHUNK_BYTES,
    maxChunkBytes: MAX_REQUEST_BYTES,
    ...(last ? { expiresAt: new Date(last + PARTIAL_MAX_IDLE_MS).toISOString() } : {}),
  }
}

const handleIntegrity = async (request, response, auth) => {
  const report = await inspectSyncAccount(syncRoot(), auth.account.id)
  sendJson(request, response, 200, report)
}

const handleCreateUpload = async (request, response, auth, fileId) => {
  const base = parseIfMatch(request)
  const metaHeader = parseMeta(request)
  const declaredSha = request.headers['x-fanotes-sha256']
  if (typeof declaredSha !== 'string' || !FILE_ID_PATTERN.test(declaredSha)) fail(400, 'Die Prüfsumme der Datei fehlt.')
  const payload = await readJsonBody(request)
  const size = Number(payload.size)
  if (!Number.isInteger(size) || size < 28) fail(400, 'Der verschlüsselte Inhalt ist zu kurz.')
  if (size > MAX_BLOB_BYTES) fail(413, 'Die Datei ist zu groß für den Sync.')
  const blank = headerFlag(request.headers['x-fanotes-blank'])
  const clear = request.headers['x-fanotes-clear'] === '1'
  const exact = exactBase(request)
  await withAccountLock(auth.account.id, async () => {
    const table = await loadTable(auth.account.id)
    await sweepStalePartials(auth.account.id)
    const existing = await listPartialMetas(auth.account.id)
    if (existing.length >= MAX_PARTIALS) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
    const reserved = await reservedPartialBytes(auth.account.id)
    const current = table.entries.get(fileId) ?? null
    const archivedSize = current?.deleted
      ? newestArchivedBytes(await listRevisionFiles(revisionsDirectory(auth.account.id, fileId)))
      : 0
    const decision = evaluateSyncWrite({ current, base, nextSize: size, blank, clear, exact, archivedSize })
    // A refused body stays beside the live note, so that note is not free space.
    // An accepted replace only reserves the archive bytes that are not kept yet.
    const replaces = decision === 'accept' && current && !current.deleted
    const previousBytes = replaces ? Number(current.size) || 0 : 0
    const historyDelta = replaces && current.sha256 !== declaredSha
      ? await unarchivedBytes(auth.account.id, fileId, current, size)
      : 0
    await requireRoom(auth.account, usageChange(table, reserved, { previousBytes, size, historyDelta }))
    // A refused upload is not stored, so it cannot reserve bytes the notes still need.
    if (decision === 'accept' && !await anotherFileFits(auth.account.id, table, current, fileId)) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
    const uploadId = randomBytes(16).toString('hex')
    const meta = {
      fileId,
      size,
      sha256: declaredSha,
      base,
      blank,
      clear,
      ...(exact ? { exact } : {}),
      meta: metaHeader,
      received: 0,
      deviceId: auth.deviceId,
      createdAt: nowIso(),
    }
    await writePartial(auth.account.id, uploadId, meta)
    await atomicWrite(safeJoin(partialDirectory(auth.account.id, uploadId), 'body.bin'), Buffer.alloc(0))
    sendJson(request, response, 201, publicUpload(uploadId, meta))
  })
}

const handleUploadStatus = async (request, response, auth, fileId, uploadId) => {
  const meta = await withAccountLock(auth.account.id, () => openPartial(auth, fileId, uploadId))
  if (!meta) fail(404, 'Dieser Upload ist nicht bekannt.')
  sendJson(request, response, 200, publicUpload(uploadId, meta))
}

// Drops only the partial. The live note and the revision archive stay.
const handleUploadAbort = async (request, response, auth, fileId, uploadId) => {
  await withAccountLock(auth.account.id, async () => {
    const meta = await openPartial(auth, fileId, uploadId)
    if (!meta) fail(404, 'Dieser Upload ist nicht bekannt.')
    await removePartial(auth.account.id, uploadId)
    sendEmpty(request, response, 204)
  })
}

const handleUploadPatch = async (request, response, auth, fileId, uploadId) => {
  const offsetHeader = request.headers['upload-offset']
  const offset = Number(offsetHeader)
  if (!Number.isInteger(offset) || offset < 0) fail(400, 'Der Upload setzt an der falschen Stelle fort.')
  const chunkSha = request.headers['x-fanotes-chunk-sha256']
  if (chunkSha !== undefined && (typeof chunkSha !== 'string' || !FILE_ID_PATTERN.test(chunkSha))) fail(400, 'Die Prüfsumme des Teilstücks ist ungültig.', { reason: 'chunk-hash' })
  // One chunk is one request: it must pass the proxy in front of the server (MAX_REQUEST_BYTES).
  const patch = await spoolUpload(safeJoin(accountDirectory(auth.account.id), 'incoming'), request, MAX_REQUEST_BYTES)
  try {
    if (chunkSha !== undefined && patch.sha256 !== chunkSha) fail(400, 'Das Teilstück kam beschädigt an. Bitte erneut senden.', { reason: 'chunk-hash' })
    await withAccountLock(auth.account.id, async () => {
      const meta = await openPartial(auth, fileId, uploadId)
      if (!meta) fail(404, 'Dieser Upload ist nicht bekannt.')
      const bodyPath = safeJoin(partialDirectory(auth.account.id, uploadId), 'body.bin')
      if (offset !== meta.received) {
        // A chunk sent again because its answer was lost: the same bytes are already stored there.
        const resent = patch.size > 0 && offset < meta.received && offset + patch.size <= meta.received
          && await regionSha256(bodyPath, offset, patch.size).catch(() => null) === patch.sha256
        if (resent) {
          sendJson(request, response, 200, publicUpload(uploadId, meta), { 'Upload-Offset': String(meta.received) })
          return
        }
        fail(409, 'Der Upload setzt an der falschen Stelle fort.', { offset: meta.received, size: meta.size, reason: 'offset' })
      }
      if (meta.received + patch.size > meta.size) fail(400, 'Die Datei ist zu groß für den Sync.')
      await copyOnto(bodyPath, patch.path, meta.received)
      meta.received += patch.size
      meta.activeAt = nowIso()
      await writePartial(auth.account.id, uploadId, meta)
      sendJson(request, response, 200, publicUpload(uploadId, meta), { 'Upload-Offset': String(meta.received) })
    })
  } finally {
    await fs.rm(patch.path, { force: true })
    // The patch spool was copied onto the partial. Dropping its name has to
    // be durable, or a crash brings that file back.
    await syncDirectory(dirname(patch.path))
  }
}

// The partial is already gone and the live blob is the uploaded body. Record
// the revision without copying that body onto the archive slot.
const finishRenamedUpload = async (request, response, auth, fileId, uploadId, base, metaHeader, declaredSha, blank, clear, exact) => {
  const table = await loadTable(auth.account.id)
  const current = table.entries.get(fileId) ?? null
  const blobPath = safeJoin(accountDirectory(auth.account.id), 'blobs', fileId)
  const stat = await fs.lstat(blobPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (!stat?.isFile()) fail(404, 'Dieser Upload ist nicht bekannt.')
  if (await hashFile(blobPath) !== declaredSha) fail(404, 'Dieser Upload ist nicht bekannt.')
  const archivedSize = current?.deleted
    ? newestArchivedBytes(await listRevisionFiles(revisionsDirectory(auth.account.id, fileId)))
    : 0
  const decision = decisionForHeldMeta(evaluateSyncWrite({ current, base, nextSize: stat.size, blank, clear, exact, archivedSize }), current, stat.size, declaredSha, blank, clear)
  if (decision === 'stale') return conflict(request, response, current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null })
  if (decision === 'guard') return guardRejected(request, response, current)
  if (current && !current.deleted && current.sha256 === declaredSha && Number(current.size) === stat.size) {
    // Same bytes are already the live note. A repeated complete keeps this
    // revision. New metadata still has to be stored: the rename can finish
    // before the log, and replacing this inode is not archived first.
    if (current.meta !== metaHeader) {
      const reserved = await reservedPartialBytes(auth.account.id)
      await requireRoom(auth.account, usageChange(table, reserved))
      const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: stat.size, sha256: declaredSha, meta: metaHeader, updatedAt: nowIso(), deviceId: auth.deviceId }
      await recordLiveBlob(auth.account.id, table, entry)
      sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision, uploadId }, { ETag: `"${entry.revision}"` })
      return
    }
    sendJson(request, response, 200, { revision: current.revision, tableRevision: table.revision, uploadId }, { ETag: `"${current.revision}"` })
    return
  }
  const previousBytes = current && !current.deleted ? Number(current.size) || 0 : 0
  // The archive copy was counted when the table was loaded. Adding it again
  // would reserve the previous note twice.
  const reserved = await reservedPartialBytes(auth.account.id)
  await requireRoom(auth.account, usageChange(table, reserved, { previousBytes, size: stat.size }))
  if (!await anotherFileFits(auth.account.id, table, current, fileId)) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
  const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: stat.size, sha256: declaredSha, meta: metaHeader, updatedAt: nowIso(), deviceId: auth.deviceId }
  await recordLiveBlob(auth.account.id, table, entry)
  sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision, uploadId }, { ETag: `"${entry.revision}"` })
}

const handleUploadComplete = async (request, response, auth, fileId, uploadId) => {
  const requestBase = parseIfMatch(request)
  const requestMeta = parseMeta(request)
  const declaredSha = request.headers['x-fanotes-sha256']
  if (typeof declaredSha !== 'string' || !FILE_ID_PATTERN.test(declaredSha)) fail(400, 'Die Prüfsumme der Datei fehlt.')
  const requestBlank = headerFlag(request.headers['x-fanotes-blank'])
  const requestClear = request.headers['x-fanotes-clear'] === '1'
  const requestExact = exactBase(request)
  await withAccountLock(auth.account.id, async () => {
    const stored = await readPartial(auth.account.id, uploadId)
    // Another device's upload is not this session's to commit.
    if (stored && stored.fileId === fileId && stored.deviceId && stored.deviceId !== auth.deviceId) fail(404, 'Dieser Upload ist nicht bekannt.')
    const meta = stored ? await openPartial(auth, fileId, uploadId) : null
    if (!meta) {
      await finishRenamedUpload(request, response, auth, fileId, uploadId, requestBase, requestMeta, declaredSha, requestBlank, requestClear, requestExact)
      return
    }
    if (meta.received !== meta.size) fail(409, 'Der Upload ist noch nicht vollständig.', { offset: meta.received, size: meta.size, reason: 'incomplete' })
    if (declaredSha !== meta.sha256) fail(400, 'Die Datei kam beschädigt an. Bitte erneut versuchen.')
    const bodyPath = safeJoin(partialDirectory(auth.account.id, uploadId), 'body.bin')
    const bodyStat = await fs.lstat(bodyPath).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    if (!bodyStat?.isFile()) {
      // The body was already renamed onto the live blob. Drop the partial
      // before the response so a retry cannot reserve its bytes again, then
      // record the revision from the live file.
      await removePartial(auth.account.id, uploadId)
      await finishRenamedUpload(request, response, auth, fileId, uploadId, requestBase, requestMeta, declaredSha, requestBlank, requestClear, requestExact)
      return
    }
    const actual = await hashFile(bodyPath)
    if (actual !== declaredSha) fail(400, 'Die Datei kam beschädigt an. Bitte erneut versuchen.')
    // The bytes were uploaded against the revision and flags stored with the
    // partial. A later complete cannot aim that body at a newer note.
    const openedBase = Number(meta.base)
    const base = Number.isInteger(openedBase) && openedBase >= 0 ? openedBase : requestBase
    const blank = meta.blank === true || meta.blank === false ? meta.blank : requestBlank
    const clear = meta.clear === true
    const exact = meta.exact === true || requestExact
    const table = await loadTable(auth.account.id)
    let current = table.entries.get(fileId)
    const settled = await settleDivergentLiveBlob(auth.account.id, table, fileId, current, {
      size: Number(meta.size) || 0,
      sha256: declaredSha,
      meta: requestMeta,
      deviceId: auth.deviceId,
    })
    if (settled?.matchesRequest) {
      await removePartial(auth.account.id, uploadId)
      sendJson(request, response, 200, { revision: settled.entry.revision, tableRevision: table.revision, uploadId }, { ETag: `"${settled.entry.revision}"` })
      return
    }
    if (settled?.preserved) return preservedConflict(request, response, fileId, current)
    if (settled?.entry) {
      // As in handlePutFile: a write from the revision the held body displaced replaces it.
      const held = table.entries.get(fileId)
      if (held !== settled.entry || await heldBaseRevision(auth.account.id, fileId, held) !== base) return conflict(request, response, settled.entry)
      current = held
    }
    const archivedSize = current?.deleted
      ? newestArchivedBytes(await listRevisionFiles(revisionsDirectory(auth.account.id, fileId)))
      : 0
    const judged = await heldAwareJudgement(auth.account.id, fileId, current, base)
    const decision = decisionForHeldMeta(evaluateSyncWrite({ current: judged.current ?? null, base: judged.base, nextSize: meta.size, blank, clear, exact, archivedSize }), current, Number(meta.size) || 0, declaredSha, blank, clear)
    if (decision === 'stale') return conflict(request, response, current ?? { id: fileId, revision: 0, deleted: true, updatedAt: null, deviceId: null })
    if (decision === 'guard') {
      // The live blob stays. Drop the partial only after the rejected body is
      // in quarantine, so a failed move can be retried.
      // Without room for it the body goes with its partial: the refusal is the same, and the device still has its note.
      const room = await quarantineHasRoom(auth.account, table, fileId, base, Number(meta.size) || 0, uploadId)
      const kept = room && await moveToQuarantine(auth.account.id, fileId, base, bodyPath)
      if (kept || !room) await removePartial(auth.account.id, uploadId)
      return guardRejected(request, response, current)
    }
    const previousBytes = current && !current.deleted ? Number(current.size) || 0 : 0
    const historyDelta = current && !current.deleted && current.sha256 !== declaredSha
      ? await unarchivedBytes(auth.account.id, fileId, current, Number(meta.size) || 0)
      : 0
    const reserved = await reservedPartialBytes(auth.account.id, uploadId)
    await requireRoom(auth.account, usageChange(table, reserved, { previousBytes, size: Number(meta.size) || 0, historyDelta }))
    if (!await anotherFileFits(auth.account.id, table, current ?? null, fileId)) fail(507, 'Dieses Konto hat die maximale Anzahl an Dateien erreicht.', { reason: 'files' })
    if (current && !current.deleted && current.sha256 !== declaredSha) {
      table.historyBytes = (table.historyBytes || 0) + await retainPreviousBlob(auth.account.id, fileId, current, meta.size, false)
    }
    const blobDirectory = safeJoin(accountDirectory(auth.account.id), 'blobs')
    const blobPath = safeJoin(blobDirectory, fileId)
    if (!await liveBlobMatches(auth.account.id, fileId, current, Number(meta.size) || 0, declaredSha)) {
      await ensureBlobDirectory(auth.account.id)
      await placeDurable(bodyPath, blobPath)
      await syncDirectory(blobDirectory)
      await fs.rm(bodyPath, { force: true })
      // The partial name has to be gone too. A crash must not bring that file
      // back as a second link to this note.
      await syncDirectory(dirname(bodyPath))
    }
    await removePartial(auth.account.id, uploadId)
    const entry = { id: fileId, revision: table.revision + 1, deleted: false, size: meta.size, sha256: declaredSha, meta: requestMeta, updatedAt: nowIso(), deviceId: auth.deviceId }
    await appendChange(auth.account.id, table, entry)
    sendJson(request, response, 200, { revision: entry.revision, tableRevision: table.revision, uploadId }, { ETag: `"${entry.revision}"` })
  })
}

// ── Router ──────────────────────────────────────────────────────────────────

export const authenticateSyncRequest = (request) => authenticate(request)

export const loadSyncAccountByEmail = async (email) => {
  try {
    return await loadAccountByEmail(normalizeEmail(email))
  } catch {
    return null
  }
}

/** True when `authKey` is the account's current authentication key. Never throws. */
/** Re-read the account under its lock and run `task` only if `authKey` is still current. */
export const withVerifiedSyncAuth = async (accountId, authKey, task) => withAccountLock(accountId, async () => {
  const account = await loadAccountById(accountId)
  if (!account || !await accountAcceptsAuthKey(account, authKey)) return { ok: false }
  return { ok: true, value: await task(account) }
})

/** The /prelogin answer for an e-mail (a stable fake one for unknown addresses), or null when the address is invalid. */
export const syncPreloginKdf = async (email) => {
  let normalized
  try { normalized = normalizeEmail(email) } catch { return null }
  return preloginKdf({ kind: 'email', value: normalized })
}

/** `authStamp` is stored when the key was renewed with `keepSessions`: it stays what it was before. */
const authStampOf = (account) => account.authStamp || sha256(`kanti-web:${account.auth.salt}:${account.auth.hash}`)

/**
 * A fingerprint of the account's authentication, or '' when the account is gone.
 * Sessions outside the sync API (the Kanti+ web app) keep it and end when it changes, the same way
 * a password change signs every other sync session out.
 */
export const syncAuthStamp = async (accountId) => {
  const account = await loadAccountById(String(accountId || ''))
  if (!account?.auth?.hash) return ''
  return authStampOf(account)
}

export const accountAcceptsAuthKey = async (account, authKey) => {
  let key
  try { key = parseAuthKey(authKey) } catch { return false }
  if (!account?.auth?.hash || !account?.auth?.salt) return false
  try {
    const expected = Buffer.from(account.auth.hash, 'base64')
    const actual = await scryptHash(key, Buffer.from(account.auth.salt, 'base64'))
    if (expected.length !== actual.length) return false
    return safeEqual(expected, actual)
  } catch {
    return false
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/u
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,40}$/u
const SAFE_METHOD = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** Path only, with file, upload, and device ids replaced. No query string. */
export const syncRouteTemplate = (route) => {
  const path = String(route || '/').split('?')[0].split('#')[0]
  const templated = path
    .replace(/^\/shares\/[a-f0-9]{32}/iu, '/shares/:shareId')
    .replace(/^\/blocks\/.*$/u, '/blocks/:name')
    .replace(/[a-f0-9]{64}/giu, ':id')
    .replace(/[a-f0-9]{32}/giu, ':uploadId')
    .replace(/[a-f0-9]{24}/giu, ':deviceId')
  const safe = templated.replace(/[^A-Za-z0-9._:/-]/gu, '_').slice(0, 160)
  return safe.startsWith('/') ? safe : `/${safe}`
}

/** A client id is kept only when it cannot be a token, cookie, or metadata value. */
export const syncRequestId = (request) => {
  const incoming = request.headers['x-request-id']
  const hidden = [
    request.headers.authorization,
    request.headers.cookie,
    request.headers['x-fanotes-meta'],
    request.headers['x-fanotes-account'],
  ].filter((value) => typeof value === 'string').join('\n')
  if (typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) && !hidden.includes(incoming)) return incoming
  return randomBytes(16).toString('hex')
}

export const syncFailureCode = (error) => (SAFE_ERROR_CODE.test(error?.code) ? error.code : 'INTERNAL')

/** Why a request was refused, for the log: only these words. */
const REFUSAL_REASONS = new Set(['quota', 'server-full', 'files', 'guard', 'stale', 'chunk-hash', 'offset', 'incomplete', 'client-header', 'format'])

export const handleSyncRequest = async (request, response, url) => {
  if (url.pathname !== API_PREFIX && !url.pathname.startsWith(`${API_PREFIX}/`)) return false
  const route = url.pathname.slice(API_PREFIX.length).replace(/\/+$/u, '') || '/'
  const method = request.method || 'GET'
  const requestId = syncRequestId(request)
  request.syncRequestId = requestId
  const started = process.hrtime.bigint()
  let logged = false
  let accountId = ''
  let failureCode = ''
  // One JSON line per sync request. The object is built from fixed fields so a
  // note, token, cookie, email, or metadata value cannot fall into the log.
  const logRequest = () => {
    if (logged) return
    logged = true
    const status = Number(response.statusCode) || 0
    const durationMs = Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10)
    const entry = {
      time: new Date().toISOString(),
      level: failureCode ? 'error' : 'info',
      msg: 'sync',
      requestId,
      method: SAFE_METHOD.has(method) ? method : 'OTHER',
      route: syncRouteTemplate(route),
      status,
      durationMs,
    }
    if (/^[a-f0-9]{32}$/u.test(accountId)) entry.account = accountId
    if (failureCode) entry.code = failureCode
    const refused = status === 409 && entry.account ? request.syncConflict : null
    if (refused) {
      entry.fileKey = syncConflictFileKey(entry.account, refused.fileId)
      entry.reason = refused.reason
      if (refused.base !== null) entry.base = refused.base
      if (refused.current !== null) entry.current = refused.current
      if (refused.deleted) entry.deleted = true
    } else if (status >= 400 && REFUSAL_REASONS.has(request.syncRefusal)) {
      entry.reason = request.syncRefusal
    }
    const line = JSON.stringify(entry)
    if (entry.level === 'error') console.error(line)
    else console.log(line)
    if (refused) {
      const count = countConflict(entry.account, entry.fileKey)
      if (count) {
        console.warn(JSON.stringify({
          time: entry.time,
          level: 'warn',
          msg: 'sync-conflict-repeat',
          account: entry.account,
          fileKey: entry.fileKey,
          route: entry.route,
          count,
          windowMinutes: CONFLICT_WINDOW_MS / 60_000,
          reason: refused.reason,
          ...(refused.base !== null ? { base: refused.base } : {}),
          ...(refused.current !== null ? { current: refused.current } : {}),
        }))
      }
    }
  }
  // 'close' can run before writeHead, while statusCode is still the default 200.
  response.on('finish', logRequest)
  startPartialSweeper()
  try {
    if (method === 'OPTIONS') {
      sendEmpty(request, response, 204)
      return true
    }
    request.fanoteClient = parseRequestClient(request)
    if (route === '/limits' && method === 'GET') { await handleLimits(request, response); return true }
    if (route === '/prelogin' && method === 'POST') { await handlePrelogin(request, response); return true }
    if (route === '/register' && method === 'POST') { await handleRegister(request, response); return true }
    if (route === '/login' && method === 'POST') { await handleLogin(request, response); return true }

    const auth = await authenticate(request)
    accountId = auth.account.id
    rateLimit(`sync:account:${auth.account.id}`, 1200, 60 * 1000)
    await touchSession(auth.account, auth.tokenHash)
    await recordDeviceClient(auth, request.fanoteClient)
    if (route === '/changes' || route === '/deleted' || route.startsWith('/files/')) requireFanoteClient(request, auth)

    if (route === '/account' && method === 'GET') { await handleAccount(request, response, auth); return true }
    if (route === '/formats/fanote' && method === 'GET') { await handleFanoteState(request, response, auth); return true }
    if (route === '/formats/fanote/request' && method === 'POST') { await handleFanoteAction(request, response, auth, 'request'); return true }
    if (route === '/formats/fanote/claim' && method === 'POST') { await handleFanoteAction(request, response, auth, 'claim'); return true }
    if (route === '/formats/fanote/heartbeat' && method === 'POST') { await handleFanoteAction(request, response, auth, 'heartbeat'); return true }
    if (route === '/formats/fanote/progress' && method === 'POST') { await handleFanoteAction(request, response, auth, 'progress'); return true }
    if (route === '/formats/fanote/release' && method === 'POST') { await handleFanoteAction(request, response, auth, 'release'); return true }
    if (route === '/formats/fanote/done' && method === 'POST') { await handleFanoteAction(request, response, auth, 'done'); return true }
    if (route === '/formats/fanote/abort' && method === 'POST') { await handleFanoteAction(request, response, auth, 'abort'); return true }
    if (route === '/formats/fanote/revert' && method === 'POST') { await handleFanoteAction(request, response, auth, 'revert'); return true }
    if (route === '/username' && method === 'POST') { await handleSetUsername(request, response, auth); return true }
    if (route === '/email' && method === 'POST') { await handleSetEmail(request, response, auth); return true }
    if (route === '/userkey' && method === 'POST') { await handleSetUserKey(request, response, auth); return true }
    if (route === '/events' || route.startsWith('/shares') || route.startsWith('/users/') || route.startsWith('/blocks')) {
      await handleUserShareRoute({
        request, response, route, method, url, auth,
        deps: {
          fail,
          rateLimit,
          readJsonBody,
          sendJson: (status, body, extra) => sendJson(request, response, status, body, extra),
          baseHeaders: () => baseHeaders(request),
          loadAccountById,
          vaultRevision: async (accountId) => (await loadTable(accountId)).revision,
          // A leading "@" is how people write a name; it is not part of it.
          loadAccountByUsername: async (name) => { try { return await loadAccountByUsername(parseUsername(String(name ?? '').trim().replace(/^@+/u, ''), { allowReserved: true }).key) } catch { return null } },
          syncRoot,
          safeJoin,
          atomicWrite,
        },
      })
      return true
    }
    if (route === '/account' && method === 'DELETE') { await handleDeleteAccount(request, response, auth); return true }
    if (route === '/logout' && method === 'POST') { await handleLogout(request, response, auth); return true }
    if (route === '/password' && method === 'POST') { await handlePassword(request, response, auth); return true }
    if (route === '/changes' && method === 'GET') { await handleChanges(request, response, auth, url); return true }
    if (route === '/integrity' && method === 'GET') { await handleIntegrity(request, response, auth); return true }
    const deviceMatch = /^\/devices\/([a-f0-9]{24})$/u.exec(route)
    if (deviceMatch && method === 'DELETE') { await handleRemoveDevice(request, response, auth, deviceMatch[1]); return true }
    if (route === '/deleted' && method === 'GET') { await handleListDeleted(request, response, auth); return true }
    const revisionsMatch = /^\/files\/([a-f0-9]{64})\/revisions$/u.exec(route)
    if (revisionsMatch && method === 'GET') {
      await handleListRevisions(request, response, auth, parseFileId(revisionsMatch[1]))
      return true
    }
    if (revisionsMatch && method === 'DELETE') {
      await handlePurgeDeleted(request, response, auth, parseFileId(revisionsMatch[1]))
      return true
    }
    const restoreMatch = /^\/files\/([a-f0-9]{64})\/restore$/u.exec(route)
    if (restoreMatch && method === 'POST') {
      await handleRestoreFile(request, response, auth, parseFileId(restoreMatch[1]))
      return true
    }
    const uploadComplete = /^\/files\/([a-f0-9]{64})\/uploads\/([a-f0-9]{32})\/complete$/u.exec(route)
    if (uploadComplete && method === 'POST') {
      await handleUploadComplete(request, response, auth, parseFileId(uploadComplete[1]), uploadComplete[2])
      return true
    }
    const uploadOne = /^\/files\/([a-f0-9]{64})\/uploads\/([a-f0-9]{32})$/u.exec(route)
    if (uploadOne && method === 'GET') {
      await handleUploadStatus(request, response, auth, parseFileId(uploadOne[1]), uploadOne[2])
      return true
    }
    if (uploadOne && method === 'PATCH') {
      await handleUploadPatch(request, response, auth, parseFileId(uploadOne[1]), uploadOne[2])
      return true
    }
    if (uploadOne && method === 'DELETE') {
      await handleUploadAbort(request, response, auth, parseFileId(uploadOne[1]), uploadOne[2])
      return true
    }
    const uploadCreate = /^\/files\/([a-f0-9]{64})\/uploads$/u.exec(route)
    if (uploadCreate && method === 'POST') {
      await handleCreateUpload(request, response, auth, parseFileId(uploadCreate[1]))
      return true
    }
    const fileMatch = /^\/files\/([a-f0-9]{64})$/u.exec(route)
    if (fileMatch) {
      const fileId = parseFileId(fileMatch[1])
      if (method === 'GET' || method === 'HEAD') { await handleGetFile(request, response, auth, fileId); return true }
      if (method === 'PUT') { await handlePutFile(request, response, auth, fileId); return true }
      if (method === 'DELETE') { await handleDeleteFile(request, response, auth, fileId); return true }
    }
    fail(404, 'Diesen Sync-Endpunkt gibt es nicht.')
  } catch (error) {
    if (response.headersSent || response.writableEnded) {
      // The client already has this response. A cleanup error must not start a second one.
      return true
    }
    if (error instanceof SyncApiError) {
      request.syncRefusal = error.extra?.reason
      const extraHeaders = error.status === 429 && error.extra?.retryAfter ? { 'Retry-After': String(error.extra.retryAfter) } : error.status === 426 ? { 'X-FaNotes-Rejected': 'format' } : {}
      sendJson(request, response, error.status, { error: error.publicMessage, ...error.extra }, extraHeaders)
    } else {
      failureCode = syncFailureCode(error)
      sendJson(request, response, 500, { error: 'Der Sync-Server hat einen internen Fehler.' })
    }
  }
  return true
}

export const syncLimits = Object.freeze({ maxBlobBytes: MAX_BLOB_BYTES, quotaBytes: QUOTA_BYTES, maxFiles: MAX_FILES, sessionTtlMs: SESSION_TTL_MS, minKdfIterations: MIN_KDF_ITERATIONS })
