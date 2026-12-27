'use strict'

/**
 * Compact FaNotes companion (`fanotes-famd:v2`).
 *
 * The markdown stays in front of the header, so a reader can take the note
 * text without decoding ink. Each point is 36 bytes: uint16 x, uint16 y, and
 * float64 pressure, time, tiltX, and tiltY. Coordinates use a 1/65535 page
 * step, under 1e-4. Pressure, time, and tilt are the saved numbers. A shared
 * pointer type is stored once per stroke; mixed types use a byte index.
 * The bytes are JSON-safe base-85 so a real ink-heavy note, tilt and pointer
 * included, is at most half the v1 JSON size.
 * A CRC-32 covers the payload; a short or mismatched file throws instead of
 * looking like an empty note.
 * A heavy open reads this payload without building one object per point.
 * Samples stay in columns and the board restores a slice of them per frame.
 */

const FAMD_V2_SCHEMA = 'fanotes-famd-v2'
const FAMD_V2_TOKEN = 'fanotes-famd:v2'
const POINT_STRIDE = 36
const PACKED_POINT_KEYS = new Set(['x', 'y', 't', 'pressure', 'tiltX', 'tiltY', 'pointerType'])
const PACKED_STROKE_KEYS = new Set(['points', 'famdPts', 'famdPtExtra', 'famdPtr', 'famdPtrList', 'famdPtrIdx'])
/** Largest payload JSON (in chars) every reader accepts; writers use the same cap. */
const MAX_PAYLOAD_CHARS = 32 * 1024 * 1024

/**
 * Thrown by a writer when the payload JSON would exceed MAX_PAYLOAD_CHARS.
 * Readers reject such a file, so writing it would corrupt the note.
 * The message is a user-facing German sentence (the app's toasts are German).
 */
class FamdTooLargeError extends Error {
  constructor(chars) {
    super('Diese Notiz ist zu groß zum Speichern (über 32 MB Handschrift). Teile sie in mehrere Notizen auf; deine Änderungen bleiben geöffnet.')
    this.name = 'FamdTooLargeError'
    this.code = 'FAMD_TOO_LARGE'
    this.chars = chars
    this.maxChars = MAX_PAYLOAD_CHARS
  }
}

/** Throws FamdTooLargeError before anything is written when `json` is over the cap. */
const assertPayloadFits = (json) => {
  if (json.length > MAX_PAYLOAD_CHARS) throw new FamdTooLargeError(json.length)
}
// 85 printable ASCII characters that JSON.stringify leaves unescaped.
// 4 bytes become 5 characters, and 85^5 covers every uint32.
const FAMD85 = "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"
const FAMD85_INDEX = new Uint8Array(128).fill(255)
for (let index = 0; index < FAMD85.length; index += 1) FAMD85_INDEX[FAMD85.charCodeAt(index)] = index

class FamdCorruptError extends Error {
  constructor(message) {
    super(message)
    this.name = 'FamdCorruptError'
    this.code = 'FAMD_CORRUPT'
  }
}

// IEEE CRC-32, the same bits as the previous bit-by-bit loop. A table keeps a
// multi-megabyte checksum off the slow path when a note is opened.
const CRC_TABLE = new Uint32Array(256)
for (let entry = 0; entry < 256; entry += 1) {
  let value = entry
  for (let bit = 0; bit < 8; bit += 1) {
    const mask = -(value & 1)
    value = (value >>> 1) ^ (0xedb88320 & mask)
  }
  CRC_TABLE[entry] = value >>> 0
}

const crc32Bytes = (bytes) => {
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) {
    crc = (CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)) >>> 0
  }
  return (crc ^ 0xffffffff) >>> 0
}

const crc32 = (text) => crc32Bytes(new TextEncoder().encode(text))

const crcHex = (text) => crc32(text).toString(16).padStart(8, '0')

