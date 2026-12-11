import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolve, sep } from 'node:path'
import { RateWindows, rateClientKey } from './rate-limit.mjs'
import { writeFileAtomic } from './atomic-file.mjs'
import { diskHasRoom } from './disk-guard.mjs'
import { readJsonBody as readBody } from './request-body.mjs'

const HOMEWORK_ROOT = resolve(process.env.FANOTES_HOMEWORK_DIR || '/var/lib/fanotes-homework')
const PUBLIC_ORIGIN = process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch'
const CHANNEL_PATTERN = /^[a-f0-9]{32}$/u
const MIN_SECRET_LENGTH = 12
const MAX_TASKS = 2_000
const MAX_BODY_BYTES = 512 * 1024
const TASK_FIELDS = Object.freeze([
  'id', 'title', 'notes', 'subject', 'dueDate', 'dueTime', 'done', 'kind', 'priority', 'createdAt', 'updatedAt',
])

const LESSON_START_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u
const EXTRA_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u
const MAX_EXTRA_FIELDS = 16
const MAX_EXTRA_BYTES = 2_000

/** `{ subject, start, key? }` with string fields, or null when `raw` is anything else. Never throws. */
export const sanitizeHomeworkLesson = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.subject !== 'string' || !raw.subject.trim() || raw.subject.length > 80) return null
  if (typeof raw.start !== 'string' || !LESSON_START_PATTERN.test(raw.start)) return null
  const lesson = { subject: raw.subject, start: raw.start }
  if (raw.key !== undefined && raw.key !== null) {
    if (typeof raw.key !== 'string' || raw.key.length > 200) return null
    lesson.key = raw.key
  }
  return lesson
}

/** Fields newer clients add to a task: kept (bounded in count and size), so a publish never strips them. */
const sanitizeExtraFields = (raw) => {
  const extra = {}
  let count = 0
  for (const key of Object.keys(raw)) {
    if (TASK_FIELDS.includes(key) || key === 'lesson' || !EXTRA_KEY_PATTERN.test(key)) continue
    let encoded
    try { encoded = JSON.stringify(raw[key]) } catch { continue }
    if (encoded === undefined || Buffer.byteLength(encoded) > MAX_EXTRA_BYTES) continue
    if (count >= MAX_EXTRA_FIELDS) break
    extra[key] = raw[key]
    count += 1
  }
  return extra
}

const rateWindows = new RateWindows()
// One write at a time per channel: every change reads the record, edits it and writes it back, so two overlapping
// requests would lose one of the changes (or put an old secret record back).
const channelLocks = new Map()
const lockChannel = async (channelId) => {
  const previous = channelLocks.get(channelId) ?? Promise.resolve()
  let release
  const mine = new Promise((resolveLock) => { release = resolveLock })
  const tail = previous.then(() => mine)
  channelLocks.set(channelId, tail)
  await previous
  return () => {
    release()
    if (channelLocks.get(channelId) === tail) channelLocks.delete(channelId)
  }
}
const DUMMY_HOMEWORK_SALT = randomBytes(16).toString('base64')
const DUMMY_HOMEWORK_HASH = randomBytes(32).toString('base64')

class HomeworkApiError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
  }
}

const fail = (status, publicMessage) => {
  throw new HomeworkApiError(status, publicMessage)
}

const denyBody = (error) => ({ error })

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

const scryptHash = (secret, salt) => new Promise((resolveHash, rejectHash) => {
  scrypt(secret, salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 }, (error, key) => {
    if (error) rejectHash(error)
    else resolveHash(key)
  })
})

export const createHomeworkSecretRecord = async (secret) => {
  const trimmed = String(secret || '').trim()
  if (trimmed.length < MIN_SECRET_LENGTH) fail(400, 'Das API-Passwort ist zu kurz.')
  const salt = randomBytes(16)
  const hash = await scryptHash(trimmed, salt)
  return { salt: salt.toString('base64'), hash: hash.toString('base64') }
}

