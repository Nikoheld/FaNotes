// Schulnetz link for one Kanti+ identity. That identity is either a FaNotes
// account or a lightweight anonymous device account (no email, no password).
// The refresh token is sealed with AES-256-GCM and only the single poller
// calls token.php. Devices receive the normalised snapshot and change list,
// never the token.

import { AsyncLocalStorage } from 'node:async_hooks'
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { authenticateSyncRequest, syncAccountExists, syncAuthStamp } from './sync-api.mjs'
import { writeFileAtomic } from './atomic-file.mjs'
import { credentialOr } from './credentials.mjs'
import { CLASS_CODE, isAksaBase } from './class-timetables.mjs'
import { createCommute } from './commute.mjs'
import { localizeSchulnetzPayload, schulnetzLanguage } from './i18n.mjs'
import { GRADE_PARSER_VERSION, keepServerTermine, unreleasedOf, cleanUnreleasedList, isUnreleasedChange, ownExams, SNAPSHOT_BODY_LIMIT, decodeRequestJson, gradeDiffBase, keepServerLessons, uploadDiffBase, legacySnapshotView, TIMETABLE_WEEKS_HEADER, GRADES_HEADER, updateGradeHistory, ABSENCES_HEADER, ABSENCE_PARSER_VERSION, POLL_SCHOOL_DEFAULT_MS, POLL_SPACING_MS, GRADE_SLA_MS, createPollScheduler, tagErrorStage, latencyPercentile, describePollError, FETCH_TIMEOUT_MS, TRANSIENT_HTTP, retryBackoffMs, keepAbsenceRead, legacyAbsenceView, readAbsenceStatement, mergeRevealLedger, newGradeTargetIds, teacherAbsenceField, newerTeacherAbsences, tamSchoolRoot, changedGradeTracks, gradeTrackTargetIds, sealGradeTracks, sealAllGradeTracks, unsealedGradeTracks, keepGradeTracks, combineGradeHistories, mergeGradeHistories, recordSchoolGrades, appendGradeTracks, sameSchool, SCHOOL_HEADER, unrevealedGradeIds, webGradeHistoryView, signInRetryDue, healAskDue, READ_NOW_FRESH_MS, READ_NOW_CONCURRENCY, READ_NOW_WAIT_MS, createReadGate } from './schulnetz-logic.mjs'
import {
  alertAllowed,
  applyEventWindow,
  diffSnapshots,
  resolvedAlertSettings,
  prepareAgendaRead,
  isLesson,
  isExamLike,
  weekMondayKey,
  eventQueryWindow,
  hasFetchedWeeks,
  keepLoadedGrades,
  preserveExplicitZeroWeight,
  trustedGradeRead,
  parseWeekSpan,
  prepareGradeNotifications,
  settleGradeNotifications,
  isNotificationProbe,
  notificationProbeBatch,
  confirmedLessonStamps,
  probeDeviceKey,
  changeVisibleToDevice,
  stampWeeks,
  unseenChanges,
  normalizeSchoolBase,
  parseKontoauszug,
  parseKontoSaldo,
  kontoStatementRead,
  parseRawSnapshot,
  parseStartMessages,
  redactSecrets,
  schulnetzCallAllowed,
  cleanHiddenTypes,
  agendaPendingKept,
  agendaPendingWith,
  stripPhpSession,
  zurichToday,
  SESSION_LOST,
  SESSION_DOUBTFUL,
  SESSION_DOUBT_LIMIT,
  SIGN_IN_OUTAGE_MS,
  readFailure,
  forbiddenPagesNow,
  forbiddenPagesKept,
  GRADE_PAGES,
  pageRefusalsKept,
  pageRefused,
  icalShapeDue,
  parseStartExcuseDeadlines,
  withExcuseDeadlines,
} from './schulnetz-logic.mjs'
import { SCHOOL_QUICK_GAP_MS, SCHOOL_REQUEST_GAP_MS, establishWebSession, scrapeWithSession } from './schulnetz-web.mjs'
import { createPageCapture } from './schulnetz-capture.mjs'
import {
  claimPushKeys,
  pushAttemptsAllFailed,
  releasePushKeys,
  connectionRouteKey,
  deliverFcm,
  FCM_ACCOUNT_FILE,
  exchangeServiceAccount,
  fcmDataMessage,
  fcmKeepsForDays,
  fcmPriorityForChanges,
  pushKeyBytes,
  sealPushChanges,
  isValidFcmToken,
  readServiceAccount,
} from './fcm.mjs'
import { rateClientKey } from './rate-limit.mjs'
import { buildWebPushPayload } from './web-push-notice.mjs'
import { GENERIC_SERVER_ERROR } from './public-error.mjs'