const FAMD85_CODES = Uint8Array.from(FAMD85, (char) => char.charCodeAt(0))
const FAMD85_POW4 = 85 * 85 * 85 * 85
const TEXT_CHUNK = 8192

const asciiText = (codes) => {
  let text = ''
  for (let start = 0; start < codes.length; start += TEXT_CHUNK) {
    text += String.fromCharCode.apply(null, codes.subarray(start, Math.min(codes.length, start + TEXT_CHUNK)))
  }
  return text
}

// One byte per output character, turned into text once. Joining a
// five-string array for every four bytes, with the digits in floating point,
// made packing 320k points take about a second. The top digit takes the one
// division a uint32 needs; the rest of the group fits a small integer.
const encode85 = (bytes) => {
  if (bytes.length % 4 !== 0) throw new FamdCorruptError('famd v2 point block length')
  const out = new Uint8Array((bytes.length / 4) * 5)
  for (let index = 0, at = 0; index < bytes.length; index += 4, at += 5) {
    const value = (((bytes[index] * 256 + bytes[index + 1]) * 256 + bytes[index + 2]) * 256) + bytes[index + 3]
    const d0 = Math.floor(value / FAMD85_POW4)
    let rest = (value - d0 * FAMD85_POW4) | 0
    const d1 = (rest / 614125) | 0
    rest -= d1 * 614125
    const d2 = (rest / 7225) | 0
    rest -= d2 * 7225
    const d3 = (rest / 85) | 0
    out[at] = FAMD85_CODES[d0]
    out[at + 1] = FAMD85_CODES[d1]
    out[at + 2] = FAMD85_CODES[d2]
    out[at + 3] = FAMD85_CODES[d3]
    out[at + 4] = FAMD85_CODES[rest - d3 * 85]
  }
  return asciiText(out)
}

const decode85 = (value) => {
  if (typeof value !== 'string' || value.length % 5 !== 0) {
    throw new FamdCorruptError('famd v2 point block')
  }
  const bytes = new Uint8Array((value.length / 5) * 4)
  const alphabet = FAMD85_INDEX
  for (let index = 0, offset = 0; index < value.length; index += 5, offset += 4) {
    const c0 = value.charCodeAt(index)
    const c1 = value.charCodeAt(index + 1)
    const c2 = value.charCodeAt(index + 2)
    const c3 = value.charCodeAt(index + 3)
    const c4 = value.charCodeAt(index + 4)
    const d0 = c0 < 128 ? alphabet[c0] : 255
    const d1 = c1 < 128 ? alphabet[c1] : 255
    const d2 = c2 < 128 ? alphabet[c2] : 255
    const d3 = c3 < 128 ? alphabet[c3] : 255
    const d4 = c4 < 128 ? alphabet[c4] : 255
    if ((d0 | d1 | d2 | d3 | d4) === 255) throw new FamdCorruptError('famd v2 point block')
    const value32 = (((d0 * 85 + d1) * 85 + d2) * 85 + d3) * 85 + d4
    if (value32 > 0xffffffff) throw new FamdCorruptError('famd v2 point block')
    bytes[offset] = value32 >>> 24
    bytes[offset + 1] = (value32 >>> 16) & 255
    bytes[offset + 2] = (value32 >>> 8) & 255
    bytes[offset + 3] = value32 & 255
  }
  return bytes
}

const quantizeUnit = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  const clamped = number < 0 ? 0 : number > 1 ? 1 : number
  return Math.round(clamped * 65535)
}

const finiteOrNaN = (value) => (
  typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN
)

// Canonical quiet NaN. Engines disagree on the bits of a bare NaN.
const writeFloat64 = (view, offset, value) => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    view.setFloat64(offset, value, true)
    return
  }
  view.setUint32(offset, 0, true)
  view.setUint32(offset + 4, 0x7ff80000, true)
}

const hasOwn = Object.prototype.hasOwnProperty