export const verifyHomeworkSecret = async (secret, record) => {
  if (!record?.salt || !record?.hash) return false
  const trimmed = String(secret || '').trim()
  if (trimmed.length < MIN_SECRET_LENGTH) return false
  try {
    const expected = Buffer.from(record.hash, 'base64')
    const actual = await scryptHash(trimmed, Buffer.from(record.salt, 'base64'))
    if (expected.length !== actual.length) return false
    return timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

const isIsoDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  // 2026-02-31 would roll over to March: only dates that exist are accepted.
  return year >= 1 && parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
}
const isIsoTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)

export const sanitizeHomeworkApiTask = (raw) => {
  if (!raw || typeof raw !== 'object') return null
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (!title || title.length > 240) return null
  const now = new Date().toISOString()
  const lesson = sanitizeHomeworkLesson(raw.lesson)
  return {
    ...sanitizeExtraFields(raw),
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : createHash('sha256').update(`${title}:${now}`).digest('hex').slice(0, 32),
    title: title.slice(0, 240),
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 4_000) : '',
    subject: typeof raw.subject === 'string' ? raw.subject.trim().slice(0, 80) : '',
    dueDate: isIsoDate(raw.dueDate) ? raw.dueDate : null,
    dueTime: isIsoTime(raw.dueTime) ? raw.dueTime : null,
    done: Boolean(raw.done),
    kind: raw.kind === 'appointment' ? 'appointment' : 'homework',
    priority: raw.priority === 'high' ? 'high' : 'normal',
    createdAt: typeof raw.createdAt === 'string' && Number.isFinite(Date.parse(raw.createdAt)) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : now,
    ...(lesson ? { lesson } : {}),
  }
}

export const homeworkTasksToApiPayload = (tasks) => ({
  schemaVersion: 1,
  tasks: (Array.isArray(tasks) ? tasks : []).map(sanitizeHomeworkApiTask).filter(Boolean).slice(0, MAX_TASKS),
})

/** Null for a usable body, else the German error. Missing, null and empty clear a value; anything else must be valid. */
const invalidDateFields = (raw) => {
  if (!raw || typeof raw !== 'object') return null
  const blank = (value) => value === undefined || value === null || value === ''
  if (!blank(raw.dueDate) && !isIsoDate(raw.dueDate)) return 'Ungültiges Datum (JJJJ-MM-TT erwartet).'
  if (!blank(raw.dueTime) && !isIsoTime(raw.dueTime)) return 'Ungültige Uhrzeit (HH:MM erwartet).'
  return null
}

const TASK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,80}$/u

export const applyHomeworkTaskCreate = (tasks, raw) => {
  const title = typeof raw?.title === 'string' ? raw.title.trim() : ''
  if (!title) return { status: 400, error: 'Titel fehlt.', tasks }
  const badFields = invalidDateFields(raw)
  if (badFields) return { status: 400, error: badFields, tasks }
  if ((Array.isArray(tasks) ? tasks : []).length >= MAX_TASKS) {
    return { status: 400, error: 'Die Liste ist voll.', tasks }
  }
  const task = sanitizeHomeworkApiTask({
    ...raw,
    id: typeof raw?.id === 'string' && TASK_ID_PATTERN.test(raw.id.trim()) ? raw.id.trim() : randomBytes(16).toString('hex'),
    title,
  })
  if (!task) return { status: 400, error: 'Ungültiger Eintrag.', tasks }
  const current = Array.isArray(tasks) ? tasks : []
  if (current.some((entry) => entry.id === task.id)) {
    return { status: 409, error: 'Dieser Eintrag existiert bereits.', tasks: current }
  }
  return { status: 201, task, tasks: [task, ...current].slice(0, MAX_TASKS) }
}

