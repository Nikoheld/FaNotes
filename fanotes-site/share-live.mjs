// Live co-editing for editable link shares (/api/v1/share/<id>, mode "edit").
//
// Every shared note is a Yjs document on the server: the text is a Y.Text named "text". Desktop
// clients hold the same document (fanotes/src/lib/collab/liveChannel.ts) and exchange Yjs updates
// through this module, so two people typing at once never overwrite each other: the CRDT merges
// both. A link share is not end-to-end encrypted (the record already holds the readable markdown),
// so the server can apply the updates itself. That is what keeps the share record, the browser
// page and older desktop versions (POST /edit) on the same text.
//
//   GET  /api/v1/share/<id>/live/poll?since=Q&p=P&f=CLIENT   long poll (25 s): updates and presence
//   GET  /api/v1/share/<id>/live/state?c=PATH&since=Q        catch up one note: snapshot or updates
//   POST /api/v1/share/<id>/live/send  { c, k, d, f }          an editor's update ('u') or presence ('p')
//   GET  /api/v1/share/<id>/watch?rev=R                        long poll for the browser page: the text
//
// Persistence, per share next to the record:
//   <id>.live.json   { v, lineage, seq, marker, notes: { path: base64 Yjs state } }   (compacted)
//   <id>.live.log    one JSON line per accepted update { q, c, d } and per materialization { m }
// An update is appended to the log before it is acknowledged, so an acknowledged edit survives a
// crash. The text is written into the share record ("materialized") shortly after the last update;
// the record keeps its schema (notes, revision, history of 4), so the existing viewer, the session
// poll and older clients keep working. `marker` is the record revision the documents last wrote:
// when the record moved past it (an older client's POST /edit), its text is merged into the document:
// three-way against the record's history entry for `marker` when there is one, so text typed after that
// revision stays. Every path that writes the record's notes (materialization, POST /edit with or without
// `liveText`) moves `marker` with it, for every note of the share (all documents are loaded first).
//
// An update is checked before it touches a document: only the root Y.Text "text" with plain strings is
// accepted, and near a cap (note length, or `stateBytes` for the encoded state of all notes of a share)
// the update is tried on a copy first. A refused update changes nothing: no document is unloaded and the
// pending materialization stays.
//
// A record without live state (every share made before this) is migrated on first use: each note's
// document is seeded from the record's text under a new random `lineage`. Clients key their local
// cache by the lineage, so a lost or reseeded state never merges with a cache of an older one.
import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as Y from './vendor/yjs.mjs'
import { mergeShareText, textEdits } from './share-edit.mjs'
import { writeFileAtomic } from './atomic-file.mjs'

const num = (name, fallback) => {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const liveLimits = () => ({
  updateBytes: num('FANOTES_SHARE_LIVE_UPDATE_BYTES', 2 * 1024 * 1024),
  presenceBytes: num('FANOTES_SHARE_LIVE_PRESENCE_BYTES', 8 * 1024),
  // Text and ink of all notes of a share (encoded Yjs state). Handwriting on a PDF needs more room than text.
  stateBytes: num('FANOTES_SHARE_LIVE_STATE_BYTES', 32 * 1024 * 1024),
  noteChars: num('FANOTES_SHARE_LIVE_NOTE_CHARS', 500_000),
  strokes: num('FANOTES_SHARE_LIVE_STROKES', 20_000),
  strokePoints: num('FANOTES_SHARE_LIVE_STROKE_POINTS', 20_000),
  strokeChars: num('FANOTES_SHARE_LIVE_STROKE_CHARS', 2 * 1024 * 1024),
  notePoints: num('FANOTES_SHARE_LIVE_NOTE_POINTS', 1_500_000),
  fields: num('FANOTES_SHARE_LIVE_FIELDS', 400),
  fieldChars: num('FANOTES_SHARE_LIVE_FIELD_CHARS', 20_000),
  metaChars: num('FANOTES_SHARE_LIVE_META_CHARS', 256 * 1024),
  bufferEntries: num('FANOTES_SHARE_LIVE_BUFFER_ENTRIES', 2000),
  bufferBytes: num('FANOTES_SHARE_LIVE_BUFFER_BYTES', 8 * 1024 * 1024),
  inlineBytes: num('FANOTES_SHARE_LIVE_INLINE_BYTES', 48 * 1024),
  waitMs: num('FANOTES_SHARE_LIVE_WAIT_MS', 25_000),
  coalesceMs: num('FANOTES_SHARE_LIVE_COALESCE_MS', 30),
  waitersPerShare: num('FANOTES_SHARE_LIVE_WAITERS', 64),
  materializeMs: num('FANOTES_SHARE_LIVE_MATERIALIZE_MS', 1500),
  materializeMaxMs: num('FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS', 5000),
  compactLines: num('FANOTES_SHARE_LIVE_COMPACT_LINES', 400),
  compactBytes: num('FANOTES_SHARE_LIVE_COMPACT_BYTES', 2 * 1024 * 1024),
  idleUnloadMs: num('FANOTES_SHARE_LIVE_IDLE_MS', 10 * 60_000),
  // Shares held in memory at once. Each may hold up to stateBytes, and creating shares is open to anyone with the app,
  // so above this the least recently used idle ones are written out and unloaded early (their state stays on disk).
  maxLoadedShares: num('FANOTES_SHARE_LIVE_MAX_LOADED', 64),
  trimGraceMs: num('FANOTES_SHARE_LIVE_TRIM_GRACE_MS', 30_000),
})

const PRESENCE_MS = 30_000
const PRESENCE_RING = 200
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u
const CLIENT = /^[\w.-]{1,64}$/u
const REMOTE = 'share-live-remote'
const SERVER = 'share-live-server'
// Yjs content refs a link share's text may hold: deleted ranges and strings (y-codemirror inserts plain text).
const CONTENT_DELETED = 1
const CONTENT_STRING = 4
/** Room an update may need beyond its own size once it is merged (split items). */
const UPDATE_SLACK = 256

export class ShareLiveError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage)
    this.status = status
    this.publicMessage = publicMessage
  }
}

const fail = (status, message) => { throw new ShareLiveError(status, message) }

const fromBase64 = (value, maxBytes) => {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64.test(value)) fail(400, 'Ungültige Änderung.')
  if (Math.floor((value.length * 3) / 4) > maxBytes) fail(413, 'Die Änderung ist zu groß.')
  return new Uint8Array(Buffer.from(value, 'base64'))
}

const toBase64 = (bytes) => Buffer.from(bytes).toString('base64')

const base64Bytes = (value) => (typeof value === 'string' ? Math.floor((value.length * 3) / 4) : 0)

/** Map keys of strokes, text boxes and tombstones: the ids the desktop makes (liveInk.ts, noteTextField.ts). */
const KEY = /^[\w.:-]{1,96}$/u
/** Keys of the note's `meta` map: the page size the strokes are 0-1 of, and where PDF pages sit (for the browser). */
const META_KEYS = new Set(['w', 'h', 'pages', 'kind'])
const CONTENT_TYPE = 7
const CONTENT_ANY = 8

const isMapType = (content) => content?.type instanceof Y.Map
/** A struct that landed in something erased (a move racing with an erase): Yjs integrates it as deleted. */
const GONE = { root: '', nested: false, sub: null, gone: true }
const ownerGone = (struct) => struct instanceof Y.GC || (struct instanceof Y.Item && struct.content?.getRef?.() === CONTENT_DELETED)

/**
 * Where a struct of an update lands: its root type and, inside a stroke entry, the entry. A struct written
 * after another one (an insert in the text, an overwritten map key) names only its origin, so the origin is
 * looked up in the update itself or in the document. `null`: not resolvable (refused).
 */
const placeOf = (doc, own, struct, memo, depth = 0) => {
  if (depth > 64) return null
  const known = memo.get(struct)
  if (known !== undefined) return known
  let place = null
  if (typeof struct.parent === 'string') {
    place = { root: struct.parent, nested: false, sub: struct.parentSub }
  } else if (struct.parent && typeof struct.parent === 'object') {
    // Inside a type: the type is an item (a stroke entry) of the update or the document.
    const owner = itemAt(doc, own, struct.parent)
    // Written into a stroke entry that was erased meanwhile: Yjs drops it, nothing lands anywhere.
    if (ownerGone(owner)) { memo.set(struct, GONE); return GONE }
    const ownerPlace = owner ? placeOfAny(doc, own, owner, memo, depth + 1) : null
    if (ownerPlace && ownerPlace.root === 'strokes' && !ownerPlace.nested && owner.content && isMapType(owner.content)) {
      place = { root: 'strokes', nested: true, sub: struct.parentSub, entry: ownerPlace.sub }
    }
  } else {
    const id = struct.origin ?? struct.rightOrigin
    const neighbour = id ? itemAt(doc, own, id) : null
    // Only items of an erased type are collected entirely (a root map keeps its deleted values as items).
    if (neighbour instanceof Y.GC) { memo.set(struct, GONE); return GONE }
    const near = neighbour ? placeOfAny(doc, own, neighbour, memo, depth + 1) : null
    if (near) place = near
  }
  memo.set(struct, place)
  return place
}

