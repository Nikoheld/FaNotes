// Reader for FaNotes handwriting notes (.famd, v1 and v2), ported from the website viewer
// (fanotes-site/public/viewer/famd-read.js), which mirrors fanotes/src/lib/famd.ts and the verified
// reference reader: v2 container with CRC-32, base-85 packed points, v1 container. Read only; never throws.

const V1_TOKEN = 'fanotes-famd:v1'
const V2_TOKEN = 'fanotes-famd:v2'
const V1_SCHEMA = 'fanotes-famd-v1'
const V2_SCHEMA = 'fanotes-famd-v2'
const MAX_JSON_CHARS = 32 * 1024 * 1024
const POINT_STRIDE = 36
const PACKED_KEYS = ['famdPts', 'famdPtExtra', 'famdPtr', 'famdPtrList', 'famdPtrIdx']
export const PAPER_STYLES = ['blank', 'dots', 'squares', 'grid', 'lines', 'millimeter'] as const
export type PaperStyle = typeof PAPER_STYLES[number]

export class FamdError extends Error {
  constructor(message: string) { super(message); this.name = 'FamdError' }
}

// Base-85 alphabet of the app (not Ascii85/Z85).
const A85 = "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"
const A85_INDEX = new Int16Array(128).fill(-1)
for (let i = 0; i < A85.length; i += 1) A85_INDEX[A85.charCodeAt(i)] = i

export const decode85 = (text: unknown): Uint8Array => {
  if (typeof text !== 'string' || text.length % 5 !== 0) throw new FamdError('bad base-85 length')
  const out = new Uint8Array((text.length / 5) * 4)
  for (let p = 0, o = 0; p < text.length; p += 5, o += 4) {
    let v = 0
    for (let k = 0; k < 5; k += 1) {
      const c = text.charCodeAt(p + k)
      const d = c < 128 ? A85_INDEX[c] : -1
      if (d < 0) throw new FamdError('bad base-85 digit')
      v = v * 85 + d
    }
    if (v > 0xffffffff) throw new FamdError('base-85 group overflows uint32')
    out[o] = v >>> 24
    out[o + 1] = (v >>> 16) & 255
    out[o + 2] = (v >>> 8) & 255
    out[o + 3] = v & 255
  }
  return out
}