export const applyHomeworkTaskPatch = (tasks, taskId, raw) => {
  const current = Array.isArray(tasks) ? tasks : []
  const index = current.findIndex((task) => task.id === taskId)
  if (index < 0) return { status: 404, error: 'Eintrag nicht gefunden.', tasks: current }
  const patch = raw && typeof raw === 'object' ? { ...raw } : {}
  // A malformed lesson in a patch is ignored (the stored one stays); an explicit null removes it.
  if (patch.lesson !== undefined && patch.lesson !== null && !sanitizeHomeworkLesson(patch.lesson)) delete patch.lesson
  const badFields = invalidDateFields(patch)
  if (badFields) return { status: 400, error: badFields, tasks: current }
  const next = sanitizeHomeworkApiTask({
    ...current[index],
    ...patch,
    id: current[index].id,
    createdAt: current[index].createdAt,
    updatedAt: new Date().toISOString(),
  })
  if (!next) return { status: 400, error: 'Ungültige Änderung.', tasks: current }
  const tasksNext = current.slice()
  tasksNext[index] = next
  return { status: 200, task: next, tasks: tasksNext }
}

export const applyHomeworkTaskDelete = (tasks, taskId) => {
  const current = Array.isArray(tasks) ? tasks : []
  if (!current.some((task) => task.id === taskId)) {
    return { status: 404, error: 'Eintrag nicht gefunden.', tasks: current }
  }
  return { status: 204, tasks: current.filter((task) => task.id !== taskId) }
}

export const resolveHomeworkApiQuery = ({ enabled, secretOk, payload }) => {
  if (!enabled || !payload || !secretOk) {
    return { status: 404, body: denyBody('Hausaufgaben-API ist nicht verfügbar.') }
  }
  return { status: 200, body: payload }
}

const safeJoin = (root, ...segments) => {
  const target = resolve(root, ...segments)
  if (target !== root && !target.startsWith(`${root}${sep}`)) fail(400, 'Ungültiger Pfad.')
  return target
}

const recordPath = (channelId) => safeJoin(HOMEWORK_ROOT, `${channelId}.json`)