// Most points carry only the packed keys. Walking the keys in place, and
// building an object only for a point that has more, keeps a large save from
// allocating a key list and an object for every sample.
const pointExtras = (point, keepPointer) => {
  if (!point || typeof point !== 'object') return null
  let extra = null
  for (const key in point) {
    if (!hasOwn.call(point, key)) continue
    if (PACKED_POINT_KEYS.has(key) && (key !== 'pointerType' || !keepPointer)) continue
    if (!extra) extra = {}
    extra[key] = point[key]
  }
  return extra
}

const packPointer = (points) => {
  const types = points.map((point) => (
    point && typeof point === 'object' && typeof point.pointerType === 'string' ? point.pointerType : null
  ))
  if (types.every((type) => type == null)) return { packed: false }
  const first = types[0]
  if (types.every((type) => type === first)) return { packed: true, famdPtr: first }
  const dict = []
  const indexOf = new Map()
  for (const type of types) {
    if (type != null && !indexOf.has(type)) {
      if (dict.length === 255) return { packed: false, overflow: true }
      indexOf.set(type, dict.length)
      dict.push(type)
    }
  }
  const raw = new Uint8Array(types.length)
  for (let index = 0; index < types.length; index += 1) {
    const type = types[index]
    raw[index] = type == null ? 255 : indexOf.get(type)
  }
  const paddedLength = raw.length + ((4 - (raw.length % 4)) % 4)
  const padded = paddedLength === raw.length ? raw : new Uint8Array(paddedLength)
  if (padded !== raw) padded.set(raw)
  return { packed: true, famdPtrList: dict, famdPtrIdx: encode85(padded) }
}

const packPoints = (points, keepPointer) => {
  const bytes = new Uint8Array(points.length * POINT_STRIDE)
  const view = new DataView(bytes.buffer)
  const extras = []
  let anyExtra = false
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index] && typeof points[index] === 'object' ? points[index] : {}
    const offset = index * POINT_STRIDE
    view.setUint16(offset, quantizeUnit(point.x), true)
    view.setUint16(offset + 2, quantizeUnit(point.y), true)
    writeFloat64(view, offset + 4, finiteOrNaN(point.pressure))
    writeFloat64(view, offset + 12, finiteOrNaN(point.t))
    writeFloat64(view, offset + 20, finiteOrNaN(point.tiltX))
    writeFloat64(view, offset + 28, finiteOrNaN(point.tiltY))
    const extra = pointExtras(point, keepPointer)
    extras.push(extra)
    if (extra) anyExtra = true
  }
  return {
    famdPts: encode85(bytes),
    ...(anyExtra ? { famdPtExtra: extras } : {}),
  }
}

/** The packed block holds places from 0 to 1 only. A stroke that reaches beyond the page would be flattened onto its edge. */
const reachesBeyondPage = (points) => points.some((point) => point?.x < 0 || point?.x > 1 || point?.y < 0 || point?.y > 1)

const packStroke = (stroke) => {
  if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke) || !Array.isArray(stroke.points)) {
    return stroke
  }
  // Such a stroke keeps its plain points, the form of v1. Every reader takes a v2 stroke without `famdPts` as it is.
  if (reachesBeyondPage(stroke.points)) return stroke
  const next = {}
  for (const key of Object.keys(stroke)) {
    if (PACKED_STROKE_KEYS.has(key)) continue
    next[key] = stroke[key]
  }
  const pointer = packPointer(stroke.points)
  const packed = packPoints(stroke.points, pointer.overflow === true)
  next.famdPts = packed.famdPts
  if (packed.famdPtExtra) next.famdPtExtra = packed.famdPtExtra
  if (typeof pointer.famdPtr === 'string') next.famdPtr = pointer.famdPtr
  if (Array.isArray(pointer.famdPtrList)) {
    next.famdPtrList = pointer.famdPtrList
    next.famdPtrIdx = pointer.famdPtrIdx
  }
  return next
}

