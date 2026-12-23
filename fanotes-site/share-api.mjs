import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolve, sep } from 'node:path'
import { cleanIncomingShareNotes, mergeShareNotes, sanitizeSharePersonName } from './share-edit.mjs'
import { createShareLive, ShareLiveError } from './share-live.mjs'
import { verifyProfileOwner } from './profile-api.mjs'
import { createShareFiles, FILE_HASH, referencedFiles, SHARE_FILE_TYPES, ShareFileError } from './share-files.mjs'
import { accountFromRequest } from './account-identity.mjs'
import { diskHasRoom } from './disk-guard.mjs'
import { RateWindows, rateClientKey } from './rate-limit.mjs'
import { writeFileAtomic } from './atomic-file.mjs'
import { readJsonBody as readBody } from './request-body.mjs'
import { createLargeBodyGate, SHARE_BODY_BYTES, SHARE_LIMITS, SHARE_LIMITS_V1 } from './share-limits.mjs'

// Public note links. This store is not vault sync (/api/v1/sync).
// The link id is the capability: the desktop client uploads the readable
// title, the markdown, and a public drawing of the handwriting. The browser
// viewer reads the same record. Undo history is not accepted.
//
// Editable shares ("edit") are edited live: share-live.mjs keeps a Yjs document per note and writes
// its text back into this record. Joining returns an editor token; a name that holds a token (or a
// verified FaNotes username) cannot be used by somebody else on the same share.
//
// Notes are markdown by default. A PDF note, a handwriting page and an image note carry `type` and, for the PDF
// and the image, `file` (the bytes, uploaded once by hash through share-files.mjs). `sheet` is the geometry of the
// note's handwriting page (so a joiner's page has the same frame) and `pages` where the PDF pages sit on it (for
// the browser). A share made with an owner key (X-FaNotes-Share-Owner on its first PUT) only takes PUT, DELETE and
// file uploads with that key. A share made without one gets a key from the server (in the PUT answer), so nobody who
// only holds the link can change it. A share stored before owner keys existed is read-only without a key; the first
// key sent with a change becomes its owner key (see requireOwner).

const SHARE_ROOT = resolve(process.env.FANOTES_SHARE_DIR || '/var/lib/fanotes-shares')
const ID_PATTERN = /^[a-f0-9]{32}$/u
const MAX_NOTES = 400
const MAX_NOTE_CHARS = 500_000
const MAX_PATH_CHARS = 512
const MAX_TITLE_CHARS = 300

const rateWindows = new RateWindows()
const shareTails = new Map()

/** One writer at a time per link, so a stop cannot be overwritten by an older upload. */
const withShareLock = (id, task) => {
  const previous = shareTails.get(id) ?? Promise.resolve()
  const run = previous.then(task, task)
  const settled = run.then(() => undefined, () => undefined)
  shareTails.set(id, settled)
  settled.then(() => {
    if (shareTails.get(id) === settled) shareTails.delete(id)
  })
  return run
}

/** Share ids and file hashes in a log line become a short hash: the log must not carry a link's secret id. */
const redactIds = (text) => String(text).replace(/(?<![0-9a-f])[0-9a-f]{32,64}(?![0-9a-f])/giu, (hex) => `#${createHash('sha256').update(hex.toLowerCase()).digest('hex').slice(0, 8)}`)

class ShareApiError extends Error {
  constructor(status, publicMessage, extra = {}) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
    this.extra = extra
  }
}

const fail = (status, publicMessage, extra) => {
  throw new ShareApiError(status, publicMessage, extra)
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

const safeJoin = (root, name) => {
  const target = resolve(root, name)
  if (target !== root && !target.startsWith(`${root}${sep}`)) fail(400, 'Ungültiger Pfad.')
  return target
}

const recordPath = (id) => safeJoin(SHARE_ROOT, `${id}.json`)

const readRecord = async (id) => {
  try {
    const raw = JSON.parse(await fs.readFile(recordPath(id), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    return raw
  } catch {
    return null
  }
}

const writeRecord = async (id, value) => {
  await fs.mkdir(SHARE_ROOT, { recursive: true, mode: 0o700 })
  const target = recordPath(id)
  await writeFileAtomic(target, JSON.stringify(value))
}

const readJsonBody = (request) => readBody(request, { maxBytes: SHARE_BODY_BYTES, fail, emptyMessage: 'Ungültige Freigabe.' })

const boundedString = (value, maximum, label) => {
  if (typeof value !== 'string') fail(400, label)
  if (value.length > maximum) fail(413, 'Die Freigabe ist zu groß.')
  return value
}

const finiteNumber = (value) => {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

const TOO_LARGE = 'Die Freigabe ist zu groß.'

/** Refuses a note that is more than `limits`, by counting only: before any of it is copied. */
const requireInLimits = (note, limits) => {
  const strokes = Array.isArray(note.ink?.strokes) ? note.ink.strokes : []
  const fields = Array.isArray(note.textFields) ? note.textFields : []
  if (strokes.length > limits.strokes || fields.length > limits.textFields) fail(413, TOO_LARGE)
  let points = 0
  for (const stroke of strokes) {
    const length = Array.isArray(stroke?.points) ? stroke.points.length : 0
    points += length
    if (length > limits.pointsPerStroke || points > limits.points) fail(413, TOO_LARGE)
  }
  if (fields.some((field) => typeof field?.text === 'string' && field.text.length > limits.textFieldChars)) fail(413, TOO_LARGE)
}

const sanitizeShareInk = (value, limits) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.strokes)) return undefined
  const widthNumber = finiteNumber(value.width)
  const heightNumber = finiteNumber(value.height)
  const width = widthNumber !== null && widthNumber >= 200 && widthNumber <= 24000 ? Math.round(widthNumber) : 900
  const height = heightNumber !== null && heightNumber >= 200 && heightNumber <= 80000 ? Math.round(heightNumber) : 1273
  const strokes = []
  let pointsUsed = 0
  for (const entry of value.strokes) {
    if (strokes.length >= limits.strokes || pointsUsed >= limits.points) break
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.points)) continue
    const points = []
    for (const point of entry.points) {
      if (pointsUsed + points.length >= limits.points) break
      if (!point || typeof point !== 'object') continue
      const x = finiteNumber(point.x)
      const y = finiteNumber(point.y)
      if (x === null || y === null) continue
      points.push({
        x: Math.round(Math.max(-0.25, Math.min(1.25, x)) * 10000) / 10000,
        y: Math.round(Math.max(-0.25, Math.min(1.25, y)) * 10000) / 10000,
      })
      if (points.length >= limits.pointsPerStroke) break
    }
    if (!points.length) continue
    const widthValue = finiteNumber(entry.width)
    const opacityValue = finiteNumber(entry.opacity)
    strokes.push({
      color: typeof entry.color === 'string' && /^#[0-9a-fA-F]{6}$/u.test(entry.color) ? entry.color : '#20222b',
      width: widthValue !== null ? Math.max(0.5, Math.min(48, widthValue)) : 3.5,
      opacity: opacityValue !== null ? Math.max(0.08, Math.min(1, opacityValue)) : 1,
      points,
    })
    pointsUsed += points.length
  }
  const sections = sanitizeShareSections(value.sections)
  if (!strokes.length && !sections.length) return undefined
  return { width, height, strokes, ...(sections.length ? { sections } : {}) }
}