const CRC = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let b = 0; b < 8; b += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  CRC[n] = c >>> 0
}
export const crc32Hex = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  let c = 0xffffffff
  for (let j = 0; j < bytes.length; j += 1) c = (CRC[(c ^ bytes[j]) & 255] ^ (c >>> 8)) >>> 0
  return ((c ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
}

type Json = Record<string, unknown>
export interface InkPoint { x: number; y: number; t?: number; pressure?: number; [key: string]: unknown }

export const unpackStroke = (stroke: Json): Json => {
  const bytes = decode85(stroke.famdPts)
  if (bytes.length % POINT_STRIDE !== 0) throw new FamdError('point block is not a multiple of 36 bytes')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = bytes.length / POINT_STRIDE
  const extras = Array.isArray(stroke.famdPtExtra) ? stroke.famdPtExtra : null
  const points: InkPoint[] = []
  for (let i = 0; i < count; i += 1) {
    const o = i * POINT_STRIDE
    const point: InkPoint = { x: view.getUint16(o, true) / 65535, y: view.getUint16(o + 2, true) / 65535 }
    const pressure = view.getFloat64(o + 4, true)
    const t = view.getFloat64(o + 12, true)
    if (!Number.isNaN(t)) point.t = t
    if (!Number.isNaN(pressure)) point.pressure = pressure
    const extra = extras?.[i]
    if (extra && typeof extra === 'object' && !Array.isArray(extra)) Object.assign(point, extra)
    points.push(point)
  }
  const next: Json = {}
  for (const key of Object.keys(stroke)) if (!PACKED_KEYS.includes(key)) next[key] = stroke[key]
  next.points = points
  return next
}

const unpackDeep = (value: unknown, depth: number): unknown => {
  if (depth > 24 || !value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => unpackDeep(item, depth + 1))
  const record = value as Json
  if (typeof record.famdPts === 'string') return unpackStroke(record)
  const out: Json = {}
  for (const key of Object.keys(record)) out[key] = unpackDeep(record[key], depth + 1)
  return out
}

// Where the payload starts: a port of the desktop rules (fanotes/electron/famdV2.mjs `lastHeader`,
// `payloadCutIndexAny`, `isActiveV2`, `locateV2`), which Android mirrors. The fixtures in
// android/core/src/test/resources/famd/shared/ hold all three readers to the same answers (test/famd.test.ts).
const HEADER_OPENERS = { v1: /<!--\s*fanotes-famd:v1\b/uy, v2: /<!--\s*fanotes-famd:v2\b/uy }
const HEADER_LINES = {
  v1: /^<!--\s*fanotes-famd:v1\s+chars=(\d+)\s*-->\r?\n/u,
  v2: /^<!--\s*fanotes-famd:v2\s+chars=(\d+)\s+crc=([0-9a-fA-F]{8})\s*-->\r?\n/u,
}
type Version = 'v1' | 'v2'
const HEADER_LINE_MAX = 1024
const BOM = 0xfeff
const SCHEMA_LINE = '{"schema":"fanotes-famd-v'
const HEADER_PAYLOAD = 2
const HEADER_DAMAGED = 1
const MANGLED_LEAD_MAX = 8

/** Text follows the payload (an outside tool appended to it): only a payload that checks out still counts as one. */
const payloadVouches = (version: Version, json: string, crc: string | undefined): boolean => {
  if (version === 'v2') return crc32Hex(json) === String(crc).toLowerCase()
  try { const parsed = JSON.parse(json) as Json | null; return Boolean(parsed) && parsed!.schema === V1_SCHEMA } catch { return false }
}

/** Only ASCII whitespace and a byte order mark count as blank (the same explicit rule as desktop and Android). */
const blankFrom = (source: string, from: number): boolean => {
  for (let index = from; index < source.length; index += 1) {
    const code = source.charCodeAt(index)
    if (code === 32 || (code >= 9 && code <= 13) || code === BOM) continue
    return false
  }
  return true
}

const startsLine = (source: string, at: number) => at === 0 || source[at - 1] === '\n' || (at === 1 && source.charCodeAt(0) === BOM)

interface Opener { kind: number; verify?: () => boolean }

/** How a line-start opener relates to a payload: a payload (complete, cut short or damaged inside), a damaged header, or text. */
const classifyOpener = (source: string, at: number, version: Version): Opener => {
  const head = source.slice(at, at + HEADER_LINE_MAX)
  const match = HEADER_LINES[version].exec(head)
  if (match) {
    const length = Number(match[1])
    const jsonStart = at + match[0].length
    if (Number.isSafeInteger(length) && length >= 2 && source[jsonStart] === '{') {
      const jsonEnd = jsonStart + length
      const vouches = () => jsonEnd <= source.length && source[jsonEnd - 1] === '}' && payloadVouches(version, source.slice(jsonStart, jsonEnd), match[2])
      if (jsonEnd > source.length || blankFrom(source, jsonEnd)) return { kind: HEADER_PAYLOAD, verify: vouches }
      const newline = source.indexOf('\n', jsonStart)
      if (newline < 0 || blankFrom(source, newline)) return { kind: HEADER_PAYLOAD, verify: vouches }
      if (vouches()) return { kind: HEADER_PAYLOAD, verify: () => true }
    }
  }
  const lineEnd = head.indexOf('\n')
  if (lineEnd < 0) {
    if (at + head.length === source.length) return { kind: HEADER_DAMAGED }
    return version === 'v2' && (head.includes('crc=') || head.includes('chars=')) ? { kind: HEADER_DAMAGED } : { kind: 0 }
  }
  const line = head.slice(0, lineEnd)
  if (version === 'v2' && (line.includes('crc=') || line.includes('chars='))) return { kind: HEADER_DAMAGED }
  return source.startsWith(SCHEMA_LINE, at + lineEnd + 1) || blankFrom(source, at + lineEnd + 1) ? { kind: HEADER_DAMAGED } : { kind: 0 }
}

const isAsciiAlnum = (code: number) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)

/** The `chars=` of a mangled header line (`<!- …`, `!-- …`, NBSP in front), or -1 when the line is not one. */
const mangledHeaderChars = (line: string, version: Version): number => {
  let lead = 0
  while (lead < line.length && !isAsciiAlnum(line.charCodeAt(lead))) lead += 1
  if (lead > MANGLED_LEAD_MAX) return -1
  const match = new RegExp(`^fanotes-famd:${version}[ \\t]+chars=([0-9]+)([ \\t]+crc=[0-9a-fA-F]{8})?[ \\t]*(-->)?[ \\t\\r]*$`, 'u').exec(line.slice(lead))
  if (!match) return -1
  const length = Number(match[1])
  return Number.isSafeInteger(length) && length >= 2 ? length : -1
}