/** The place of an item of the document (integrated: its parent is a type) or of the update. */
const placeOfAny = (doc, own, item, memo, depth) => {
  if (!(item instanceof Y.Item)) return null
  if (item.parent instanceof Y.AbstractType) {
    const type = item.parent
    if (type._item === null) return { root: Y.findRootTypeKey(type), nested: false, sub: item.parentSub }
    const entry = type._item
    const entryPlace = placeOfAny(doc, own, entry, memo, depth + 1)
    if (entryPlace?.root === 'strokes' && !entryPlace.nested) return { root: 'strokes', nested: true, sub: item.parentSub, entry: entryPlace.sub }
    return null
  }
  return placeOf(doc, own, item, memo, depth)
}

/** The item holding `id`: from the update first, then from the document. */
const itemAt = (doc, own, id) => {
  const list = own.get(id.client)
  if (list) {
    let low = 0
    let high = list.length - 1
    while (low <= high) {
      const middle = (low + high) >> 1
      const struct = list[middle]
      if (id.clock < struct.id.clock) high = middle - 1
      else if (id.clock >= struct.id.clock + struct.length) low = middle + 1
      else return struct
    }
  }
  if (Y.getState(doc.store, id.client) <= id.clock) return null
  try { return Y.getItem(doc.store, id) } catch { return null }
}

const anyValue = (content) => (Array.isArray(content?.arr) && content.arr.length === 1 ? content.arr[0] : undefined)

/** Points of one stroke's JSON, or -1 when it is not a stroke. */
const strokePoints = (json) => {
  let value = null
  try { value = JSON.parse(json) } catch { return -1 }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.points)) return -1
  return value.points.length
}

/**
 * Checks an update before it touches a document. A link share's note holds
 *   text     Y.Text of plain strings (the markdown; for a PDF note the body of its .famd, with the text marks)
 *   strokes  Y.Map: stroke id -> Y.Map { j: stroke JSON (0-1 of the page), o: z-order }   (liveInk.ts)
 *   dead     Y.Map: erased stroke ids -> true
 *   fields   Y.Map: text box id -> text box JSON;   fdead: deleted text box ids -> true
 *   meta     Y.Map: w, h (page size), pages (JSON: where PDF pages sit), kind
 * Anything else (other roots, nested types elsewhere, formats, embeds, binary) is refused. Returns what the
 * update adds at most: characters, new strokes, points.
 */
const checkUpdate = (doc, update, limits) => {
  let decoded = null
  try { decoded = Y.decodeUpdate(update) } catch { fail(400, 'Ungültige Änderung.') }
  const own = new Map()
  for (const struct of decoded.structs) {
    if (!struct?.id) continue
    const list = own.get(struct.id.client) ?? []
    list.push(struct)
    own.set(struct.id.client, list)
  }
  for (const list of own.values()) list.sort((a, b) => a.id.clock - b.id.clock)
  const memo = new Map()
  const counts = { inserted: 0, strokes: 0, points: 0, ink: false }
  const refuse = () => fail(400, 'Ungültige Änderung.')
  for (const struct of decoded.structs) {
    const content = struct?.content
    // GC and skip ranges carry no content.
    if (!content) continue
    const ref = typeof content.getRef === 'function' ? content.getRef() : -1
    if (ref === CONTENT_DELETED) continue
    const place = placeOf(doc, own, struct, memo)
    // A text insert whose neighbour is unknown waits in Yjs until it arrives: as before, only plain strings.
    if (!place) {
      if (ref === CONTENT_STRING && struct.parentSub === null) { counts.inserted += content.str.length; continue }
      refuse()
    }
    if (place.gone) continue
    if (place.root === 'text') {
      if (place.nested || place.sub !== null || ref !== CONTENT_STRING) refuse()
      counts.inserted += content.str.length
      continue
    }
    counts.ink = true
    if (place.root === 'strokes' && !place.nested) {
      if (typeof place.sub !== 'string' || !KEY.test(place.sub) || ref !== CONTENT_TYPE || !isMapType(content)) refuse()
      counts.strokes += 1
      continue
    }
    if (place.root === 'strokes' && place.nested) {
      const value = anyValue(content)
      if (ref !== CONTENT_ANY) refuse()
      if (place.sub === 'o') { if (typeof value !== 'number' || !Number.isFinite(value)) refuse(); continue }
      if (place.sub !== 'j' || typeof value !== 'string') refuse()
      if (value.length > limits.strokeChars) fail(413, 'Der Strich ist zu groß.')
      const points = strokePoints(value)
      if (points < 0) refuse()
      if (points > limits.strokePoints) fail(413, 'Der Strich hat zu viele Punkte.')
      counts.points += points
      continue
    }
    if (place.root === 'dead' || place.root === 'fdead') {
      if (place.nested || typeof place.sub !== 'string' || !KEY.test(place.sub) || ref !== CONTENT_ANY || anyValue(content) !== true) refuse()
      continue
    }
    if (place.root === 'fields') {
      const value = anyValue(content)
      if (place.nested || typeof place.sub !== 'string' || !KEY.test(place.sub) || ref !== CONTENT_ANY || typeof value !== 'string') refuse()
      if (value.length > limits.fieldChars) fail(413, 'Das Textfeld ist zu groß.')
      try { const field = JSON.parse(value); if (!field || typeof field !== 'object' || Array.isArray(field)) refuse() } catch { refuse() }
      continue
    }
    if (place.root === 'meta') {
      const value = anyValue(content)
      if (place.nested || !META_KEYS.has(place.sub) || ref !== CONTENT_ANY) refuse()
      if (typeof value === 'number' ? !Number.isFinite(value) : typeof value !== 'string' || value.length > limits.metaChars) refuse()
      continue
    }
    refuse()
  }
  return counts
}

// ── Ink of a note (strokes, text boxes) as the share record and the browser see it ─────────────────────

const fnv = (text) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const round4 = (value) => Math.round(value * 1e4) / 1e4
const clampPoint = (value) => round4(Math.max(-0.25, Math.min(1.25, value)))

/** One stroke as a share record holds it (the rules of share-api's sanitizeShareInk). */
const recordStroke = (raw, maxPoints = 500) => {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.points)) return null
  const points = []
  for (const point of raw.points) {
    const x = finite(point?.x)
    const y = finite(point?.y)
    if (x === null || y === null) continue
    points.push({ x: clampPoint(x), y: clampPoint(y) })
    if (points.length >= maxPoints) break
  }
  if (!points.length) return null
  const width = finite(raw.baseWidth) ?? finite(raw.width)
  const opacity = finite(raw.opacity)
  return {
    color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/u.test(raw.color) ? raw.color : '#20222b',
    width: width !== null ? Math.max(0.1, Math.min(48, width)) : 3.5,
    opacity: opacity !== null ? Math.max(0.08, Math.min(1, opacity)) : 1,
    points,
  }
}

const exactSignature = (stroke) => JSON.stringify([stroke.color, stroke.width, stroke.opacity, stroke.points.map((point) => [point.x, point.y])])

/** Survives the record's rounding and cut at 500 points: matches a record stroke with the stroke it came from. */
const looseSignature = (stroke) => {
  const points = stroke.points
  const r3 = (point) => (point ? `${Math.round(point.x * 1000)},${Math.round(point.y * 1000)}` : '')
  return `${stroke.color}|${points.length}|${r3(points[0])}|${r3(points[points.length >> 1])}|${r3(points[points.length - 1])}`
}

/** The loose ids a copy of a stroke read from a file can have (liveInk.ts looseIdsAround), so an erase reaches it. */
const looseIdsAround = (stroke) => {
  const points = Array.isArray(stroke.points) ? stroke.points : []
  const shape = `${String(stroke.color ?? '')}|${points.length}`
  const x = Number(points[0]?.x) || 0
  const y = Number(points[0]?.y) || 0
  const ids = new Set()
  for (const dx of [-1e-4, 1e-4]) for (const dy of [-1e-4, 1e-4]) ids.add(`l${fnv(`${shape}|${Math.floor((x + dx) * 1000)}|${Math.floor((y + dy) * 1000)}`)}`)
  return [...ids]
}