const readRecord = async (channelId) => {
  try {
    const raw = JSON.parse(await fs.readFile(recordPath(channelId), 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    return raw
  } catch {
    return null
  }
}

const writeRecord = async (channelId, value) => {
  await fs.mkdir(HOMEWORK_ROOT, { recursive: true, mode: 0o700 })
  const target = recordPath(channelId)
  await writeFileAtomic(target, JSON.stringify(value))
}

const deleteRecord = async (channelId) => {
  try { await fs.unlink(recordPath(channelId)) } catch { /* already gone */ }
}

const readJsonBody = async (request) => {
  const parsed = await readBody(request, { maxBytes: MAX_BODY_BYTES, fail, emptyValue: {} })
  // `null`, a number or an array would crash the handlers below with a TypeError.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'Ungültiges JSON.')
  return parsed
}

const extractSecret = (request) => {
  const header = request.headers.authorization
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7).trim()
  const custom = request.headers['x-fanotes-homework-secret']
  return typeof custom === 'string' ? custom.trim() : ''
}

const assertPublishOrigin = (request) => {
  const origin = request.headers.origin
  if (!origin || origin === 'null') return
  if (origin !== PUBLIC_ORIGIN) fail(403, 'Diese Anfrage stammt nicht von FaNotes.')
}

const collectPublishSecrets = (request, body) => {
  const secrets = []
  if (typeof body?.secret === 'string' && body.secret) secrets.push(body.secret)
  if (typeof body?.previousSecret === 'string' && body.previousSecret) secrets.push(body.previousSecret)
  const headerSecret = extractSecret(request)
  if (headerSecret) secrets.push(headerSecret)
  return secrets
}

const matchesHomeworkRecord = async (record, secrets) => {
  for (const secret of secrets) {
    if (await verifyHomeworkSecret(secret, record)) return true
  }
  return false
}

const writeJson = (response, status, value) => {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, X-FaNotes-Homework-Secret',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  })
  response.end(body)
}

export const handleHomeworkRequest = async (request, response, url) => {
  if (url.pathname === '/api/v1/homework' && request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, X-FaNotes-Homework-Secret',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      'Access-Control-Max-Age': '600',
    })
    response.end()
    return true
  }
  const listMatch = /^\/api\/v1\/homework\/([a-f0-9]{32})$/u.exec(url.pathname)
  const tasksMatch = /^\/api\/v1\/homework\/([a-f0-9]{32})\/tasks$/u.exec(url.pathname)
  const taskMatch = /^\/api\/v1\/homework\/([a-f0-9]{32})\/tasks\/([A-Za-z0-9._:-]{1,80})$/u.exec(url.pathname)
  if (!listMatch && !tasksMatch && !taskMatch) return false
  const channelId = (listMatch || tasksMatch || taskMatch)[1]
  const taskId = taskMatch?.[2]
  if (!CHANNEL_PATTERN.test(channelId)) return false

  let releaseChannel = null
  try {
    let bodyCache = null
    const bodyOf = () => (bodyCache ??= readJsonBody(request))
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      // The body is read before the lock is taken, so a slow sender cannot hold up the channel's other writes.
      bodyCache = readJsonBody(request)
      await bodyCache.catch(() => undefined)
      releaseChannel = await lockChannel(channelId)
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Authorization, X-FaNotes-Homework-Secret, Content-Type, X-FaNotes-Homework',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'Access-Control-Max-Age': '600',
      })
      response.end()
      return true
    }

    const requireEnabledAuth = async () => {
      const record = await readRecord(channelId)
      if (!record?.enabled) fail(404, 'Hausaufgaben-API ist nicht verfügbar.')
      if (!(await verifyHomeworkSecret(extractSecret(request), record))) fail(401, 'Anmeldung fehlgeschlagen.')
      return record
    }

    const persistTasks = async (record, tasks) => {
      const payload = homeworkTasksToApiPayload(tasks)
      await writeRecord(channelId, {
        ...record,
        enabled: true,
        tasks: payload.tasks,
        updatedAt: new Date().toISOString(),
      })
      return payload
    }

    if (tasksMatch && request.method === 'POST') {
      rateLimit(`hw-post:${clientAddress(request)}`, 40, 60_000)
      const record = await requireEnabledAuth()
      const created = applyHomeworkTaskCreate(record.tasks, await bodyOf())
      if (created.status >= 400) {
        writeJson(response, created.status, denyBody(created.error))
        return true
      }
      await persistTasks(record, created.tasks)
      writeJson(response, 201, { ok: true, task: created.task })
      return true
    }

    if (taskMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      rateLimit(`hw-get:${clientAddress(request)}`, 40, 60_000)
      const record = await requireEnabledAuth()
      const task = (record.tasks || []).find((entry) => entry.id === taskId)
      if (!task) fail(404, 'Eintrag nicht gefunden.')
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        response.end()
        return true
      }
      writeJson(response, 200, { task: sanitizeHomeworkApiTask(task) })
      return true
    }

    if (taskMatch && request.method === 'PATCH') {
      rateLimit(`hw-patch:${clientAddress(request)}`, 40, 60_000)
      const record = await requireEnabledAuth()
      const patched = applyHomeworkTaskPatch(record.tasks, taskId, await bodyOf())
      if (patched.status >= 400) {
        writeJson(response, patched.status, denyBody(patched.error))
        return true
      }
      await persistTasks(record, patched.tasks)
      writeJson(response, 200, { ok: true, task: patched.task })
      return true
    }

    if (taskMatch && request.method === 'DELETE') {
      rateLimit(`hw-del:${clientAddress(request)}`, 40, 60_000)
      const record = await requireEnabledAuth()
      const removed = applyHomeworkTaskDelete(record.tasks, taskId)
      if (removed.status >= 400) {
        writeJson(response, removed.status, denyBody(removed.error))
        return true
      }
      await persistTasks(record, removed.tasks)
      response.writeHead(204, { 'Cache-Control': 'no-store' })
      response.end()
      return true
    }

    if (!listMatch) {
      writeJson(response, 405, denyBody('Diese Methode ist nicht erlaubt.'))
      return true
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      rateLimit(`hw-get:${clientAddress(request)}`, 40, 60_000)
      const record = await readRecord(channelId)
      const provided = extractSecret(request)
      const secretOk = record
        ? await verifyHomeworkSecret(provided, record)
        : await verifyHomeworkSecret(provided.length >= MIN_SECRET_LENGTH ? provided : 'x'.repeat(MIN_SECRET_LENGTH), { salt: DUMMY_HOMEWORK_SALT, hash: DUMMY_HOMEWORK_HASH })
      const result = resolveHomeworkApiQuery({
        enabled: Boolean(record?.enabled),
        secretOk,
        payload: record?.enabled ? homeworkTasksToApiPayload(record.tasks) : null,
      })
      if (request.method === 'HEAD') {
        response.writeHead(result.status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        response.end()
        return true
      }
      writeJson(response, result.status, result.body)
      return true
    }

    if (request.method === 'PUT') {
      rateLimit(`hw-put:${clientAddress(request)}`, 20, 60_000)
      assertPublishOrigin(request)
      const body = await bodyOf()
      const enabled = body.enabled === true
      const secret = typeof body.secret === 'string' ? body.secret : ''
      const existing = await readRecord(channelId)
      const secrets = collectPublishSecrets(request, body)
      if (existing && !(await matchesHomeworkRecord(existing, secrets))) {
        fail(401, 'Anmeldung fehlgeschlagen.')
      }
      if (!enabled) {
        await deleteRecord(channelId)
        writeJson(response, 200, { ok: true, enabled: false })
        return true
      }
      if (secret.length < MIN_SECRET_LENGTH) fail(400, 'Das API-Passwort ist zu kurz.')
      // Anyone may open a new channel (its id is chosen by the caller): that must not fill the disk the host needs.
      if (!existing && !await diskHasRoom(HOMEWORK_ROOT, MAX_BODY_BYTES)) fail(507, 'Der Speicher des Servers ist voll. Bitte später erneut versuchen.')
      const credential = await createHomeworkSecretRecord(secret)
      const payload = homeworkTasksToApiPayload(body.tasks)
      await writeRecord(channelId, {
        enabled: true,
        salt: credential.salt,
        hash: credential.hash,
        tasks: payload.tasks,
        updatedAt: new Date().toISOString(),
      })
      writeJson(response, 200, { ok: true, enabled: true, taskCount: payload.tasks.length })
      return true
    }

    if (request.method === 'DELETE') {
      // Each wrong guess costs a scrypt run: limit per client and per channel (a channel id is a capability).
      rateLimit(`hw-del-channel:${clientAddress(request)}`, 20, 60_000)
      rateLimit(`hw-del-chan:${channelId}`, 60, 60_000)
      assertPublishOrigin(request)
      const existing = await readRecord(channelId)
      if (existing && !(await matchesHomeworkRecord(existing, collectPublishSecrets(request, {})))) {
        fail(401, 'Anmeldung fehlgeschlagen.')
      }
      await deleteRecord(channelId)
      response.writeHead(204, { 'Cache-Control': 'no-store' })
      response.end()
      return true
    }

    writeJson(response, 405, denyBody('Diese Methode ist nicht erlaubt.'))
    return true
  } catch (error) {
    if (error instanceof HomeworkApiError) {
      writeJson(response, error.status, denyBody(error.publicMessage))
      return true
    }
    throw error
  } finally {
    releaseChannel?.()
  }
}