/** A mangled header line directly followed by the payload it announces: the start of that line, or -1. */
const mangledOpenerStart = (source: string, version: Version): number => {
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

/** A v2 header that lost the newline before it and whose payload checks out (length and CRC), or -1. */
const midLineV2Start = (source: string): number => {
  let at = source.lastIndexOf(V2_TOKEN)
  while (at >= 0) {
    const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at))
    const openAt = opener ? at - opener[0].length : -1
    if (openAt > 0 && source[openAt - 1] !== '\n') {
      const match = HEADER_LINES.v2.exec(source.slice(openAt, openAt + HEADER_LINE_MAX))
      const length = match ? Number(match[1]) : 0
      const jsonStart = match ? openAt + match[0].length : 0
      if (match && Number.isSafeInteger(length) && length >= 2 && jsonStart + length <= source.length && source[jsonStart] === '{'
        && payloadVouches('v2', source.slice(jsonStart, jsonStart + length), match[2])) return openAt
    }
    if (at === 0) break
    at = source.lastIndexOf(V2_TOKEN, at - 1)
  }
  return -1
}

interface Header { at: number; strength: number }

/** The `<!--` that opens this version's trailing header, or -1. Prose naming the token never counts. */
const lastHeader = (source: string, version: Version): Header => {
  const opener = HEADER_OPENERS[version]
  let damaged = -1
  let at = source.lastIndexOf('<!--')
  while (at >= 0) {
    if (startsLine(source, at)) {
      opener.lastIndex = at
      if (opener.test(source)) {
        const found = classifyOpener(source, at, version)
        if (found.kind === HEADER_PAYLOAD && (damaged < 0 || found.verify!())) return { at, get strength() { return found.verify!() ? 2 : 1 } }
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

const outranks = (a: Header, b: Header) => a.at >= 0 && b.at >= 0 && a.strength > b.strength
const cutBefore = (source: string, at: number) => (at > 0 && source[at - 1] === '\n' ? at - 1 : at)

const payloadCutIndexAny = (source: string): number => {
  const v1 = lastHeader(source, 'v1')
  const v2 = lastHeader(source, 'v2')
  const winner = outranks(v1, v2) ? v1 : outranks(v2, v1) ? v2 : { at: Math.max(v1.at, v2.at) }
  return winner.at < 0 ? -1 : cutBefore(source, winner.at)
}

/** A damaged `<!-- fanotes-famd:vN` opener in the middle of a line, as the index of the token, or -1. */
const lastOpenerToken = (source: string, token: string): number => {
  let at = source.lastIndexOf(token)
  while (at >= 0) {
    const opener = /<!--\s*$/u.exec(source.slice(Math.max(0, at - 64), at))
    const openAt = opener ? at - opener[0].length : -1
    if (openAt > 0 && source[openAt - 1] !== '\n') return at
    if (at === 0) break
    at = source.lastIndexOf(token, at - 1)
  }
  return -1
}

const markerRank = (source: string) => {
  const h1 = lastHeader(source, 'v1')
  const h2 = lastHeader(source, 'v2')
  const v1 = outranks(h2, h1) ? -1 : h1.at
  const v2 = outranks(h1, h2) ? -1 : h2.at
  if (v1 >= 0 || v2 >= 0) return { v1, v2 }
  return { v1: lastOpenerToken(source, V1_TOKEN), v2: lastOpenerToken(source, V2_TOKEN) }
}

const isActiveV2 = (source: string) => {
  const rank = markerRank(source)
  return rank.v2 >= 0 && rank.v2 > rank.v1
}

const locateV2 = (source: string) => {
  let start = lastHeader(source, 'v2').at
  if (start < 0) {
    if (lastHeader(source, 'v1').at >= 0) return null
    const tokenAt = lastOpenerToken(source, V2_TOKEN)
    if (tokenAt < 0) return null
    start = source.lastIndexOf('<!--', tokenAt)
    if (start < 0) throw new FamdError('truncated v2 header')
  }
  const m = HEADER_LINES.v2.exec(source.slice(start, start + HEADER_LINE_MAX))
  if (!m) throw new FamdError('truncated v2 header')
  const length = Number(m[1])
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_JSON_CHARS) throw new FamdError('bad v2 length')
  return { jsonStart: start + m[0].length, length, crc: m[2].toLowerCase() }
}

const isSidecarJson = (text: string): boolean => {
  const t = text.trim()
  if (t.charAt(0) !== '{' || !t.includes(V1_SCHEMA)) return false
  try { return (JSON.parse(t) as Json).schema === V1_SCHEMA } catch { return false }
}

/** The markdown of a handwriting note without its embedded drawing payload. */
export const stripPayload = (source: string): string => {
  if (typeof source !== 'string' || !source) return ''
  let text = source
  // A plain note has neither marker. Only a real trailing payload cuts; user text never does.
  const cut = text.includes('fanotes-famd:') ? payloadCutIndexAny(text) : -1
  if (cut >= 0) text = text.slice(0, cut)
  text = text.trimEnd()
  if (isSidecarJson(text)) return ''
  if (text.endsWith('}')) {
    // The legacy sidecar is the last JSON object that starts a line; earlier prose lines may start with `{` too.
    let from = text.length
    for (let tries = 0; tries < 64; tries += 1) {
      const at = text.lastIndexOf('\n{', from - 1)
      if (at < 0) break
      if (isSidecarJson(text.slice(at + 1))) return text.slice(0, at).replace(/\s+$/u, '')
      from = at
    }
  }
  return text
}

/**
 * A Markdown file as its text and the drawing an old note has in the file itself. `text + drawing` is the file, byte for
 * byte; `drawing` is empty for a file without one, also when it ends with blank lines.
 */
export const splitPayload = (source: string): { text: string; drawing: string } => {
  const text = stripPayload(source)
  const drawing = source.slice(text.length)
  return drawing.trim() ? { text, drawing } : { text: source, drawing: '' }
}

export interface FamdRead { version: 1 | 2 | null; markdown: string; payload: Json | null; error?: string }

export const readFamd = (source: string): FamdRead => {
  if (typeof source !== 'string' || !source) return { version: null, markdown: '', payload: null }
  const markdown = stripPayload(source)
  if (isActiveV2(source)) {
    try {
      const at = locateV2(source)
      if (!at) throw new FamdError('truncated v2 header')
      if (at.jsonStart + at.length > source.length) throw new FamdError('truncated v2 payload')
      const json = source.slice(at.jsonStart, at.jsonStart + at.length)
      if (crc32Hex(json) !== at.crc) throw new FamdError('v2 checksum mismatch')
      let parsed: Json
      try { parsed = JSON.parse(json) as Json } catch { throw new FamdError('v2 json') }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== V2_SCHEMA) throw new FamdError('v2 schema')
      parsed.ink = unpackDeep(parsed.ink == null ? null : parsed.ink, 0)
      return { version: 2, markdown, payload: parsed }
    } catch (error) {
      return { version: 2, markdown, payload: null, error: error instanceof Error ? error.message : String(error) }
    }
  }
  // The same header the strip cuts at: one rule for where the payload starts.
  const headerAt = source.includes(V1_TOKEN) ? lastHeader(source, 'v1').at : -1
  if (headerAt < 0) return { version: null, markdown, payload: null }
  const m = HEADER_LINES.v1.exec(source.slice(headerAt, headerAt + HEADER_LINE_MAX))
  if (!m) return { version: 1, markdown, payload: null }
  const length = Number(m[1])
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_JSON_CHARS) return { version: 1, markdown, payload: null }
  const s = headerAt + m[0].length
  const raw = source.slice(s, s + length)
  if (raw.length !== length) return { version: 1, markdown, payload: null }
  try {
    const p1 = JSON.parse(raw) as Json
    if (!p1 || typeof p1 !== 'object' || Array.isArray(p1) || (p1.schema !== V1_SCHEMA && p1.schema !== V2_SCHEMA)) return { version: 1, markdown, payload: null }
    p1.ink = unpackDeep(p1.ink == null ? null : p1.ink, 0)
    return { version: 1, markdown, payload: p1 }
  } catch { return { version: 1, markdown, payload: null } }
}

export interface InkDoc { strokes: unknown[]; sourceWidth?: number; sourceHeight?: number; paperStyle?: string; [key: string]: unknown }
const isDoc = (doc: unknown): doc is InkDoc => Boolean(doc) && typeof doc === 'object' && Array.isArray((doc as InkDoc).strokes)
export interface FamdPage { label: string; doc: InkDoc; paper?: PaperStyle | null }

/** Pages to draw: one page for a note, one per entry for a PDF side-pages companion. */
export const collectPages = (payload: Json | null): FamdPage[] => {
  const ink = payload?.ink as Json | null | undefined
  if (!ink || typeof ink !== 'object') return []
  if (ink.kind === 'fanotes-pdf-side-pages') {
    const entries = Array.isArray(ink.ink) ? (ink.ink as Json[]) : []
    const byPage = new Map<number, FamdPage>()
    for (const entry of entries) {
      if (!entry || !Number.isInteger(entry.page) || (entry.page as number) < 1 || !isDoc(entry.ink)) continue
      const doc = entry.ink
      if (!(Number(doc.sourceWidth) > 0) || !(Number(doc.sourceHeight) > 0)) continue
      byPage.set(entry.page as number, { label: `PDF ${entry.page}`, doc })
    }
    return [...byPage.keys()].sort((a, b) => a - b).map((key) => byPage.get(key) as FamdPage)
  }
  if (!isDoc(ink)) return []
  const paper = (PAPER_STYLES as readonly string[]).includes(payload?.paperStyle as string) ? (payload?.paperStyle as PaperStyle) : null
  return [{ label: '', doc: ink, paper }]
}