/** A text box as a share record holds it (share-api's sanitizeShareTextFields). */
const recordField = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const text = typeof raw.text === 'string' ? raw.text.slice(0, 8000) : ''
  if (!text.trim()) return null
  const page = finite(raw.page)
  const x = finite(raw.x)
  const y = finite(raw.y)
  const width = finite(raw.width)
  const fontSize = finite(raw.fontSize)
  return {
    page: page !== null && Number.isInteger(page) && page >= 1 && page <= 10000 ? page : 1,
    x: x !== null ? Math.max(0, Math.min(1, x)) : 0.5,
    y: y !== null ? Math.max(0, Math.min(1, y)) : 0.5,
    width: width !== null ? Math.max(0.12, Math.min(0.92, width)) : 0.32,
    fontSize: fontSize !== null && Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 48 ? fontSize : 16,
    text,
  }
}

const fieldSignature = (field) => JSON.stringify([field.page, field.x, field.y, field.width, field.fontSize, field.text])

const parseJson = (value) => {
  if (typeof value !== 'string') return null
  try { return JSON.parse(value) } catch { return null }
}

/** A desktop brought this note's page to the document (meta w/h): from now on the document holds its ink. */
const inkActive = (entry) => entry.doc.getMap('meta').has('w')

/** Strokes of the document in z-order: { id, raw }. */
const docStrokes = (doc) => {
  const list = []
  doc.getMap('strokes').forEach((entry, id) => {
    if (!(entry instanceof Y.Map)) return
    const raw = parseJson(entry.get('j'))
    if (raw && Array.isArray(raw.points)) list.push({ id, raw, o: Number(entry.get('o')) || 0 })
  })
  list.sort((a, b) => a.o - b.o || (a.id < b.id ? -1 : 1))
  return list
}

const docFields = (doc) => {
  const dead = doc.getMap('fdead')
  const list = []
  doc.getMap('fields').forEach((value, id) => {
    if (dead.has(id)) return
    const raw = parseJson(value)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) list.push({ id, raw })
  })
  list.sort((a, b) => (a.id < b.id ? -1 : 1))
  return list
}

const countPoints = (doc) => docStrokes(doc).reduce((sum, item) => sum + item.raw.points.length, 0)

/** Stroke keys an update adds that the document does not hold yet. */
const newStrokeKeys = (doc, update) => {
  const map = doc.getMap('strokes')
  const keys = new Set()
  try {
    for (const struct of Y.decodeUpdate(update).structs) {
      if (struct?.parent === 'strokes' && typeof struct.parentSub === 'string' && !map.has(struct.parentSub)) keys.add(struct.parentSub)
    }
  } catch { return Infinity }
  return keys.size
}

/**
 * The note's ink as the record and the browser hold it: page size, strokes (0-1), text boxes, page boxes.
 * `wide` is the browser's view (more strokes and points than a record keeps).
 */
const inkView = (entry, wide = false) => {
  const key = `${entry.inkVersion ?? 0}:${wide ? 'w' : 'r'}`
  if (entry.inkView?.key === key) return entry.inkView.value
  const meta = entry.doc.getMap('meta')
  const width = finite(meta.get('w'))
  const height = finite(meta.get('h'))
  const maxStrokes = wide ? 20_000 : 2500
  const maxPoints = wide ? 1_500_000 : 40_000
  const perStroke = wide ? 4000 : 500
  const strokes = []
  let points = 0
  for (const item of docStrokes(entry.doc)) {
    if (strokes.length >= maxStrokes || points >= maxPoints) break
    const stroke = recordStroke(item.raw, Math.min(perStroke, maxPoints - points))
    if (!stroke) continue
    strokes.push(stroke)
    points += stroke.points.length
  }
  const fields = []
  for (const item of docFields(entry.doc)) {
    const field = recordField(item.raw)
    if (field) fields.push(field)
    if (fields.length >= 200) break
  }
  let pages = null
  if (wide) {
    const parsed = parseJson(meta.get('pages'))
    pages = Array.isArray(parsed) ? parsed.slice(0, 3000) : null
  }
  const value = {
    width: width !== null && width >= 200 && width <= 24000 ? Math.round(width) : 900,
    height: height !== null && height >= 200 && height <= 80000 ? Math.round(height) : 1273,
    strokes,
    fields,
    ...(pages ? { pages } : {}),
  }
  entry.inkView = { key, value }
  return value
}

/** Puts a record stroke into the document (an older client drew it, or it was only in the record). */
/** The page the record's strokes are fractions of. */
const recordPage = (note) => ({
  w: finite(note?.ink?.width) || 900,
  h: finite(note?.ink?.height) || 1273,
  ox: finite(note?.textColumn?.originX) ?? 0,
  oy: finite(note?.textColumn?.originY) ?? 0,
})

/** The page a stroke of the document is a fraction of: what it says itself (`liveSheet`, inkStrokeMatch.mjs), or `page`. */
const strokePage = (raw, page) => {
  const tag = raw.liveSheet
  const [first, last] = [raw.points[0], raw.points[raw.points.length - 1]]
  if (!Array.isArray(tag) || !tag.every((value) => finite(value) !== null) || !(tag[0] > 0) || !(tag[1] > 0)
    || first?.x !== tag[4] || first?.y !== tag[5] || last?.x !== tag[6] || last?.y !== tag[7]) return page
  return { w: tag[0], h: tag[1], ox: tag[2], oy: tag[3] }
}

/** Which points of a stroke with `length` points a thinned copy with `kept` points can hold (share.ts thinPoints). */
const thinnings = (length, kept) => {
  if (length === kept) return [1]
  const steps = []
  if (kept < 2 || kept > length) return steps
  for (let step = 2; step <= Math.ceil(length / (kept - 1)); step += 1) {
    const taken = Math.ceil(length / step)
    if (taken === kept || (taken + 1 === kept && (length - 1) % step)) steps.push(step)
  }
  return steps
}

/** A stroke below this size looks like any other: it is only the same one at the same place. */
const PLAIN_PX = 8
/** How many strokes that begin alike are compared with one of the record: the server never compares all with all. */
const TRIES = 64

const paperPoint = (point, page) => [point.x * page.w - page.ox, point.y * page.h - page.oy]
/** From the first point to the last: a thinned copy keeps both. */
const strokeReach = (stroke, page) => {
  const [first, last] = [paperPoint(stroke.points[0], page), paperPoint(stroke.points[stroke.points.length - 1], page)]
  return [last[0] - first[0], last[1] - first[1]]
}

/** Whether the shapes agree, in pixels: the size of the stroke, or -1. */
const sameShape = (stroke, page, own, ownPage, near) => {
  const kept = stroke.points.length
  const end = own.points.length - 1
  const [start, ownStart] = [paperPoint(stroke.points[0], page), paperPoint(own.points[0], ownPage)]
  for (const step of thinnings(own.points.length, kept)) {
    let span = 0
    const same = stroke.points.every((point, index) => {
      const [x, y] = paperPoint(point, page)
      const [ownX, ownY] = paperPoint(own.points[index === kept - 1 ? end : Math.min(index * step, end)], ownPage)
      span = Math.max(span, Math.abs(x - start[0]), Math.abs(y - start[1]))
      return Math.abs(x - start[0] - ownX + ownStart[0]) <= near[0] && Math.abs(y - start[1] - ownY + ownStart[1]) <= near[1]
    })
    if (same) return span
  }
  return -1
}

/** Strokes by colour and a place on a grid; `near` finds those at most one cell away. */
const strokeGrid = (cell) => {
  const cells = new Map()
  const key = (color, x, y) => `${color}|${x}|${y}`
  const at = ([x, y]) => [Math.floor(x / cell[0]), Math.floor(y / cell[1])]
  return {
    add(item, place) {
      const id = key(item.stroke.color, ...at(place))
      const list = cells.get(id)
      if (list) list.push(item)
      else cells.set(id, [item])
    },
    * near(color, place) {
      const [x, y] = at(place)
      for (let step = 0; step < 9; step += 1) yield* cells.get(key(color, x + (step % 3) - 1, y + Math.floor(step / 3) - 1)) ?? []
    },
  }
}

/**
 * The strokes of the record that the document has no copy of. The record's page is often another one (longer when the text
 * needs it, with closed sections opened), and a full page has fewer points per stroke there. So what counts is the stroke on
 * the paper in pixels: first at its place, then its shape alone (not for one without a shape, like a dot). Each has one partner,
 * so a copy put elsewhere is another stroke; one at the place of a stroke that is there never comes in.
 */