const clampUnit = (value, fallback) => {
  const number = finiteNumber(value)
  if (number === null) return fallback
  return Math.round(Math.max(0, Math.min(1, number)) * 10000) / 10000
}

const sanitizeShareSections = (value) => {
  if (!Array.isArray(value)) return []
  const sections = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const top = finiteNumber(entry.top)
    const bodyTop = finiteNumber(entry.bodyTop)
    if (top === null || bodyTop === null || !(bodyTop > top) || top < -0.25 || bodyTop > 1.5) continue
    const id = typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 64 ? entry.id : `section-${sections.length + 1}`
    const parentId = typeof entry.parentId === 'string' && entry.parentId.length > 0 && entry.parentId.length <= 64 && entry.parentId !== id
      ? entry.parentId
      : ''
    const title = typeof entry.title === 'string'
      ? entry.title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120)
      : ''
    const left = clampUnit(entry.left, 0)
    const right = clampUnit(entry.width, 1)
    if (!(right > left)) continue
    sections.push({
      id,
      ...(parentId ? { parentId } : {}),
      ...(title ? { title } : {}),
      top: Math.round(Math.max(-0.25, Math.min(1.25, top)) * 10000) / 10000,
      bodyTop: Math.round(Math.max(-0.25, Math.min(1.25, bodyTop)) * 10000) / 10000,
      ...(left ? { left } : {}),
      ...(right !== 1 ? { width: right } : {}),
    })
    if (sections.length >= 80) break
  }
  return sections
}

const sanitizeShareTextColumn = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const origin = (number) => {
    const parsed = finiteNumber(number)
    if (parsed === null || parsed < 0) return 0
    return Math.min(20000, Math.round(parsed))
  }
  const fontSize = finiteNumber(value.fontSize)
  const lineHeight = finiteNumber(value.lineHeight)
  const column = finiteNumber(value.column)
  const padX = finiteNumber(value.padX)
  const padY = finiteNumber(value.padY)
  return {
    originX: origin(value.originX),
    originY: origin(value.originY),
    column: column !== null ? Math.min(900, Math.max(540, Math.round(column))) : 820,
    padX: padX !== null ? Math.min(240, Math.max(0, Math.round(padX))) : 72,
    padY: padY !== null ? Math.min(240, Math.max(0, Math.round(padY))) : 78,
    fontSize: fontSize !== null ? Math.min(26, Math.max(12, Math.round(fontSize))) : 16,
    lineHeight: lineHeight !== null ? Math.min(2.2, Math.max(1.3, Math.round(lineHeight * 100) / 100)) : 1.72,
  }
}

const sanitizeShareTextFields = (value) => {
  if (!Array.isArray(value)) return []
  const fields = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const text = typeof entry.text === 'string' ? entry.text.slice(0, SHARE_LIMITS.textFieldChars) : ''
    if (!text.trim()) continue
    const page = finiteNumber(entry.page)
    const x = finiteNumber(entry.x)
    const y = finiteNumber(entry.y)
    const width = finiteNumber(entry.width)
    const fontSize = finiteNumber(entry.fontSize)
    fields.push({
      page: page !== null && Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
      x: x !== null ? Math.max(0, Math.min(1, x)) : 0.5,
      y: y !== null ? Math.max(0, Math.min(1, y)) : 0.5,
      width: width !== null ? Math.max(0.12, Math.min(0.92, width)) : 0.32,
      fontSize: fontSize !== null && Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 48 ? fontSize : 16,
      text,
    })
    if (fields.length >= SHARE_LIMITS.textFields) break
  }
  return fields
}

const NOTE_TYPES = new Set(['markdown', 'pdf', 'handwriting', 'image'])

const sanitizeShareFile = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const hash = typeof value.hash === 'string' ? value.hash.toLowerCase() : ''
  const size = finiteNumber(value.size)
  if (!FILE_HASH.test(hash) || !SHARE_FILE_TYPES.has(value.mime) || size === null || size < 1 || size > 2 ** 40) return undefined
  const name = typeof value.name === 'string' ? value.name.replace(/[\u0000-\u001f\u007f/\\]/gu, '').trim().slice(0, 200) : ''
  return { hash, mime: value.mime, size: Math.round(size), ...(name ? { name } : {}) }
}

/** Where the PDF pages (and blank side pages) sit on the note's sheet, 0-1 of its width and height. */
const sanitizeSharePages = (value) => {
  if (!Array.isArray(value)) return []
  const pages = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const page = finiteNumber(entry.page)
    const top = finiteNumber(entry.top)
    const left = finiteNumber(entry.left)
    const width = finiteNumber(entry.width)
    const height = finiteNumber(entry.height)
    if (page === null || !Number.isInteger(page) || page < 1 || page > 10000) continue
    if ([top, left, width, height].some((number) => number === null) || !(width > 0) || !(height > 0)) continue
    const rotation = finiteNumber(entry.rotation)
    const round = (number) => Math.round(Math.max(-0.5, Math.min(1.5, number)) * 1e6) / 1e6
    pages.push({
      page,
      ...(entry.side === true ? { side: true } : {}),
      top: round(top),
      left: round(left),
      width: round(width),
      height: round(height),
      ...(rotation === 90 || rotation === 180 || rotation === 270 ? { rotation } : {}),
    })
    if (pages.length >= 3000) break
  }
  return pages
}

