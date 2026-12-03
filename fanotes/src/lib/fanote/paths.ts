// Entry names inside a .fanote. Archives come from other devices, archive tools and strangers, so a name must be
// safe to extract into a working folder on Linux, Windows and Android (no zip-slip, no device names, no names
// that collide after case folding or Unicode normalisation) before anything else looks at it.
import { FanoteError } from './errors'

export const MAX_ENTRY_NAME_BYTES = 1024
export const MAX_SEGMENT_BYTES = 255
export const MAX_ENTRY_DEPTH = 8

const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\\:*?"<>|]/u
// Spelled out instead of \s so Kotlin's regex engine (whose \s is ASCII only) matches the same characters.
const SPACE = '\t\n\u000b\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
const EDGE_SPACE_OR_DOT = new RegExp(`^[${SPACE}]|[${SPACE}.]$`, 'u')
const WINDOWS_DEVICES: ReadonlySet<string> = new Set([
  'con', 'prn', 'aux', 'nul',
  ...['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³'].flatMap((digit) => [`com${digit}`, `lpt${digit}`]),
])
/** Windows reserves these names with any extension ("nul.txt") and ignores trailing spaces before the dot. */
const isWindowsDevice = (segment: string) => {
  const dot = segment.indexOf('.')
  const stem = (dot < 0 ? segment : segment.slice(0, dot)).replace(/ +$/u, '')
  return WINDOWS_DEVICES.has(stem.toLowerCase())
}
const encoder = new TextEncoder()

export const utf8Length = (text: string) => encoder.encode(text).length

/** Null when `name` is a valid entry path (file or, with a trailing slash, directory); otherwise the reason. */
export const entryNameProblem = (name: string): string | null => {
  if (name.length === 0) return 'empty name'
  if (utf8Length(name) > MAX_ENTRY_NAME_BYTES) return 'name too long'
  if (name !== name.normalize('NFC')) return 'name is not NFC'
  if (/[\ud800-\udfff]/u.test(name.replace(/[\ud800-\udbff][\udc00-\udfff]/gu, ''))) return 'lone surrogate'
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name
  if (trimmed.length === 0) return 'empty name'
  if (trimmed.startsWith('/')) return 'absolute path'
  const segments = trimmed.split('/')
  if (segments.length > MAX_ENTRY_DEPTH) return 'nested too deeply'
  for (const segment of segments) {
    if (segment.length === 0) return 'empty path segment'
    if (segment === '.' || segment === '..') return 'relative path segment'
    if (FORBIDDEN_CHARS.test(segment)) return 'forbidden character'
    if (EDGE_SPACE_OR_DOT.test(segment)) return 'leading space or trailing space/dot'
    if (isWindowsDevice(segment)) return 'reserved Windows name'
    if (utf8Length(segment) > MAX_SEGMENT_BYTES) return 'path segment too long'
  }
  return null
}

export const assertEntryName = (name: string) => {
  const problem = entryNameProblem(name)
  if (problem) throw new FanoteError('bad-entry-name', `Bad entry name ${JSON.stringify(name)}: ${problem}`)
}

/** The key two names collide under on a case-insensitive file system. */
export const entryFoldKey = (name: string) => name.normalize('NFC').toLowerCase()

/** Byte order of the UTF-8 encodings: the order entries are written in (after mimetype and manifest.json). */
export const compareEntryNames = (a: string, b: string) => {
  const x = encoder.encode(a)
  const y = encoder.encode(b)
  const n = Math.min(x.length, y.length)
  for (let i = 0; i < n; i += 1) if (x[i] !== y[i]) return x[i] - y[i]
  return x.length - y.length
}

/** Extensions whose bytes are already compressed: written with method 0 (stored), never deflated. */
export const STORED_EXTENSIONS: ReadonlySet<string> = new Set([
  '7z', 'aac', 'avif', 'br', 'bz2', 'docx', 'epub', 'fanote', 'flac', 'gif', 'gz', 'heic', 'heif', 'jpeg', 'jpg', 'jxl',
  'm4a', 'mkv', 'mov', 'mp3', 'mp4', 'odp', 'ods', 'odt', 'oga', 'ogg', 'opus', 'pdf', 'png', 'pptx', 'webm', 'webp',
  'woff', 'woff2', 'xlsx', 'xz', 'zip', 'zst',
])

export const entryExtension = (name: string) => {
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export const isStoredByName = (name: string) => STORED_EXTENSIONS.has(entryExtension(name))