const recordOnly = (strokes, page, doc) => {
  const meta = doc.getMap('meta')
  const docPage = { ...page, w: finite(meta.get('w')) || page.w, h: finite(meta.get('h')) || page.h }
  const own = []
  for (const { raw } of docStrokes(doc)) {
    const stroke = recordStroke(raw, Infinity)
    if (stroke) own.push({ stroke, page: strokePage(raw, docPage), used: false })
  }
  const widest = own.reduce((most, item) => [Math.max(most[0], item.page.w), Math.max(most[1], item.page.h)], [page.w, page.h])
  // Both are rounded to a ten-thousandth of their page.
  const near = [1.5 + (page.w + widest[0]) * 1e-4, 1.5 + (page.h + widest[1]) * 1e-4]
  const byPlace = strokeGrid(near)
  // The same fractions are the same stroke as well: an older app can say another page size than the record.
  const byFraction = strokeGrid(near)
  for (const item of own) {
    byPlace.add(item, paperPoint(item.stroke.points[0], item.page))
    byFraction.add(item, paperPoint(item.stroke.points[0], page))
  }
  const moved = []
  for (const stroke of strokes) {
    const place = paperPoint(stroke.points[0], page)
    let there = null
    for (const [grid, pageOf] of [[byFraction, () => page], [byPlace, (item) => item.page]]) {
      let tries = 0
      for (const item of grid.near(stroke.color, place)) {
        if (there && item.used) continue
        if ((tries += 1) > TRIES) break
        if (sameShape(stroke, page, item.stroke, pageOf(item), near) < 0) continue
        there = item
        if (!item.used) break
      }
      if (there && !there.used) break
    }
    if (there) there.used = true
    else moved.push(stroke)
  }
  if (!moved.length) return []
  const byShape = strokeGrid(near)
  for (const item of own) if (!item.used) byShape.add(item, strokeReach(item.stroke, item.page))
  return moved.filter((stroke) => {
    let tries = 0
    for (const item of byShape.near(stroke.color, strokeReach(stroke, page))) {
      if (item.used) continue
      if ((tries += 1) > TRIES) break
      if (sameShape(stroke, page, item.stroke, item.page, near) <= PLAIN_PX + 2 * Math.max(...near)) continue
      item.used = true
      return false
    }
    return true
  })
}

/** The points of a record stroke on the page the document names, for the browser and older apps, which read them there. As they are when it reaches past that. */
const onDocPage = (stroke, page, doc) => {
  const meta = doc.getMap('meta')
  const own = { ...page, w: finite(meta.get('w')) || page.w, h: finite(meta.get('h')) || page.h }
  const points = stroke.points.map(({ x, y }) => ({ x: x * page.w / own.w, y: y * page.h / own.h }))
  return points.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1) ? { points, page: own } : { points: stroke.points.map(({ x, y }) => ({ x, y })), page }
}

/** `on`: the page the stroke is a fraction of, for the devices to put it on theirs. */
const putRecordStroke = (doc, stroke, order, on = null) => {
  const { points, page } = on ? onDocPage(stroke, on, doc) : { points: stroke.points.map(({ x, y }) => ({ x, y })), page: null }
  const [first, last] = [points[0], points[points.length - 1]]
  const raw = {
    points, color: stroke.color, baseWidth: stroke.width, width: stroke.width, opacity: stroke.opacity,
    ...(page ? { liveSheet: [page.w, page.h, page.ox, page.oy, first.x, first.y, last.x, last.y] } : {}),
  }
  const id = `r${fnv(exactSignature(stroke))}`
  if (doc.getMap('strokes').has(id) || doc.getMap('dead').has(id)) return false
  const item = new Y.Map()
  item.set('j', JSON.stringify(raw))
  item.set('o', order)
  doc.getMap('strokes').set(id, item)
  return true
}

const putRecordField = (doc, field) => {
  const id = `r${fnv(fieldSignature(field))}`
  if (doc.getMap('fields').has(id) || doc.getMap('fdead').has(id)) return false
  doc.getMap('fields').set(id, JSON.stringify({ id, ...field, updatedAt: Date.now() }))
  return true
}

const unref = (timer) => { timer?.unref?.(); return timer }

/**
 * One live state store. `root` is the share directory; `readRecord`/`writeRecord`/`withShareLock` are the
 * share API's own (one writer per share), so the record and the documents never race each other.
 */