const packInk = (ink) => {
  if (!ink || typeof ink !== 'object' || Array.isArray(ink)) return ink ?? null
  if (!Array.isArray(ink.strokes)) return ink
  const next = {}
  for (const key of Object.keys(ink)) {
    if (key === 'strokes') continue
    next[key] = ink[key]
  }
  next.strokes = ink.strokes.map((stroke) => packStroke(stroke))
  return next
}

const unpackStroke = (stroke) => {
  if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke) || typeof stroke.famdPts !== 'string') {
    return stroke
  }
  const bytes = decode85(stroke.famdPts)
  if (bytes.length % POINT_STRIDE !== 0) throw new FamdCorruptError('famd v2 point block length')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const extras = Array.isArray(stroke.famdPtExtra) ? stroke.famdPtExtra : null
  const points = []
  const count = bytes.length / POINT_STRIDE
  for (let index = 0; index < count; index += 1) {
    const offset = index * POINT_STRIDE
    const point = {
      x: view.getUint16(offset, true) / 65535,
      y: view.getUint16(offset + 2, true) / 65535,
    }
    const pressure = view.getFloat64(offset + 4, true)
    const time = view.getFloat64(offset + 12, true)
    const tiltX = view.getFloat64(offset + 20, true)
    const tiltY = view.getFloat64(offset + 28, true)
    if (!Number.isNaN(time)) point.t = time
    if (!Number.isNaN(pressure)) point.pressure = pressure
    if (!Number.isNaN(tiltX)) point.tiltX = tiltX
    if (!Number.isNaN(tiltY)) point.tiltY = tiltY
    const extra = extras && extras[index] && typeof extras[index] === 'object' && !Array.isArray(extras[index])
      ? extras[index]
      : null
    if (extra) Object.assign(point, extra)
    if (typeof stroke.famdPtr === 'string') point.pointerType = stroke.famdPtr
    points.push(point)
  }
  if (Array.isArray(stroke.famdPtrList) && typeof stroke.famdPtrIdx === 'string') {
    const raw = decode85(stroke.famdPtrIdx)
    if (raw.length < count) throw new FamdCorruptError('famd v2 pointer index')
    for (let index = 0; index < count; index += 1) {
      const code = raw[index]
      if (code === 255) continue
      const name = stroke.famdPtrList[code]
      if (typeof name !== 'string') throw new FamdCorruptError('famd v2 pointer index')
      points[index].pointerType = name
    }
  }
  const next = {}
  for (const key of Object.keys(stroke)) {
    if (key === 'famdPts' || key === 'famdPtExtra' || key === 'famdPtr' || key === 'famdPtrList' || key === 'famdPtrIdx') continue
    next[key] = stroke[key]
  }
  next.points = points
  return next
}

const unpackInk = (ink) => {
  if (!ink || typeof ink !== 'object' || Array.isArray(ink) || !Array.isArray(ink.strokes)) return ink ?? null
  return {
    ...ink,
    strokes: ink.strokes.map((stroke) => unpackStroke(stroke)),
  }
}

const HEADER_OPENERS = {
  v1: /<!--\s*fanotes-famd:v1\b/uy,
  v2: /<!--\s*fanotes-famd:v2\b/uy,
}

const HEADER_LINES = {
  v1: /^<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n/u,
  v2: /^<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n/u,
}
const HEADER_LINE_MAX = 1024

/** Text follows the payload (an outside tool appended to it): only a payload that checks out still counts as one. */
const payloadVouches = (version, json, crc) => {
  if (version === 'v2') return crcHex(json) === String(crc).toLowerCase()
  try {
    const parsed = JSON.parse(json)
    return Boolean(parsed) && parsed.schema === 'fanotes-famd-v1'
  } catch {
    return false
  }
}

const BOM = 0xfeff
const SCHEMA_LINE = '{"schema":"fanotes-famd-v'

/**
 * Only ASCII whitespace and a byte order mark count as blank after a header or a payload. An explicit rule (not
 * `\s`), so the Android reader, which cannot share a regex dialect, decides the same way.
 */