const API_PREFIX = '/api/v1/schulnetz'
const MAX_BODY = 64 * 1024
/** One Schulnetz page. Larger than a semester list, small enough that a runaway reply cannot fill memory. */
export const SCHOOL_BODY_MAX = 8 * 1024 * 1024
const SCHOOL_FILES = ['link.json', 'snapshot.json', 'grade-history.json', 'notified-grades.json', 'changes.jsonl', 'notification-baseline.json', 'reveals.json', 'monitor.json', 'pushed-notices.json']
const GUEST_LIMIT = 30
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const REFERER = 'https://schulnetz.web.app/'
const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  grades: true,
  gradeNew: true,
  gradeChanged: true,
  timetable: true,
  lessonCancelled: true,
  lessonChanged: true,
  exams: true,
  examNew: true,
  examMoved: true,
  examCancelled: true,
  examRoom: true,
  absences: true,
  events: true,
  appointmentNew: true,
  messageNew: true,
  deadlines: true,
  commute: true,
  commuteDelay: true,
  commuteCancelled: true,
  commuteLessonEnd: true,
  guessGrades: false,
})
// The server keeps a web sign-in until Microsoft or Schulnetz ends it, the user disconnects, or the account is deleted.
// It has no deadline of its own: when the sign-in does end, the phone is told once (alertReauthOnce / 'reauth').
const SSO_HOSTS = new Set(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com', 'login.windows.net'])
const SSO_COOKIE_NAMES = new Set(['ESTSAUTH', 'ESTSAUTHPERSISTENT', 'ESTSAUTHLIGHT', 'SignInStateCookie', 'x-ms-RefreshTokenCredential'])
const LINK_LIMIT = 5
const WEB_PAIR_LIMIT = 30
// Pendelstrecken: app open, widget refresh and stop search together, per account and window.
const COMMUTE_LIMIT = 240
const SNAPSHOT_LIMIT = 60
const PUSH_TEST_LIMIT = 5
const LIMIT_WINDOW_MS = 60 * 60 * 1000
/** Pull-to-refresh reads per connection and hour (each also needs READ_NOW_FRESH_MS since the last read). */
const READ_NOW_LIMIT = 30

const readKeyMaterial = () => {
  const inline = process.env.FANOTES_SCHULNETZ_TOKEN_KEY
  if (inline && inline.trim()) return decodeKey(inline.trim())
  return null
}

const decodeKey = (text) => {
  if (/^[a-f0-9]{64}$/iu.test(text)) return Buffer.from(text, 'hex')
  const decoded = Buffer.from(text, 'base64')
  if (decoded.length === 32) return decoded
  return null
}

const loadKeyFile = async (file) => {
  try {
    const text = (await fs.readFile(file, 'utf8')).trim()
    return decodeKey(text)
  } catch {
    return null
  }
}

export const sealToken = (key, plain) => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

export const openToken = (key, sealed) => {
  if (!sealed || sealed.v !== 1 || !key) return ''
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')
}

/** The absence fields of a snapshot, for copying a kept statement. */
const absenceFields = (snapshot) => ({
  absences: snapshot?.absences || [],
  absenceQuota: snapshot?.absenceQuota ?? null,
  absenceRemaining: snapshot?.absenceRemaining ?? null,
  absenceParser: Number(snapshot?.absenceParser) || 0,
})

const fail = (status, message) => {
  const error = new Error('schulnetz')
  error.status = status
  error.publicMessage = message
  throw error
}
// The response is sent by the caller. The request is closed after that, so the rest of the body is not read.
const failLarge = (request, message) => {
  const error = new Error('schulnetz')
  error.status = 413
  error.publicMessage = message
  error.releaseRequest = request
  throw error
}

const keptSsoHeader = (value) => String(value || '')
  .split(';')
  .map((part) => part.trim())
  .filter((part) => SSO_COOKIE_NAMES.has(part.slice(0, part.indexOf('='))))
  .join('; ')

/**
 * The stored Microsoft cookies with the values Microsoft set again during [jar]'s sign-in, or null when nothing changed.
 * Only the kept login cookie names on the Microsoft hosts are taken; an emptied cookie keeps its old value.
 */
export const renewedSsoCookies = (stored, jar) => {
  const next = { ...(stored || {}) }
  let changed = false
  let bytes = 0
  for (const host of SSO_HOSTS) {
    const fresh = keptSsoHeader(jar?.[host])
    if (!fresh) { bytes += String(next[host] || '').length; continue }
    const merged = new Map(String(next[host] || '').split(';').map((part) => part.trim()).filter(Boolean).map((part) => [part.slice(0, part.indexOf('=')), part]))
    for (const part of fresh.split(';').map((item) => item.trim()).filter(Boolean)) {
      const cut = part.indexOf('=')
      if (cut <= 0 || !part.slice(cut + 1)) continue
      if (merged.get(part.slice(0, cut)) !== part) { merged.set(part.slice(0, cut), part); changed = true }
    }
    next[host] = [...merged.values()].join('; ')
    bytes += next[host].length
  }
  // The same cap a sign-in from the phone has.
  if (!changed || bytes > 16_000) return null
  return next
}

/**
 * What goes with a deleted FaNotes account outside the sync data: the public profile, everything Kanti+
 * stores for it (a kept grade history too) and its browser sessions. Every step runs, also after one
 * failed; the failures are reported together.
 */
export const accountDeletionHook = ({ removeProfile, schulnetz, webStore }) => async (accountId) => {
  const failed = []
  for (const step of [removeProfile, schulnetz.forgetAccount, webStore.forgetAccount]) {
    try { await step(accountId) } catch (error) { failed.push(error) }
  }
  if (failed.length) throw new AggregateError(failed, 'account deletion incomplete')
}

const changeLogs = new Map()

/**
 * Read, change and replace one change log. Overlapping updates for the same file wait, and the
 * replacement is one rename, so a slower update cannot drop a line the earlier one just added.
 * A mutate result of null leaves the file alone. An empty list removes it.
 */
export const updateChangeLog = (file, mutate) => {
  const previous = changeLogs.get(file) || Promise.resolve()
  const run = previous.then(() => replaceChangeLog(file, mutate), () => replaceChangeLog(file, mutate))
  const tail = run.then(() => undefined, () => undefined)
  changeLogs.set(file, tail)
  tail.then(() => { if (changeLogs.get(file) === tail) changeLogs.delete(file) })
  return run
}

const replaceChangeLog = async (file, mutate) => {
  let existing = []
  let missing = false
  try {
    existing = (await fs.readFile(file, 'utf8')).split('\n').filter((line) => line.length > 0)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    missing = true
  }
  const next = await mutate(existing, { missing })
  if (!next) return
  if (!next.length) {
    await fs.rm(file, { force: true })
    return
  }
  await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFileAtomic(file, `${next.join('\n')}\n`)
}

export const createSchulnetzRuntime = (options = {}) => {
  const root = resolve(options.root || process.env.FANOTES_SCHULNETZ_DIR || '/var/lib/fanotes-schulnetz')
  // Kanti+ im Browser (kanti-web-api.mjs): pairing codes and browser sessions. Optional.
  const web = options.web || null
  // Class and room timetables from the school's PDF (class-timetables.mjs). Optional.
  const timetables = options.timetables || null
  const rawFetch = options.fetch || globalThis.fetch
  const fetchImpl = async (url, init) => {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    try {
      return await rawFetch(url, { ...init, signal })
    } catch (error) {
      throw tagErrorStage('fetch', error)
    }
  }
  const pause = (ms) => new Promise((resolvePause) => setTimeout(resolvePause, ms))
  // Requests of one web read start at least this far apart: a background full read under one per second, a grade
  // check or a read someone waits for a little closer. A runtime with an injected fetch (tests) does not wait
  // unless it asks to.
  const gapOption = (value, fallback) => Math.max(0, Number(value ?? (options.fetch ? 0 : fallback)) || 0)
  const requestGapMs = gapOption(options.requestGapMs, SCHOOL_REQUEST_GAP_MS)
  const quickGapMs = gapOption(options.quickGapMs, SCHOOL_QUICK_GAP_MS)
  const now = options.now || (() => new Date())
  const log = options.log || ((level, message) => {
    console.log(`${now().toISOString()} schulnetz ${level} ${redactSecrets(message)}`)
  })
  // Anonymized shapes of pages that broke a read (schulnetz-capture.mjs). Watches the reads below, sends nothing.
  const pageCapture = options.pageCapture || createPageCapture({ root, log, now })
  let keyPromise = null
  const key = async () => {
    if (options.key) return options.key
    if (!keyPromise) {
      keyPromise = (async () => {
        const inline = readKeyMaterial()
        if (inline) return inline
        const file = options.keyFile || process.env.FANOTES_SCHULNETZ_TOKEN_KEY_FILE || credentialOr('schulnetz-token', '/etc/fanotes/schulnetz-token.key')
        return loadKeyFile(file)
      })()
    }
    return keyPromise
  }

  const accountDir = (accountId) => {
    if (!/^[a-f0-9]{32}$/u.test(accountId)) fail(400, 'Ungültiges Konto.')
    const dir = resolve(root, 'accounts', accountId)
    if (dir !== resolve(root, 'accounts', accountId) || !dir.startsWith(`${resolve(root, 'accounts')}${sep}`)) fail(400, 'Ungültiges Konto.')
    return dir
  }

  const readJson = async (file) => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (error) {
      // A missing or broken file is absent. Any other read error must not look the same, or a later write replaces the account file.
      if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
      throw error
    }
  }

  const writeJson = async (file, value) => {
    await fs.mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 })
    await writeFileAtomic(file, JSON.stringify(value))
  }

  /** True when a snapshot's lists, week maps and times are the known shape, the one the reader accepts. */
  const snapshotShapeKnown = (stored) => {
    const lists = ['grades', 'events', 'exams', 'absences', 'homework', 'messages', 'vacations', 'konto', 'startMessages']
    // Start-page lines are text. The other lists are records; a string there is dropped on the next upload.
    const records = ['grades', 'events', 'exams', 'absences', 'homework', 'messages', 'vacations', 'konto']
    const maps = ['weekFetched', 'weekRead', 'examWeekFetched']
    const plain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
    const rowsKnown = (list) => list.every(plain)
    const lessonWeekKnown = (event) => !isLesson(event) || Boolean(weekMondayKey(event.start))
    const stampKnown = (map) => Object.entries(map).every(([key, stamp]) => typeof key === 'string' && key && typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)))
    const timeKnown = (value) => value == null || value === '' || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
    const dayKnown = (value) => value == null || value === '' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
    const readTimeKnown = stored.fetchedAt == null || (typeof stored.fetchedAt === 'string' && stored.fetchedAt !== '' && Number.isFinite(Date.parse(stored.fetchedAt)))
    const timesKnown = ['lessonsFetchedAt', 'gradesFetchedAt', 'icalFetchedAt', 'termineFetchedAt'].every((name) => timeKnown(stored[name]))
    const spansKnown = ['weekSpanStart', 'weekSpanEnd'].every((name) => dayKnown(stored[name]))
    const saldoKnown = stored.kontoSaldo == null || typeof stored.kontoSaldo === 'string'
    const versionKnown = (value) => value == null || value === '' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && Number.isFinite(Number(value)))
    const parsersKnown = ['absenceParser', 'gradeParser'].every((name) => versionKnown(stored[name]))
    // A saved row that is not a record must not be dropped, or the next upload replaces the snapshot.
    // A saved lesson with no week must not be dropped, or the next upload keeps the dated lessons and replaces the snapshot.
    // A saved week stamp that is not a time must not look unread, or the next read fetches that week again.
    // A saved read time or week span that is not a time must not look unread, or the next read uses the near window again.
    // A saved balance that is not text must not look blank, or the next read stores an empty balance.
    // A saved parser version that is not a version must not look old, or the next upload replaces the statement or hides grade news.
    return plain(stored) && readTimeKnown && timesKnown && spansKnown && saldoKnown && parsersKnown && lists.every((name) => stored[name] == null || Array.isArray(stored[name])) && records.every((name) => stored[name] == null || rowsKnown(stored[name])) && (stored.unreleasedGrades == null || (Array.isArray(stored.unreleasedGrades) && stored.unreleasedGrades.every(plain))) && (stored.events == null || stored.events.every(lessonWeekKnown)) && maps.every((name) => stored[name] == null || (plain(stored[name]) && stampKnown(stored[name])))
  }

  const readSnapshotFile = async (accountId) => {
    const stored = await readJson(resolve(accountDir(accountId), 'snapshot.json'))
    // A missing or broken file can start again. A file that is there but whose saved lists or week maps are not the known shape must not look empty, or the next save replaces them.
    if (stored == null) return null
    const known = snapshotShapeKnown(stored)
    if (!known) throw Object.assign(new Error('snapshot'), { code: 'EBADMSG' })
    return stored
  }

  const stripLegacyPush = (link) => {
    if (!link || typeof link !== 'object') return link
    delete link.topic
    delete link.pushEndpoints
    return link
  }

  const plainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
  const readLink = async (accountId) => {
    const file = resolve(accountDir(accountId), 'link.json')
    const link = await readJson(file)
    // A missing or broken file can start again. A file that is there but not this link, including a push token that is not a token, must not look connected, or the next link drops that token and the next upload replaces the snapshot.
    if (link == null) return null
    const timeKnown = (value) => value == null || value === '' || (typeof value === 'string' && Number.isFinite(Date.parse(value)))
    const sealKnown = (value) => value == null || value === '' || (plainObject(value) && value.v === 1 && typeof value.iv === 'string' && typeof value.tag === 'string' && typeof value.data === 'string')
    const modeKnown = (value) => value == null || value === '' || value === 'web' || value === 'rest' || value === 'device'
    const deviceKnown = (value) => value == null || value === '' || (typeof value === 'string' && /^[a-f0-9]{24}$/u.test(value))
    const baseKnown = (link) => link.baseUrl == null || link.baseUrl === '' || (link.mode === 'device' ? typeof link.baseUrl === 'string' : typeof normalizeSchoolBase(link.baseUrl) === 'string')
    const flagKnown = (value) => value == null || value === '' || typeof value === 'boolean'
    const known = plainObject(link)
      && (link.fcmTokens == null || (Array.isArray(link.fcmTokens) && link.fcmTokens.every(isValidFcmToken)))
      && (link.pushKeys == null || plainObject(link.pushKeys))
      && (link.settings == null || plainObject(link.settings))
      // A saved revision that is not a count must not look new, or the next upload replaces the count.
      && (link.revision == null || (typeof link.revision === 'number' && Number.isFinite(link.revision)))
      // A saved sign-in time that is not a time must not look expired, or the next poll deletes the session.
      && timeKnown(link.cookiesSavedAt) && timeKnown(link.accessExpiresAt)
      // A saved sign-in that is not a sealed token must not look signed out, or the next poll drops the session.
      && sealKnown(link.refresh) && sealKnown(link.access) && sealKnown(link.sso) && sealKnown(link.serverSession)
      // A saved mode that is not a mode must not look like a token sign-in, or the next poll marks the account signed out.
      && modeKnown(link.mode)
      // A saved device id that is not an id must not be sent, or the next poll marks the account signed out.
      && deviceKnown(link.deviceId)
      // A saved school address that is not an allowed address must not be opened, or the next poll drops the session.
      && baseKnown(link)
      // A saved sign-in flag that is not a flag must not look set, or the next poll stays silent or sends another sign-in push.
      && flagKnown(link.needsReauth) && flagKnown(link.loginPushSent) && flagKnown(link.expirySoonPushSent)
    if (!known) throw Object.assign(new Error('link'), { code: 'EBADMSG' })
    if (link.topic != null || link.pushEndpoints != null) {
      stripLegacyPush(link)
      await writeJson(file, link)
    }
    return link
  }
  const saveLink = async (accountId, link) => writeJson(resolve(accountDir(accountId), 'link.json'), stripLegacyPush(link))

  // An age beyond this says nothing more: it also keeps the arithmetic a date.
  const MAX_ACTION_AGE_S = 10 * 365 * 86_400
  /**
   * When the user did something, from how many seconds ago the app says it was; null when it does not say. An age
   * needs no right clock on the phone.
   */
  const actionTime = (age) => {
    const text = String(age ?? '')
    const seconds = text.trim() ? Number(text) : Number.NaN
    if (!Number.isFinite(seconds) || seconds < 0) return null
    return now().getTime() - Math.min(seconds, MAX_ACTION_AGE_S) * 1000
  }
  /** The user's last sign-in of a link; a link of an older server only says when its cookies came. */
  const signedInTime = (link) => Date.parse(link?.signedInAt || link?.cookiesSavedAt || '') || 0

  // When the user last disconnected the school of a FaNotes account, and how far the change feed had counted. Nothing
  // about the school. It lies next to the account folders, so a disconnect still leaves none behind.
  const disconnectPath = (accountId) => {
    accountDir(accountId) // refuses anything that is not an account id
    return resolve(root, 'disconnects', `${accountId}.json`)
  }
  /** A note that is missing, damaged or unreadable says nothing: no disconnect is known, and no request fails over it. */
  const disconnectedTime = async (accountId) => {
    const file = disconnectPath(accountId)
    try {
      const at = (await readJson(file))?.at
      return typeof at === 'string' ? Date.parse(at) || 0 : 0
    } catch (error) {
      log('warn', `Trennzeitpunkt nicht lesbar (${error?.code || 'error'})`)
      return 0
    }
  }

  /**
   * How far the change feed of a link that is gone had counted, from what the folder still knows: phones keep their
   * cursor, so a new link counts on from there instead of from 0.
   */
  const keptRevision = async (accountId) => {
    let highest = 0
    const note = (revision) => { if (Number.isSafeInteger(Number(revision))) highest = Math.max(highest, Number(revision)) }
    try { note((await readJson(disconnectPath(accountId)))?.revision) } catch { /* the other two may still say */ }
    try { note((await readSnapshotFile(accountId))?.revision) } catch { /* a read that cannot be opened */ }
    try { for (const change of (await changesSince(accountId, 0, '', { allDevices: true })).changes) note(change.revision) } catch { /* no feed */ }
    return highest
  }

  /**
   * The time of the user's sign-in that a PUT /link carries, to be kept with the link. The later action of the user
   * wins: an app that says how long ago the sign-in was (signInAge) is refused (410) when the school was
   * disconnected since and not connected again, or another school was signed in to since. An app that does not say
   * may be the user signing in right now, and counts as that.
   */
  const signInMoment = async (accountId, existing, school, age) => {
    const said = actionTime(age)
    const at = said ?? now().getTime()
    const last = signedInTime(existing)
    if (said !== null) {
      const gone = await disconnectedTime(accountId)
      // The same school connected again after that disconnect, on any phone, is the later action: an older
      // sign-in of another phone only repairs it.
      const again = existing && sameSchool(existing.baseUrl, school) && last > gone
      if (gone > at && !again) fail(410, 'Die Schule wurde nach dieser Anmeldung getrennt.')
      if (existing?.baseUrl && !sameSchool(existing.baseUrl, school) && last > at) fail(410, 'Nach dieser Anmeldung wurde eine andere Schule verbunden.')
    }
    return new Date(Math.max(at, last)).toISOString()
  }

  // Kept for the app's "sign in again by" line: a web sign-in has no end date any more, so it stays empty.
  const signInExpiresAt = () => ''
  const publicStatus = (link) => {
    if (!link) return { linked: false, settings: DEFAULT_SETTINGS }
    return {
      linked: true,
      baseUrl: link.baseUrl,
      displayName: link.displayName || '',
      needsReauth: link.needsReauth === true,
      lastPollAt: link.lastPollAt || '',
      lastError: link.lastError || '',
      revision: link.revision || 0,
      settings: { ...DEFAULT_SETTINGS, ...(link.settings || {}) },
      settingsUpdatedAt: link.settingsUpdatedAt || '',
      mode: link.mode || 'rest',
      // When the server's web sign-in ends and grade checks stop until the next sign-in.
      signInExpiresAt: signInExpiresAt(link),
      provider: link.provider || 'schulnetz',
      push: { endpoints: (link.fcmTokens || []).length },
    }
  }

  const requireKey = async () => {
    const material = await key()
    if (!material) fail(503, 'Der Schulnetz-Schlüssel ist auf dem Server noch nicht eingerichtet.')
    return material
  }

  /**
   * The notification settings of a link. An app that hides new marks says so when it links, and that holds from the
   * first moment for a new school, or while no settings were synced yet; afterwards the settings sync decides.
   */
  const linkSettings = (existing, school, body) => ({
    ...DEFAULT_SETTINGS,
    ...(existing?.settings || {}),
    ...(body?.guessGrades === true && (!sameSchool(existing?.baseUrl, school) || !existing?.settingsUpdatedAt) ? { guessGrades: true } : {}),
  })

  const linkAccount = (accountId, body) => withAccount(accountId, async () => {
    if (body?.mode === 'device') return linkDeviceAccount(accountId, body)
    const material = await requireKey()
    const baseUrl = normalizeSchoolBase(body?.baseUrl)
    if (!baseUrl) fail(400, 'Die Schulnetz-Adresse ist nicht erlaubt.')
    const deviceId = String(body?.deviceId || '')
    if (!/^[a-f0-9]{24}$/u.test(deviceId)) fail(400, 'Die Gerätekennung fehlt.')
    if (body?.mode === 'web') return linkWebAccount(accountId, body, material, baseUrl, deviceId)
    const refreshToken = String(body?.refreshToken || '')
    const accessToken = String(body?.accessToken || '')
    if (refreshToken.length < 20 || refreshToken.length > 4000) fail(400, 'Das Schulnetz-Token ist ungültig.')
    if (accessToken && accessToken.length > 8000) fail(400, 'Das Schulnetz-Token ist ungültig.')
    const existing = await readLink(accountId)
    const signedInAt = await signInMoment(accountId, existing, baseUrl, body?.signInAge)
    // Before a school change drops the old read.
    const revision = existing ? existing.revision || 0 : await keptRevision(accountId)
    const expiresIn = Number(body?.expiresIn) || 600
    const record = {
      baseUrl,
      signedInAt,
      deviceId,
      displayName: String(body?.displayName || existing?.displayName || '').slice(0, 80),
      refresh: sealToken(material, refreshToken),
      access: accessToken ? sealToken(material, accessToken) : null,
      accessExpiresAt: new Date(now().getTime() + Math.max(60, expiresIn - 60) * 1000).toISOString(),
      needsReauth: false,
      lastError: '',
      lastPollAt: existing?.lastPollAt || '',
      fcmTokens: storedFcmTokens(existing),
      settings: linkSettings(existing, baseUrl, body),
      revision,
    }
    await withFiles(accountId, async () => {
      await settleSchool(accountId, existing, baseUrl, body?.guessGrades === true)
      await saveLink(accountId, record)
    })
    return publicStatus(record)
  })

  const linkWebAccount = async (accountId, body, material, baseUrl, deviceId) => {
    const cookies = body?.ssoCookies
    if (!cookies || typeof cookies !== 'object' || Array.isArray(cookies)) fail(400, 'Die Microsoft-Cookies fehlen.')
    const sealedSource = {}
    let bytes = 0
    for (const [host, value] of Object.entries(cookies)) {
      const hostName = String(host || '').toLowerCase()
      if (!SSO_HOSTS.has(hostName) || typeof value !== 'string') continue
      const cleaned = keptSsoHeader(stripPhpSession(value))
      if (!cleaned) continue
      bytes += cleaned.length
      if (bytes > 16_000) fail(413, 'Die Cookie-Daten sind zu gross.')
      sealedSource[hostName] = cleaned
    }
    if (!Object.keys(sealedSource).length) fail(400, 'Die Microsoft-Cookies fehlen.')
    const existing = await readLink(accountId)
    const signedInAt = await signInMoment(accountId, existing, baseUrl, body?.signInAge)
    // Before a school change drops the old read.
    const revision = existing ? existing.revision || 0 : await keptRevision(accountId)
    const fcmTokens = storedFcmTokens(existing)
    const kept = new Set(fcmTokens.map(tokenKey))
    const record = {
      mode: 'web',
      baseUrl,
      signedInAt,
      deviceId,
      displayName: String(body?.displayName || existing?.displayName || '').slice(0, 80),
      userAgent: String(body?.userAgent || '').replace(/[^\x20-\x7e]/gu, '').slice(0, 240),
      sso: sealToken(material, JSON.stringify(sealedSource)),
      cookiesSavedAt: now().toISOString(),
      needsReauth: false,
      lastError: '',
      lastPollAt: existing?.lastPollAt || '',
      fcmTokens,
      // The phone hands over fresh cookies by itself now and then: its push keys (sealed notices, the
      // grade promise) and its settings stamp stay.
      ...(plainObject(existing?.pushKeys) ? { pushKeys: Object.fromEntries(Object.entries(existing.pushKeys).filter(([name]) => kept.has(name))) } : {}),
      ...(existing?.settingsUpdatedAt ? { settingsUpdatedAt: existing.settingsUpdatedAt } : {}),
      // The phone that repairs a lost sign-in already knows about it: no second "sign in again" push
      // if these cookies do not work on the server either. A working read clears the flag.
      loginPushSent: existing?.needsReauth === true && existing?.loginPushSent === true,
      // A type the server switched on for a read and could not switch off before the sign-in ended: still to do.
      ...(sameSchool(existing?.baseUrl, baseUrl) && plainObject(existing?.agendaPending) ? { agendaPending: existing.agendaPending } : {}),
      // Same for the silent asks: cookies that fail on the server too do not restart them at the shortest gap.
      ...(existing?.needsReauth === true && existing?.healAskedAt ? { healAskedAt: existing.healAskedAt, healAsks: Math.floor(Number(existing.healAsks) || 0) } : {}),
      settings: linkSettings(existing, baseUrl, body),
      revision,
    }
    await withFiles(accountId, async () => {
      await settleSchool(accountId, existing, baseUrl, body?.guessGrades === true)
      await saveLink(accountId, record)
    })
    return publicStatus(record)
  }

  /**
   * A connection the phone reads itself (TAM). The server holds no school secret, never polls it and
   * only keeps what the app uploads with PUT /snapshot, so a paired browser can show it.
   */
  const linkDeviceAccount = async (accountId, body) => {
    if (body?.provider !== 'tam') fail(400, 'Diese Verbindung wird nicht unterstützt.')
    const baseUrl = tamSchoolRoot(body?.baseUrl)
    if (!baseUrl) fail(400, 'Die Schuladresse ist nicht erlaubt.')
    const deviceId = String(body?.deviceId || '')
    if (!/^[a-f0-9]{24}$/u.test(deviceId)) fail(400, 'Die Gerätekennung fehlt.')
    const existing = await readLink(accountId)
    // A Schulnetz link carries sealed sign-in cookies; a device link must never replace it.
    if (existing && existing.mode !== 'device') fail(409, 'Diese Verbindung ist bereits mit Schulnetz verknüpft.')
    const signedInAt = await signInMoment(accountId, existing, baseUrl, body?.signInAge)
    const revision = existing ? existing.revision || 0 : await keptRevision(accountId)
    const record = {
      mode: 'device',
      provider: 'tam',
      baseUrl,
      signedInAt,
      deviceId,
      displayName: String(body?.displayName || existing?.displayName || '').slice(0, 80),
      needsReauth: false,
      lastError: '',
      lastPollAt: existing?.lastPollAt || '',
      fcmTokens: storedFcmTokens(existing),
      settings: linkSettings(existing, baseUrl, body),
      settingsUpdatedAt: existing?.settingsUpdatedAt || '',
      revision,
    }
    await withFiles(accountId, async () => {
      await settleSchool(accountId, existing, baseUrl, body?.guessGrades === true)
      await saveLink(accountId, record)
    })
    return publicStatus(record)
  }

  const storedFcmTokens = (existing) => (
    Array.isArray(existing?.fcmTokens) ? existing.fcmTokens.filter(isValidFcmToken).slice(-8) : []
  )

  const teacherAbsencePart = (previous, next) => {
    const kept = newerTeacherAbsences(previous?.teacherAbsences, next)
    return kept ? { teacherAbsences: kept } : {}
  }

  const historyPath = (accountId) => resolve(accountDir(accountId), 'grade-history.json')
  /**
   * Version history of every grade, next to snapshot.json: { version: 1, baseUrl, tracks, kept? }
   * (recordSchoolGrades). A file of an older server has `tracks` only.
   */
  const readHistoryFile = async (accountId) => {
    const stored = await readJson(historyPath(accountId))
    return {
      baseUrl: typeof stored?.baseUrl === 'string' ? stored.baseUrl : '',
      tracks: Array.isArray(stored?.tracks) ? stored.tracks : [],
      kept: (Array.isArray(stored?.kept) ? stored.kept : []).filter((item) => typeof item?.baseUrl === 'string' && Array.isArray(item.tracks)),
    }
  }
  const writeHistoryFile = (accountId, { baseUrl, tracks, kept }) =>
    writeJson(historyPath(accountId), { version: 1, ...(baseUrl ? { baseUrl } : {}), tracks, ...(kept.length ? { kept } : {}) })
  const hasHistory = (file) => file.tracks.length > 0 || file.kept.length > 0

  /**
   * [sections] ({ baseUrl, tracks }) as they may be sent out, in one list. Reveal ids carry no school
   * (gradeTargetId) and the ledger speaks only for [school], the one linked now (see settleSchool):
   * it never unseals a section of another one. A ledger that cannot be read reveals nothing.
   */
  const unsealed = async (accountId, sections, school) => {
    let revealed = []
    if (sections.some((section) => section.tracks.some((track) => track.sealed))) {
      try { revealed = (await readReveals(accountId)).revealed } catch { /* stays sealed */ }
    }
    return sections.flatMap((section) => unsealedGradeTracks(section.tracks, school && sameSchool(section.baseUrl, school) ? revealed : []))
  }

  /** The history of the linked school, as it may be sent out. */
  const readGradeHistory = (accountId) => withFiles(accountId, async () => {
    const file = await readHistoryFile(accountId)
    let school = ''
    try { school = (await readLink(accountId))?.baseUrl || '' } catch { /* unknown school: sealed marks stay hidden */ }
    if (file.baseUrl && school && !sameSchool(file.baseUrl, school)) return []
    return unsealed(accountId, [{ baseUrl: file.baseUrl || school, tracks: file.tracks }], school)
  })

  /** The changed and deleted grades of an account, of the linked school and of disconnected ones. */
  const changedGrades = (accountId) => withFiles(accountId, async () => {
    const file = await readHistoryFile(accountId)
    let link = null
    let linkUnknown = false
    try { link = await readLink(accountId) } catch { linkUnknown = true }
    const school = link?.baseUrl || ''
    const sections = [...file.kept, { baseUrl: file.baseUrl || school, tracks: file.tracks }]
      .map((section) => ({ baseUrl: section.baseUrl, tracks: changedGradeTracks(section.tracks) }))
      .filter((section) => section.tracks.length)
    if (!sections.length) return []
    const hides = linkUnknown || link?.settings?.guessGrades === true
    let hidden = []
    if (hides) {
      // On purpose the ids hidden now redact every school's tracks: hiding too much is harmless, showing is not.
      try { hidden = unrevealedGradeIds(await readReveals(accountId)) } catch { hidden = sections.flatMap((section) => section.tracks.flatMap(gradeTrackTargetIds)) }
    }
    return appendGradeTracks([], webGradeHistoryView(await unsealed(accountId, sections, school), hidden, hides))
  })

  const deleteGradeHistory = (accountId) => withAccount(accountId, async () => {
    await fs.rm(historyPath(accountId), { recursive: true, force: true })
    // A disconnected account that kept nothing else leaves no empty folder.
    await fs.rmdir(accountDir(accountId)).catch((error) => { if (error?.code !== 'ENOENT' && error?.code !== 'ENOTEMPTY') throw error })
    return { deleted: true }
  })

  /**
   * Called under the account lock with the lists the grade diff used. [trusted]: the read was complete
   * and its grade list was taken over (keepLoadedGrades did not fall back to the old one).
   */
  const recordGradeHistory = async (accountId, school, previousGrades, nextGrades, trusted) => {
    try {
      const before = await readHistoryFile(accountId)
      const { file: after, returned } = recordSchoolGrades(before, school, previousGrades, nextGrades, { at: now().toISOString(), trusted })
      if (JSON.stringify(after) === JSON.stringify(before) || (!hasHistory(before) && !hasHistory(after))) return
      // A grade that came back still hidden goes into the new ledger, so it can be revealed again.
      try { await addHiddenGrades(accountId, returned.flatMap((track) => track.sealed || [])) } catch { /* it stays sealed */ }
      await writeHistoryFile(accountId, after)
    } catch {
      // The history is an extra; a failed write must not lose the snapshot that is being saved.
    }
  }

  /** A history an older server wrote names no school: it is the one of the link being replaced. */
  const nameHistorySchool = async (accountId, school) => {
    try {
      const file = await readHistoryFile(accountId)
      if (school && !file.baseUrl && file.tracks.length) await writeHistoryFile(accountId, { ...file, baseUrl: school })
    } catch {
      // As above: the history never stops a sign-in.
    }
  }

  /**
   * The last read of another school: nothing of it may be compared with, or shown for, the school linked next.
   * Never stops a sign-in.
   */
  const forgetOldRead = async (accountId) => {
    for (const name of ['snapshot.json', 'changes.jsonl', 'notification-baseline.json']) {
      try { await fs.rm(resolve(accountDir(accountId), name), { recursive: true, force: true }) } catch (error) { log('warn', `Alter Schulstand nicht gelöscht (${error?.name || 'error'})`) }
    }
  }

  /** With no readable link, the history file still says whose read is stored: only one kept while linked names a school. */
  const historyNames = async (accountId, school) => {
    try {
      const { baseUrl } = await readHistoryFile(accountId)
      return Boolean(baseUrl) && sameSchool(baseUrl, school)
    } catch {
      return false
    }
  }

  /**
   * Before a link to [school] is saved over [existing]. A first link, or another school than before, starts
   * without the old snapshot and change feed. What the old school changed or deleted is set aside, its hidden
   * grades sealed while its ledger and settings still apply ([hides]: the app says it hides), and the ledger
   * forgets what was revealed (the ids carry no school, so a reveal there says nothing about a grade here).
   * Never stops a sign-in.
   */
  const settleSchool = async (accountId, existing, school, hides) => {
    const before = existing?.baseUrl || ''
    if (existing && (!before || sameSchool(before, school))) return nameHistorySchool(accountId, school)
    // A lost link.json and the same school again: the read stays, so a new grade is still announced.
    if (existing || !(await historyNames(accountId, school))) await forgetOldRead(accountId)
    if (before) {
      let kept = []
      try { kept = await historyToKeep(accountId, hides, { current: true }) } catch (error) { log('warn', `Notenverlauf nicht beiseitegelegt (${error?.name || 'error'})`) }
      try {
        if (kept.length) await writeHistoryFile(accountId, { baseUrl: '', tracks: [], kept })
        else await fs.rm(historyPath(accountId), { recursive: true, force: true })
      } catch {
        // The old school's file must not stay to be matched against the new school.
        await fs.rm(historyPath(accountId), { recursive: true, force: true }).catch(() => undefined)
      }
    }
    try {
      const ledger = await readRevealFile(accountId)
      if (ledger) await writeJson(revealsPath(accountId), forgetReveals(ledger))
    } catch (error) { log('warn', `Aufgedeckte Noten nicht zurückgesetzt (${error?.name || 'error'})`) }
  }

  /** [ledger] with what is still hidden only. */
  const forgetReveals = (ledger) => {
    const merged = mergeRevealLedger(ledger)
    return { ...merged, hidden: unrevealedGradeIds(merged), revealed: [] }
  }

  /** `{ unreleasedGrades }` for a snapshot: [taken] when given (clean entries), else the previous list; nothing when neither exists. */
  const unreleasedPart = (previous, taken) => {
    const list = Array.isArray(taken) ? cleanUnreleasedList(taken) : unreleasedOf(previous)
    return list ? { unreleasedGrades: list } : {}
  }

  /** A phone that names its school reads nothing of another one, as it uploads nothing into it. */
  const refuseOtherSchool = async (accountId, school) => {
    if (!school) return
    let linked = ''
    try { linked = (await readLink(accountId))?.baseUrl || '' } catch { /* a link of unknown shape names no school */ }
    if (linked && !sameSchool(school, linked)) fail(409, 'Der Schnappschuss gehört zu einer anderen Schule.')
  }

  const acceptSnapshot = async (accountId, body, school = '') => {
    const link = await readLink(accountId)
    if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
    // A phone still on another school must not write its grades into this one.
    if (school && link.baseUrl && !sameSchool(school, link.baseUrl)) fail(409, 'Der Schnappschuss gehört zu einer anderen Schule.')
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Der Schnappschuss ist ungültig.')
    // Refuse a body the reader would refuse once stored, before any merge works on it.
    if (!snapshotShapeKnown(body)) fail(400, 'Der Schnappschuss ist ungültig.')
    const previous = await readSnapshotFile(accountId)
    // Appointments: the newer side by termineFetchedAt wins (an older app sends none: the server keeps its own).
    const snapshot = { ...keepServerTermine(previous, keepServerLessons(previous, body)), revision: (link.revision || 0) + 1, fetchedAt: body.fetchedAt || now().toISOString() }
    // The phone's own history is never stored with the snapshot; the server keeps its own file.
    delete snapshot.gradeHistory
    // Agenda types the phone's read could not see; an app without the field keeps the stored value.
    snapshot.hiddenTypes = Array.isArray(body.hiddenTypes) ? cleanHiddenTypes(body.hiddenTypes) : cleanHiddenTypes(previous)
    // The reader refuses a stored snapshot of another shape, so an upload like that would leave the account unreadable.
    if (!snapshotShapeKnown(snapshot)) fail(400, 'Der Schnappschuss ist ungültig.')
    const uploadedGrades = snapshot.grades
    // A delayed upload older than the server's own grade read must not replace it (the newer grade would
    // read as removed). The app sends only fetchedAt, the time of its read: its grades are no newer than that.
    // Only when both stamps are valid; a missing or unreadable stamp behaves as before.
    const uploadStamp = Date.parse(String(body.gradesFetchedAt || body.fetchedAt || ''))
    const storedStamp = Date.parse(String(previous?.gradesFetchedAt || ''))
    const gradesOlder = Number.isFinite(uploadStamp) && Number.isFinite(storedStamp) && uploadStamp < storedStamp
    if (gradesOlder) snapshot.gradesFetchedAt = previous.gradesFetchedAt
    const keptGrades = gradesOlder ? previous.grades : keepLoadedGrades(previous?.grades, uploadedGrades, trustedGradeRead(snapshot))
    const gradesTaken = keptGrades === uploadedGrades
    snapshot.grades = preserveExplicitZeroWeight(previous?.grades, keptGrades)
    // The unreleased grades go with the grades: whoever's grades are taken, theirs are. An upload without the
    // field (an older app) keeps the stored list, and an empty array is a real "none".
    delete snapshot.unreleasedGrades
    Object.assign(snapshot, unreleasedPart(previous, gradesTaken && Array.isArray(body.unreleasedGrades) ? body.unreleasedGrades : undefined))
    // The app reads every grade row; an upload whose grades were kept is stored as a complete list.
    snapshot.gradeParser = snapshot.grades === previous?.grades ? (Number(previous?.gradeParser) || 0) : GRADE_PARSER_VERSION
    // The phone's own read errors describe its read, not what the server holds: when the server reads
    // Schulnetz itself, its own errors stay, and the phone's are kept apart (the browser showed them as
    // if every section had failed).
    if (link.mode === 'web' || (link.mode !== 'device' && link.refresh)) {
      snapshot.deviceReadErrors = Array.isArray(body.readErrors) ? body.readErrors.filter((item) => typeof item === 'string').slice(0, 20) : []
      snapshot.deviceReadAt = snapshot.fetchedAt
      snapshot.readErrors = Array.isArray(previous?.readErrors) ? previous.readErrors : []
    }
    // The newer day wins; an upload without the field keeps the stored one.
    Object.assign(snapshot, teacherAbsencePart(previous, snapshot.teacherAbsences))
    // An app before the points parser uploads other ids; the server's own statement read stays.
    Object.assign(snapshot, absenceFields(keepAbsenceRead(previous || {}, snapshot)))
    // A device link's changes were already announced on the phone that read them: feed only, no push.
    const changes = await publishChanges(accountId, link, await agendaDiff(accountId, uploadDiffBase(gradeDiffBase(previous, snapshot), snapshot), snapshot, link.settings || DEFAULT_SETTINGS), snapshot.revision, gradePool(previous, snapshot), { push: link.mode !== 'device' })
    // The server keeps the history of every link, so the browser can show a device link (TAM) too.
    await recordGradeHistory(accountId, link.baseUrl, gradeDiffBase(previous, snapshot)?.grades || [], snapshot.grades, gradesTaken)
    link.revision = snapshot.revision
    link.lastPollAt = snapshot.fetchedAt
    // The phone's own read says nothing about the server's web sign-in: only new cookies (PUT /link)
    // or a working server read end it. Clearing it here made the server retry stale cookies after every
    // upload and send "sign in again" each time.
    if (!(link.mode === 'web' && link.needsReauth === true)) {
      link.needsReauth = false
      link.loginPushSent = false
      link.lastError = ''
    }
    await writeJson(resolve(accountDir(accountId), 'snapshot.json'), snapshot)
    await saveLink(accountId, link)
    return { revision: snapshot.revision, changes: changes.length }
  }

  const updateSettings = (accountId, body) => withAccount(accountId, async () => {
    const link = await readLink(accountId)
    if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
    const settings = { ...DEFAULT_SETTINGS, ...(link.settings || {}) }
    for (const name of Object.keys(DEFAULT_SETTINGS)) {
      if (typeof body?.[name] === 'boolean') settings[name] = body[name]
    }
    link.settings = settings
    // The app adopts settings changed elsewhere (the browser) when this stamp is newer than its own.
    link.settingsUpdatedAt = now().toISOString()
    await saveLink(accountId, link)
    return publicStatus(link)
  })

  const revealsPath = (accountId) => resolve(accountDir(accountId), 'reveals.json')
  const readRevealFile = async (accountId) => {
    const stored = await readJson(revealsPath(accountId))
    const revealIdKnown = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(id)
    // A missing or broken file can start again. A file that is there but not this ledger must not look empty, or the next reveal replaces the hidden grades.
    // An id that is not a short token must not be dropped, or the next reveal replaces the hidden grades.
    if (stored && (stored.version !== 1 || !Array.isArray(stored.hidden) || !Array.isArray(stored.revealed) || !stored.hidden.every(revealIdKnown) || !stored.revealed.every(revealIdKnown))) {
      throw Object.assign(new Error('reveal ledger'), { code: 'EBADMSG' })
    }
    return stored
  }
  const readReveals = async (accountId) => mergeRevealLedger(await readRevealFile(accountId))
  const mergeReveals = async (accountId, incoming) => withAccount(accountId, async () => {
    const merged = mergeRevealLedger(await readRevealFile(accountId), incoming || {})
    await writeJson(revealsPath(accountId), merged)
    return merged
  })
  const addHiddenGrades = async (accountId, ids) => {
    if (!ids.length) return
    const merged = mergeRevealLedger(await readRevealFile(accountId), { hidden: ids })
    await writeJson(revealsPath(accountId), merged)
  }

  const tokenKey = (token) => createHash('sha256').update(`kanti-push:${token}`).digest('hex').slice(0, 24)

  /**
   * [pushKey]: 32 random bytes the app made for this device. Pushes to this token then carry their
   * notices sealed with it, so the app shows them at once and Google never reads them. Sealed at rest.
   */
  const addFcmToken = (accountId, token, pushKey = '') => withAccount(accountId, async () => {
    if (!isValidFcmToken(token)) fail(400, 'Das Push-Token ist ungültig.')
    const link = await readLink(accountId)
    if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
    link.fcmTokens = [...(link.fcmTokens || []).filter((item) => item !== token), token].slice(-8)
    const kept = new Set(link.fcmTokens.map(tokenKey))
    const keys = Object.fromEntries(Object.entries(link.pushKeys || {}).filter(([name]) => kept.has(name)))
    const material = pushKeyBytes(pushKey) ? await key() : null
    if (material) keys[tokenKey(token)] = sealToken(material, pushKey)
    link.pushKeys = keys
    await saveLink(accountId, link)
    return publicStatus(link)
  })

  /**
   * What a disconnect leaves when the client asks to keep it: per school the changed and deleted
   * grades, nothing of TAM. A hidden grade of the linked school is sealed, because the reveal ledger
   * goes; other schools' were sealed when they were set aside and this ledger says nothing about
   * them. Without [current] the link being removed adds nothing: only earlier schools' stays.
   */
  const historyToKeep = async (accountId, hideGrades, { current }) => {
    const link = await readLink(accountId)
    const file = await readHistoryFile(accountId)
    // Without a link there are no settings to seal by: nothing that is not set aside yet is added.
    if (!link) return file.kept
    const school = file.baseUrl || link.baseUrl
    const linked = (address) => sameSchool(address, link.baseUrl)
    const kept = current || !linked(school)
      ? keepGradeTracks(file.kept, school, linked(school) ? file.tracks : sealAllGradeTracks(file.tracks))
      : file.kept
    if (!kept.some((section) => linked(section.baseUrl))) return kept
    let ledger = null
    try { ledger = await readReveals(accountId) } catch { /* a ledger that cannot be read: every mark counts as hidden */ }
    const hides = hideGrades || link.settings?.guessGrades === true
    return kept.map((section) => {
      if (!linked(section.baseUrl)) return section
      if (!ledger) return { ...section, tracks: sealAllGradeTracks(section.tracks) }
      return { ...section, tracks: sealGradeTracks(section.tracks, hides ? unrevealedGradeIds(ledger) : [], ledger.revealed) }
    })
  }

  /**
   * Removes [names] of an account in an order that leaves no hidden mark readable if it stops: the school data
   * first, then link.json with the sign-in, the reveal ledger only once the snapshot is gone. One that cannot be
   * removed stops no other; the first error is thrown at the end.
   */
  const removeSchoolFiles = async (accountId, names) => {
    let failed = null
    const remove = async (name) => {
      try {
        await fs.rm(resolve(accountDir(accountId), name), { recursive: true, force: true })
        return true
      } catch (error) {
        failed ||= error
        return false
      }
    }
    let snapshotGone = true
    for (const name of names.filter((item) => item !== 'link.json' && item !== 'reveals.json')) {
      if (!await remove(name) && name === 'snapshot.json') snapshotGone = false
    }
    if (names.includes('link.json')) await remove('link.json')
    if (names.includes('reveals.json') && snapshotGone) await remove('reveals.json')
    if (failed) throw failed
  }

  /**
   * Disconnects the school. [history] for a FaNotes account: 'keep' (the app told the user) keeps the
   * changed and deleted grades of this school too; 'earlier' keeps only what earlier schools left
   * (the dialog did not say so, or a TAM share ends); anything else deletes everything. A guest never
   * keeps anything.
   *
   * [age]: how many seconds ago the user disconnected, from an app that sends a disconnect again after the server
   * could not be reached. A school signed in to after that stays (superseded). [deviceOnly]: a TAM share ends; a
   * link the server reads itself stays.
   */
  const unlink = (accountId, { history = '', hideGrades = false, age = null, deviceOnly = false } = {}) => withAccount(accountId, () => withFiles(accountId, async () => {
    const guest = await readGuestRecord(accountId)
    const said = actionTime(age)
    let link = null
    try { link = await readLink(accountId) } catch { /* a link of unknown shape goes like any other */ }
    if (link && ((said !== null && signedInTime(link) > said) || (deviceOnly && link.mode !== 'device'))) return { linked: true, superseded: true }
    if (guest) {
      await removeSchoolFiles(accountId, SCHOOL_FILES)
      return { linked: false }
    }
    // A broken guest file reads like "not a guest". The directory still belongs to that account.
    if (await guestFilePresent(accountId)) throw refuseGuestFile()
    let kept = []
    if (history === 'keep' || history === 'earlier') {
      try {
        kept = await historyToKeep(accountId, hideGrades, { current: history === 'keep' })
        // Written before anything goes: a stop in between loses no history and leaves none unsealed.
        if (kept.length) await writeHistoryFile(accountId, { baseUrl: '', tracks: [], kept })
      } catch (error) {
        // The disconnect always happens. A history that cannot be prepared safely goes with it.
        kept = []
        log('warn', `Notenverlauf nicht behalten (${error?.name || 'error'})`)
      }
    }
    // Read before the folder goes. A TAM share that ends is no disconnect of a school.
    const disconnected = deviceOnly || link?.mode === 'device' ? 0 : Math.max(said ?? now().getTime(), await disconnectedTime(accountId))
    const counted = disconnected ? Math.max(Number(link?.revision) || 0, await keptRevision(accountId)) : 0
    const names = await fs.readdir(accountDir(accountId)).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
    await removeSchoolFiles(accountId, names.filter((name) => !(kept.length && name === 'grade-history.json')))
    if (!kept.length) await fs.rm(accountDir(accountId), { recursive: true, force: true })
    if (disconnected) {
      try { await writeJson(disconnectPath(accountId), { v: 1, at: new Date(disconnected).toISOString(), ...(counted ? { revision: counted } : {}) }) } catch (error) { log('warn', `Trennzeitpunkt nicht gespeichert (${error?.name || 'error'})`) }
    }
    return { linked: false }
  }))

  /** The FaNotes account was deleted: everything stored for it goes, a kept grade history too. */
  const forgetAccount = (accountId) => withAccount(accountId, () => withFiles(accountId, async () => {
    await fs.rm(disconnectPath(accountId), { recursive: true, force: true })
    await fs.rm(accountDir(accountId), { recursive: true, force: true })
  }))

  const guestHits = new Map()
  const guestAllowed = (address) => {
    const key = String(address || 'unknown').slice(0, 80)
    const nowMs = now().getTime()
    const recent = (guestHits.get(key) || []).filter((at) => nowMs - at < 60_000)
    if (guestHits.size > 1000) {
      for (const [stored, stamps] of guestHits) {
        if (stamps.every((at) => nowMs - at >= 60_000)) guestHits.delete(stored)
      }
    }
    if (recent.length >= GUEST_LIMIT) {
      guestHits.set(key, recent)
      return false
    }
    recent.push(nowMs)
    guestHits.set(key, recent)
    return true
  }

  const hashGuestToken = (token) => createHash('sha256').update(String(token)).digest('hex')
  const guestTokenOk = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{40,80}$/u.test(token)
  const hashesEqual = (left, right) => {
    const a = Buffer.from(String(left))
    const b = Buffer.from(String(right))
    return a.length === b.length && timingSafeEqual(a, b)
  }

  const guestFile = (accountId) => resolve(accountDir(accountId), 'guest.json')
  const guestFilePresent = async (accountId) => {
    try {
      await fs.stat(guestFile(accountId))
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }
  const refuseGuestFile = () => Object.assign(new Error('guest file'), { code: 'EBADMSG' })
  const readGuestRecord = async (accountId) => {
    if (!/^[a-f0-9]{32}$/u.test(String(accountId || ''))) return null
    const parsed = await readJson(guestFile(accountId))
    if (!parsed || parsed.v !== 1 || typeof parsed.tokenHash !== 'string') return null
    return parsed
  }

  const assertGuest = async (accountId, token) => {
    if (!guestTokenOk(token)) fail(401, 'Bitte erneut anmelden.')
    const guest = await readGuestRecord(accountId)
    if (!guest || !hashesEqual(guest.tokenHash, hashGuestToken(token))) fail(401, 'Bitte erneut anmelden.')
    return accountId
  }

  const createGuest = async (address) => {
    if (!guestAllowed(address)) fail(429, 'Zu viele Anfragen. Bitte kurz warten.')
    const accountId = randomBytes(16).toString('hex')
    const token = randomBytes(32).toString('base64url')
    await writeJson(resolve(accountDir(accountId), 'guest.json'), {
      v: 1,
      tokenHash: hashGuestToken(token),
      createdAt: now().toISOString(),
    })
    return { accountId, token }
  }

  const copySchoolFiles = async (fromId, toId, { except = '' } = {}) => {
    const from = accountDir(fromId)
    const to = accountDir(toId)
    await fs.mkdir(to, { recursive: true, mode: 0o700 })
    for (const name of SCHOOL_FILES) {
      if (name === except) continue
      try {
        const dest = resolve(to, name)
        await fs.copyFile(resolve(from, name), dest)
        await fs.chmod(dest, 0o600)
      } catch (error) {
        // The history is an extra: one that cannot be copied stops neither a sign-in nor a sign-out.
        if (error?.code !== 'ENOENT' && name !== 'grade-history.json') throw error
      }
    }
  }

  /** Routes that were copied onto a guest at sign-out (until this was stopped) are older than the guest. */
  const commuteMadeByGuest = async (guestId) => {
    const at = async (name, field) => {
      try {
        return Date.parse(JSON.parse(await fs.readFile(resolve(accountDir(guestId), name), 'utf8'))[field])
      } catch (error) {
        // A read error says nothing about the age: it ends the adopt.
        if (error?.code && error.code !== 'ENOENT') throw error
        return NaN
      }
    }
    // Without both times nothing says they are someone else's.
    return !(await at('commute.json', 'updatedAt') < await at('guest.json', 'createdAt'))
  }

  /** The route list of [id]: null without a file, false when the file is no route list. A read error throws. */
  const commuteRoutes = async (id) => {
    let text
    try {
      text = await fs.readFile(resolve(accountDir(id), 'commute.json'), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    try {
      const stored = JSON.parse(text)
      return Array.isArray(stored?.routes) ? stored : false
    } catch {
      return false
    }
  }

  /**
   * Pendelstrecken move one way only, from a guest into the account that signs in. Unlike the school files they are
   * not copied back at sign-out: the guest is adopted by whoever signs in next.
   *
   * A guest's routes move in where the account has none: no route file, or an empty list, and then the account's own
   * settings stay. An account with routes keeps them. A damaged account file is renamed, not deleted, and counts as
   * none. Everything is read before anything is written, so a read error changes nothing.
   */
  const copyCommuteFiles = async (fromId, toId) => {
    const to = accountDir(toId)
    let own = await commuteRoutes(toId)
    const guest = await commuteRoutes(fromId)
    // The two names differ: both files may be damaged at once.
    const aside = (whose) => resolve(to, `commute.damaged-${whose}${now().getTime()}.json`)
    if (own === false) {
      await fs.rename(resolve(to, 'commute.json'), aside(''))
      own = null
    }
    if (own?.routes.length || (own && !guest?.routes.length)) return
    const bring = async (name, dest) => {
      try {
        await fs.copyFile(resolve(accountDir(fromId), name), dest)
        await fs.chmod(dest, 0o600)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
    await fs.mkdir(to, { recursive: true, mode: 0o700 })
    if (own) {
      const from = own.settings ? own : guest
      // Version 1 hidden labels mixed in removed choices (see commute.mjs): they must not pass as current ones.
      const settings = from.settings && Number(from.version || 1) < 2 ? { ...from.settings, hiddenLabels: [] } : from.settings
      await writeJson(resolve(to, 'commute.json'), { version: 2, routes: guest.routes, settings, updatedAt: now().toISOString() })
    } else {
      // A damaged file of the guest is kept too, but does not become the account's list.
      await bring('commute.json', guest === false ? aside('guest-') : resolve(to, 'commute.json'))
    }
    await bring('commute-state.json', resolve(to, 'commute-state.json'))
  }

  const unionLedger = async (targetId, sourceId) => {
    const target = await readGradeLedger(targetId)
    const source = await readGradeLedger(sourceId)
    if (target == null && source == null) return
    await writeGradeLedger(targetId, [...(target || []), ...(source || [])])
  }

  const unionFcmTokens = (targetLink, sourceLink) => {
    const merged = []
    for (const token of [...storedFcmTokens(targetLink), ...storedFcmTokens(sourceLink)]) {
      if (!merged.includes(token)) merged.push(token)
    }
    return merged.slice(-8)
  }

  /**
   * The hidden ids of both, so a hidden grade stays hidden. Revealed ids count only from a ledger of
   * the school the account is linked to afterwards. Null when there is none to write.
   */
  const adoptedReveals = async (faAccountId, guestId, targetLink, guestLink) => {
    try {
      const mine = await readRevealFile(faAccountId)
      const theirs = await readRevealFile(guestId)
      if (!mine && !theirs) return null
      const school = (targetLink || guestLink)?.baseUrl
      const counted = (ledger, link) => (!ledger ? {} : school && !sameSchool(link?.baseUrl, school) ? forgetReveals(ledger) : ledger)
      return mergeRevealLedger(counted(mine, targetLink), counted(theirs, guestLink))
    } catch {
      return null
    }
  }

  /**
   * The account's history file after taking the guest's, or null to leave it as it is. The school
   * the account is linked to afterwards: both histories become one. Another school: its changed and
   * deleted grades are set aside under it, sealed. Nothing is matched across schools.
   */
  const adoptedHistory = async (faAccountId, guestId, targetLink, guestLink, hides) => {
    const theirs = await readHistoryFile(guestId)
    const school = (targetLink || guestLink)?.baseUrl
    if (!school || !hasHistory(theirs)) return null
    const mine = await readHistoryFile(faAccountId)
    let { tracks, kept } = mine
    const mineSchool = mine.baseUrl || targetLink?.baseUrl || ''
    if (mineSchool && !sameSchool(mineSchool, school)) {
      kept = keepGradeTracks(kept, mineSchool, sealAllGradeTracks(tracks))
      tracks = []
    }
    let ledger = null
    try { ledger = await readReveals(guestId) } catch { /* every mark of another school counts as hidden */ }
    for (const section of [{ baseUrl: theirs.baseUrl || guestLink?.baseUrl || '', tracks: theirs.tracks }, ...theirs.kept]) {
      if (sameSchool(section.baseUrl, school)) {
        tracks = combineGradeHistories(tracks, section.tracks)
        continue
      }
      // The guest's ledger speaks for the guest's school only; earlier ones were sealed when set aside.
      let aside = section.tracks
      if (guestLink && sameSchool(section.baseUrl, guestLink.baseUrl)) {
        const hidden = hides || guestLink.settings?.guessGrades === true || targetLink?.settings?.guessGrades === true
        aside = ledger
          ? sealGradeTracks(aside, hidden ? unrevealedGradeIds(ledger) : [], ledger.revealed)
          : sealAllGradeTracks(aside)
      }
      kept = keepGradeTracks(kept, section.baseUrl, aside)
    }
    // What was set aside for this school joins again; a changed grade that is not listed yet keeps waiting.
    const aside = kept.find((item) => sameSchool(item.baseUrl, school))
    if (aside) {
      const merged = mergeGradeHistories(tracks, aside.tracks)
      tracks = appendGradeTracks(merged.tracks, merged.unmatched.filter((track) => track.removedAt))
      const waiting = merged.unmatched.filter((track) => !track.removedAt)
      kept = kept.flatMap((item) => (item !== aside ? [item] : waiting.length ? [{ baseUrl: school, tracks: waiting }] : []))
    }
    return { baseUrl: school, tracks, kept }
  }

  /** Move a guest's school files onto a FaNotes account. Never publishes. */
  const adoptGuest = (faAccountId, body) => withAccounts([faAccountId, body?.guestAccountId], async () => {
    const guestId = String(body?.guestAccountId || '')
    const guestToken = String(body?.guestToken || '')
    await assertGuest(guestId, guestToken)
    if (guestId === faAccountId) return { adopted: false, revision: 0 }
    // The routes first: should their files not be readable, nothing of the school has moved and the phone tries again.
    if (await commuteMadeByGuest(guestId)) {
      const move = () => copyCommuteFiles(guestId, faAccountId)
      // In turn with the account's saves; nothing in that queue takes the locks held here.
      await (commute ? commute.change(faAccountId, move) : move())
    }
    await withFiles(faAccountId, async () => {
      const hides = body?.guessGrades === true
      const targetLink = await readLink(faAccountId)
      const guestLink = await readLink(guestId)
      // Both read before the guest's files are copied over the account's.
      const reveals = await adoptedReveals(faAccountId, guestId, targetLink, guestLink)
      let history = null
      try { history = await adoptedHistory(faAccountId, guestId, targetLink, guestLink, hides) } catch (error) { log('warn', `Notenverlauf nicht übernommen (${error?.name || 'error'})`) }
      if (!targetLink && guestLink) {
        // A first link: nothing an earlier disconnect may have left is compared with the guest's school.
        await forgetOldRead(faAccountId)
        // The history is merged above and never copied: a copy would replace what the account kept.
        await copySchoolFiles(guestId, faAccountId, { except: 'grade-history.json' })
        if (hides) await saveLink(faAccountId, { ...guestLink, settings: { ...DEFAULT_SETTINGS, ...(guestLink.settings || {}), guessGrades: true } })
      } else if (targetLink && guestLink) {
        await unionLedger(faAccountId, guestId)
        targetLink.fcmTokens = unionFcmTokens(targetLink, guestLink)
        // A phone that hides new marks keeps them hidden on the account, unless the account's choice is the newer one.
        if (hides && (!targetLink.settingsUpdatedAt || String(guestLink.settingsUpdatedAt || '') > targetLink.settingsUpdatedAt)) {
          targetLink.settings = { ...DEFAULT_SETTINGS, ...(targetLink.settings || {}), guessGrades: true }
        }
        // The guest's reads stop here: a type they left switched on is this link's to switch off.
        if (plainObject(guestLink.agendaPending) && sameSchool(guestLink.baseUrl, targetLink.baseUrl)) targetLink.agendaPending = { ...guestLink.agendaPending, ...(targetLink.agendaPending || {}) }
        await saveLink(faAccountId, targetLink)
      }
      if (reveals) await writeJson(revealsPath(faAccountId), reveals).catch((error) => log('warn', `Aufgedeckte Noten nicht übernommen (${error?.name || 'error'})`))
      if (history) {
        try {
          // A grade that came over still sealed goes into the ledger, so it can be revealed again.
          await addHiddenGrades(faAccountId, history.tracks.flatMap((track) => track.sealed || [])).catch(() => undefined)
          await writeHistoryFile(faAccountId, history)
        } catch (error) { log('warn', `Notenverlauf nicht übernommen (${error?.name || 'error'})`) }
      }
    })
    // Under the file lock: a browser read of this guest sees the whole folder or none of it.
    await withFiles(guestId, () => fs.rm(accountDir(guestId), { recursive: true, force: true }))
    const revision = (await readLink(faAccountId))?.revision || 0
    return { adopted: true, revision }
  })

  /**
   * Copy the FaNotes school link onto this device's guest so sign-out keeps
   * school updates. This device's push token moves. Other devices stay.
   * Never publishes.
   */
  const detachGuest = (faAccountId, body) => withAccounts([faAccountId, body?.guestAccountId], async () => {
    const guestId = String(body?.guestAccountId || '')
    const guestToken = String(body?.guestToken || '')
    const fcmToken = body?.fcmToken
    await assertGuest(guestId, guestToken)
    if (guestId === faAccountId) fail(400, 'Ungültiges Konto.')
    const faLink = await readLink(faAccountId)
    if (faLink) await withFiles(guestId, async () => {
      const before = await readLink(guestId)
      if (!before || !sameSchool(before.baseUrl, faLink.baseUrl)) {
        await forgetOldRead(guestId)
        // The account may have no ledger to overwrite this one with, and its ids name no school.
        await fs.rm(revealsPath(guestId), { recursive: true, force: true })
      }
      // Nor may it have a grade history to overwrite this one with: another school's must not stay.
      const ownHistory = await readHistoryFile(guestId).catch(() => null)
      const historySchool = ownHistory?.baseUrl || before?.baseUrl || ''
      if (!ownHistory || !historySchool || !sameSchool(historySchool, faLink.baseUrl)) await fs.rm(historyPath(guestId), { recursive: true, force: true })
      await copySchoolFiles(faAccountId, guestId)
      // A guest never holds a kept history: what the account set aside stays with the account.
      try {
        const copied = await readHistoryFile(guestId)
        if (copied.kept.length) await writeHistoryFile(guestId, { ...copied, kept: [] })
      } catch {
        await fs.rm(resolve(accountDir(guestId), 'grade-history.json'), { recursive: true, force: true }).catch(() => undefined)
      }
      const guestLink = await readLink(guestId)
      if (guestLink) {
        guestLink.fcmTokens = isValidFcmToken(fcmToken) ? [fcmToken] : []
        guestLink.loginPushSent = false
        // The FaNotes link keeps its own pending Agenda types; two readers must not both switch them back.
        delete guestLink.agendaPending
        if (guestLink.mode === 'web') {
          // Microsoft cookies can open a fresh PHP session. Sharing the
          // FaNotes PHPSESSID would let one poll invalidate the other.
          guestLink.serverSession = null
        } else {
          // A REST refresh token rotates on use. Drop the copy so this
          // device cannot sign the FaNotes link out of Schulnetz.
          guestLink.refresh = null
          guestLink.access = null
          guestLink.accessExpiresAt = null
          guestLink.needsReauth = true
        }
        await saveLink(guestId, guestLink)
      }
      if (isValidFcmToken(fcmToken)) {
        faLink.fcmTokens = storedFcmTokens(faLink).filter((item) => item !== fcmToken)
        await saveLink(faAccountId, faLink)
      }
    })
    const revision = (await readLink(guestId))?.revision || 0
    return { detached: true, revision }
  })

  const deleteGuestAccount = (accountId) => withAccount(accountId, async () => {
    const guest = await readGuestRecord(accountId)
    if (!guest) fail(404, 'Dieses Kanti+-Konto gibt es nicht.')
    await withFiles(accountId, () => fs.rm(accountDir(accountId), { recursive: true, force: true }))
    // Browsers that read this identity lose it now, not on their next request.
    if (web?.forgetAccount) await web.forgetAccount(accountId).catch(() => undefined)
    return { deleted: true }
  })

  const bearerToken = (request) => {
    const header = request.headers?.authorization
    return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  }

  // The same key every other API limits by: an IPv6 client is its /64, a forwarded address counts only from the local proxy.
  const clientAddress = (request) => rateClientKey(request)

  // One mutation at a time per account. A poll holds the turn for the whole read, so a push
  // token, a setting or a probe that arrives during that read is applied to the saved link
  // afterwards instead of being overwritten. The same account may re-enter (the poller drops
  // an orphan with unlink); a second account queues independently.
  /** A queue per account that a task already holding it passes straight through. */
  const accountLock = () => {
    const tails = new Map()
    const scope = new AsyncLocalStorage()
    const lock = (accountId, task) => {
      if (scope.getStore()?.has(accountId)) return Promise.resolve().then(task)
      const previous = tails.get(accountId) || Promise.resolve()
      const run = previous.then(() => {
        const held = new Set(scope.getStore())
        held.add(accountId)
        return scope.run(held, task)
      }, () => {
        const held = new Set(scope.getStore())
        held.add(accountId)
        return scope.run(held, task)
      })
      const tail = run.then(() => undefined, () => undefined)
      tails.set(accountId, tail)
      // An idle account must not stay in the map: every guest is a new id, so it grew with each one until restart.
      tail.then(() => { if (tails.get(accountId) === tail) tails.delete(accountId) })
      return run
    }
    lock.queued = () => tails.size
    return lock
  }
  const withAccount = accountLock()
  /**
   * The school files of an account, held only while they are changed or read together, never during a school
   * request: a read cannot pair an old history or snapshot with a link or reveal ledger that no longer hides it.
   * Taken after [withAccount], never before it.
   */
  const withFiles = accountLock()

  const withAccounts = (ids, task) => {
    const ordered = [...new Set(ids.map((id) => String(id || '')).filter(Boolean))].sort()
    const run = ordered.reduceRight((next, id) => () => withAccount(id, next), () => task())
    return run()
  }

  const releaseUnread = async (response) => {
    const reader = response?.body?.getReader?.()
    if (reader && typeof reader.cancel === 'function') await Promise.resolve(reader.cancel()).catch(() => undefined)
  }
  const readSchoolText = async (response) => {
    const reader = response?.body?.getReader?.()
    if (!reader) {
      const text = typeof response.text === 'function' ? await response.text() : ''
      if (text.length > SCHOOL_BODY_MAX) throw new Error('page too large')
      return text
    }
    const decoder = new TextDecoder('utf-8')
    let size = 0
    let text = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      const bytes = value?.byteLength || 0
      size += bytes
      if (size > SCHOOL_BODY_MAX) {
        if (typeof reader.cancel === 'function') await Promise.resolve(reader.cancel()).catch(() => undefined)
        throw new Error('page too large')
      }
      if (bytes) text += decoder.decode(value, { stream: true })
    }
  }
  const schoolFetch = async (url, method, headers, body) => {
    if (!schulnetzCallAllowed(method, url, body || '')) fail(400, 'Diese Schulnetz-Anfrage ist nicht erlaubt.')
    const verb = String(method || 'GET').toUpperCase()
    // GET may be repeated. POST is only the token refresh and is not repeated: a retry could rotate the token twice.
    const attempts = verb === 'GET' || verb === 'HEAD' ? 3 : 1
    let lastError = null
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt) await pause(retryBackoffMs(attempt - 1))
      try {
        const response = await fetchImpl(url, { method, headers, body, redirect: 'manual' })
        // An error page is not stored. Leave it unread so a retry does not buffer it.
        if ((verb === 'GET' || verb === 'HEAD') && response.status >= 400) {
          await releaseUnread(response)
          if (TRANSIENT_HTTP.has(response.status) && attempt < attempts - 1) continue
          return { status: response.status, body: '' }
        }
        const responseBody = await readSchoolText(response)
        return { status: response.status, body: responseBody }
      } catch (error) {
        lastError = error
        if (error?.message === 'page too large' || attempt === attempts - 1) throw error
      }
    }
    throw lastError || tagErrorStage('fetch', new Error('read failed'))
  }

  const refreshTokens = async (baseUrl, refreshToken, deviceId) => {
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: 'ppyybShnMerHdtBQ',
      device_id: deviceId,
    }).toString()
    const response = await schoolFetch(`${baseUrl}/token.php`, 'POST', {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: REFERER,
      'User-Agent': USER_AGENT,
    }, form)
    let json = {}
    try { json = JSON.parse(response.body) } catch { json = {} }
    const accessToken = typeof json.access_token === 'string' ? json.access_token : ''
    const oauthError = typeof json.error === 'string' ? json.error : ''
    return {
      accessToken,
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : '',
      expiresIn: Number(json.expires_in) || 0,
      error: oauthError || (response.status === 200 ? '' : `http-${response.status}`),
      // No token and no verdict from the school (a 5xx, 429 or an HTML page): the sign-in was not rejected, try again later.
      transient: !accessToken && !oauthError && response.status !== 400 && response.status !== 401,
    }
  }

  const readCollection = async (baseUrl, access, path) => {
    const response = await schoolFetch(`${baseUrl}${path}`, 'GET', {
      Accept: path.includes('index.php') ? 'text/html' : 'application/json',
      Authorization: `Bearer ${access}`,
      Referer: REFERER,
      'User-Agent': USER_AGENT,
    })
    if (response.status === 401) return { unauthorized: true, body: '' }
    if (response.status >= 400) return { unauthorized: false, failed: true, body: '' }
    return { unauthorized: false, body: response.body }
  }

  let fcmCache = null
  const sendFcm = async (token, event, priority = 'HIGH', extra = {}) => {
    const message = fcmDataMessage(token, event, { priority, ...extra })
    if (typeof options.fcmSend === 'function') return options.fcmSend(message)
    const sleep = options.fcmSleep || ((ms) => new Promise((done) => setTimeout(done, ms)))
    const post = async () => {
      const nowMs = now().getTime()
      if (!fcmCache || fcmCache.exp - 60 <= Math.floor(nowMs / 1000)) {
        const account = options.fcmAccount || await readServiceAccount(options.fcmAccountFile || process.env.FANOTES_FCM_SERVICE_ACCOUNT || FCM_ACCOUNT_FILE)
        if (!account) return { skipped: true }
        fcmCache = await exchangeServiceAccount(account, fetchImpl, nowMs, { sleep })
      }
      const result = await deliverFcm({
        fetchImpl,
        url: `https://fcm.googleapis.com/v1/projects/${fcmCache.projectId}/messages:send`,
        message,
        headers: { Authorization: `Bearer ${fcmCache.token}`, 'Content-Type': 'application/json' },
        sleep,
      })
      if (result.status === 401) fcmCache = null
      return result
    }
    let result = await post()
    if (result?.status === 401) result = await post()
    return result?.skipped ? result : { status: result.status, drop: result.drop, attempts: result.attempts }
  }

  /**
   * Web Push to the browsers (kanti-web sessions) that switched alerts on for this connection, with
   * the same notices the app gets: `changes` is the list already filtered by the alert settings and
   * redacted for hidden grades. Commute pings are silent data for the widget, so browsers get none.
   * Returns one status per browser. A 404/410 removes that browser's subscription.
   */
  const pingWeb = async (accountId, event, priority, changes) => {
    const sender = options.webPush
    if (!sender || !web?.pushTargets || (event !== 'sync' && event !== 'reauth' && event !== 'reauth-soon')) return []
    const results = []
    try {
      if (!(await sender.enabled())) return []
      for (const target of await web.pushTargets(accountId)) {
        const payload = buildWebPushPayload({ event, changes, connectionId: target.connectionId, label: target.label, lang: target.lang })
        if (!payload) continue
        try {
          const grade = event === 'sync' && changes.some((change) => change.category === 'grade')
          const high = priority === 'HIGH' || grade || event !== 'sync'
          const result = await sender.send({
            subscription: target.subscription,
            payload,
            urgency: high ? 'high' : 'normal',
            ttl: high ? 21600 : 3600,
            // One slot per connection (like the FCM collapse key): a newer push replaces a waiting one.
            topic: `${event.startsWith('reauth') ? 'r' : 's'}${connectionRouteKey(accountId)}`,
          })
          const status = Number(result?.status)
          results.push(Number.isInteger(status) && status >= 100 ? status : (result?.skipped ? 'skipped' : 'failed'))
          if (result?.drop) await web.dropPush(target.hash, target.subscription.endpoint)
        } catch (error) {
          results.push(describePollError(error).code)
        }
      }
    } catch (error) {
      log('warn', `Web-Push fehlgeschlagen (${error?.name || 'error'})`)
    }
    return results
  }

  /** FCM and Web Push go out together, so neither waits for the other. `report.web` gets the browser statuses. */
  const ping = async (accountId, link, event, priority = 'HIGH', changes = [], report = null) => {
    if (event !== 'sync' && event !== 'reauth' && event !== 'reauth-soon' && event !== 'test' && event !== 'commute' && event !== 'heal') return
    // A "heal" ask is for the app only: a browser cannot repair a sign-in, and it would show a notice.
    if (event === 'heal') return pingFcm(accountId, link, event, priority, changes)
    const [fcm, webResults] = await Promise.all([pingFcm(accountId, link, event, priority, changes), pingWeb(accountId, event, priority, changes)])
    if (report) report.web = webResults
    return fcm
  }

  const pingFcm = async (accountId, link, event, priority, changes) => {
    const tokens = (link.fcmTokens || []).filter(isValidFcmToken)
    if (!tokens.length) return []
    const results = []
    let dropped = false
    const material = event === 'sync' && changes.length ? await key() : null
    for (const token of tokens) {
      try {
        let sealed = null
        if (material && link.pushKeys?.[tokenKey(token)]) {
          let pushKey = ''
          try { pushKey = openToken(material, link.pushKeys[tokenKey(token)]) } catch { pushKey = '' }
          const bytes = pushKeyBytes(pushKey)
          if (bytes) sealed = sealPushChanges(bytes, changes)
        }
        const result = await sendFcm(token, event, priority, { route: connectionRouteKey(accountId), keep: event === 'sync' && fcmKeepsForDays(changes), ...(sealed?.sealed ? { sealed: sealed.sealed, more: sealed.more } : {}) })
        const status = Number(result?.status)
        results.push(Number.isInteger(status) && status >= 100 ? status : (result?.skipped ? 'skipped' : 'failed'))
        if (result?.drop) {
          link.fcmTokens = (link.fcmTokens || []).filter((item) => item !== token)
          dropped = true
        }
      } catch (error) {
        results.push(describePollError(error).code)
        log('warn', `FCM fehlgeschlagen (${describePollError(error).kind} ${describePollError(error).code})`)
      }
    }
    if (dropped) await saveLink(accountId, link)
    return results
  }

  const pingDevice = async (accountId, link, token, event, priority = 'HIGH', extra = {}) => {
    if (event !== 'sync' && event !== 'reauth' && event !== 'test') return { rejected: true }
    if (!isValidFcmToken(token) || !(link.fcmTokens || []).includes(token)) return { rejected: true }
    try {
      const result = await sendFcm(token, event, priority, { route: connectionRouteKey(accountId), ...extra })
      if (result?.drop) {
        link.fcmTokens = (link.fcmTokens || []).filter((item) => item !== token)
        await saveLink(accountId, link)
      }
      return result || { skipped: true }
    } catch (error) {
      log('warn', `FCM fehlgeschlagen (${error?.name || 'error'})`)
      return { failed: true }
    }
  }

  const rollbackProbe = async (accountId, link, revision) => {
    const file = resolve(accountDir(accountId), 'changes.jsonl')
    await updateChangeLog(file, (existing) => existing.filter((line) => {
      try {
        const row = JSON.parse(line)
        return !(row.revision === revision && isNotificationProbe(row.id))
      } catch {
        return true
      }
    }))
    if (link.revision === revision) {
      link.revision = revision - 1
      await saveLink(accountId, link)
    }
  }

  /** Drops this device's probe rows only. Revision, snapshot, ledger and baseline stay. */
  const clearProbeChanges = async (accountId, deviceHash) => {
    if (!/^[a-f0-9]{32}$/u.test(String(deviceHash || ''))) return { removed: 0, failed: true }
    const file = resolve(accountDir(accountId), 'changes.jsonl')
    let removed = 0
    try {
      await updateChangeLog(file, (existing, info) => {
        if (info.missing) return null
        const kept = []
        for (const line of existing) {
          try {
            const row = JSON.parse(line)
            if (isNotificationProbe(row?.id) && row?.device === deviceHash) {
              removed += 1
              continue
            }
          } catch {
            /* unreadable lines are not probe rows */
          }
          kept.push(line)
        }
        return kept
      })
    } catch {
      return { removed: 0, failed: true }
    }
    return { removed, failed: false }
  }

  const appendChanges = (accountId, changes, revision) => {
    if (!changes.length) return Promise.resolve()
    const file = resolve(accountDir(accountId), 'changes.jsonl')
    const lines = changes.map((change) => JSON.stringify({ ...change, revision, at: now().toISOString() }))
    return updateChangeLog(file, (existing) => [...existing, ...lines].slice(-200))
  }

  const knownChangeIds = async (accountId) => {
    try {
      const text = await fs.readFile(resolve(accountDir(accountId), 'changes.jsonl'), 'utf8')
      return text.trim().split('\n').map((line) => {
        try { return JSON.parse(line).id } catch { return '' }
      }).filter(Boolean)
    } catch {
      return []
    }
  }

  const gradePool = (previous, snapshot) => [...(previous?.grades || []), ...(snapshot?.grades || [])]

  /** Missing file means "not migrated yet". A present file is the durable ledger. */
  const readGradeLedger = async (accountId) => {
    const parsed = await readJson(resolve(accountDir(accountId), 'notified-grades.json'))
    // A missing or broken file can start again. A file that is there but not this ledger, including a key that is not text, must not look missing, or the next publish drops that key.
    if (!parsed) return null
    const keysKnown = parsed.version === 1 && Array.isArray(parsed.keys) && parsed.keys.every((key) => typeof key === 'string' && key)
    if (!keysKnown) throw Object.assign(new Error('grade ledger'), { code: 'EBADMSG' })
    return parsed.keys
  }

  const writeGradeLedger = async (accountId, keys) => {
    const unique = [...new Set(keys)].sort()
    await writeJson(resolve(accountDir(accountId), 'notified-grades.json'), { version: 1, keys: unique })
  }

  // A missing ledger is "not migrated". Putting that file back means deleting it.
  const restoreGradeLedger = async (accountId, ledger) => {
    const file = resolve(accountDir(accountId), 'notified-grades.json')
    if (ledger == null) {
      await fs.rm(file, { force: true })
      return
    }
    await writeGradeLedger(accountId, ledger)
  }

  const publishChanges = async (accountId, link, changes, revision, grades = [], { push = true, detectedAt = 0 } = {}) => {
    // No allowed school alert means no row and no push. Callers still save the snapshot.
    const ledger = await readGradeLedger(accountId)
    const settled = settleGradeNotifications(changes, grades, ledger)
    await writeGradeLedger(accountId, settled.keys)
    const unseen = unseenChanges(settled.changes, await knownChangeIds(accountId))
    try {
      await appendChanges(accountId, unseen, revision)
    } catch (error) {
      // The row was not stored. Leave the ledger as it was, or the grade stays marked as announced.
      try { await restoreGradeLedger(accountId, ledger) } catch { /* the change-log error is the one to report */ }
      throw error
    }
    // Hidden grades: a grade that arrives while they are on stays hidden in every browser until revealed.
    if (link.settings?.guessGrades === true) {
      try { await addHiddenGrades(accountId, newGradeTargetIds(unseen)) } catch (error) { log('warn', `Verdeckte Noten nicht gespeichert (${error?.name || 'error'})`) }
    }
    const fresh = prepareGradeNotifications(unseen, link.settings?.guessGrades === true)
    // A grade or cancellation already handed to FCM is not handed over again, even when a second
    // read builds a new change id for the same lesson.
    const ledgerFile = resolve(accountDir(accountId), 'pushed-notices.json')
    const outbound = await claimPushKeys(ledgerFile, fresh)
    const priority = fcmPriorityForChanges(outbound, now())
    if (priority && push) {
      const report = {}
      const fcm = await ping(accountId, link, 'sync', priority, outbound, report)
      // Every attempt failed (Google 5xx, timeouts): the keys were claimed before the send, so give them back
      // and the next sync offers the notice again instead of losing it.
      if (pushAttemptsAllFailed(fcm, report.web)) await releasePushKeys(ledgerFile, outbound).catch(() => undefined)
      // First sight of the change (the read that parsed it) to the FCM and Web Push HTTP responses.
      if (detectedAt > 0) await recordPush(accountId, detectedAt, fcm, outbound.filter((change) => change.category === 'grade' && !isUnreleasedChange(change)).length, report.web)
    }
    return fresh
  }

  const agendaDiff = async (accountId, previous, snapshot, settings) => {
    const path = resolve(accountDir(accountId), 'notification-baseline.json')
    const stored = await readJson(path)
    // A missing or broken file can start again. A file that is there but not this baseline must not look empty, or the next read replaces the weeks and can announce them again.
    const weeks = stored?.weeks
    if (stored && (stored.version !== 1 || !weeks || typeof weeks !== 'object' || Array.isArray(weeks))) {
      throw Object.assign(new Error('agenda baseline'), { code: 'EBADMSG' })
    }
    const plain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
    const weekKnown = (week) => plain(week)
      && (week.events == null || Array.isArray(week.events))
      && (week.exams == null || Array.isArray(week.exams))
      && (week.weekFetched == null || plain(week.weekFetched))
      && (week.examWeekFetched == null || plain(week.examWeekFetched))
      && (week.fetchedAt == null || typeof week.fetchedAt === 'string')
    // A saved week that is not a week must not be rebuilt, or the next read replaces it.
    if (stored && !Object.values(weeks).every(weekKnown)) throw Object.assign(new Error('agenda baseline'), { code: 'EBADMSG' })
    const read = prepareAgendaRead(stored ? weeks : {}, snapshot)
    // Durable before any diff/push; a crash cannot turn an imported week into a second first read.
    await writeJson(path, { version: 1, weeks: read.weeks })
    // The runtime's own clock decides what is past (tests run it at a fixed time; production passes the real one).
    const at = now()
    return diffSnapshots(previous ? { ...previous, events: read.before.events.filter(isLesson).concat((previous.events || []).filter((event) => !isLesson(event) && !isExamLike(event))), exams: read.before.exams } : null, snapshot, resolvedAlertSettings(settings), zurichToday(at), at)
  }

  const accountStillExists = options.syncAccountExists || syncAccountExists

  const ownerStillExists = async (accountId) => {
    if (await readGuestRecord(accountId)) return true
    // Missing means this is not a guest. A file that is there but unreadable must not look the same, or the next poll deletes the account.
    if (await guestFilePresent(accountId)) throw refuseGuestFile()
    return accountStillExists(accountId)
  }

  const alertReauthOnce = async (accountId, link) => {
    if (link.loginPushSent === true) return
    await ping(accountId, link, 'reauth')
    link.loginPushSent = true
    await saveLink(accountId, link)
  }

  // The grade promise (a new grade on the phone within 10 minutes): when each account's grades page
  // was last read, and how long each push took from detection. Counts and times only.
  const monitorPath = (accountId) => resolve(accountDir(accountId), 'monitor.json')
  const readMonitor = async (accountId) => {
    const stored = await readJson(monitorPath(accountId))
    // A missing or broken file can start again. A file that is there but not this monitor must not look empty, or the next check replaces it.
    if (stored == null) return {}
    const known = typeof stored === 'object' && !Array.isArray(stored) && (stored.pushes == null || Array.isArray(stored.pushes))
    if (!known) throw Object.assign(new Error('grade monitor'), { code: 'EBADMSG' })
    return stored
  }
  const recordGradeCheck = async (accountId, ok, ms, kind, reason = '') => {
    const monitor = await readMonitor(accountId)
    const at = now().toISOString()
    monitor.gradeCheckAt = at
    monitor.gradeCheckMs = Math.max(0, Math.round(ms))
    if (ok) monitor.gradeCheckOkAt = at
    await writeJson(monitorPath(accountId), monitor)
    // A failed check says why (a problem token, a loginto mode, a page id): never a value from the page.
    const why = !ok && reason ? ` grund=${String(reason).replace(/[^A-Za-z0-9=:. -]/gu, '').slice(0, 80)}` : ''
    log('info', `Noten geprüft ${accountId.slice(0, 8)} ${kind} ${ok ? 'ok' : 'fehlgeschlagen'} ${Math.round(ms)} ms${why}`)
  }
  const recordPush = async (accountId, seenAt, fcmStatuses, grades, webStatuses = []) => {
    const respondedAt = now().getTime()
    const latencyMs = Math.max(0, Math.round(respondedAt - seenAt))
    const fcm = (Array.isArray(fcmStatuses) ? fcmStatuses : []).map((status) => {
      const token = typeof status === 'number' ? String(status) : String(status || 'failed')
      return /^[A-Za-z0-9_-]{1,24}$/u.test(token) ? token : 'failed'
    }).slice(0, 8)
    const webCodes = (Array.isArray(webStatuses) ? webStatuses : []).map((status) => {
      const token = typeof status === 'number' ? String(status) : String(status || 'failed')
      return /^[A-Za-z0-9_-]{1,24}$/u.test(token) ? token : 'failed'
    }).slice(0, 8)
    const monitor = await readMonitor(accountId)
    // seenAt is when this process first read the grade. respondedAt is the FCM HTTP response, not the phone.
    monitor.pushes = [...(monitor.pushes || []), { at: new Date(seenAt).toISOString(), respondedAt: new Date(respondedAt).toISOString(), latencyMs, grades, fcm, ...(webCodes.length ? { web: webCodes } : {}) }].slice(-100)
    await writeJson(monitorPath(accountId), monitor)
    log('info', `Push gesendet ${accountId.slice(0, 8)} ${latencyMs} ms nach Erkennung${grades ? ` (${grades} Noten)` : ''} FCM ${fcm.join(',') || 'none'}${webCodes.length ? ` Web ${webCodes.join(',')}` : ''}`)
    if (grades > 0 && latencyMs > GRADE_SLA_MS) {
      log('warn', `Noten-Push über 10 Minuten ${accountId.slice(0, 8)} ${latencyMs} ms FCM ${fcm.join(',') || 'none'}`)
    }
  }

  /** The grade promise across accounts. No account ids: counts, ages and latencies only. */
  const health = async () => {
    const nowMs = now().getTime()
    let accounts = 0
    let overdue = 0
    let needsReauth = 0
    let maxAge = 0
    const latencies = []
    for (const accountId of await listAccounts()) {
      let link
      try { link = await readLink(accountId) } catch { continue }
      // A device link (TAM) is read on the phone; the server has nothing to check.
      if (!link || link.mode === 'device') continue
      if (link.needsReauth) { needsReauth += 1; continue }
      accounts += 1
      let monitor
      try { monitor = await readMonitor(accountId) } catch { continue }
      const okAt = Date.parse(monitor.gradeCheckOkAt || '')
      const age = Number.isFinite(okAt) ? Math.max(0, nowMs - okAt) : Number.POSITIVE_INFINITY
      maxAge = Math.max(maxAge, age)
      // A refused start or grades page pauses the checks: late for certain, so it is never "ok" meanwhile.
      if (age > GRADE_SLA_MS || forbiddenPagesNow(link.forbiddenPages, nowMs).some((page) => GRADE_PAGES.has(page))) overdue += 1
      for (const push of monitor.pushes || []) if (nowMs - Date.parse(push.at) <= 86_400_000) latencies.push(push.latencyMs)
    }
    latencies.sort((a, b) => a - b)
    const overduePushes = latencies.filter((ms) => ms > GRADE_SLA_MS).length
    const errors = scheduler.pollErrors
    const codes = [...(errors?.codes || [])].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 8)
    // Every server-read connection signed out means no grade is checked at all, which is not ok either.
    const stopped = accounts === 0 && needsReauth > 0
    return {
      status: overdue || stopped ? 'degraded' : 'ok',
      // Why the promise does not hold: 'overdue' (checks are late) or 'signed-out' (no connection can be checked).
      reason: overdue ? 'overdue' : stopped ? 'signed-out' : '',
      slaSeconds: GRADE_SLA_MS / 1000,
      gradeChecks: { accounts, maxAgeSeconds: Number.isFinite(maxAge) ? Math.round(maxAge / 1000) : null, overdue, needsReauth },
      pushes24h: {
        count: latencies.length,
        p50LatencyMs: latencyPercentile(latencies, 0.5),
        p95LatencyMs: latencyPercentile(latencies, 0.95),
        maxLatencyMs: latencies.at(-1) ?? null,
        medianLatencyMs: latencies.length ? latencies[Math.floor(latencies.length / 2)] : null,
        overdue: overduePushes,
      },
      // Counts since this process started. Codes are short tokens (ENOTFOUND, http-503), never URLs.
      pollErrors: { network: errors?.network || 0, code: errors?.code || 0, codes: Object.fromEntries(codes) },
    }
  }

  let slaWarnedAt = 0
  const runtimeStarted = now().getTime()
  /**
   * Logs a warning (at most every 10 minutes) while any account's grades were not read within the
   * promise. Not in the first 10 minutes after a start: the first round is still reading.
   */
  const watchGradePromise = async () => {
    const state = await health()
    if (now().getTime() - runtimeStarted < GRADE_SLA_MS) return state
    if (state.status === 'ok' || now().getTime() - slaWarnedAt < GRADE_SLA_MS) return state
    slaWarnedAt = now().getTime()
    if (state.reason === 'signed-out') {
      log('warn', `Notenprüfung gestoppt: alle ${state.gradeChecks.needsReauth} Verbindungen brauchen eine neue Anmeldung`)
      return state
    }
    log('warn', `Notenprüfung überfällig: ${state.gradeChecks.overdue} von ${state.gradeChecks.accounts} Konten seit über ${GRADE_SLA_MS / 60_000} Minuten nicht geprüft (älteste ${state.gradeChecks.maxAgeSeconds ?? '–'} s)`)
    return state
  }

  /** The "reauth" push starts the clock for asking the phone again (healAskDue). */
  const startHealAsks = (link) => {
    link.healAskedAt = now().toISOString()
    link.healAsks = 0
  }

  /**
   * While the server's web sign-in stays broken, the phone that holds a working sign-in is asked again
   * now and then to hand over fresh cookies (silent "heal" push, FCM only, growing gaps, daytime only).
   * Without it a phone that is not opened left grade checks off for days.
   */
  const askPhoneToHeal = async (accountId, link) => {
    if (!(link.fcmTokens || []).length) return
    if (!healAskDue({ askedAt: link.healAskedAt, asks: link.healAsks, nowMs: now().getTime() })) return
    // An ask counts whether or not FCM took it: a broken token must not turn into an ask every round.
    link.healAskedAt = now().toISOString()
    link.healAsks = (Math.floor(Number(link.healAsks) || 0)) + 1
    await saveLink(accountId, link)
    const statuses = await ping(accountId, link, 'heal', 'NORMAL')
    log('info', `Telefon um stille Anmeldung gebeten ${accountId.slice(0, 8)} (${link.healAsks}.) FCM ${(statuses || []).join(',') || 'none'}`)
  }

  const pollAccount = async (accountId, { gradesOnly = false, freshWithinMs = 0 } = {}) => withAccount(accountId, async () => {
    const pollStarted = now().getTime()
    if (options.pruneOrphans === true && !(await ownerStillExists(accountId))) {
      await forgetAccount(accountId)
      return { skipped: true }
    }
    const material = await key()
    const link = await readLink(accountId)
    if (!material || !link) return { skipped: true }
    // A read the user asked for, while another read just finished (or ran while this one waited for the lock).
    if (freshWithinMs > 0 && !link.needsReauth) {
      const age = pollStarted - Date.parse(link.lastPollAt || '')
      if (age >= 0 && age < freshWithinMs) return { fresh: true, revision: link.revision || 0 }
    }
    if (link.needsReauth) {
      // The phone can usually repair it with its own sign-in; it is asked again now and then (silently).
      if (link.mode === 'web') await askPhoneToHeal(accountId, link)
      // A web sign-in that ended is tried again now and then with the stored Microsoft cookies (GET
      // only): Microsoft or Schulnetz may have failed only for a while. No second push.
      if (!(link.mode === 'web' && link.sso && signInRetryDue(link.signInRetryAt, now().getTime()))) return { skipped: true }
      link.signInRetryAt = now().toISOString()
      await saveLink(accountId, link)
    }
    // The phone reads a device link itself; there is nothing on the server to sign in with.
    if (link.mode === 'device') return { skipped: true }
    if (link.mode === 'web') {
      return pollWeb(accountId, link, material, { gradesOnly })
    }
    const baseUrl = normalizeSchoolBase(link.baseUrl)
    if (!baseUrl) return { skipped: true }
    let refreshToken = ''
    try { refreshToken = openToken(material, link.refresh) } catch { refreshToken = '' }
    if (!refreshToken) {
      link.needsReauth = true
      link.lastError = 'token'
      await saveLink(accountId, link)
      await alertReauthOnce(accountId, link)
      return { skipped: true }
    }
    let access = ''
    const expiry = Date.parse(link.accessExpiresAt || '')
    if (link.access && Number.isFinite(expiry) && expiry > now().getTime() + 30_000) {
      try { access = openToken(material, link.access) } catch { access = '' }
    }
    const storeRefresh = async (tokens) => {
      if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
        link.refresh = sealToken(material, tokens.refreshToken)
        refreshToken = tokens.refreshToken
      }
      if (tokens.accessToken) {
        link.access = sealToken(material, tokens.accessToken)
        const seconds = tokens.expiresIn > 0 ? tokens.expiresIn : 600
        link.accessExpiresAt = new Date(now().getTime() + Math.max(60, seconds - 60) * 1000).toISOString()
        access = tokens.accessToken
      }
      await saveLink(accountId, link)
    }
    if (!access) {
      const tokens = await refreshTokens(baseUrl, refreshToken, link.deviceId)
      if (!tokens.accessToken && tokens.transient) return { skipped: true, transient: true }
      if (!tokens.accessToken) {
        link.needsReauth = true
        link.lastError = tokens.error === 'biometric_required' ? 'biometric_required' : 'reauth'
        await saveLink(accountId, link)
        await ping(accountId, link, 'reauth')
        return { needsReauth: true }
      }
      await storeRefresh(tokens)
    }
    const previous = await readSnapshotFile(accountId)
    const span = { start: String(previous?.weekSpanStart || ''), end: String(previous?.weekSpanEnd || '') }
    const needPlan = !(span.start && span.end) && !hasFetchedWeeks(previous?.weekFetched)
    const raw = {}
    // Lists whose read failed (HTTP error): an empty body there is not an empty list, the stored list stays.
    const failedReads = new Set()
    let eventMin = ''
    let eventMax = ''
    const paths = [
      ['me', () => '/rest/v1/me'],
      ['grades', () => '/rest/v1/me/grades'],
      ['planHtml', () => (needPlan ? '/index.php?pageid=22202' : '')],
      ['events', () => {
        const window = eventQueryWindow({
          spanStart: span.start,
          spanEnd: span.end,
          weekFetched: previous?.weekFetched || {},
          icalFetchedAt: previous?.icalFetchedAt || '',
          today: zurichToday(now()),
          now: now().toISOString(),
        })
        eventMin = window.min
        eventMax = window.max
        return eventsPath(window.min, window.max)
      }],
      ['exams', () => '/rest/v1/me/exams'],
      ['absences', () => '/rest/v1/me/absences'],
      ['homework', () => '/rest/v1/me/notes/homework'],
      ['messages', () => '/rest/v1/me/notifications/push'],
      ['vacations', () => '/rest/v1/me/vacations'],
      ['lateness', () => '/rest/v1/me/lateness'],
      ['kontoHtml', () => '/index.php?pageid=21411'],
      ['startHtml', () => '/index.php?pageid=1'],
    ]
    for (const [name, pathOf] of paths) {
      const path = pathOf()
      if (!path) continue
      const response = await readCollection(baseUrl, access, path)
      if (response.unauthorized) {
        const tokens = await refreshTokens(baseUrl, refreshToken, link.deviceId)
        if (!tokens.accessToken && tokens.transient) return { skipped: true, transient: true }
        if (!tokens.accessToken) {
          link.needsReauth = true
          link.lastError = 'reauth'
          await saveLink(accountId, link)
          await alertReauthOnce(accountId, link)
          return { needsReauth: true }
        }
        await storeRefresh(tokens)
        const retry = await readCollection(baseUrl, access, path)
        raw[name] = retry.body
        // A second 401 after a fresh token is a failed read too, not an empty list.
        if (retry.failed || retry.unauthorized) failedReads.add(name)
      } else {
        raw[name] = response.body
        if (response.failed) failedReads.add(name)
      }
      if (name === 'planHtml') {
        const found = parseWeekSpan(String(raw.planHtml || ''))
        if (found) {
          span.start = found.start
          span.end = found.end
        }
      }
    }
    let snapshot
    try { snapshot = parseRawSnapshot(raw, now().toISOString()) } catch (error) { throw tagErrorStage('parse-rest', error) }
    for (const [read, key] of [['absences', 'absences'], ['lateness', 'absences'], ['homework', 'homework'], ['messages', 'messages'], ['vacations', 'vacations'], ['exams', 'exams']]) {
      if (failedReads.has(read)) snapshot[key] = previous?.[key] || []
    }
    const readGrades = snapshot.grades
    snapshot.grades = keepLoadedGrades(previous?.grades, readGrades, trustedGradeRead(snapshot))
    const gradesTaken = snapshot.grades === readGrades
    const keptTeachers = newerTeacherAbsences(previous?.teacherAbsences, snapshot.teacherAbsences)
    if (keptTeachers) snapshot.teacherAbsences = keptTeachers
    // A missing or rejected Kontoauszug page is not an empty statement.
    if (!kontoStatementRead(raw.kontoHtml || '')) {
      snapshot.konto = previous?.konto || []
      snapshot.kontoSaldo = previous?.kontoSaldo || ''
    }
    const eventsOk = typeof raw.events === 'string' && raw.events.trim() !== ''
    const seededRead = Object.keys(previous?.weekRead || {}).length
      ? { ...(previous.weekRead) }
      : confirmedLessonStamps(previous?.events || [], previous?.weekFetched || {}, {})
    if (eventsOk && eventMin && eventMax) {
      snapshot.events = applyEventWindow(previous?.events || [], snapshot.events, eventMin, eventMax)
      snapshot.weekFetched = stampWeeks(previous?.weekFetched || {}, eventMin, eventMax, snapshot.fetchedAt)
      snapshot.weekRead = stampWeeks(seededRead, eventMin, eventMax, snapshot.fetchedAt)
    } else {
      snapshot.events = previous?.events || []
      snapshot.weekFetched = previous?.weekFetched || {}
      snapshot.weekRead = seededRead
    }
    snapshot.examWeekFetched = previous?.examWeekFetched || {}
    // The REST read does not open 22202: what a web read knew about hidden Agenda types stays.
    snapshot.hiddenTypes = cleanHiddenTypes(previous)
    if (!failedReads.has('exams') && typeof raw.exams === 'string' && (snapshot.exams.length || raw.exams.trim() === '[]')) {
      const keys = new Set([...Object.keys(snapshot.weekFetched || {}), ...(previous?.exams || []).concat(snapshot.exams).map((event) => weekMondayKey(event.start)).filter(Boolean)])
      snapshot.examWeekFetched = { ...snapshot.examWeekFetched }
      for (const week of keys) if (snapshot.exams.some((event) => weekMondayKey(event.start) === week) ||
        !(previous?.exams || []).some((event) => weekMondayKey(event.start) === week)) snapshot.examWeekFetched[week] = snapshot.fetchedAt
    }
    // /me/exams is narrowed to the courses of the personal timetable like the Prüfungsplan is.
    const ownRest = ownExams(snapshot.exams, snapshot.events)
    snapshot.exams = ownRest.exams
    snapshot.examsUnfiltered = ownRest.unfiltered
    snapshot.weekSpanStart = span.start || ''
    snapshot.weekSpanEnd = span.end || ''
    snapshot.icalFetchedAt = previous?.icalFetchedAt || ''
    snapshot.gradeParser = GRADE_PARSER_VERSION
    snapshot.revision = (link.revision || 0) + 1
    const changes = await publishChanges(accountId, link, await agendaDiff(accountId, gradeDiffBase(previous, snapshot), snapshot, link.settings || DEFAULT_SETTINGS), snapshot.revision, gradePool(previous, snapshot), { detectedAt: now().getTime() })
    await recordGradeHistory(accountId, link.baseUrl, gradeDiffBase(previous, snapshot)?.grades || [], snapshot.grades, gradesTaken)
    link.revision = snapshot.revision
    link.lastPollAt = snapshot.fetchedAt
    link.lastError = ''
    link.needsReauth = false
    await writeJson(resolve(accountDir(accountId), 'snapshot.json'), snapshot)
    await saveLink(accountId, link)
    // The app's REST API reads every list in one go; a successful read is also a grade check.
    await recordGradeCheck(accountId, true, now().getTime() - pollStarted, 'rest')
    return { revision: snapshot.revision, changes: changes.length, gradesOk: true }
  })

  const pollWeb = async (accountId, link, material, { gradesOnly = false } = {}) => {
    const started = now().getTime()
    const kind = gradesOnly ? 'kurz' : 'voll'
    let cookies = {}
    try { cookies = JSON.parse(openToken(material, link.sso)) } catch { cookies = {} }
    const userAgent = link.userAgent || USER_AGENT
    let serverSession = null
    try { serverSession = JSON.parse(openToken(material, link.serverSession)) } catch { serverSession = null }
    const baseUrl = link.baseUrl
    const nowMs = now().getTime()
    // Pages schulNetz refused (loginto mode 1/6, logged by the school) are not asked for again for a day.
    const skipPages = forbiddenPagesNow(link.forbiddenPages, nowMs)
    if (link.forbiddenPages && Object.keys(link.forbiddenPages).length !== skipPages.length) link.forbiddenPages = forbiddenPagesKept(link.forbiddenPages, nowMs)
    const icalShape = !gradesOnly && pageCapture.enabled === true && icalShapeDue(link.icalShapeAt, nowMs)
    // Asked before every request: a pull-to-refresh that waits behind this account's background read speeds it up.
    const firstRead = !link.lastPollAt
    const gap = () => (gradesOnly || firstRead || readingNow.has(accountId) ? quickGapMs : requestGapMs)
    // Agenda types a read switched on and has not seen off again (agendaPendingKept). Every save of this poll writes the
    // same [link], and every other writer waits for the account's turn, so no save drops or brings back an entry.
    const pendingAgenda = agendaPendingKept(link.agendaPending, nowMs)
    for (const code of Object.keys(link.agendaPending || {})) {
      if (!pendingAgenda[code]) log('warn', `agenda-toggle ${String(code).replace(/[^a-z0-9_]/gu, '').slice(0, 8)} pending expired ${accountId.slice(0, 8)}`)
    }
    const setPendingAgenda = (value) => {
      if (value && Object.keys(value).length) link.agendaPending = value
      else delete link.agendaPending
    }
    setPendingAgenda(pendingAgenda)
    const agendaPending = async (codes) => {
      const before = link.agendaPending
      setPendingAgenda(agendaPendingWith(before, codes, now().getTime()))
      try { await saveLink(accountId, link) } catch (error) {
        setPendingAgenda(before)
        throw error
      }
    }
    const scrape = async (session) => {
      const stored = await readSnapshotFile(accountId)
      const agendaLog = []
      const read = pageCapture.read(stored, fetchImpl, (watched) => scrapeWithSession(baseUrl, { ...session, userAgent }, watched, {
        gradesOnly,
        restoreAgenda: Object.keys(link.agendaPending || {}),
        agendaPending,
        agendaLog,
        skipPages,
        requestGapMs: gap,
        icalShape,
        previousEvents: stored?.events || [],
        previousExams: stored?.exams || [],
        vacations: stored?.vacations || [],
        weekFetched: stored?.weekFetched || {},
        weekRead: stored?.weekRead || {},
        examWeekFetched: stored?.examWeekFetched || {},
        weekSpanStart: stored?.weekSpanStart || '',
        weekSpanEnd: stored?.weekSpanEnd || '',
        icalFetchedAt: stored?.icalFetchedAt || '',
        today: zurichToday(now()),
        now: now().toISOString(),
      }))
      // Agenda type toggles of this read, tokens only (agenda-toggle 0_stp on ok, … off failed).
      // Also when the read throws, so a type left switched on is always in the log.
      try { return await read } finally {
        for (const line of agendaLog) log(/failed/u.test(line) ? 'warn' : 'info', `${line} ${accountId.slice(0, 8)}`)
      }
    }
    if (!serverSession && skipPages.includes('1')) {
      // Every sign-in opens the start page, and the school refused it twice in a row: nothing is asked until the
      // pause ends. The account counts as overdue meanwhile (health).
      link.lastError = 'Schulnetz: forbidden'
      await saveLink(accountId, link)
      await recordGradeCheck(accountId, false, now().getTime() - started, kind, 'forbidden seite=1 pause')
      return { failed: true }
    }
    let scraped = serverSession ? await scrape(serverSession) : { problem: 'login', problemMode: '', problemPage: '', noSession: true }
    // A lost session is renewed at once. A failed page or maintenance keeps it for one more poll, then it is
    // replaced too: a session the school answers with errors must never stay. A forbidden page never renews here.
    const doubts = SESSION_DOUBTFUL.has(scraped.problem) ? (Number(link.readFailures) || 0) + 1 : 0
    const renew = SESSION_LOST.has(scraped.problem) || doubts >= SESSION_DOUBT_LIMIT
    if (renew) {
      const lost = scraped.noSession ? 'keine-sitzung' : readFailure(scraped)
      let established = await pageCapture.signIn(fetchImpl, (watched) => establishWebSession(baseUrl, cookies, watched, userAgent))
      delete link.readFailures
      if (established.transient) {
        const since = Date.parse(link.signInOutageSince || '')
        if (!Number.isFinite(since) || since > nowMs) link.signInOutageSince = now().toISOString()
        // An "outage" for a whole day is no longer taken at its word: the user is asked once, the hourly retry goes on.
        else if (nowMs - since >= SIGN_IN_OUTAGE_MS) established = { needsInteraction: true, error: established.error }
      } else delete link.signInOutageSince
      if (established.transient) {
        // Schulnetz or Microsoft answered with an error or maintenance: not a lost sign-in, nobody is asked.
        log('info', `Anmeldung vorübergehend nicht möglich ${accountId.slice(0, 8)} error=${established.error || '-'} (${lost})`)
        link.serverSession = null
        link.lastError = `Schulnetz: ${established.error || 'unavailable'}`
        await saveLink(accountId, link)
        await recordGradeCheck(accountId, false, now().getTime() - started, kind, `${established.error || 'unavailable'} nach ${lost}`)
        return { failed: true }
      }
      // A start page refused during the sign-in is a refused page (below), not a lost sign-in: nobody is asked.
      const refusedSignIn = established.needsInteraction === true && established.error === 'forbidden'
      if (established.needsInteraction && !refusedSignIn) {
        // Shape only (host kind, path, status, markers, error codes): why Microsoft did not sign in silently.
        log('info', `Anmeldung nicht erneuert ${accountId.slice(0, 8)} error=${established.error || '-'}${established.mode ? ` mode=${established.mode}` : ''} ${established.shape || ''} (${lost})`.trim())
        link.needsReauth = true
        link.lastError = established.error || 'reauth'
        link.serverSession = null
        link.signInRetryAt = now().toISOString()
        await saveLink(accountId, link)
        if (link.loginPushSent !== true) {
          await ping(accountId, link, 'reauth')
          link.loginPushSent = true
          startHealAsks(link)
          await saveLink(accountId, link)
        }
        await recordGradeCheck(accountId, false, now().getTime() - started, kind, `anmeldung:${established.error || 'reauth'}`)
        return { needsReauth: true }
      }
      if (refusedSignIn) scraped = { problem: 'forbidden', problemMode: established.mode || '', problemPage: '1' }
      else {
        // A fresh session replaced the stored one: say why, so a lost session (mode 4, 5, 20, …) shows in the log.
        log('info', `Sitzung erneuert ${accountId.slice(0, 8)} grund=${lost}`)
        link.serverSession = sealToken(material, JSON.stringify({ php: established.php, id: established.id, transid: established.transid }))
        // Microsoft renews its sign-in cookies when they are used. Keeping the renewed ones lets the sign-in last.
        const renewed = renewedSsoCookies(cookies, established.jar)
        if (renewed) {
          link.sso = sealToken(material, JSON.stringify(renewed))
          cookies = renewed
        }
        await saveLink(accountId, link)
        scraped = await scrape({ php: established.php, id: established.id, transid: established.transid, userAgent })
        if (scraped.problem === 'microsoft') {
          link.needsReauth = true
          link.lastError = 'microsoft'
          link.serverSession = null
          link.signInRetryAt = now().toISOString()
          if (link.loginPushSent !== true) {
            await ping(accountId, link, 'reauth')
            link.loginPushSent = true
            startHealAsks(link)
          }
          await saveLink(accountId, link)
          await recordGradeCheck(accountId, false, now().getTime() - started, kind, 'microsoft nach neuer Sitzung')
          return { needsReauth: true }
        }
        serverSession = { php: established.php, id: established.id, transid: established.transid }
      }
    }
    // A page that was read is not refused any more.
    link.pageRefusals = pageRefusalsKept(link.pageRefusals, scraped.pagesRead)
    if (scraped.problem === 'forbidden') {
      // schulNetz refused a page this read only opens because it is allowed (mode 1/6, "Ihre Aktion wurde
      // aufgezeichnet") and signed the session out. That page is skipped for a day; the others keep being read.
      // The start and grades pages carry the grade promise: the next poll tries them again with a fresh session,
      // and only a second refusal in a row pauses them, for an hour (pageRefused).
      const page = scraped.problemPage || '-'
      const refused = pageRefused(link, page, now().getTime())
      link.forbiddenPages = refused.forbiddenPages
      link.pageRefusals = refused.pageRefusals
      link.serverSession = null
      if (refused.pauseMs) log('warn', `Schulnetz verweigert Seite ${page} ${accountId.slice(0, 8)} mode=${scraped.problemMode || '-'}: ${refused.pauseMs / 3_600_000} h nicht mehr gelesen`)
      else log('info', `Schulnetz verweigert Seite ${page} ${accountId.slice(0, 8)} mode=${scraped.problemMode || '-'}: nächster Versuch mit neuer Sitzung`)
    }
    // A fresh session that fails again starts a new count, so an outage costs a sign-in every second poll at most.
    if (doubts && !renew) link.readFailures = doubts
    else delete link.readFailures
    if (scraped.icalShapeRead) link.icalShapeAt = now().toISOString()
    const previous = await readSnapshotFile(accountId)
    const failed = Boolean(scraped.problem)
    // A read that left the refused grades page out is neither a complete grade read nor a fresh full one.
    const gradesTaken = !failed && Boolean(scraped.gradesRead)
    // The Absenzen page with points, quota and open reports. An unread page keeps the stored statement.
    const statement = failed ? null : readAbsenceStatement(scraped.absencesHtml || '')
    const absencePart = statement?.read
      ? { absences: withExcuseDeadlines(statement.absences, parseStartExcuseDeadlines(scraped.startHtml || '')), absenceQuota: statement.quota, absenceRemaining: statement.remaining, absenceParser: ABSENCE_PARSER_VERSION }
      : absenceFields(keepAbsenceRead(previous || {}, { absences: [] }))
    const parsedNotes = parseStartMessages(scraped.startHtml || '').map((body, index) => ({ id: `start-${index}`, title: 'Mitteilung', body, at: '' }))
    const keepMessages = failed || parsedNotes.length === 0
    // A grade check does not open the statement. An empty body, a sign-in wall or another page is not an empty statement.
    const kontoHtml = gradesOnly ? '' : (scraped.kontoHtml || '')
    const kontoFresh = kontoStatementRead(kontoHtml)
    const scrapedGrades = scraped.grades || []
    const keptWebGrades = keepLoadedGrades(previous?.grades, scrapedGrades, !failed)
    // A read that failed (a sign-in wall or an unread page after signing in) keeps the old read times:
    // it read nothing new, and a fresh time made the app trust stale data and skip its own read.
    const snapshot = {
      revision: (link.revision || 0) + 1,
      // A grade check reads the grades page only; the full read time stays what it was.
      fetchedAt: gradesOnly || !gradesTaken ? (previous?.fetchedAt || now().toISOString()) : now().toISOString(),
      // A grade check that also read this and next week's lessons (lessonCheckWeeks).
      lessonsFetchedAt: gradesOnly || failed ? (scraped.lessonsRead && !failed ? now().toISOString() : (previous?.lessonsFetchedAt || '')) : now().toISOString(),
      gradesFetchedAt: scraped.gradesRead && !failed ? now().toISOString() : (previous?.gradesFetchedAt || ''),
      grades: keptWebGrades,
      // The stars of the grades page travel with the grades: replaced only when this read's grades were taken
      // (an empty list is a real "none"); otherwise the stored list stays, and stays absent when it never existed.
      ...unreleasedPart(previous, gradesTaken && keptWebGrades === scrapedGrades ? scraped.unreleasedGrades : undefined),
      // Set when a good year answer replaced the appointments; the stored stamp stays otherwise.
      ...(((!failed && scraped.termineFetchedAt) || previous?.termineFetchedAt) ? { termineFetchedAt: !failed && scraped.termineFetchedAt ? scraped.termineFetchedAt : previous.termineFetchedAt } : {}),
      gradesReadComplete: gradesTaken,
      gradeParser: !gradesTaken ? (Number(previous?.gradeParser) || 0) : (scraped.gradeParser || 0),
      events: failed ? (previous?.events || []) : (scraped.events || []),
      exams: failed ? (previous?.exams || []) : (scraped.exams || previous?.exams || []),
      // The personal timetable had no lessons, so the exam list could not be narrowed to the student's courses.
      examsUnfiltered: failed ? Boolean(previous?.examsUnfiltered) : Boolean(scraped.examsUnfiltered),
      ...absencePart,
      homework: previous?.homework || [],
      messages: keepMessages ? (previous?.messages || []) : parsedNotes,
      vacations: previous?.vacations || [],
      konto: kontoFresh ? parseKontoauszug(kontoHtml) : (previous?.konto || []),
      kontoSaldo: kontoFresh ? parseKontoSaldo(kontoHtml) : (previous?.kontoSaldo || ''),
      startMessages: keepMessages ? (previous?.startMessages || []) : parseStartMessages(scraped.startHtml || ''),
      // Same start page, no extra request. An unreadable page keeps the stored value.
      ...teacherAbsencePart(previous, failed ? null : teacherAbsenceField(scraped.startHtml || '', now().toISOString())),
      readErrors: scraped.problem ? [`Schulnetz: ${scraped.problem}`] : [],
      weekFetched: failed ? (previous?.weekFetched || {}) : (scraped.weekFetched || {}),
      weekRead: failed ? (previous?.weekRead || {}) : (scraped.weekRead || {}),
      examWeekFetched: failed ? (previous?.examWeekFetched || {}) : (scraped.examWeekFetched || {}),
      weekSpanStart: scraped.weekSpanStart || previous?.weekSpanStart || '',
      weekSpanEnd: scraped.weekSpanEnd || previous?.weekSpanEnd || '',
      icalFetchedAt: scraped.icalFetchedAt || previous?.icalFetchedAt || '',
      // Agenda types hidden in schulNetz that the last full read could not see; a grade check or failed read keeps them.
      hiddenTypes: failed || !Array.isArray(scraped.hiddenTypes) ? cleanHiddenTypes(previous) : cleanHiddenTypes(scraped.hiddenTypes),
    }
    const detectedAt = now().getTime()
    const changes = await publishChanges(accountId, link, await agendaDiff(accountId, gradeDiffBase(previous, snapshot), snapshot, link.settings || DEFAULT_SETTINGS), snapshot.revision, gradePool(previous, snapshot), { detectedAt })
    await recordGradeHistory(accountId, link.baseUrl, gradeDiffBase(previous, snapshot)?.grades || [], snapshot.grades, keptWebGrades === scrapedGrades && Boolean(scraped.gradesRead) && trustedGradeRead(snapshot))
    link.revision = snapshot.revision
    if (!failed) link.lastPollAt = snapshot.fetchedAt
    if (failed) {
      // A read that failed does not prove the sign-in works: report it (same text as readErrors) and keep the reauth state.
      link.lastError = `Schulnetz: ${scraped.problem}`
    } else {
      // The transid the last page printed, as a browser would send it next (schulNetz mints one per page).
      if (serverSession && scraped.transid && /^[a-f0-9]{4,}$/iu.test(scraped.transid)) {
        link.serverSession = sealToken(material, JSON.stringify({ php: serverSession.php, id: serverSession.id, transid: scraped.transid }))
      }
      if (scraped.sessionEnded) {
        // The optional iCal capture, or a type switched back by a grade check, ended the session after everything was
        // read: the next poll opens a new one.
        link.serverSession = null
        log('info', `Sitzung nach dem Lesen beendet ${accountId.slice(0, 8)} grund=${scraped.sessionEnded}`)
      }
      link.lastError = ''
      link.needsReauth = false
      // Signed in again: the next lost sign-in is announced again.
      link.loginPushSent = false
      delete link.signInRetryAt
      delete link.healAskedAt
      delete link.healAsks
    }
    await writeJson(resolve(accountDir(accountId), 'snapshot.json'), snapshot)
    await saveLink(accountId, link)
    // A failed school read (sign-in wall, read error) counts for the poller's backoff.
    const gradesOk = Boolean(scraped.gradesRead) && !failed
    await recordGradeCheck(accountId, gradesOk, now().getTime() - started, kind, failed ? readFailure(scraped) : 'noten-nicht-gelesen')
    return { revision: snapshot.revision, changes: changes.length, failed, gradesOk }
  }

  // Pendelstrecken: routes, live boards and alerts (commute.mjs). Never sent to Schulnetz.
  // Pendelstrecken alerts: through the account queue, so a commute alert and a school read never share a revision.
  const commutePublish = (accountId, changes) => withAccount(accountId, async () => {
    const link = await readLink(accountId)
    if (!link) return []
    const settings = resolvedAlertSettings(link.settings || DEFAULT_SETTINGS)
    // Commute alerts have their own switches; the school-updates master switch does not silence them.
    const allowed = changes.filter((change) => alertAllowed(settings, change))
    if (!allowed.length) return []
    link.revision = (link.revision || 0) + 1
    await saveLink(accountId, link)
    return publishChanges(accountId, link, allowed, link.revision)
  })
  const commute = options.commute === false ? null : createCommute({
    root,
    fetch: options.commuteFetch || globalThis.fetch,
    provider: options.commuteProvider,
    now,
    log,
    lessonsFor: async (accountId) => (await readJson(resolve(accountDir(accountId), 'snapshot.json')))?.events || [],
    publish: commutePublish,
    ping: async (accountId) => {
      const link = await readLink(accountId)
      if (link) await ping(accountId, link, 'commute', 'NORMAL')
    },
  })

  const listAccounts = async () => {
    try {
      const entries = await fs.readdir(resolve(root, 'accounts'))
      return entries.filter((name) => /^[a-f0-9]{32}$/u.test(name))
    } catch {
      return []
    }
  }

  let started = false
  let lockHandle = null

  /**
   * One read of [accountId] for pull-to-refresh. Only the process that polls (holds the poller lock)
   * reads, so a read never runs beside the poller's own read of the same files. A read that finished
   * less than READ_NOW_FRESH_MS ago answers at once, and two pulls at the same time share one read:
   * asking never makes Schulnetz see more than the school-day read rate. A global gate caps parallel
   * on-demand reads; when no slot frees in time the answer is busy (the app then reads itself).
   */
  const readingNow = new Map()
  const readGate = createReadGate({ limit: options.readNowLimit ?? READ_NOW_CONCURRENCY })
  const pollerActive = () => Boolean(lockHandle) || options.readNow === true
  const readNow = async (accountId) => {
    const link = await readLink(accountId)
    if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
    if (link.mode === 'device') fail(409, 'Diese Verbindung liest das Telefon selbst.')
    if (!pollerActive()) fail(503, 'Der Server liest Schulnetz gerade nicht selbst.')
    let result = { skipped: true }
    let busy = false
    if (!link.needsReauth) {
      let pending = readingNow.get(accountId)
      if (!pending) {
        // A fresh answer needs no slot, so it never waits in the queue (pollAccount applies the same rule).
        const age = now().getTime() - Date.parse(link.lastPollAt || '')
        if (age >= 0 && age < READ_NOW_FRESH_MS) {
          pending = Promise.resolve({ fresh: true, revision: link.revision || 0 })
        } else {
          // Global cap for on-demand reads; the scheduled poller never uses it.
          pending = (async () => {
            const release = await readGate.enter(options.readNowWaitMs ?? READ_NOW_WAIT_MS)
            if (!release) return { busy: true }
            try { return await scheduler.runNow(accountId, { freshWithinMs: READ_NOW_FRESH_MS }) } finally { release() }
          })().finally(() => readingNow.delete(accountId))
          readingNow.set(accountId, pending)
        }
      }
      result = await pending
      busy = result?.busy === true
    }
    const after = (await readLink(accountId)) || link
    const needsReauth = after.needsReauth === true
    return {
      // The server copy is fresh now: read just now, or a read finished moments ago.
      ok: !busy && !needsReauth && Boolean(result?.fresh || result?.gradesOk) && !result?.failed,
      read: !busy && !result?.fresh && !result?.skipped,
      busy,
      needsReauth,
      revision: after.revision || 0,
      lastPollAt: after.lastPollAt || '',
      lastError: after.lastError || '',
    }
  }
  /** Due-time poller: every account on its own schedule (pollDelayMs), checked every [tickMs]. */
  const scheduler = createPollScheduler({
    listAccounts: () => listAccounts(),
    pollAccount: (accountId, mode) => pollAccount(accountId, mode),
    readSnapshot: (accountId) => readJson(resolve(accountDir(accountId), 'snapshot.json')),
    now,
    baseMs: Number(process.env.FANOTES_SCHULNETZ_POLL_MS || options.intervalMs || POLL_SCHOOL_DEFAULT_MS),
    spacingMs: options.spacingMs ?? POLL_SPACING_MS,
    log,
  })

  const start = () => {
    if (options.autostart === false || process.env.FANOTES_SCHULNETZ_POLL === '0' || started) return
    started = true
    const tickMs = Number(options.tickMs || 15_000)
    const loop = async () => {
      // A lock that is held right now may be released later (the holder stops, or it turns out stale): ask again.
      for (let waited = false; !(await acquireLock()); waited = true) {
        if (!waited) log('info', 'Poller wartet, eine andere Instanz hält die Sperre.')
        await new Promise((resolveDelay) => setTimeout(resolveDelay, Number(options.lockRetryMs || 5 * 60_000)))
      }
      commuteLoop().catch((error) => log('warn', `Pendel-Prüfung gestoppt (${error?.name || 'error'})`))
      for (;;) {
        try { await scheduler.tick() } catch (error) {
          log('warn', `Poller-Durchlauf fehlgeschlagen (${error?.name || 'error'})`)
        }
        try { await watchGradePromise() } catch { /* the next round checks again */ }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, tickMs))
      }
    }
    loop().catch((error) => log('warn', `Poller gestoppt (${error?.name || 'error'})`))
  }

  /** Commute checks run beside the school poller (own loop, so a slow school read never delays a departure alert). */
  const commuteLoop = async () => {
    if (!commute) return
    for (;;) {
      try { await commute.tick() } catch (error) { log('warn', `Pendel-Durchlauf fehlgeschlagen (${error?.name || 'error'})`) }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, Number(options.commuteTickMs || 20_000)))
    }
  }

  const acquireLock = async () => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    const lockPath = resolve(root, 'poller.lock')
    try {
      lockHandle = await fs.open(lockPath, 'wx', 0o600)
      await lockHandle.writeFile(String(process.pid))
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') return false
      let recorded = ''
      try {
        recorded = await fs.readFile(lockPath, 'utf8')
      } catch (readError) {
        // A lock we cannot read may still belong to the running poller. Do not remove it.
        if (readError?.code !== 'ENOENT') return false
      }
      const pid = Number(recorded)
      // After a reboot the service can get the pid the old lock names: a lock this runtime never took is stale.
      if (pid && alive(pid) && !(pid === process.pid && !lockHandle)) {
        // Another live process holds that pid. It only holds the lock if it was already running when the lock was written.
        // A process that started later got a reused pid (after a reboot, or a restart in the same boot): the lock is stale.
        let written = 0
        try { written = (await fs.stat(lockPath)).mtimeMs } catch { return false }
        const started = await processStartMs(pid)
        if (!started || started <= written + LOCK_START_SLACK_MS) return false
      }
      // Remove only the lock we judged: a competing starter that already replaced it keeps its fresh lock.
      try {
        if ((await fs.readFile(lockPath, 'utf8')) !== recorded) return false
      } catch (readError) {
        if (readError?.code !== 'ENOENT') return false
      }
      await fs.rm(lockPath, { force: true })
      return acquireLock()
    }
  }

  const changesSince = async (accountId, since, deviceHash = '', { allDevices = false } = {}) => {
    const file = resolve(accountDir(accountId), 'changes.jsonl')
    let text = ''
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (error) {
      // A missing log has no rows. Any other read error must not look the same, or the client is told nothing changed.
      if (error?.code !== 'ENOENT') throw error
    }
    const changes = text.split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line) } catch { return null }
    }).filter((change) => change && Number(change.revision) > since && (allDevices || changeVisibleToDevice(change, deviceHash)))
    return { changes }
  }

  const rateRemaining = (accountId, bucket, maximum) => {
    const current = rateHits.get(`${accountId}:${bucket}`)
    const nowMs = now().getTime()
    if (!current || current.until <= nowMs) return maximum
    return Math.max(0, maximum - current.count)
  }

  // A snapshot upload carries a semester of lessons: it may be up to SNAPSHOT_BODY_LIMIT raw and gzip.
  // Every other request stays small and plain.
  const readBody = async (request, { limit = MAX_BODY, inflate = false } = {}) => {
    if (Number(request.headers?.['content-length']) > limit) failLarge(request, 'Die Anfrage ist zu gross.')
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > limit) failLarge(request, 'Die Anfrage ist zu gross.')
      chunks.push(chunk)
    }
    if (!chunks.length) return {}
    const raw = Buffer.concat(chunks)
    if (!inflate) {
      try { return JSON.parse(raw.toString('utf8')) } catch { fail(400, 'Ungültiges JSON.') }
    }
    try {
      return decodeRequestJson(raw, request.headers?.['content-encoding'] || '')
    } catch (error) {
      if (error?.status) fail(error.status, error.message)
      console.error('[schulnetz] request decode fault:', error)
      fail(500, GENERIC_SERVER_ERROR)
    }
  }

  const rateHits = new Map()
  const accountRate = (accountId, bucket, maximum) => {
    const keyName = `${accountId}:${bucket}`
    const nowMs = now().getTime()
    if (rateHits.size > 50_000) {
      for (const [candidate, window] of rateHits) if (window.until <= nowMs) rateHits.delete(candidate)
    }
    const current = rateHits.get(keyName)
    if (!current || current.until <= nowMs) {
      rateHits.set(keyName, { count: 1, until: nowMs + LIMIT_WINDOW_MS })
      return
    }
    if (current.count >= maximum) fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.')
    current.count += 1
  }

  const send = (response, status, value) => {
    const language = response.schulnetzLanguage || 'de'
    const payload = JSON.stringify(localizeSchulnetzPayload(value, language))
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(payload)
  }

  const handle = async (request, response, url) => {
    if (url.pathname !== API_PREFIX && !url.pathname.startsWith(`${API_PREFIX}/`)) return false
    const route = url.pathname.slice(API_PREFIX.length).replace(/\/+$/u, '') || '/'
    const method = request.method || 'GET'
    response.schulnetzLanguage = schulnetzLanguage(request)
    try {
      if (method === 'OPTIONS') {
        response.writeHead(204, { 'Cache-Control': 'no-store' })
        response.end()
        return true
      }
      // Public: whether every linked account's grades were read within the 10-minute promise (counts only).
      if (route === '/health' && method === 'GET') {
        const state = await health()
        send(response, state.status === 'ok' ? 200 : 503, state)
        return true
      }
      if (route === '/guest' && method === 'POST') {
        await readBody(request)
        send(response, 200, await createGuest(clientAddress(request)))
        return true
      }
      const guestHeader = request.headers?.['x-kanti-guest']
      let accountId
      let guestAuth = false
      if (guestHeader) {
        const headerId = String(Array.isArray(guestHeader) ? guestHeader[0] : guestHeader).trim()
        accountId = await assertGuest(headerId, bearerToken(request))
        guestAuth = true
      } else {
        const auth = await authenticateSyncRequest(request)
        accountId = auth.account.id
      }
      if (route === '/adopt' && method === 'POST') {
        if (guestAuth) fail(403, 'Diese Anfrage braucht ein FaNotes-Konto.')
        send(response, 200, await adoptGuest(accountId, await readBody(request)))
        return true
      }
      if (route === '/detach' && method === 'POST') {
        if (guestAuth) fail(403, 'Diese Anfrage braucht ein FaNotes-Konto.')
        send(response, 200, await detachGuest(accountId, await readBody(request)))
        return true
      }
      if (route === '/guest' && method === 'DELETE') {
        if (!guestAuth) fail(403, 'Diese Anfrage braucht ein Kanti+-Konto.')
        send(response, 200, await deleteGuestAccount(accountId))
        return true
      }
      if (route === '/status' && method === 'GET') {
        // keepsGradeHistory: this server can keep a FaNotes account's changed grades after a disconnect.
        // lateDisconnect: this server takes a disconnect sent long after the user made it, and leaves what came later.
        const status = { ...publicStatus(await readLink(accountId)), lateDisconnect: true, ...(guestAuth ? {} : { keepsGradeHistory: true }) }
        send(response, 200, web ? { ...status, webSessions: await web.countFor(accountId) } : status)
        return true
      }
      // Kanti+ im Browser: this identity shares itself with a browser that shows a pairing code.
      if (web && route === '/web-pair' && method === 'GET') {
        accountRate(accountId, 'web-pair', WEB_PAIR_LIMIT)
        send(response, 200, await web.lookupPairing(accountId, url.searchParams.get('code'), clientAddress(request)))
        return true
      }
      // The app shows a code the user types into the browser; its connections then join with POST /web-pair.
      if (web && route === '/web-pair/offer' && method === 'POST') {
        accountRate(accountId, 'web-pair', WEB_PAIR_LIMIT)
        await readBody(request)
        send(response, 200, await web.createOffer())
        return true
      }
      if (web && route === '/web-pair' && method === 'POST') {
        accountRate(accountId, 'web-pair', WEB_PAIR_LIMIT)
        const body = await readBody(request)
        const link = await readLink(accountId)
        const joined = await web.joinPairing(accountId, body, clientAddress(request), {
          provider: link?.provider || (body?.provider === 'tam' ? 'tam' : 'schulnetz'),
          baseUrl: link?.baseUrl || '',
          // A FaNotes account has a password: the browser it is paired with ends when that changes (a guest has none).
          stamp: guestAuth ? '' : await (options.syncAuthStamp || syncAuthStamp)(accountId),
        })
        // Grades the app still hides stay hidden in the browser too.
        if (Array.isArray(body?.unrevealed) && body.unrevealed.length) await mergeReveals(accountId, { hidden: body.unrevealed.slice(0, 2000) })
        send(response, 200, joined)
        return true
      }
      if (web && route === '/web-sessions' && method === 'GET') { send(response, 200, { sessions: await web.sessionsFor(accountId) }); return true }
      const webSession = /^\/web-sessions\/([a-f0-9]{16})$/u.exec(route)
      if (web && webSession && method === 'DELETE') { send(response, 200, { removed: await web.revoke(accountId, webSession[1]) }); return true }
      // Other classes' and rooms' timetables: only for identities linked to the Alte Kanti (/aksa).
      const timetableMatch = /^\/timetables(?:\/(class|room)\/([^/]+)|\/(rooms))?$/u.exec(route)
      if (timetableMatch && method === 'GET') {
        const link = await readLink(accountId)
        const [, kindOf, rawName, all] = timetableMatch
        const kind = kindOf || all || ''
        // Asking whether there is anything is an answer, not an error; files stay 404 for everyone else.
        if ((!timetables || !isAksaBase(link?.baseUrl)) && !kind) { send(response, 200, { available: false }); return true }
        if (!timetables || !isAksaBase(link?.baseUrl)) fail(404, 'Diesen Endpunkt gibt es nicht.')
        if (!kind) { send(response, 200, await timetables.summary()); return true }
        if (kind === 'rooms') {
          const found = await timetables.allRooms()
          if (!found) fail(404, 'Diese Räume gibt es nicht.')
          send(response, 200, found)
          return true
        }
        let name = ''
        try { name = decodeURIComponent(rawName) } catch { fail(404, 'Diesen Stundenplan gibt es nicht.') }
        if (kind === 'class') {
          if (!name.endsWith('.pdf')) {
            // No extension: the week as JSON, rendered natively by the app.
            const week = CLASS_CODE.test(name) ? await timetables.classWeek(name) : null
            if (!week) fail(404, 'Diesen Stundenplan gibt es nicht.')
            send(response, 200, week)
            return true
          }
          const code = name.slice(0, -4)
          const pdf = CLASS_CODE.test(code) ? await timetables.classPdf(code) : null
          if (!pdf) fail(404, 'Diesen Stundenplan gibt es nicht.')
          response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' })
          response.end(pdf)
          return true
        }
        const found = await timetables.room(name)
        if (!found) fail(404, 'Diesen Raum gibt es nicht.')
        send(response, 200, found)
        return true
      }
      // Pendelstrecken (commute-api.md). Stored for this identity on our server only.
      if (commute && route.startsWith('/commute')) {
        accountRate(accountId, 'commute', COMMUTE_LIMIT)
        if (route === '/commute' && method === 'GET') { send(response, 200, await commute.view(accountId)); return true }
        if (route === '/commute' && method === 'PUT') { send(response, 200, await commute.save(accountId, await readBody(request))); return true }
        if (route === '/commute/stops' && method === 'GET') { send(response, 200, await commute.stops(url.searchParams.get('q') || '')); return true }
        if (route === '/commute/board' && method === 'GET') { send(response, 200, await commute.board(accountId, String(url.searchParams.get('route') || ''))); return true }
        if (route === '/commute/trip' && method === 'GET') {
          const params = url.searchParams
          const found = await commute.tripDetail(accountId, String(params.get('route') || ''), String(params.get('trip') || '').slice(0, 200), String(params.get('at') || ''), params.get('dir') === 'back' ? 'back' : '')
          if (!found) fail(404, 'Diese Pendelstrecke gibt es nicht.')
          send(response, 200, found)
          return true
        }
        if (route === '/commute/connections' && method === 'GET') {
          const params = url.searchParams
          const found = await commute.connections({ from: params.get('from'), to: params.get('to'), vias: params.getAll('via').slice(0, 2), at: String(params.get('at') || ''), timeType: String(params.get('timeType') || 'depart') })
          if (!found) fail(400, 'Start und Ziel fehlen.')
          send(response, 200, found)
          return true
        }
        if (route === '/commute/trips' && method === 'GET') {
          const found = await commute.tripsFor(accountId, String(url.searchParams.get('route') || ''), String(url.searchParams.get('at') || ''), String(url.searchParams.get('timeType') || 'depart'))
          if (!found) fail(404, 'Diese Pendelstrecke gibt es nicht.')
          send(response, 200, found)
          return true
        }
        fail(404, 'Diesen Endpunkt gibt es nicht.')
      }
      if (route === '/reveals' && method === 'GET') { send(response, 200, await readReveals(accountId)); return true }
      if (route === '/reveals' && method === 'PUT') { send(response, 200, await mergeReveals(accountId, await readBody(request))); return true }
      if (route === '/link' && method === 'PUT') {
        accountRate(accountId, 'link', LINK_LIMIT)
        const linked = await linkAccount(accountId, await readBody(request))
        // New cookies (a sign-in, or the phone repairing the server's): read with them in the next round, not in up to 4 minutes.
        if (linked?.mode === 'web') scheduler.readSoon(accountId)
        send(response, 200, linked)
        return true
      }
      // Pull-to-refresh: the server reads this connection now (GET only, a few seconds), in place of its next planned read.
      if (route === '/refresh' && method === 'POST') {
        accountRate(accountId, 'refresh', READ_NOW_LIMIT)
        send(response, 200, await readNow(accountId))
        return true
      }
      if (route === '/link' && method === 'DELETE') {
        // Only an app that says so keeps history (?history=keep or earlier); an older one is told everything is deleted.
        const age = url.searchParams.get('age')
        // A time that cannot be read must not count as "just now": that could end what was connected since.
        if (age !== null && actionTime(age) === null) fail(400, 'Die Zeitangabe ist ungültig.')
        send(response, 200, await unlink(accountId, { history: url.searchParams.get('history') || '', hideGrades: url.searchParams.get('hidden') === '1', age, deviceOnly: url.searchParams.get('only') === 'device' }))
        return true
      }
      if (route === '/grade-history' && (method === 'GET' || method === 'DELETE')) {
        if (guestAuth) fail(403, 'Diese Anfrage braucht ein FaNotes-Konto.')
        send(response, 200, method === 'GET' ? { tracks: await changedGrades(accountId) } : await deleteGradeHistory(accountId))
        return true
      }
      if (route === '/snapshot' && method === 'PUT') {
        accountRate(accountId, 'snapshot', SNAPSHOT_LIMIT)
        const body = await readBody(request, { limit: SNAPSHOT_BODY_LIMIT, inflate: true })
        send(response, 200, await withAccount(accountId, () => acceptSnapshot(accountId, body, String(request.headers?.[SCHOOL_HEADER] || ''))))
        return true
      }
      if (route === '/snapshot' && method === 'GET') {
        await refuseOtherSchool(accountId, String(request.headers?.[SCHOOL_HEADER] || ''))
        const stored = await readSnapshotFile(accountId)
        // Apps that handle every timetable week say so; older ones get this week only.
        const weeks = String(request.headers?.[TIMETABLE_WEEKS_HEADER] || '') === 'weeks' ? stored : legacySnapshotView(stored, zurichToday(now()))
        // Apps before the points parser get the absences their own reader produces, so their diff stays quiet.
        const absent = String(request.headers?.[ABSENCES_HEADER] || '') === String(ABSENCE_PARSER_VERSION) ? weeks : legacyAbsenceView(weeks)
        // A snapshot stored before the own-exams filter loses the other courses' exams here, silently.
        const snapshot = absent && Array.isArray(absent.exams) ? { ...absent, exams: ownExams(absent.exams, absent.events).exams } : absent
        // Apps that show the grade history ask for it; older ones see no new field.
        const wantsHistory = snapshot && String(request.headers?.[GRADES_HEADER] || '') === 'history'
        send(response, 200, wantsHistory ? { ...snapshot, gradeHistory: await readGradeHistory(accountId) } : snapshot || { revision: 0, grades: [], events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], kontoSaldo: '', startMessages: [] })
        return true
      }
      if (route === '/changes' && method === 'GET') {
        await refuseOtherSchool(accountId, String(request.headers?.[SCHOOL_HEADER] || ''))
        const since = Number(url.searchParams.get('since') || 0)
        const device = String(url.searchParams.get('device') || '')
        send(response, 200, await changesSince(accountId, Number.isFinite(since) ? since : 0, device))
        return true
      }
      if (route === '/settings' && method === 'PUT') { send(response, 200, await updateSettings(accountId, await readBody(request))); return true }
      if (route === '/push-token' && method === 'PUT') {
        const body = await readBody(request)
        send(response, 200, await addFcmToken(accountId, body?.token, body?.key))
        return true
      }
      if (route === '/push/test' && method === 'POST') {
        accountRate(accountId, 'push-test', PUSH_TEST_LIMIT)
        await withAccount(accountId, async () => {
          const link = await readLink(accountId)
          if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
          await ping(accountId, link, 'test')
        })
        send(response, 200, { ok: true })
        return true
      }
      if (route === '/push/probe' && method === 'POST') {
        accountRate(accountId, 'push-probe', PUSH_TEST_LIMIT)
        const body = await readBody(request)
        await withAccount(accountId, async () => {
          const link = await readLink(accountId)
          if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
          const token = typeof body?.token === 'string' ? body.token.trim() : ''
          if (!isValidFcmToken(token) || !(link.fcmTokens || []).includes(token)) {
            fail(400, 'Dieses Gerät ist für Push nicht registriert.')
          }
          const serverAt = now().toISOString()
          const scenario = typeof body?.scenario === 'string' ? body.scenario : 'standard'
          const batch = notificationProbeBatch({ serverAt, day: zurichToday(now()), scenario })
          if (!batch) fail(400, 'Dieses Testszenario gibt es nicht.')
          const device = probeDeviceKey(token)
          const changes = batch.map((change) => ({ ...change, device }))
          const correlation = changes[0]?.correlation || ''
          const revision = (Number(link.revision) || 0) + 1
          await appendChanges(accountId, changes, revision)
          link.revision = revision
          await saveLink(accountId, link)
          const result = await pingDevice(accountId, link, token, 'sync', 'HIGH', { probe: true, serverAt, correlation })
          const accepted = result?.status === 200 && !result.drop && !result.skipped && !result.failed && !result.rejected
          if (!accepted) {
            await rollbackProbe(accountId, link, revision)
            if (result?.skipped) fail(503, 'Firebase ist auf dem Server nicht eingerichtet.')
            if (result?.drop) fail(409, 'Dieses Gerät ist bei Firebase nicht mehr registriert.')
            fail(502, 'Firebase hat die Testmeldung nicht angenommen.')
          }
          send(response, 200, {
            ok: true,
            serverAt,
            count: changes.length,
            correlation,
            scenario: String(scenario || 'standard').trim().toLowerCase() || 'standard',
            probeRemaining: rateRemaining(accountId, 'push-probe', PUSH_TEST_LIMIT),
            clearRemaining: rateRemaining(accountId, 'push-probe-clear', PUSH_TEST_LIMIT),
          })
        })
        return true
      }
      if (route === '/push/probe/clear' && method === 'POST') {
        accountRate(accountId, 'push-probe-clear', PUSH_TEST_LIMIT)
        const body = await readBody(request)
        await withAccount(accountId, async () => {
          const link = await readLink(accountId)
          if (!link) fail(404, 'Schulnetz ist noch nicht verbunden.')
          const token = typeof body?.token === 'string' ? body.token.trim() : ''
          if (!isValidFcmToken(token) || !(link.fcmTokens || []).includes(token)) {
            fail(400, 'Dieses Gerät ist für Push nicht registriert.')
          }
          const cleared = await clearProbeChanges(accountId, probeDeviceKey(token))
          send(response, 200, {
            ok: !cleared.failed,
            ...cleared,
            probeRemaining: rateRemaining(accountId, 'push-probe', PUSH_TEST_LIMIT),
            clearRemaining: rateRemaining(accountId, 'push-probe-clear', PUSH_TEST_LIMIT),
          })
        })
        return true
      }
      send(response, 404, { error: 'Diesen Schulnetz-Endpunkt gibt es nicht.' })
    } catch (error) {
      const status = Number(error?.status) || 500
      if (status >= 500) log('warn', `Anfrage fehlgeschlagen (${error?.name || 'error'})`)
      send(response, status, { error: error?.publicMessage || 'Der Schulnetz-Dienst ist vorübergehend nicht erreichbar.' })
      const release = error?.releaseRequest
      // Test doubles have no socket. A real response closes the upload only after the 413 is sent.
      if (release && typeof release.destroy === 'function' && typeof response.on === 'function') response.on('finish', () => release.destroy())
    }
    return true
  }

  /** What the browser API may read and change for a connection a session holds. */
  const webAccess = {
    ownerExists: async (accountId) => {
      try {
        return await ownerStillExists(accountId)
      } catch {
        // A read error is not proof the account is gone. Saying it is gone makes the browser delete the session.
        return true
      }
    },
    readStatus: async (accountId) => publicStatus(await readLink(accountId)),
    readSnapshot: async (accountId) => readJson(resolve(accountDir(accountId), 'snapshot.json')),
    readGradeHistory,
    // Snapshot, ledger, settings and history of one consistent state (see withFiles).
    consistent: (accountId, task) => withFiles(accountId, task),
    updateSettings: (accountId, body) => updateSettings(accountId, body),
    changesSince: (accountId, since) => changesSince(accountId, since, ''),
    readReveals,
    mergeReveals,
    commuteFor: async () => commute,
    timetablesFor: async (accountId) => {
      const link = await readLink(accountId)
      return timetables && isAksaBase(link?.baseUrl) ? timetables : null
    },
  }

  return {
    handle,
    start,
    webAccess,
    pollAccount,
    scheduler,
    health,
    watchGradePromise,
    linkAccount,
    addFcmToken,
    createGuest,
    adoptGuest,
    detachGuest,
    deleteGuestAccount,
    unlink,
    forgetAccount,
    claimPoller: acquireLock,
    queuedAccounts: () => withAccount.queued() + withFiles.queued(),
    publicStatusOf: async (accountId) => publicStatus(await readLink(accountId)),
    readNow,
    commute,
    commutePublish,
    root,
  }
}

const eventsPath = (min, max) => `/rest/v1/me/events?min_date=${min}&max_date=${max}`

const LOCK_START_SLACK_MS = 3000

/** When the process with this pid started (epoch ms), or 0 where /proc does not say (then the lock stays trusted). */
const processStartMs = async (pid) => {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
    // Field 22 is the start time in clock ticks since boot; the name in field 2 may contain spaces and brackets.
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
    const boot = /^btime (\d+)$/m.exec(await fs.readFile('/proc/stat', 'utf8'))
    if (!Number.isFinite(ticks) || !boot) return 0
    return Number(boot[1]) * 1000 + (ticks / 100) * 1000
  } catch {
    return 0
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