export function createShareLive({ root, readRecord, writeRecord, withShareLock, now = () => Date.now() }) {
  /** @type {Map<string, any>} */
  const shares = new Map()
  const limits = liveLimits()
  const jsonPath = (id) => `${root}/${id}.live.json`
  const logPath = (id) => `${root}/${id}.live.log`

  const docText = (entry) => entry.doc.getText('text').toString()

  /** Loads the live state of a share (without its documents; those load per note). Caller holds the lock. */
  const load = async (id) => {
    const cached = shares.get(id)
    if (cached && !cached.unloaded) return cached
    let stored = null
    // Only a missing file is an empty state. A read error (EMFILE, EIO) is thrown, so nothing is compacted over it and
    // the next request loads again. A file that is not JSON is moved aside before a new state replaces it.
    let storedText = null
    try { storedText = await fs.readFile(jsonPath(id), 'utf8') } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (storedText !== null) {
      try { stored = JSON.parse(storedText) } catch {
        stored = null
        await fs.rename(jsonPath(id), `${jsonPath(id)}.corrupt-${now()}`)
      }
    }
    const state = {
      id,
      lineage: typeof stored?.lineage === 'string' && /^[a-f0-9]{16,32}$/u.test(stored.lineage) ? stored.lineage : '',
      seq: Number.isInteger(stored?.seq) ? stored.seq : 0,
      marker: Number.isInteger(stored?.marker) ? stored.marker : null,
      stored: stored && typeof stored.notes === 'object' && stored.notes ? stored.notes : {},
      pendingLog: new Map(),
      docs: new Map(),
      buffer: [],
      bufferBytes: 0,
      pseq: 0,
      presence: [],
      present: new Map(),
      // device id -> name of the editor who first sent with it; salt hides the ids from the other devices.
      devices: new Map(),
      salt: randomBytes(8).toString('hex'),
      overflow: 0,
      waiters: new Set(),
      watchers: new Set(),
      logLines: 0,
      logBytes: 0,
      materializeTimer: null,
      materializeSince: 0,
      compactTimer: null,
      lastUse: now(),
      stopped: false,
      unloaded: false,
    }
    // The log holds what happened after the last compaction. A torn last line (a crash mid-append) is skipped.
    let log = ''
    try { log = await fs.readFile(logPath(id), 'utf8') } catch (error) { if (error?.code !== 'ENOENT') throw error }
    for (const line of log.split('\n')) {
      if (!line) continue
      let item = null
      try { item = JSON.parse(line) } catch { continue }
      state.logLines += 1
      state.logBytes += line.length + 1
      if (Number.isInteger(item?.m)) { state.marker = item.m; continue }
      if (typeof item?.c !== 'string' || typeof item?.d !== 'string') continue
      const list = state.pendingLog.get(item.c) ?? []
      list.push(item.d)
      state.pendingLog.set(item.c, list)
      if (Number.isInteger(item.q)) state.seq = Math.max(state.seq, item.q)
    }
    shares.set(id, state)
    if (!state.lineage) {
      // A new live state: its lineage is written at once, so a restart keeps the clients' caches valid.
      state.lineage = randomBytes(12).toString('hex')
      await compactNow(state)
    }
    if (shares.size > limits.maxLoadedShares) void trim().catch(() => undefined)
    return state
  }

  /** Unloads the least recently used idle shares while more than `maxLoadedShares` are in memory. Takes each share's own lock, so call it without holding one. */
  const trim = async () => {
    const candidates = [...shares.values()]
      .filter((state) => !state.waiters.size && !state.watchers.size && now() - state.lastUse >= limits.trimGraceMs)
      .sort((left, right) => left.lastUse - right.lastUse)
    for (const state of candidates) {
      if (shares.size <= limits.maxLoadedShares) break
      await withShareLock(state.id, async () => {
        if (state.unloaded || state.waiters.size || state.watchers.size || now() - state.lastUse < limits.trimGraceMs) return
        await materializeNow(state)
        await compactNow(state)
        unload(state)
      })
    }
  }

  /** The live state of a share that has one (in memory or on disk), with the document of every note loaded. Caller holds the lock. */
  const loadAll = async (id, record) => {
    const cached = shares.get(id)
    if (!cached || cached.unloaded) {
      try { await fs.access(jsonPath(id)) } catch { try { await fs.access(logPath(id)) } catch { return null } }
    }
    const state = await load(id)
    for (const path of notePaths(record)) await docFor(state, record, path)
    return state
  }

  const notePaths = (record) => (Array.isArray(record?.notes) ? record.notes.map((note) => note?.path).filter((path) => typeof path === 'string') : [])

  /** The document of one note: stored state plus the log, or a new one seeded from the record. Caller holds the lock. */
  const docFor = async (state, record, path) => {
    const existing = state.docs.get(path)
    if (existing) return existing
    const note = Array.isArray(record?.notes) ? record.notes.find((item) => item?.path === path) : null
    if (!note) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
    const doc = new Y.Doc()
    const stored = state.stored[path]
    const logged = state.pendingLog.get(path) ?? []
    let seeded = false
    if (typeof stored === 'string' && stored) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(stored, 'base64')), REMOTE) } catch { /* a damaged state is reseeded below */ }
    }
    for (const data of logged) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(data, 'base64')), REMOTE) } catch { /* skip */ }
    }
    state.pendingLog.delete(path)
    const entry = { doc, path, bytes: 0 }
    if (Y.encodeStateVector(doc).length <= 1) {
      // First live use of this note (a share made before live editing): its text becomes the document.
      doc.getText('text').insert(0, String(note.content ?? ''))
      seeded = true
    } else if (state.marker !== null && Number.isInteger(record.revision) && record.revision !== state.marker) {
      // The record changed without the documents (an older desktop's POST /edit): bring its text in.
      reconcile(state, entry, recordTextSinceMarker(state, record, note, docText(entry)))
    }
    entry.bytes = Y.encodeStateAsUpdate(doc).length
    state.docs.set(path, entry)
    // Text acknowledged before a restart that the record does not hold yet: it is written there soon.
    if (!seeded && docText(entry) !== String(note.content ?? '')) scheduleMaterialize(state)
    if (seeded) {
      // The seed is the document's first history; it is on disk before any client sees it.
      if (state.marker === null) state.marker = Number.isInteger(record.revision) ? record.revision : 1
      await compactNow(state)
    }
    return entry
  }

  /**
   * The record's text of a note, for a document that last wrote revision `marker`. With that revision still in
   * the record's history the change since then is merged three-way, so text typed after it is kept; without
   * it the record's text is taken as it is (the record was replaced, e.g. shared anew).
   */
  const recordTextSinceMarker = (state, record, note, current) => {
    const text = String(note.content ?? '')
    const base = Array.isArray(record.history) ? record.history.find((item) => item?.revision === state.marker) : null
    const baseNote = Array.isArray(base?.notes) ? base.notes.find((item) => item?.path === note.path) : null
    if (!baseNote) return text
    return mergeShareText(String(baseNote.content ?? ''), current, text)
  }

  /** Applies `text` to the document as the smallest line edits, and tells the clients. Caller holds the lock. */
  const reconcile = (state, entry, text) => {
    const ytext = entry.doc.getText('text')
    const current = ytext.toString()
    if (current === text) return false
    const before = Y.encodeStateVector(entry.doc)
    const edits = textEdits(current, text)
    entry.doc.transact(() => {
      for (let index = edits.length - 1; index >= 0; index -= 1) {
        const edit = edits[index]
        if (edit.to > edit.from) ytext.delete(edit.from, edit.to - edit.from)
        if (edit.insert) ytext.insert(edit.from, edit.insert)
      }
    }, SERVER)
    const update = Y.encodeStateAsUpdate(entry.doc, before)
    entry.bytes += update.length
    state.reconciled = state.reconciled ?? []
    state.reconciled.push({ c: entry.path, update })
    return true
  }

  /** A change the server makes to a note's ink; it reaches the log and the clients with flushReconciled. */
  const serverChange = (state, entry, change) => {
    const before = Y.encodeStateVector(entry.doc)
    let changed = false
    entry.doc.transact(() => { changed = change(entry.doc) }, SERVER)
    if (!changed) return false
    const update = Y.encodeStateAsUpdate(entry.doc, before)
    entry.bytes += update.length
    entry.inkVersion = (entry.inkVersion ?? 0) + 1
    entry.points = null
    state.reconciled = state.reconciled ?? []
    state.reconciled.push({ c: entry.path, update })
    return true
  }

  /**
   * The first desktop brought the note's page to the document: strokes and text boxes the record holds that the
   * document has no copy of (an older client added them through POST /edit) join it. Caller holds the lock.
   */
  const adoptRecordInk = (state, entry, note) => {
    const strokes = Array.isArray(note?.ink?.strokes) ? note.ink.strokes : []
    const fields = Array.isArray(note?.textFields) ? note.textFields : []
    if (!strokes.length && !fields.length) return false
    const view = inkView(entry)
    const page = recordPage(note)
    // Where PDF pages sit is not in the record: only a note without them says where its strokes lie.
    const said = note?.type === 'pdf' || entry.doc.getMap('meta').get('pages') ? null : page
    const missing = recordOnly(strokes.map((raw) => recordStroke(raw)).filter(Boolean), page, entry.doc)
    const haveFields = new Set(view.fields.map(fieldSignature))
    let order = 1
    return serverChange(state, entry, (doc) => {
      let changed = false
      for (const stroke of missing) changed = putRecordStroke(doc, stroke, order++, said) || changed
      for (const raw of fields) {
        const field = recordField(raw)
        if (!field || haveFields.has(fieldSignature(field))) continue
        changed = putRecordField(doc, field) || changed
      }
      return changed
    })
  }

  /**
   * An older client changed a note's handwriting or text boxes through POST /edit: what it added joins the
   * document, what it removed (strokes and boxes the record had and the edit dropped) is erased there.
   */
  const ingestRecordInk = (state, entry, previous, next) => {
    const strokesOf = (note) => (Array.isArray(note?.ink?.strokes) ? note.ink.strokes : []).map((raw) => recordStroke(raw)).filter(Boolean)
    const fieldsOf = (note) => (Array.isArray(note?.textFields) ? note.textFields : []).map(recordField).filter(Boolean)
    const before = new Set(strokesOf(previous).map(exactSignature))
    const after = strokesOf(next)
    const afterKeys = new Set(after.map(exactSignature))
    const added = after.filter((stroke) => !before.has(exactSignature(stroke)))
    const removed = new Set([...before].filter((key) => !afterKeys.has(key)))
    const fieldsBefore = new Set(fieldsOf(previous).map(fieldSignature))
    const fieldsAfter = fieldsOf(next)
    const fieldsAfterKeys = new Set(fieldsAfter.map(fieldSignature))
    const fieldsAdded = fieldsAfter.filter((field) => !fieldsBefore.has(fieldSignature(field)))
    const fieldsRemoved = new Set([...fieldsBefore].filter((key) => !fieldsAfterKeys.has(key)))
    if (!added.length && !removed.size && !fieldsAdded.length && !fieldsRemoved.size) return false
    const have = new Set(inkView(entry).strokes.map(looseSignature))
    return serverChange(state, entry, (doc) => {
      let changed = false
      const map = doc.getMap('strokes')
      const dead = doc.getMap('dead')
      if (removed.size) {
        for (const item of docStrokes(doc)) {
          const stroke = recordStroke(item.raw)
          if (!stroke || !removed.has(exactSignature(stroke))) continue
          map.delete(item.id)
          dead.set(item.id, true)
          for (const loose of looseIdsAround(item.raw)) dead.set(loose, true)
          changed = true
        }
      }
      let order = Date.now() * 1000
      for (const stroke of added) {
        if (have.has(looseSignature(stroke))) continue
        changed = putRecordStroke(doc, stroke, order++) || changed
      }
      if (fieldsRemoved.size) {
        for (const item of docFields(doc)) {
          const field = recordField(item.raw)
          if (!field || !fieldsRemoved.has(fieldSignature(field))) continue
          doc.getMap('fields').delete(item.id)
          doc.getMap('fdead').set(item.id, true)
          changed = true
        }
      }
      for (const field of fieldsAdded) changed = putRecordField(doc, field) || changed
      return changed
    })
  }

  /** Server-made updates (reconciliation) are already in the document; they go to the log and the clients. */
  const flushReconciled = async (state) => {
    const list = state.reconciled ?? []
    state.reconciled = []
    for (const item of list) await publish(state, item.c, item.update, 'server')
  }

  const appendLog = async (state, item) => {
    const line = `${JSON.stringify(item)}\n`
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    await fs.appendFile(logPath(state.id), line, { encoding: 'utf8', mode: 0o600 })
    state.logLines += 1
    state.logBytes += line.length
  }

  /** Writes every document's state into the json file and empties the log. Caller holds the lock. */
  const compactNow = async (state) => {
    if (state.stopped) return
    const notes = { ...state.stored }
    for (const [path, entry] of state.docs) notes[path] = toBase64(Y.encodeStateAsUpdate(entry.doc))
    for (const [path, list] of state.pendingLog) {
      // A note whose document was never opened since the restart: fold its log into its stored state.
      const doc = new Y.Doc()
      if (typeof notes[path] === 'string') { try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(notes[path], 'base64'))) } catch { /* skip */ } }
      for (const data of list) { try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(data, 'base64'))) } catch { /* skip */ } }
      notes[path] = toBase64(Y.encodeStateAsUpdate(doc))
      doc.destroy()
    }
    state.pendingLog.clear()
    state.stored = notes
    const body = JSON.stringify({ v: 1, lineage: state.lineage, seq: state.seq, marker: state.marker, notes })
    const target = jsonPath(state.id)
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    // Durable before the log is emptied: a crash in between must not lose the live text.
    await writeFileAtomic(target, body)
    await fs.writeFile(logPath(state.id), '', { encoding: 'utf8', mode: 0o600 })
    state.logLines = 0
    state.logBytes = 0
  }

  const scheduleCompaction = (state) => {
    if (state.compactTimer || state.stopped) return
    const soon = state.logLines >= limits.compactLines || state.logBytes >= limits.compactBytes
    state.compactTimer = unref(setTimeout(() => {
      state.compactTimer = null
      void withShareLock(state.id, () => (state.stopped ? undefined : compactNow(state))).catch(() => undefined)
    }, soon ? 50 : 8_000))
  }

  /** Writes the documents' text into the share record (revision + 1, history of 4). Caller holds the lock. */
  const materializeNow = async (state) => {
    if (state.materializeTimer) { clearTimeout(state.materializeTimer); state.materializeTimer = null }
    state.materializeSince = 0
    if (state.stopped || !state.docs.size) return null
    const record = await readRecord(state.id)
    if (!record || record.stopped || record.mode !== 'edit' || !Array.isArray(record.notes)) return record
    let changed = false
    const notes = record.notes.map((note) => {
      const entry = state.docs.get(note?.path)
      if (!entry) return note
      const text = docText(entry)
      let next = text === note.content ? note : { ...note, content: text }
      if (inkActive(entry)) {
        // The document holds this note's handwriting and text boxes: the record shows them for older clients.
        const view = inkView(entry)
        const sections = Array.isArray(note.ink?.sections) ? note.ink.sections : []
        const ink = view.strokes.length || sections.length
          ? { width: view.width, height: view.height, strokes: view.strokes, ...(sections.length ? { sections } : {}) }
          : undefined
        const { ink: _ink, textFields: _fields, ...rest } = next
        const candidate = { ...rest, ...(ink ? { ink } : {}), ...(view.fields.length ? { textFields: view.fields } : {}) }
        if (JSON.stringify(candidate.ink ?? null) !== JSON.stringify(note.ink ?? null) || JSON.stringify(candidate.textFields ?? null) !== JSON.stringify(note.textFields ?? null)) next = candidate
      }
      if (next !== note) changed = true
      return next
    })
    if (!changed) return record
    const revision = Number.isInteger(record.revision) ? record.revision : 1
    record.history = [...(Array.isArray(record.history) ? record.history : []), { revision, notes: record.notes }].slice(-4)
    record.revision = revision + 1
    record.notes = notes
    record.updatedAt = new Date(now()).toISOString()
    await writeRecord(state.id, record)
    state.marker = record.revision
    await appendLog(state, { m: record.revision })
    notifyWatchers(state)
    return record
  }

  const scheduleMaterialize = (state) => {
    if (state.stopped) return
    const at = now()
    if (!state.materializeSince) state.materializeSince = at
    if (state.materializeTimer) clearTimeout(state.materializeTimer)
    const wait = Math.max(0, Math.min(limits.materializeMs, state.materializeSince + limits.materializeMaxMs - at))
    state.materializeTimer = unref(setTimeout(() => {
      state.materializeTimer = null
      void withShareLock(state.id, () => materializeNow(state)).catch(() => undefined)
    }, wait))
  }

  // ── Waiting clients ─────────────────────────────────────────────────────

  /** What other devices see of a device id: the clients only compare it with their own, so a salted hash serves. */
  const opaqueDevice = (state, f) => (f ? createHash('sha256').update(`${state.salt}:${f}`).digest('hex').slice(0, 16) : f)

  /** A device id is bound to the first editor who sends with it; another editor cannot reuse it. Caller holds the lock. */
  const bindDevice = (state, clientId, editor) => {
    const owner = state.devices.get(clientId)
    if (owner !== undefined && owner !== editor.name) fail(403, 'Diese Geräte-Kennung gehört zu einer anderen Person.')
    if (owner === undefined) {
      state.devices.set(clientId, editor.name)
      // A share has few devices; a flood of new ids drops the oldest binding rather than growing without bound.
      if (state.devices.size > 2048) state.devices.delete(state.devices.keys().next().value)
    }
  }

  const eventsFor = (state, since, pseq, clientId) => {
    const at = now()
    const updates = []
    for (const item of state.buffer) {
      if (item.q <= since || (clientId && item.f === clientId)) continue
      const f = opaqueDevice(state, item.f)
      updates.push(item.big ? { c: item.c, k: 'u', q: item.q, f, big: true } : { c: item.c, k: 'u', q: item.q, f, d: item.d })
    }
    const presence = []
    for (const item of state.presence) {
      if (item.pq <= pseq || at - item.at > PRESENCE_MS || (clientId && item.f === clientId)) continue
      presence.push({ c: item.c, k: 'p', f: opaqueDevice(state, item.f), d: item.d })
    }
    const oldest = state.buffer.length ? state.buffer[0].q : state.seq + 1
    // The client missed updates the buffer no longer holds: it catches up per note with a snapshot.
    const reset = since < state.seq && since < oldest - 1
    return { updates, presence, reset }
  }

  const pollBody = (state, since, pseq, clientId) => {
    const { updates, presence, reset } = eventsFor(state, since, pseq, clientId)
    return {
      lineage: state.lineage,
      // This server keeps handwriting and text boxes in the live document too (older ones refuse such updates).
      ink: 1,
      seq: state.seq,
      pseq: state.pseq,
      events: [...updates, ...presence],
      ...(reset ? { reset: true } : {}),
      people: presentNames(state),
    }
  }

  const notifyWaiters = (state) => {
    for (const waiter of [...state.waiters]) waiter.wake()
  }

  const notifyWatchers = (state) => {
    for (const watcher of [...state.watchers]) watcher.wake()
  }

  const presentNames = (state) => {
    const at = now()
    const names = []
    for (const [clientId, person] of state.present) {
      if (at - person.at > PRESENCE_MS) { state.present.delete(clientId); continue }
      if (!names.includes(person.name)) names.push(person.name)
    }
    return names
  }

  const wait = (state, set, ready, body, signal) => new Promise((resolve, reject) => {
    if (set.size >= limits.waitersPerShare) {
      // Too many open polls on this share: this one is held for a normal long poll's time without a waiter
      // slot, then answered, so an honest client does not spin. Far too many of them are refused (429).
      if (state.overflow >= limits.waitersPerShare * 4) { reject(new ShareLiveError(429, 'Zu viele offene Abfragen.')); return }
      state.overflow += 1
      let held = false
      const release = () => {
        if (held) return
        held = true
        clearTimeout(hold)
        state.overflow -= 1
        resolve(body())
      }
      const hold = unref(setTimeout(release, limits.waitMs))
      signal?.addEventListener('abort', release, { once: true })
      return
    }
    let done = false
    let coalesce = null
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (coalesce) clearTimeout(coalesce)
      set.delete(waiter)
      resolve(body())
    }
    const waiter = {
      wake: () => {
        if (done || coalesce) return
        if (state.stopped) { finish(); return }
        // A burst of keystrokes and cursor moves goes out as one answer.
        coalesce = setTimeout(finish, limits.coalesceMs)
      },
    }
    const timer = unref(setTimeout(finish, limits.waitMs))
    set.add(waiter)
    signal?.addEventListener('abort', finish, { once: true })
    if (ready()) waiter.wake()
  })

  // ── Accepting updates ───────────────────────────────────────────────────

  /** Logs an update that is already in the note's document and buffers it for the polls. Caller holds the lock. */
  const publish = async (state, path, update, clientId) => {
    // The sequence number is announced only together with the update: a poll answered while the log is being
    // written (it does not take the share lock) must not say "seq q" without update q, or the device skips it.
    const q = state.seq + 1
    const data = toBase64(update)
    await appendLog(state, { q, c: path, d: data })
    state.seq = q
    const big = update.length > limits.inlineBytes
    state.buffer.push({ q, c: path, d: big ? '' : data, f: clientId, big })
    state.bufferBytes += big ? 0 : data.length
    while (state.buffer.length > limits.bufferEntries || state.bufferBytes > limits.bufferBytes) {
      const dropped = state.buffer.shift()
      state.bufferBytes -= dropped?.d?.length ?? 0
    }
    scheduleMaterialize(state)
    scheduleCompaction(state)
    notifyWaiters(state)
    notifyWatchers(state)
    return { q, seq: state.seq }
  }

  /** Forgets the in-memory state; the next use reads it back from disk (json plus log). */
  const unload = (state) => {
    for (const timer of [state.materializeTimer, state.compactTimer]) if (timer) clearTimeout(timer)
    for (const waiter of [...state.waiters, ...state.watchers]) waiter.wake()
    for (const entry of state.docs.values()) entry.doc.destroy()
    state.unloaded = true
    if (shares.get(state.id) === state) shares.delete(state.id)
  }

  /** The encoded size of a share's live state: loaded documents (as counted), stored states and logged updates of the others. */
  const shareBytes = (state) => {
    let total = 0
    for (const entry of state.docs.values()) total += entry.bytes
    for (const [path, value] of Object.entries(state.stored)) if (!state.docs.has(path)) total += base64Bytes(value)
    for (const [path, list] of state.pendingLog) if (!state.docs.has(path)) for (const data of list) total += base64Bytes(data)
    return total
  }

  /** Counts every loaded document exactly (accepted updates are counted by their size, an upper bound). */
  const exactShareBytes = (state) => {
    for (const entry of state.docs.values()) entry.bytes = Y.encodeStateAsUpdate(entry.doc).length
    return shareBytes(state)
  }

  /** Builds one note's document again from disk (stored state plus its logged updates), the others stay as they are. */
  const rebuildDoc = async (state, entry) => {
    let log = ''
    try { log = await fs.readFile(logPath(state.id), 'utf8') } catch { log = '' }
    const doc = new Y.Doc()
    const stored = state.stored[entry.path]
    if (typeof stored === 'string' && stored) {
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(stored, 'base64')), REMOTE) } catch { /* skip */ }
    }
    for (const line of log.split('\n')) {
      if (!line) continue
      let item = null
      try { item = JSON.parse(line) } catch { continue }
      if (item?.c !== entry.path || typeof item.d !== 'string') continue
      try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(item.d, 'base64')), REMOTE) } catch { /* skip */ }
    }
    entry.doc.destroy()
    entry.doc = doc
    entry.bytes = Y.encodeStateAsUpdate(doc).length
    entry.inkVersion = (entry.inkVersion ?? 0) + 1
    entry.points = null
  }

  /**
   * Applies a client's update to the note's document, then logs and buffers it. Every accepted update is
   * logged, also one that looks like a resend: a delete-only update leaves the state vector unchanged. Yjs
   * applies duplicates idempotently. A refused update leaves everything as it was. Caller holds the lock.
   */
  const accept = async (state, path, update, clientId) => {
    const entry = state.docs.get(path)
    if (!entry) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
    const counts = checkUpdate(entry.doc, update, limits)
    const inserted = counts.inserted
    const length = entry.doc.getText('text').length
    const strokeMap = entry.doc.getMap('strokes')
    if (counts.strokes && strokeMap.size + counts.strokes > limits.strokes) {
      // Resent strokes count too; only a real overflow (new keys) is refused.
      const fresh = newStrokeKeys(entry.doc, update)
      if (strokeMap.size + fresh > limits.strokes) fail(413, 'Die Notiz hat zu viele Striche.')
    }
    if (counts.points) {
      entry.points = (entry.points ?? countPoints(entry.doc)) + counts.points
      if (entry.points > limits.notePoints) {
        entry.points = countPoints(entry.doc) + counts.points
        if (entry.points > limits.notePoints) { entry.points = null; fail(413, 'Die Notiz hat zu viele Punkte.') }
      }
    }
    if (counts.ink && entry.doc.getMap('fields').size > limits.fields) fail(413, 'Die Notiz hat zu viele Textfelder.')
    let total = shareBytes(state)
    if (total + update.length + UPDATE_SLACK > limits.stateBytes) total = exactShareBytes(state)
    let measured = null
    if (length + inserted > limits.noteChars || total + update.length + UPDATE_SLACK > limits.stateBytes) {
      // Near a cap: the update is tried on a copy and its outcome measured. A note or share over its cap
      // may still shrink.
      const current = Y.encodeStateAsUpdate(entry.doc)
      const trial = new Y.Doc()
      try {
        Y.applyUpdate(trial, current)
        try { Y.applyUpdate(trial, update) } catch { fail(400, 'Ungültige Änderung.') }
        const after = trial.getText('text').length
        if (after > limits.noteChars && after > length) fail(413, 'Die Notiz ist zu lang.')
        const bytes = Y.encodeStateAsUpdate(trial).length
        if (total - entry.bytes + bytes > limits.stateBytes && bytes > current.length) fail(413, 'Die Freigabe ist zu groß.')
        measured = bytes
      } finally {
        trial.destroy()
      }
    }
    const hadInk = inkActive(entry)
    try {
      Y.applyUpdate(entry.doc, update, REMOTE)
    } catch {
      // The document may hold part of it now: this note is read back from disk, where the update never went.
      await rebuildDoc(state, entry)
      fail(400, 'Ungültige Änderung.')
    }
    // Every update (an erase is only a delete set): the ink view is rebuilt lazily.
    entry.inkVersion = (entry.inkVersion ?? 0) + 1
    entry.bytes = measured ?? entry.bytes + update.length
    const result = await publish(state, path, update, clientId)
    // The first desktop that brings this note's page to the live document: handwriting that so far was only in
    // the record (older clients merged it there) joins the document, so the record keeps it after this.
    if (!hadInk && inkActive(entry)) {
      const record = await readRecord(state.id)
      const note = Array.isArray(record?.notes) ? record.notes.find((item) => item?.path === path) : null
      if (note && adoptRecordInk(state, entry, note)) await flushReconciled(state)
    }
    return result
  }

  /** Validates a presence message: its name must be the editor's own. Returns whether the person left. */
  const readPresence = (bytes, name) => {
    let message = null
    try { message = JSON.parse(Buffer.from(bytes).toString('utf8')) } catch { fail(400, 'Ungültige Anwesenheit.') }
    if (!message || typeof message !== 'object' || typeof message.c !== 'number') fail(400, 'Ungültige Anwesenheit.')
    if (message.s === null || message.s === undefined) return { left: true }
    const user = message.s?.user
    if (!user || typeof user.name !== 'string' || user.name.trim() !== name) fail(403, 'Diese Freigabe kann nicht bearbeitet werden.')
    return { left: false }
  }

  // ── Public operations (each takes the share lock itself) ───────────────

  const usable = (record) => {
    if (!record) fail(404, 'Nicht gefunden.')
    if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
    if (record.mode !== 'edit') fail(409, 'Diese Freigabe kann nicht bearbeitet werden.')
    return record
  }

  const touch = (state) => { state.lastUse = now() }

  return {
    /** Long poll for desktop clients. */
    async poll(id, { since, pseq, clientId, signal }) {
      const state = await withShareLock(id, async () => {
        usable(await readRecord(id))
        return load(id)
      })
      touch(state)
      if (since > state.seq || pseq > state.pseq) {
        // The client counts from another server life (a restart): start over.
        return { ...pollBody(state, 0, 0, clientId), reset: true }
      }
      const ready = () => {
        const { updates, presence, reset } = eventsFor(state, since, pseq, clientId)
        return updates.length > 0 || presence.length > 0 || reset || state.stopped
      }
      const body = await wait(state, state.waiters, ready, () => (state.stopped ? { stopped: true } : pollBody(state, since, pseq, clientId)), signal)
      return body
    },

    /** Catch-up for one note: the whole document when the buffer no longer reaches back to `since`. */
    async state(id, { path, since }) {
      return withShareLock(id, async () => {
        const record = usable(await readRecord(id))
        const state = await load(id)
        touch(state)
        const entry = await docFor(state, record, path)
        await flushReconciled(state)
        const oldest = state.buffer.length ? state.buffer[0].q : state.seq + 1
        const covered = since > 0 && since <= state.seq && since >= oldest - 1
        if (covered) {
          const updates = state.buffer
            .filter((item) => item.c === path && item.q > since)
            .map((item) => ({ q: item.q, d: item.big ? '' : item.d }))
          if (updates.every((item) => item.d)) return { lineage: state.lineage, ink: 1, seq: state.seq, snapshot: null, updates }
        }
        return {
          lineage: state.lineage,
          ink: 1,
          seq: state.seq,
          snapshot: { q: state.seq, d: toBase64(Y.encodeStateAsUpdate(entry.doc)) },
          updates: [],
        }
      })
    },

    /** An editor's message. `editor` is the authenticated editor ({ name }). */
    async send(id, { path, kind, data, clientId, editor }) {
      if (!CLIENT.test(String(clientId ?? ''))) fail(400, 'Ungültige Änderung.')
      return withShareLock(id, async () => {
        const record = usable(await readRecord(id))
        if (!notePaths(record).includes(path)) fail(404, 'Diese Notiz ist nicht in der Freigabe.')
        const state = await load(id)
        touch(state)
        bindDevice(state, clientId, editor)
        if (kind === 'u') {
          const update = fromBase64(data, limits.updateBytes)
          await docFor(state, record, path)
          await flushReconciled(state)
          return accept(state, path, update, clientId)
        }
        if (kind === 'p') {
          const bytes = fromBase64(data, limits.presenceBytes)
          const { left } = readPresence(bytes, editor.name)
          state.pseq += 1
          const at = now()
          state.presence.push({ pq: state.pseq, c: path, d: data, f: clientId, at })
          while (state.presence.length > PRESENCE_RING || (state.presence.length && at - state.presence[0].at > PRESENCE_MS)) state.presence.shift()
          if (left) state.present.delete(clientId)
          else state.present.set(clientId, { name: editor.name, at, c: path })
          notifyWaiters(state)
          notifyWatchers(state)
          return { pseq: state.pseq }
        }
        // The server compacts its own state; a client snapshot is acknowledged and dropped.
        if (kind === 's') return { stale: false, seq: state.seq }
        // The server always holds the document (seeded from the record), so nobody starts one.
        if (kind === 'i') fail(409, 'Die Notiz hat schon einen Stand.')
        fail(400, 'Ungültige Änderung.')
      })
    },

    /** Long poll for the browser page: answers when the text or the people changed. `rev` is opaque: any difference answers at once. */
    async watch(id, { rev, signal }) {
      const current = () => withShareLock(id, async () => {
        const record = await readRecord(id)
        if (!record) fail(404, 'Nicht gefunden.')
        if (record.stopped) fail(410, 'Diese Freigabe wurde beendet.')
        if (record.mode !== 'edit') fail(400, 'Diese Freigabe wird nicht gemeinsam bearbeitet.')
        const state = await load(id)
        touch(state)
        return { record, state }
      })
      // Record revision plus live sequence: both only grow, so the sum changes with every edit.
      const bodyOf = ({ record, state }) => ({
        revision: (Number.isInteger(record.revision) ? record.revision : 1) + state.seq,
        notes: (Array.isArray(record.notes) ? record.notes : []).map((note) => {
          const entry = state.docs.get(note?.path)
          const base = { path: note.path, title: note.title ?? '', content: entry ? docText(entry) : note.content }
          if (!entry || !inkActive(entry)) return base
          // Handwriting and text boxes straight from the document: the browser sees a stroke as soon as it is drawn.
          const view = inkView(entry, true)
          const sections = Array.isArray(note.ink?.sections) ? note.ink.sections : []
          return {
            ...base,
            ink: { width: view.width, height: view.height, strokes: view.strokes, ...(sections.length ? { sections } : {}) },
            textFields: view.fields,
            ...(view.pages ? { pages: view.pages } : {}),
          }
        }),
        present: presentNames(state),
      })
      const first = bodyOf(await current())
      if (first.revision !== rev) return first
      const state = shares.get(id)
      if (!state) return first
      const people = first.present.join('\n')
      await wait(state, state.watchers, () => state.stopped || presentNames(state).join('\n') !== people, () => null, signal)
      if (state.stopped) fail(410, 'Diese Freigabe wurde beendet.')
      const next = bodyOf(await current())
      if (next.revision === rev && next.present.join('\n') === people) return { revision: rev, unchanged: true, present: next.present }
      return next
    },

    /** Before a POST /edit merges into the record: put the live text of every note into the record first. Caller holds the lock. */
    async beforeRecordEdit(id) {
      const record = await readRecord(id)
      if (!record || record.stopped || record.mode !== 'edit') return
      const state = await loadAll(id, record)
      if (!state) return
      await flushReconciled(state)
      await materializeNow(state)
    },

    /**
     * After a POST /edit wrote the record (an older client's text, or a live client's ink with `liveText`): its
     * text goes into the documents of every note and the marker follows the record. Caller holds the lock.
     */
    async afterRecordEdit(id, record, previousNotes = null) {
      if (!record || record.stopped || record.mode !== 'edit') return
      const state = await loadAll(id, record)
      if (!state) return
      for (const note of Array.isArray(record.notes) ? record.notes : []) {
        const entry = state.docs.get(note?.path)
        if (!entry) continue
        reconcile(state, entry, String(note.content ?? ''))
        if (inkActive(entry) && Array.isArray(previousNotes)) {
          ingestRecordInk(state, entry, previousNotes.find((item) => item?.path === note.path) ?? null, note)
        }
      }
      await flushReconciled(state)
      if (Number.isInteger(record.revision) && record.revision !== state.marker) {
        state.marker = record.revision
        await appendLog(state, { m: record.revision })
      }
    },

    /** The share was stopped: answer every waiting poll and delete the live state (the record keeps no notes either). Caller holds the lock. */
    async stop(id) {
      const state = shares.get(id)
      if (state) {
        state.stopped = true
        for (const timer of [state.materializeTimer, state.compactTimer]) if (timer) clearTimeout(timer)
        notifyWaiters(state)
        notifyWatchers(state)
        for (const entry of state.docs.values()) entry.doc.destroy()
        shares.delete(id)
      }
      await fs.rm(jsonPath(id), { force: true })
      await fs.rm(logPath(id), { force: true })
    },

    /**
     * Notes left the share (the owner's upload no longer lists them, or the share is no longer edited live): their
     * documents and logged updates are deleted. `keepPaths` are the notes that stay. Caller holds the lock.
     */
    async dropNotes(id, keepPaths) {
      const keep = new Set(keepPaths)
      const cached = shares.get(id)
      if (!cached || cached.unloaded) {
        try { await fs.access(jsonPath(id)) } catch { try { await fs.access(logPath(id)) } catch { return } }
      }
      const state = await load(id)
      if (state.stopped) return
      let dropped = false
      for (const [path, entry] of [...state.docs]) {
        if (keep.has(path)) continue
        entry.doc.destroy()
        state.docs.delete(path)
        dropped = true
      }
      for (const path of Object.keys(state.stored)) if (!keep.has(path)) { delete state.stored[path]; dropped = true }
      for (const path of [...state.pendingLog.keys()]) if (!keep.has(path)) { state.pendingLog.delete(path); dropped = true }
      if (dropped) await compactNow(state)
    },

    /** People in the note right now, for the session poll of older clients. */
    presentNames(id) {
      const state = shares.get(id)
      return state && !state.unloaded ? presentNames(state) : []
    },

    /** The same people, each with the note (share path) they are in, so a client lists only those in its note. */
    presentPeople(id) {
      const state = shares.get(id)
      if (!state || state.unloaded) return []
      presentNames(state)
      const people = []
      for (const person of state.present.values()) {
        const path = typeof person.c === 'string' ? person.c : ''
        if (!people.some((entry) => entry.name === person.name && entry.path === path)) people.push({ name: person.name, path })
      }
      return people
    },

    /** Writes pending text into the records (shutdown, tests). */
    async flushAll() {
      for (const state of [...shares.values()]) {
        await withShareLock(state.id, async () => {
          await materializeNow(state)
          await compactNow(state)
        })
      }
    },

    /** Frees shares nobody used for a while (their state stays on disk). */
    async sweep() {
      const at = now()
      for (const state of [...shares.values()]) {
        if (at - state.lastUse < limits.idleUnloadMs || state.waiters.size || state.watchers.size) continue
        await withShareLock(state.id, async () => {
          await materializeNow(state)
          await compactNow(state)
          unload(state)
        })
      }
    },

    /** Unloads idle shares above the in-memory cap (also run after a load pushed the count over it). */
    trim,

    /** Test hook: how many shares are in memory. */
    _loadedCount: () => shares.size,

    /** Test hook: forget the in-memory state (as after a restart). */
    _forget() {
      for (const state of [...shares.values()]) unload(state)
    },
  }
}