const blankFrom = (source, from) => {
  for (let index = from; index < source.length; index += 1) {
    const code = source.charCodeAt(index)
    if (code === 32 || (code >= 9 && code <= 13) || code === BOM) continue
    return false
  }
  return true
}

/** A header starts a line; a byte order mark in front of the file does not hide the first line. */
const startsLine = (source, at) => at === 0 || source[at - 1] === '\n' || (at === 1 && source.charCodeAt(0) === BOM)

const HEADER_PAYLOAD = 2
const HEADER_DAMAGED = 1

/**
 * How the line-start opener at `at` (already known to be `<!-- fanotes-famd:vN`) relates to a payload:
 * `HEADER_PAYLOAD` for a complete one, one cut short, or one with damage in the payload itself (a header followed by
 * its `{...}` line), `HEADER_DAMAGED` for a header that is not valid but still carries a sign of damage, 0 for text.
 * A damaged header is not text: reading it must fail (or hide it) so an autosave never writes the payload into the
 * note body. A header that is not valid is damaged when the next line starts the payload JSON, when a v2 line names
 * `crc=`/`chars=` (only a writer or its damage does), or when nothing but whitespace follows it. Anything else is
 * text the user typed. `verify()` tells whether the payload is complete and checks out (v2: length and CRC; v1:
 * length and schema); it is only called when that decides between two headers, so a plain strip parses nothing.
 */
const classifyOpener = (source, at, version) => {
  const head = source.slice(at, at + HEADER_LINE_MAX)
  const match = HEADER_LINES[version].exec(head)
  if (match) {
    const length = Number(match[1])
    const jsonStart = at + match[0].length
    if (Number.isSafeInteger(length) && length >= 2 && source[jsonStart] === '{') {
      const jsonEnd = jsonStart + length
      const vouches = () => jsonEnd <= source.length && source[jsonEnd - 1] === '}' && payloadVouches(version, source.slice(jsonStart, jsonEnd), match[2])
      if (jsonEnd > source.length || blankFrom(source, jsonEnd)) return { kind: HEADER_PAYLOAD, verify: vouches }
      // Text after the payload: an outside tool appended it (the payload still checks out), or the payload is
      // damaged. The payload is one line, so a header followed by one line is a damaged payload, not prose.
      const newline = source.indexOf('\n', jsonStart)
      if (newline < 0 || blankFrom(source, newline)) return { kind: HEADER_PAYLOAD, verify: vouches }
      if (vouches()) return { kind: HEADER_PAYLOAD, verify: () => true }
    }
  }
  const lineEnd = head.indexOf('\n')
  if (lineEnd < 0) {
    if (at + head.length === source.length) return { kind: HEADER_DAMAGED } // the file ends inside the header line
    return version === 'v2' && (head.includes('crc=') || head.includes('chars=')) ? { kind: HEADER_DAMAGED } : { kind: 0 }
  }
  const line = head.slice(0, lineEnd)
  if (version === 'v2' && (line.includes('crc=') || line.includes('chars='))) return { kind: HEADER_DAMAGED }
  return source.startsWith(SCHEMA_LINE, at + lineEnd + 1) || blankFrom(source, at + lineEnd + 1) ? { kind: HEADER_DAMAGED } : { kind: 0 }
}

const MANGLED_LEAD_MAX = 8
const isAsciiAlnum = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)

/**
 * The `chars=` of a mangled header line, or -1 when the line is not one. After up to `MANGLED_LEAD_MAX` leading
 * characters that are not ASCII letters or digits (`!--`, `<!-`, a BOM, NBSP, ...) the line must be exactly
 * `fanotes-famd:vN chars=<digits>[ crc=<8 hex>][ -->]`: prose that merely names the token, or quotes a header in
 * inline code, does not match. Explicit ASCII sets, so the Android reader decides the same way.
 */