const SHEET_BYTES = 64 * 1024

/** Plain JSON only (no prototype keys), a few levels deep, at most SHEET_BYTES. */
const plainJson = (value, depth = 0) => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (depth > 6) return null
  if (Array.isArray(value)) return value.slice(0, 2000).map((item) => plainJson(item, depth + 1))
  if (typeof value !== 'object') return null
  const out = {}
  for (const key of Object.keys(value).slice(0, 200)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key.length > 64) continue
    out[key] = plainJson(value[key], depth + 1)
  }
  return out
}

/** The geometry of a note's handwriting page without any strokes (they are live, or in `ink`). */
const sanitizeShareSheet = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const sheet = plainJson(value)
  if (!sheet || typeof sheet !== 'object') return undefined
  delete sheet.strokes
  delete sheet.hidden
  return JSON.stringify(sheet).length <= SHEET_BYTES ? sheet : undefined
}

/** The parts of a note that only its owner sets (by PUT): what it is and its file. POST /edit keeps them. */
const noteExtras = (note) => {
  const type = NOTE_TYPES.has(note?.type) ? note.type : 'markdown'
  const file = type === 'pdf' || type === 'image' ? sanitizeShareFile(note?.file) : undefined
  if ((type === 'pdf' || type === 'image') && !file) return {}
  const pages = type === 'pdf' ? sanitizeSharePages(note?.pages) : []
  const sheet = type === 'image' ? undefined : sanitizeShareSheet(note?.sheet)
  return {
    ...(type !== 'markdown' ? { type } : {}),
    ...(file ? { file } : {}),
    ...(pages.length ? { pages } : {}),
    ...(sheet ? { sheet } : {}),
  }
}

export const sanitizeSharePayload = (raw, id) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'Ungültige Freigabe.')
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) fail(400, 'Ungültige Freigabe.')
  if (raw.id !== id) fail(400, 'Die Freigabe-Kennung stimmt nicht.')
  if (raw.mode !== 'copy' && raw.mode !== 'live' && raw.mode !== 'edit') fail(400, 'Ungültige Freigabeart.')
  if (!Array.isArray(raw.notes) || raw.notes.length > MAX_NOTES) fail(400, 'Ungültige Freigabe.')
  // Version 2 is a note above the old limits: whole or not at all. Version 1 is cut at them, as the apps that send it do.
  const whole = raw.schemaVersion === 2
  const limits = whole && raw.mode !== 'edit' ? SHARE_LIMITS : SHARE_LIMITS_V1
  const notes = raw.notes.map((note) => {
    if (!note || typeof note !== 'object' || Array.isArray(note)) fail(400, 'Ungültige Notiz.')
    if (whole) requireInLimits(note, limits)
    const ink = sanitizeShareInk(note.ink, limits)
    const textFields = sanitizeShareTextFields(note.textFields)
    const textColumn = sanitizeShareTextColumn(note.textColumn)
    return {
      path: boundedString(note.path, MAX_PATH_CHARS, 'Ungültige Notiz.'),
      title: boundedString(typeof note.title === 'string' ? note.title : '', MAX_TITLE_CHARS, 'Ungültige Notiz.'),
      content: boundedString(note.content, MAX_NOTE_CHARS, 'Ungültige Notiz.'),
      ...(ink ? { ink } : {}),
      ...(textFields.length ? { textFields } : {}),
      ...(textColumn && (ink || textFields.length) ? { textColumn } : {}),
      ...noteExtras(note),
    }
  })
  return {
    schemaVersion: 1,
    id,
    mode: raw.mode,
    kind: raw.kind === 'folder' ? 'folder' : 'note',
    rootPath: boundedString(typeof raw.rootPath === 'string' ? raw.rootPath : '', MAX_PATH_CHARS, 'Ungültige Freigabe.'),
    title: boundedString(typeof raw.title === 'string' ? raw.title : '', MAX_TITLE_CHARS, 'Ungültige Freigabe.'),
    notes,
    updatedAt: boundedString(typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(), 40, 'Ungültige Freigabe.'),
    stopped: false,
  }
}

// What one POST /edit may bring, per note, before it is merged: twice what a stored note may hold (a client's copy
// plus its new strokes), so an honest edit always fits and a crafted one is refused before any work.
const EDIT_NOTE_STROKES = SHARE_LIMITS_V1.strokes * 2
const EDIT_NOTE_POINTS = SHARE_LIMITS_V1.points * 2
const EDIT_NOTE_FIELDS = 400
const EDIT_NOTE_SECTIONS = 160

export const boundEditNotes = (notes) => {
  if (!Array.isArray(notes) || notes.length > MAX_NOTES) fail(400, 'Ungültige Freigabe.')
  for (const note of notes) {
    if (!note || typeof note !== 'object') continue
    if (typeof note.content === 'string' && note.content.length > MAX_NOTE_CHARS) fail(413, 'Die Freigabe ist zu groß.')
    if (Array.isArray(note.textFields) && note.textFields.length > EDIT_NOTE_FIELDS) fail(413, 'Die Freigabe ist zu groß.')
    const ink = note.ink
    if (!ink || typeof ink !== 'object') continue
    if (Array.isArray(ink.sections) && ink.sections.length > EDIT_NOTE_SECTIONS) fail(413, 'Die Freigabe ist zu groß.')
    if (!Array.isArray(ink.strokes)) continue
    if (ink.strokes.length > EDIT_NOTE_STROKES) fail(413, 'Die Freigabe ist zu groß.')
    let points = 0
    for (const stroke of ink.strokes) {
      points += Array.isArray(stroke?.points) ? stroke.points.length : 0
      if (points > EDIT_NOTE_POINTS) fail(413, 'Die Freigabe ist zu groß.')
    }
  }
}

const PRESENT_MS = 30_000

/** A client's own id (a random string it chose): word characters, dot and dash, at most 64. Anything else is '' (no id). */
const cleanClientId = (value) => (typeof value === 'string' ? value.replace(/[^\w.-]/gu, '').slice(0, 64) : '')

/** The note a person has open (its share path); '' when the client did not say (older clients, folder sessions). */
const presencePath = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 1024) : '')