const mangledHeaderChars = (line, version) => {
  let lead = 0
  while (lead < line.length && !isAsciiAlnum(line.charCodeAt(lead))) lead += 1
  if (lead > MANGLED_LEAD_MAX) return -1
  const match = new RegExp(`^fanotes-famd:${version}[ \\t]+chars=([0-9]+)([ \\t]+crc=[0-9a-fA-F]{8})?[ \\t]*(-->)?[ \\t\\r]*$`, 'u').exec(line.slice(lead))
  if (!match) return -1
  const length = Number(match[1])
  return Number.isSafeInteger(length) && length >= 2 ? length : -1
}

/**
 * A mangled header line (`<!- fanotes-famd:v2 chars=5 crc=...`, or `!-- ...` with the `<` lost) directly followed by
 * the payload's JSON line. The payload is there and its header is damaged, however the opener got mangled, so no
 * particular opener is required. But the line must be a header (`mangledHeaderChars`) AND the next line must be the
 * payload it announces: exactly `chars=` characters long, or the file ends before that many are there (truncation).
 * Anything else, prose that names the token above a JSON line included, is text. Returns the start of the line, or -1.
 */
const mangledOpenerStart = (source, version) => {
  let at = source.lastIndexOf(`\n${SCHEMA_LINE}`)
  while (at >= 0) {
    const lineStart = source.lastIndexOf('\n', at - 1) + 1
    if (at - lineStart <= HEADER_LINE_MAX) {
      const length = mangledHeaderChars(source.slice(lineStart, at), version)
      if (length >= 0) {
        const jsonStart = at + 1
        const newline = source.indexOf('\n', jsonStart)
        const lineEnd = newline < 0 ? source.length : newline
        const jsonEnd = jsonStart + length
        if (jsonEnd > source.length || jsonEnd === lineEnd || (jsonEnd === lineEnd - 1 && source[jsonEnd] === '\r')) return lineStart
      }
    }
    if (at === 0) break
    at = source.lastIndexOf(`\n${SCHEMA_LINE}`, at - 1)
  }
  return -1
}

/**
 * Index of the `<!--` that opens the trailing header of this version, or -1: the last line-start opener that
 * belongs to a payload (see `classifyOpener`). Prose naming the token, or a header-looking line typed into the
 * note, is user text and never cuts it. A header that is only damaged (no payload shape) gives way to an earlier
 * header whose payload fully verifies: text an outside tool appended after a real payload is not the payload.
 */
const lastHeader = (source, version) => {
  if (typeof source !== 'string') return { at: -1, strength: -1 }
  const opener = HEADER_OPENERS[version]
  let damaged = -1
  let at = source.lastIndexOf('<!--')
  while (at >= 0) {
    if (startsLine(source, at)) {
      opener.lastIndex = at
      if (opener.test(source)) {
        const found = classifyOpener(source, at, version)
        if (found.kind === HEADER_PAYLOAD && (damaged < 0 || found.verify())) return { at, get strength() { return found.verify() ? 2 : 1 } }
        if (found.kind === HEADER_DAMAGED && damaged < 0) damaged = at
      }
    }
    if (at === 0) break
    at = source.lastIndexOf('<!--', at - 1)
  }
  if (version === 'v2') {
    const midLine = midLineV2Start(source)
    if (midLine >= 0) return { at: midLine, strength: 2 }
  }
  return { at: damaged >= 0 ? damaged : mangledOpenerStart(source, version), strength: 0 }
}

const lastHeaderStart = (source, version) => lastHeader(source, version).at

/**
 * Start of a `<!-- fanotes-famd:v2` header that lost the newline before it ("Text.<!-- ... -->") and whose payload
 * checks out (length and CRC), or -1. Only a verified one is a real header: prose can name an opener mid-line.
 */