const freshPresent = (present, now = Date.now()) => {
  if (!Array.isArray(present)) return []
  const people = []
  for (const entry of present) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const name = sanitizeSharePersonName(entry.name)
    const clientId = cleanClientId(entry.clientId)
    const seenAt = finiteNumber(entry.seenAt)
    if (!name || !clientId || seenAt === null || now - seenAt >= PRESENT_MS) continue
    if (people.some((person) => person.clientId === clientId)) continue
    const path = presencePath(entry.path)
    people.push({ name, clientId, seenAt, ...(path ? { path } : {}) })
    if (people.length >= 80) break
  }
  return people
}

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/u
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,64}$/u
const HASH_PATTERN = /^[a-f0-9]{64}$/u
const tokenHash = (token) => createHash('sha256').update(token, 'utf8').digest('hex')

/** The editor list as stored: names plus the hashes of their editor tokens. Never sent to anyone. */
const storedEditors = (editors) => {
  if (!Array.isArray(editors)) return []
  const people = []
  for (const entry of editors) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const name = sanitizeSharePersonName(entry.name)
    if (!name || people.some((person) => person.name === name)) continue
    const account = sanitizeSharePersonName(entry.account)
    const tokens = Array.isArray(entry.tokens) ? entry.tokens.filter((hash) => typeof hash === 'string' && HASH_PATTERN.test(hash)).slice(-8) : []
    people.push({
      name,
      ...(account ? { account } : {}),
      ...(entry.verified === true ? { verified: true } : {}),
      ...(entry.accountVerified === true ? { accountVerified: true } : {}),
      ...(entry.accountVerified === true && typeof entry.accountId === 'string' && ACCOUNT_ID_PATTERN.test(entry.accountId) ? { accountId: entry.accountId } : {}),
      ...(tokens.length ? { tokens } : {}),
    })
    if (people.length >= 80) break
  }
  return people
}

/** The editor list everybody may see: names (and the account name), no token hashes. */
const editorRecords = (editors) => storedEditors(editors).map((person) => (
  person.account ? { name: person.name, account: person.account } : { name: person.name }
))

const presentedToken = (request) => {
  const value = request.headers['x-fanotes-share-token']
  return typeof value === 'string' && TOKEN_PATTERN.test(value) ? value : ''
}

/** A name somebody holds: it has an editor token or a verified FaNotes username. */
const isClaimed = (person) => Boolean(person && (person.verified || person.accountVerified || person.tokens?.length))

/** An account-verified editor belongs to one account id. Entries from before the id was stored bind on the next matching join. */
const accountOwnsPerson = (person, account) => !person.accountId || person.accountId === account?.id

const holdsToken = (person, token) => Boolean(person && token && person.tokens?.includes(tokenHash(token)))

const editorForToken = (record, token) => (
  token ? storedEditors(record?.editors).find((person) => holdsToken(person, token)) ?? null : null
)

/** Older clients send only a name: that still works for a name nobody holds a token for. */
const mayActAs = (record, name, token) => {
  const person = storedEditors(record.editors).find((entry) => entry.name === name)
  if (!person) return false
  return !isClaimed(person) || holdsToken(person, token)
}

const publicShareRecord = (record) => {
  const { history: _history, present: _present, ownerHash: _ownerHash, ...rest } = record
  return {
    ...rest,
    ...(record.mode === 'edit' ? { editors: editorRecords(record.editors), revision: Number.isInteger(record.revision) ? record.revision : 1 } : {}),
  }
}

const sessionBody = (record) => {
  const present = freshPresent(record.present)
  // People editing live are in the note too; older clients list them from here.
  const now = Date.now()
  for (const person of typeof record.id === 'string' ? shareLive.presentPeople(record.id) : []) {
    if (present.some((entry) => entry.name === person.name && (entry.path ?? '') === person.path)) continue
    present.push({ name: person.name, clientId: `live-${present.length}`, seenAt: now, ...(person.path ? { path: person.path } : {}) })
  }
  return {
    revision: Number.isInteger(record.revision) ? record.revision : 1,
    notes: record.notes,
    editors: editorRecords(record.editors),
    present,
  }
}

/**
 * The poll answer. A client that already holds `since` (the revision it last adopted) gets the people but not
 * the notes again: every poll used to carry every stroke of the share, once a second per open editor.
 */
export const sessionBodyFor = (record, since) => {
  const body = sessionBody(record)
  if (Number.isInteger(since) && since === body.revision) {
    const { notes, ...rest } = body
    return { ...rest, unchanged: true }
  }
  return body
}

const requireEditable = (record) => {
  if (!record) fail(404, 'Nicht gefunden.')
  if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
  if (record.mode !== 'edit') fail(409, 'Diese Freigabe kann nicht bearbeitet werden.')
  return record
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Accept, Content-Type, Authorization, If-None-Match, X-FaNotes-Account, X-FaNotes-Share, X-FaNotes-Share-Token, X-FaNotes-Share-Owner',
  'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Disposition',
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

const shareRoute = (pathname) => {
  const match = /^\/api\/v1\/share\/([a-f0-9]{32})(?:\/(join|edit|editors|presence|session|watch|live\/poll|live\/state|live\/send|files\/([a-f0-9]{64})))?$/u.exec(pathname)
  if (!match || !ID_PATTERN.test(match[1])) return null
  return { id: match[1], action: match[3] ? 'file' : match[2] || '', hash: match[3] || '' }
}

/** The owner key of a share made with one (X-FaNotes-Share-Owner on its first PUT). */
const presentedOwnerKey = (request) => {
  const value = request.headers['x-fanotes-share-owner']
  return typeof value === 'string' && TOKEN_PATTERN.test(value) ? value : ''
}

const hashEquals = (left, right) => {
  const a = Buffer.from(String(left), 'utf8')
  const b = Buffer.from(String(right), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Transition switch for the rollout: shares made without an owner key stay writable without one, as before, so
 * released apps that do not send owner keys yet (desktop 2026.11.6, Android before 2026.12) can still update and
 * end their own shares. Shares that have an owner key are always protected. Set FANOTES_SHARE_KEYLESS_WRITES=0 once
 * those versions are gone: then whoever only has the link cannot change or end a keyless share either.
 */
const keylessWritesAllowed = () => process.env.FANOTES_SHARE_KEYLESS_WRITES !== '0'

/** Ids and keys the client chose: a random one has many different characters, `000…01` or `aaaa…` has not. */
const distinctCharacters = (value) => new Set(String(value)).size
const MIN_ID_CHARACTERS = 8
const MIN_KEY_CHARACTERS = 10

const requireStrongOwnerKey = (key) => {
  if (key && distinctCharacters(key) < MIN_KEY_CHARACTERS) fail(400, 'Der Besitzer-Schlüssel der Freigabe ist zu einfach.')
}

/**
 * Changes need the owner key. A share stored without one (made before owner keys, or by an older app) is read-only
 * for a request without a key; a request with a key adopts it (the caller stores it), so the owner's updated app
 * takes the share over. Until then, anybody with the link could change such a share anyway: a key only closes that.
 */
const requireOwner = (record, request) => {
  if (!record) return
  const key = presentedOwnerKey(request)
  if (typeof record.ownerHash === 'string') {
    if (!key || !hashEquals(tokenHash(key), record.ownerHash)) fail(403, 'Nur die Person, die die Datei geteilt hat, kann das ändern.')
    return
  }
  if (!key && !keylessWritesAllowed()) fail(403, 'Nur die Person, die die Datei geteilt hat, kann das ändern.')
  requireStrongOwnerKey(key)
}

/** Extras (type, file, pages, sheet) of the notes of `from`, by path, put onto `notes` (POST /edit cannot change them). */
const keepNoteExtras = (notes, from, keepMissing = false) => notes.map((note) => {
  const source = Array.isArray(from) ? from.find((item) => item?.path === note?.path) : null
  if (!source && keepMissing) return note
  const { type: _type, file: _file, pages: _pages, sheet: _sheet, ...rest } = note
  if (!source) return rest
  return {
    ...rest,
    ...(source.type ? { type: source.type } : {}),
    ...(source.file ? { file: source.file } : {}),
    ...(source.pages ? { pages: source.pages } : {}),
    ...(source.sheet ? { sheet: source.sheet } : {}),
  }
})

const shareFiles = createShareFiles({ root: SHARE_ROOT })

const MIME_HEADER = /^[a-z]+\/[a-z0-9.+-]+$/u

const shareLive = createShareLive({ root: SHARE_ROOT, readRecord, writeRecord, withShareLock })
const liveSweep = setInterval(() => { void shareLive.sweep().catch(() => undefined) }, 5 * 60_000)
liveSweep.unref?.()

/** Writes pending live text into the share records (on shutdown). */
export const flushShareLive = () => shareLive.flushAll()

/** Answers every open long poll and forgets the live state in memory (shutdown; tests use it as a restart). */
export const releaseShareLive = () => shareLive._forget()

const intParam = (url, name) => {
  const raw = url.searchParams.get(name) ?? ''
  return /^\d{1,12}$/u.test(raw) ? Number(raw) : 0
}

// Long polls one network holds open at once: a classroom behind one address (each viewer or editor holds one or
// two), not hundreds from a script.
const MAX_OPEN_POLLS_PER_CLIENT = 128
const openPolls = new Map()

const holdingPoll = async (request, task) => {
  const key = clientAddress(request)
  const open = openPolls.get(key) ?? 0
  if (open >= MAX_OPEN_POLLS_PER_CLIENT) fail(429, 'Zu viele offene Abfragen.')
  openPolls.set(key, open + 1)
  try {
    return await task()
  } finally {
    const left = (openPolls.get(key) ?? 1) - 1
    if (left > 0) openPolls.set(key, left)
    else openPolls.delete(key)
  }
}

const largeBodyTurn = createLargeBodyGate()

/** Aborted when the client goes away, so a long poll does not wait for nobody. */
const closeSignal = (request, response) => {
  const controller = new AbortController()
  const abort = () => controller.abort()
  request.once('aborted', abort)
  response.once('close', abort)
  return controller.signal
}

export const handleShareRequest = async (request, response, url) => {
  if (url.pathname !== '/api/v1/share' && !url.pathname.startsWith('/api/v1/share/')) return false
  let endTurn = () => {}
  try {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'Cache-Control': 'no-store', ...corsHeaders })
      response.end()
      return true
    }
    const route = shareRoute(url.pathname)
    if (!route) fail(400, 'Ungültige Freigabe-Kennung.')
    const { id, action } = route

    if (action === 'file') {
      const hash = route.hash
      if (request.method === 'PUT') {
        rateLimit(`share-file-put:${clientAddress(request)}`, 60, 60_000)
        const record = await readRecord(id)
        if (!record) fail(404, 'Nicht gefunden.')
        if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
        // Only the owner uploads, and only to a share made with an owner key: nobody else fills it with files.
        if (typeof record.ownerHash !== 'string') fail(403, 'Nur die Person, die die Datei geteilt hat, kann das ändern.')
        requireOwner(record, request)
        const named = referencedFiles(record).get(hash)
        const mime = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
        if (!MIME_HEADER.test(mime)) fail(415, 'Dieser Dateityp kann nicht geteilt werden.')
        if (named && named.mime !== mime) fail(415, 'Die Datei hat nicht den angegebenen Typ.')
        if (!named) fail(409, 'Keine Notiz dieser Freigabe nennt diese Datei.')
        if (!await diskHasRoom(SHARE_ROOT, Number(request.headers['content-length']) || 0)) fail(507, 'Der Speicher des Servers ist voll. Bitte später erneut versuchen.')
        const stored = await shareFiles.put(id, hash, mime, request, (task) => withShareLock(id, async () => {
          const current = await readRecord(id)
          if (!current) fail(404, 'Nicht gefunden.')
          if (current.stopped) fail(410, 'Diese Freigabe wurde beendet.')
          return task()
        }))
        writeJson(response, stored.stored ? 201 : 200, { ok: true, hash, size: stored.size })
        return true
      }
      if (request.method === 'GET' || request.method === 'HEAD') {
        rateLimit(`share-file-get:${clientAddress(request)}`, 240, 60_000)
        const record = await readRecord(id)
        if (!record) fail(404, 'Nicht gefunden.')
        if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
        // Holding the link is what membership of a link share is (view or edit alike): a file only while a note names it.
        const file = referencedFiles(record).get(hash)
        if (!file) fail(404, 'Nicht gefunden.')
        await shareFiles.send(request, response, id, { hash, ...file }, corsHeaders)
        return true
      }
      writeJson(response, 405, { error: 'Nur GET, HEAD und PUT sind für Dateien erlaubt.' }, { Allow: 'GET, HEAD, PUT, OPTIONS' })
      return true
    }

    if (request.method === 'PUT' && !action) {
      rateLimit(`share-put:${clientAddress(request)}`, 60, 60_000)
      endTurn = await largeBodyTurn(request) ?? fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.')
      const payload = sanitizeSharePayload(await readJsonBody(request), id)
      const ownerKey = presentedOwnerKey(request)
      let issuedKey = ''
      await withShareLock(id, async () => {
        let existing = await readRecord(id)
        if (existing?.stopped) fail(410, 'Diese Freigabe wurde beendet.')
        requireOwner(existing, request)
        if (!existing) {
          if (distinctCharacters(id) < MIN_ID_CHARACTERS) fail(400, 'Die Freigabe-Kennung ist zu einfach.')
          requireStrongOwnerKey(ownerKey)
          rateLimit(`share-new:${clientAddress(request)}`, 30, 60 * 60_000)
          if (!await diskHasRoom(SHARE_ROOT)) fail(507, 'Der Speicher des Servers ist voll. Bitte später erneut versuchen.')
        }
        // The request proved (or, for a share stored without a key, adopted) the owner key.
        const owned = typeof existing?.ownerHash === 'string' || Boolean(ownerKey)
        if (typeof existing?.ownerHash === 'string') payload.ownerHash = existing.ownerHash
        else if (ownerKey) payload.ownerHash = tokenHash(ownerKey)
        else if (!existing && !keylessWritesAllowed()) {
          // An app without owner keys (Android before 2026.12, desktop before 2026.11.7): the server makes the key.
          // That app cannot change the share afterwards, but neither can anybody else who has the link.
          issuedKey = randomBytes(32).toString('base64url')
          payload.ownerHash = tokenHash(issuedKey)
        }
        let removedPaths = []
        if (payload.mode === 'edit') {
          if (existing?.mode === 'edit' && Array.isArray(existing.notes) && owned) {
            const uploadedPaths = new Set(payload.notes.map((note) => note.path))
            if (existing.notes.some((note) => !uploadedPaths.has(note?.path))) {
              // Notes leave the share: live text not in the record yet goes in first, so nothing typed is lost.
              await shareLive.beforeRecordEdit(id)
              existing = await readRecord(id) ?? existing
            }
          }
          payload.editors = storedEditors(existing?.editors)
          payload.present = freshPresent(existing?.present)
          payload.revision = Number.isInteger(existing?.revision) ? existing.revision : 1
          payload.history = Array.isArray(existing?.history) ? existing.history.slice(-4) : []
          if (existing?.mode === 'edit' && Array.isArray(existing.notes)) {
            // The notes are edited live: the owner's upload keeps their text, handwriting and text boxes. What a note
            // is and its file come from the owner (a replaced PDF), and a note new in the upload joins the share.
            // The owner's upload also says which notes are shared: a note it leaves out (removed from the folder,
            // or moved out of it) is no longer public.
            const uploaded = payload.notes
            const uploadedPaths = new Set(uploaded.map((note) => note.path))
            const existingPaths = new Set(existing.notes.map((note) => note?.path))
            const stays = owned ? existing.notes.filter((note) => uploadedPaths.has(note?.path)) : existing.notes
            const kept = owned ? keepNoteExtras(stays, uploaded, true) : existing.notes
            const added = owned
              ? uploaded.filter((note) => !existingPaths.has(note.path)).slice(0, Math.max(0, MAX_NOTES - kept.length))
              : []
            removedPaths = owned ? existing.notes.map((note) => note?.path).filter((path) => typeof path === 'string' && !uploadedPaths.has(path)) : []
            payload.notes = [...kept, ...added]
            payload.revision = Number.isInteger(existing.revision) ? existing.revision : 1
            if (removedPaths.length) {
              // A new revision, so open editors drop the removed notes; the old list stays a merge base.
              payload.history = [...payload.history, { revision: payload.revision, notes: existing.notes }].slice(-4)
              payload.revision += 1
            }
          }
        }
        await writeRecord(id, payload)
        await shareFiles.sweep(id, payload).catch(() => undefined)
        if (existing?.mode === 'edit' && payload.mode !== 'edit') await shareLive.dropNotes(id, [])
        else if (removedPaths.length) {
          await shareLive.dropNotes(id, payload.notes.map((note) => note.path))
          await shareLive.afterRecordEdit(id, payload, existing.notes)
        }
      })
      writeJson(response, 200, { ok: true, id, ...(issuedKey ? { ownerKey: issuedKey } : {}) })
      return true
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && !action) {
      rateLimit(`share-get:${clientAddress(request)}`, 120, 60_000)
      const record = await readRecord(id)
      if (!record) {
        writeJson(response, 404, { error: 'Nicht gefunden.' })
        return true
      }
      if (record.stopped) {
        writeJson(response, 410, { stopped: true, notes: [] })
        return true
      }
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...corsHeaders })
        response.end()
        return true
      }
      writeJson(response, 200, publicShareRecord(record))
      return true
    }

    if (request.method === 'GET' && action === 'session') {
      rateLimit(`share-session:${clientAddress(request)}`, 240, 60_000)
      const record = requireEditable(await readRecord(id))
      record.present = freshPresent(record.present)
      const since = /^\d{1,9}$/u.test(url.searchParams.get('since') ?? '') ? Number(url.searchParams.get('since')) : null
      writeJson(response, 200, sessionBodyFor(record, since))
      return true
    }

    if (request.method === 'POST' && action === 'join') {
      rateLimit(`share-join:${clientAddress(request)}`, 60, 60_000)
      const body = await readJsonBody(request)
      const name = sanitizeSharePersonName(body?.name)
      if (!name) fail(400, 'Ungültige Freigabe.')
      const account = sanitizeSharePersonName(body?.account)
      const token = presentedToken(request)
      // A FaNotes username proven by its owner secret: the same person may join from another device.
      // Signed in to a FaNotes account: the account's username (stored on the account, the same on every device)
      // proves the name with the sync session alone. The device-secret proof above stays for names claimed before.
      const sessionAccount = body?.viaAccount === true ? await accountFromRequest(request) : null
      if (body?.viaAccount === true && !sessionAccount) fail(401, 'Bitte erneut anmelden.')
      const byAccount = Boolean(sessionAccount?.username && sessionAccount.username === name)
      if (sessionAccount && !byAccount) fail(403, 'Der Name muss dem Benutzernamen deines Kontos entsprechen.')
      const byProfile = Boolean(account && account === name && await verifyProfileOwner(account, body?.ownerId))
      const verified = byAccount || byProfile
      const joined = await withShareLock(id, async () => {
        const record = requireEditable(await readRecord(id))
        const people = storedEditors(record.editors)
        let person = people.find((entry) => entry.name === name)
        const holds = holdsToken(person, token)
        // A verified name also holds its other spellings (usernames are unique ignoring case).
        const sameLetters = !person && !verified && people.find((entry) => (entry.verified || entry.accountVerified) && entry.name.toLowerCase() === name.toLowerCase())
        if (sameLetters) fail(409, 'Dieser Name wird in dieser Freigabe schon verwendet.', { taken: true })
        // The two proofs name separate namespaces (public profile names, sync usernames). A name verified by one
        // of them is not taken over by the other unless the same device holds its token.
        const proofAllows = !person || (!person.verified && !person.accountVerified && verified)
          || (person.verified && byProfile) || (person.accountVerified && byAccount && accountOwnsPerson(person, sessionAccount))
        if (person && isClaimed(person) && !holds && !proofAllows) {
          fail(409, 'Dieser Name wird in dieser Freigabe schon verwendet.', { taken: true })
        }
        if (!person) {
          if (people.length >= 80) fail(409, 'Diese Freigabe hat schon zu viele Personen.')
          // New names from one network on one link: a few people, not a list filled by a script.
          rateLimit(`share-join-new:${clientAddress(request)}:${id}`, 12, 60 * 60_000)
          person = { name }
          people.push(person)
        }
        if (verified) {
          // The username is proven here for the first time: tokens handed out before went to whoever typed the
          // name (it may have been somebody else), so only the one this device presents keeps working.
          if (person.verified !== true && person.accountVerified !== true) person.tokens = holds ? [tokenHash(token)] : []
          if (byProfile) person.verified = true
          if (byAccount) {
            person.accountVerified = true
            // Bound to the account id: a username freed by an account deletion and registered again is another account.
            person.accountId = sessionAccount.id
          }
          person.account = byAccount ? sessionAccount.username : account
        }
        // Only clients that edit live ask for a token. An older client's join must not claim the name,
        // or its own name-only POST /edit would be refused afterwards.
        const wantsToken = body?.token === true
        const issued = holds ? token : wantsToken ? randomBytes(24).toString('base64url') : ''
        if (issued && !holds) person.tokens = [...(person.tokens ?? []), tokenHash(issued)].slice(-8)
        record.editors = people
        await writeRecord(id, record)
        return { editors: editorRecords(people), ...(issued ? { token: issued } : {}) }
      })
      writeJson(response, 200, joined)
      return true
    }

    if (request.method === 'GET' && action === 'live/poll') {
      rateLimit(`share-poll:${clientAddress(request)}`, 3000, 60_000)
      const clientId = cleanClientId(url.searchParams.get('f'))
      const body = await holdingPoll(request, () => shareLive.poll(id, {
        since: intParam(url, 'since'),
        pseq: intParam(url, 'p'),
        clientId,
        signal: closeSignal(request, response),
      }))
      if (response.writableEnded || response.destroyed) return true
      writeJson(response, body.stopped ? 410 : 200, body)
      return true
    }

    if (request.method === 'GET' && action === 'live/state') {
      rateLimit(`share-state:${clientAddress(request)}`, 600, 60_000)
      const path = url.searchParams.get('c') ?? ''
      if (!path || path.length > MAX_PATH_CHARS) fail(400, 'Ungültige Notiz.')
      writeJson(response, 200, await shareLive.state(id, { path, since: intParam(url, 'since') }))
      return true
    }

    if (request.method === 'POST' && action === 'live/send') {
      rateLimit(`share-send:${clientAddress(request)}`, 6000, 60_000)
      const token = presentedToken(request)
      const record = requireEditable(await readRecord(id))
      const editor = editorForToken(record, token)
      if (!editor) fail(403, 'Diese Freigabe kann nicht bearbeitet werden.')
      const body = await readJsonBody(request)
      const path = typeof body?.c === 'string' && body.c.length <= MAX_PATH_CHARS ? body.c : ''
      if (!path || typeof body?.k !== 'string' || typeof body?.d !== 'string') fail(400, 'Ungültige Änderung.')
      const sent = await shareLive.send(id, { path, kind: body.k, data: body.d, clientId: body.f, editor })
      writeJson(response, 200, sent)
      return true
    }

    if (request.method === 'GET' && action === 'watch') {
      rateLimit(`share-watch:${clientAddress(request)}`, 600, 60_000)
      const body = await holdingPoll(request, () => shareLive.watch(id, { rev: intParam(url, 'rev'), signal: closeSignal(request, response) }))
      if (response.writableEnded || response.destroyed) return true
      writeJson(response, 200, body)
      return true
    }

    if (request.method === 'POST' && action === 'editors') {
      // The owner takes a person off an editable link: their name, editor tokens and presence go.
      rateLimit(`share-editors:${clientAddress(request)}`, 60, 60_000)
      const body = await readJsonBody(request)
      const name = sanitizeSharePersonName(body?.remove)
      if (!name) fail(400, 'Ungültige Freigabe.')
      const editors = await withShareLock(id, async () => {
        const record = requireEditable(await readRecord(id))
        if (typeof record.ownerHash !== 'string') fail(403, 'Nur die Person, die die Datei geteilt hat, kann das ändern.')
        requireOwner(record, request)
        const people = storedEditors(record.editors)
        const left = people.filter((person) => person.name !== name)
        if (left.length !== people.length) {
          record.editors = left
          record.present = freshPresent(record.present).filter((person) => person.name !== name)
          await writeRecord(id, record)
        }
        return editorRecords(left)
      })
      writeJson(response, 200, { editors })
      return true
    }

    if (request.method === 'POST' && action === 'presence') {
      rateLimit(`share-presence:${clientAddress(request)}`, 240, 60_000)
      const body = await readJsonBody(request)
      const name = sanitizeSharePersonName(body?.name)
      const clientId = cleanClientId(body?.clientId)
      if (!name || !clientId) fail(400, 'Ungültige Freigabe.')
      const present = await withShareLock(id, async () => {
        const record = requireEditable(await readRecord(id))
        if (!mayActAs(record, name, presentedToken(request))) fail(403, 'Diese Freigabe kann nicht bearbeitet werden.')
        const people = freshPresent(record.present).filter((person) => person.clientId !== clientId)
        const path = presencePath(body.path)
        if (body.present !== false) people.push({ name, clientId, seenAt: Date.now(), ...(path ? { path } : {}) })
        record.present = people
        await writeRecord(id, record)
        return people
      })
      writeJson(response, 200, { present })
      return true
    }

    if (request.method === 'POST' && action === 'edit') {
      rateLimit(`share-edit:${clientAddress(request)}`, 240, 60_000)
      endTurn = await largeBodyTurn(request) ?? fail(429, 'Zu viele Anfragen. Bitte später erneut versuchen.')
      const body = await readJsonBody(request)
      const name = sanitizeSharePersonName(body?.name)
      const clientId = cleanClientId(body?.clientId)
      const baseRevision = finiteNumber(body?.baseRevision)
      if (!name || !clientId || baseRevision === null || !Array.isArray(body?.notes)) fail(400, 'Ungültige Freigabe.')
      // Bounded before any merge work: the merge is linear, but not free.
      boundEditNotes(body.notes)
      if (Array.isArray(body.baseNotes)) boundEditNotes(body.baseNotes)
      const token = presentedToken(request)
      const saved = await withShareLock(id, async () => {
        // Live text that is not in the record yet goes in first, so this merge sees it.
        await shareLive.beforeRecordEdit(id)
        const record = requireEditable(await readRecord(id))
        if (!mayActAs(record, name, token)) fail(403, 'Diese Freigabe kann nicht bearbeitet werden.')
        const revision = Number.isInteger(record.revision) ? record.revision : 1
        const history = Array.isArray(record.history) ? record.history : []
        const supplied = Array.isArray(body.baseNotes) ? body.baseNotes : null
        if (supplied && supplied.length > MAX_NOTES) fail(400, 'Ungültige Freigabe.')
        const historic = history.find((item) => item && item.revision === baseRevision)?.notes
        // A base the history no longer stores must not be replaced by the current notes.
        // That made a stale snapshot look unchanged and wiped newer edits.
        const baseNotes = supplied
          ?? (baseRevision === revision ? record.notes : historic)
        if (!baseNotes) fail(409, 'Diese Freigabe kann nicht bearbeitet werden.')
        const previousNotes = Array.isArray(record.notes) ? record.notes : []
        const incomingNotes = cleanIncomingShareNotes(body.notes, baseNotes)
        if (!incomingNotes) fail(400, 'Ungültige Freigabe.')
        let merged = keepNoteExtras(mergeShareNotes(baseNotes, record.notes, incomingNotes), record.notes)
        if (body.liveText === true) {
          // This client edits the text live; here it only sends handwriting and text boxes.
          merged = merged.map((note) => {
            const current = Array.isArray(record.notes) ? record.notes.find((item) => item?.path === note.path) : null
            return current ? { ...note, title: current.title, content: current.content } : note
          })
        }
        const sanitized = sanitizeSharePayload({
          schemaVersion: 1,
          id,
          mode: 'edit',
          kind: record.kind,
          rootPath: record.rootPath,
          title: record.title,
          notes: merged,
          updatedAt: new Date().toISOString(),
        }, id)
        const changed = JSON.stringify(sanitized.notes) !== JSON.stringify(record.notes)
        if (changed) {
          record.history = [...history, { revision, notes: record.notes }].slice(-4)
          record.revision = revision + 1
          record.notes = sanitized.notes
          record.updatedAt = sanitized.updatedAt
        }
        const people = freshPresent(record.present).filter((person) => person.clientId !== clientId)
        const path = presencePath(body.path)
        people.push({ name, clientId, seenAt: Date.now(), ...(path ? { path } : {}) })
        record.present = people
        await writeRecord(id, record)
        // Also after an ink-only edit (liveText): the live documents must know the record's new revision, or the
        // next load would take the record's text over text typed since.
        if (changed) await shareLive.afterRecordEdit(id, record, previousNotes)
        return record
      })
      writeJson(response, 200, sessionBody(saved))
      return true
    }

    if (request.method === 'DELETE' && !action) {
      rateLimit(`share-delete:${clientAddress(request)}`, 60, 60_000)
      await withShareLock(id, async () => {
        const record = await readRecord(id)
        // Ending an ended share again changes nothing, so it needs no key (an app retrying its stop gets its 200).
        if (!record?.stopped) requireOwner(record, request)
        if (record && !record.stopped) {
          // Only the fact that the link was ended stays (the answer is 410, and the id cannot be taken again):
          // no title, paths, editors or keys.
          await writeRecord(id, { schemaVersion: 1, id, stopped: true, stoppedAt: new Date().toISOString() })
        }
        await shareLive.stop(id)
        await shareFiles.removeAll(id)
      })
      writeJson(response, 200, { ok: true, stopped: true })
      return true
    }

    writeJson(response, 405, { error: 'Nur GET, PUT, POST und DELETE sind für Freigaben erlaubt.' }, { Allow: 'GET, PUT, POST, DELETE, OPTIONS' })
    return true
  } catch (error) {
    const known = error instanceof ShareApiError || error instanceof ShareLiveError || error instanceof ShareFileError
    const status = known ? error.status : 500
    const message = known ? error.publicMessage : 'Die Freigabe ist vorübergehend nicht verfügbar.'
    if (!known) console.error('[share] request failed', redactIds(error instanceof Error ? error.message : String(error)))
    if (response.writableEnded || response.destroyed) return true
    writeJson(response, status, { error: message, ...(error instanceof ShareApiError ? error.extra : {}) })
    return true
  } finally {
    endTurn()
  }
}