const midLineV2Start = (source) => {
  let at = source.lastIndexOf(FAMD_V2_TOKEN)
  while (at >= 0) {
    const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at))
    const openAt = opener ? at - opener[0].length : -1
    if (openAt > 0 && source[openAt - 1] !== '\n') {
      const match = HEADER_LINES.v2.exec(source.slice(openAt, openAt + HEADER_LINE_MAX))
      const length = match ? Number(match[1]) : 0
      const jsonStart = match ? openAt + match[0].length : 0
      if (match && Number.isSafeInteger(length) && length >= 2 && jsonStart + length <= source.length && source[jsonStart] === '{' && payloadVouches('v2', source.slice(jsonStart, jsonStart + length), match[2])) return openAt
    }
    if (at === 0) break
    at = source.lastIndexOf(FAMD_V2_TOKEN, at - 1)
  }
  return -1
}

/** `a` is a header that checks out and `b` a weaker one: both exist, and only then is the strength worked out. */
const outranks = (a, b) => a.at >= 0 && b.at >= 0 && a.strength > b.strength

const cutBefore = (source, at) => (at > 0 && source[at - 1] === '\n' ? at - 1 : at)

/**
 * Cut index for both versions: a header whose payload checks out wins over a damaged-looking line of the other
 * version (appended text); otherwise the later one cuts, as each version alone would.
 */
const payloadCutIndexAny = (source) => {
  if (typeof source !== 'string') return -1
  const v1 = lastHeader(source, 'v1')
  const v2 = lastHeader(source, 'v2')
  const winner = outranks(v1, v2) ? v1 : outranks(v2, v1) ? v2 : { at: Math.max(v1.at, v2.at) }
  return winner.at < 0 ? -1 : cutBefore(source, winner.at)
}

const payloadCutIndex = (source, version) => {
  if (typeof source !== 'string') return -1
  const at = lastHeaderStart(source, version)
  return at > 0 && source[at - 1] === '\n' ? at - 1 : at
}

/**
 * Last `<!-- fanotes-famd:vN` opener anywhere (a damaged header that does not start its line), as the index of the
 * token. Prose that only names the token is not an opener, so a plain note that mentions it stays a plain note.
 */
const lastOpenerToken = (source, token) => {
  let at = source.lastIndexOf(token)
  while (at >= 0) {
    const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at))
    // A `<!--` that starts its line is a header line, real or typed; only a damaged header mid-line lands here.
    const openAt = opener ? at - opener[0].length : -1
    if (openAt > 0 && source[openAt - 1] !== '\n') return at
    if (at === 0) break
    at = source.lastIndexOf(token, at - 1)
  }
  return -1
}

/** Marker positions: a line-start header wins; a mid-line opener counts only when the file has no header at all. */
const markerRank = (source) => {
  const h1 = lastHeader(source, 'v1')
  const h2 = lastHeader(source, 'v2')
  // A header whose payload checks out is not shadowed by a damaged-looking line of the other version.
  const v1 = outranks(h2, h1) ? -1 : h1.at
  const v2 = outranks(h1, h2) ? -1 : h2.at
  if (v1 >= 0 || v2 >= 0) return { v1, v2, headers: true }
  return { v1: lastOpenerToken(source, 'fanotes-famd:v1'), v2: lastOpenerToken(source, FAMD_V2_TOKEN), headers: false }
}

const isActiveV2 = (source) => {
  if (typeof source !== 'string' || !source) return false
  const rank = markerRank(source)
  return rank.v2 >= 0 && rank.v2 > rank.v1
}

const famdEncodingForSave = (existing) => {
  if (typeof existing !== 'string' || existing.length === 0) return 'v2'
  if (isActiveV2(existing)) return 'v2'
  if (existing.includes('fanotes-famd:v1')) return 'v1'
  return 'v2'
}

const locateV2 = (source) => {
  let start = lastHeaderStart(source, 'v2')
  if (start < 0) {
    // A v1 header means a v1 note; the token elsewhere is plain text.
    if (lastHeaderStart(source, 'v1') >= 0) return null
    const tokenAt = lastOpenerToken(source, FAMD_V2_TOKEN)
    if (tokenAt < 0) return null
    start = source.lastIndexOf('<!--', tokenAt)
    if (start < 0) throw new FamdCorruptError('truncated famd v2 header')
  }
  const slice = source.slice(start, start + HEADER_LINE_MAX)
  const match = /^<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n/u.exec(slice)
  if (!match) throw new FamdCorruptError('truncated famd v2 header')
  const length = Number(match[1])
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_PAYLOAD_CHARS) {
    throw new FamdCorruptError('famd v2 length')
  }
  const cut = start > 0 && source[start - 1] === '\n' ? start - 1 : start
  return {
    cut,
    jsonStart: start + match[0].length,
    length,
    crc: match[2].toLowerCase(),
  }
}

const v2CutIndex = (source) => {
  if (typeof source !== 'string' || !source.includes(FAMD_V2_TOKEN)) return -1
  return payloadCutIndex(source, 'v2')
}

const readV2Payload = (source, options = {}) => {
  const located = locateV2(source)
  if (!located) throw new FamdCorruptError('missing famd v2 header')
  if (located.jsonStart + located.length > source.length) throw new FamdCorruptError('truncated famd v2 payload')
  const json = source.slice(located.jsonStart, located.jsonStart + located.length)
  if (json.length !== located.length) throw new FamdCorruptError('truncated famd v2 payload')
  if (crcHex(json) !== located.crc) throw new FamdCorruptError('famd v2 checksum')
  let parsed
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new FamdCorruptError('famd v2 json')
  }
  if (!parsed || parsed.schema !== FAMD_V2_SCHEMA || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new FamdCorruptError('famd v2 schema')
  }
  return {
    ...parsed,
    ink: options.unpack === false ? (parsed.ink ?? null) : unpackInk(parsed.ink),
  }
}

const encodeV2Document = (body, payload) => {
  const stored = {
    schema: FAMD_V2_SCHEMA,
    updatedAt: payload.updatedAt,
    ink: packInk(payload.ink),
    worksheets: Array.isArray(payload.worksheets) ? payload.worksheets : [],
  }
  if (payload.paperStyle) stored.paperStyle = payload.paperStyle
  if (Array.isArray(payload.noteLinks) && payload.noteLinks.length) stored.noteLinks = payload.noteLinks
  if (Array.isArray(payload.noteBackups) && payload.noteBackups.length) stored.noteBackups = payload.noteBackups
  if (payload.pageStats) stored.pageStats = payload.pageStats
  if (Array.isArray(payload.textFields) && payload.textFields.length) stored.textFields = payload.textFields
  if (Array.isArray(payload.textFieldTombstones) && payload.textFieldTombstones.length) stored.textFieldTombstones = payload.textFieldTombstones
  if (Array.isArray(payload.annotations) && payload.annotations.length) stored.annotations = payload.annotations
  if (payload.officeSource) stored.officeSource = payload.officeSource
  if (payload.pdfFrame === 1 || payload.pdfFrame === 2) stored.pdfFrame = payload.pdfFrame
  const json = JSON.stringify(stored)
  assertPayloadFits(json)
  const header = `<!-- fanotes-famd:v2 chars=${json.length} crc=${crcHex(json)} -->\n`
  const text = typeof body === 'string' ? body : ''
  return `${text ? `${text}\n\n` : ''}${header}${json}\n`
}

export {
  FAMD_V2_SCHEMA,
  FAMD_V2_TOKEN,
  POINT_STRIDE,
  FamdCorruptError,
  FamdTooLargeError,
  MAX_PAYLOAD_CHARS,
  assertPayloadFits,
  crcHex,
  decode85,
  encodeV2Document,
  famdEncodingForSave,
  isActiveV2,
  packInk as packV2Ink,
  readV2Payload,
  v2CutIndex,
  payloadCutIndex,
  payloadCutIndexAny,
  lastHeaderStart,
}
