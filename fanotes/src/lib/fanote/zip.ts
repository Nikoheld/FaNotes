// The ZIP container of a .fanote: a deterministic writer and a reader hardened for untrusted files.
//
// Writer (byte-exact rules, mirrored by FanoteZip.kt):
// - entries in the order given (the archive layer sorts them, see archive.ts), no directory entries;
// - an entry asked to be deflated is stored instead when deflate (deflate.ts) does not make it smaller;
// - local header: version needed 20, flags 0x0800 (UTF-8 names), method 0 or 8, time 0 / date 0x0021
//   (1980-01-01 00:00), CRC-32, sizes, no extra field, no data descriptor;
// - central directory: version made by 20 (MS-DOS attributes), the same fields, no comments, internal and
//   external attributes 0;
// - end record without comment; no ZIP64 (an archive or entry past 4 GiB - 1 or 65535 entries is refused).
//
// Reader: methods 0 and 8 only; no encryption, no ZIP64, no multi-disk; the end record must close the file and
// the central directory must end where it starts; every local header must match its central entry; entry data
// may not overlap or run into the directory; names are validated (paths.ts) and may not collide exactly or after
// case folding; Unix symlinks are refused; declared sizes are capped before anything is inflated, and inflating
// stops at the declared size.
import { crc32, crc32Async } from './crc32'
import { deflateRaw } from './deflate'
import { FanoteError } from './errors'
import { inflateRaw, inflateRawAsync } from './inflate'
import { entryFoldKey, entryNameProblem } from './paths'

export const METHOD_STORED = 0
export const METHOD_DEFLATED = 8

const LOCAL_SIG = 0x04034b50
const CENTRAL_SIG = 0x02014b50
const END_SIG = 0x06054b50
const ZIP64_LOCATOR_SIG = 0x07064b50
const DOS_DATE_1980_01_01 = 0x0021
const FLAG_UTF8 = 0x0800
const MAX_U32 = 0xffffffff

export type ZipLimits = {
  /** Largest archive accepted at all. */
  maxArchiveBytes: number
  maxEntries: number
  /** Largest declared uncompressed size of one entry. */
  maxEntryBytes: number
  /** Sum of all declared uncompressed sizes. */
  maxTotalBytes: number
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 1024 * 1024 * 1024,
  maxEntries: 10_000,
  maxEntryBytes: 1024 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
}

export type ZipWriteEntry = { name: string; data: Uint8Array; method: typeof METHOD_STORED | typeof METHOD_DEFLATED }

const encoder = new TextEncoder()

class ByteSink {
  private buffer: Uint8Array
  length = 0
  constructor(capacity: number) {
    this.buffer = new Uint8Array(Math.max(256, capacity))
  }
  private ensure(extra: number) {
    if (this.length + extra <= this.buffer.length) return
    let size = this.buffer.length * 2
    while (size < this.length + extra) size *= 2
    const grown = new Uint8Array(size)
    grown.set(this.buffer.subarray(0, this.length))
    this.buffer = grown
  }
  u16(value: number) {
    this.ensure(2)
    this.buffer[this.length] = value & 0xff
    this.buffer[this.length + 1] = (value >>> 8) & 0xff
    this.length += 2
  }
  u32(value: number) {
    this.ensure(4)
    this.buffer[this.length] = value & 0xff
    this.buffer[this.length + 1] = (value >>> 8) & 0xff
    this.buffer[this.length + 2] = (value >>> 16) & 0xff
    this.buffer[this.length + 3] = (value >>> 24) & 0xff
    this.length += 4
  }
  bytes(data: Uint8Array) {
    this.ensure(data.length)
    this.buffer.set(data, this.length)
    this.length += data.length
  }
  result() {
    return this.buffer.slice(0, this.length)
  }
}

/** An entry whose bytes stay in a file: stored as they are, copied by the caller (`from`: where it finds them). */
export type ZipStoredSource = { stored: true; length: number; crc32: number; sha256: string; from: string }
export type ZipPartEntry = { name: string; data: Uint8Array | ZipStoredSource; method: ZipWriteEntry['method'] }
/** An archive as pieces to be written one after the other; a stored source stands where its bytes go. */
export type ZipParts = { parts: Array<Uint8Array | ZipStoredSource>; size: number }

export const isStoredSource = (data: Uint8Array | ZipStoredSource): data is ZipStoredSource => !(data instanceof Uint8Array) && data.stored === true

/** `writeZip` without putting the pieces together: the same bytes in the same order. */
export const writeZipParts = (entries: readonly ZipPartEntry[]): ZipParts => {
  if (entries.length > 0xffff) throw new FanoteError('too-many-entries', 'More than 65535 entries')
  const prepared = entries.map((entry) => {
    const problem = entryNameProblem(entry.name)
    if (problem || entry.name.endsWith('/')) throw new FanoteError('bad-entry-name', `Bad entry name ${JSON.stringify(entry.name)}: ${problem ?? 'directory'}`)
    const name = encoder.encode(entry.name)
    if (entry.data.length > MAX_U32) throw new FanoteError('too-large', `Entry ${entry.name} is too large`)
    let method: number = entry.method
    let payload = entry.data
    if (isStoredSource(entry.data)) {
      if (method !== METHOD_STORED) throw new FanoteError('invalid-input', `Entry ${entry.name} cannot be copied: it is compressed`)
      return { name, payload, method, crc: entry.data.crc32, size: entry.data.length }
    }
    if (method === METHOD_DEFLATED) {
      // Deflate that does not make the entry smaller is not used: the entry is stored instead.
      const deflated = deflateRaw(entry.data)
      if (deflated.length < entry.data.length) payload = deflated
      else method = METHOD_STORED
    }
    return { name, payload, method, crc: crc32(entry.data), size: entry.data.length }
  })
  const total = prepared.reduce((sum, entry) => sum + 30 + entry.name.length + entry.payload.length + 46 + entry.name.length, 22)
  if (total > MAX_U32) throw new FanoteError('too-large', 'Archive would exceed 4 GiB')
  const parts: ZipParts['parts'] = []
  const offsets: number[] = []
  let at = 0
  const push = (part: Uint8Array | ZipStoredSource) => { parts.push(part); at += part.length }
  for (const entry of prepared) {
    offsets.push(at)
    const header = new ByteSink(30 + entry.name.length)
    header.u32(LOCAL_SIG)
    header.u16(20)
    header.u16(FLAG_UTF8)
    header.u16(entry.method)
    header.u16(0)
    header.u16(DOS_DATE_1980_01_01)
    header.u32(entry.crc)
    header.u32(entry.payload.length)
    header.u32(entry.size)
    header.u16(entry.name.length)
    header.u16(0)
    header.bytes(entry.name)
    push(header.result())
    push(entry.payload)
  }
  const centralStart = at
  const sink = new ByteSink(total - centralStart)
  prepared.forEach((entry, index) => {
    sink.u32(CENTRAL_SIG)
    sink.u16(20)
    sink.u16(20)
    sink.u16(FLAG_UTF8)
    sink.u16(entry.method)
    sink.u16(0)
    sink.u16(DOS_DATE_1980_01_01)
    sink.u32(entry.crc)
    sink.u32(entry.payload.length)
    sink.u32(entry.size)
    sink.u16(entry.name.length)
    sink.u16(0)
    sink.u16(0)
    sink.u16(0)
    sink.u16(0)
    sink.u32(0)
    sink.u32(offsets[index])
    sink.bytes(entry.name)
  })
  const centralSize = sink.length
  sink.u32(END_SIG)
  sink.u16(0)
  sink.u16(0)
  sink.u16(prepared.length)
  sink.u16(prepared.length)
  sink.u32(centralSize)
  sink.u32(centralStart)
  sink.u16(0)
  push(sink.result())
  return { parts, size: at }
}

/** Writes the entries exactly in the given order. Deflated entries use the format's own encoder (deflate.ts). */
export const writeZip = (entries: readonly ZipWriteEntry[]): Uint8Array => {
  const { parts, size } = writeZipParts(entries)
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    if (isStoredSource(part)) throw new FanoteError('invalid-input', 'An entry was given without its bytes')
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

export type ZipEntryInfo = {
  name: string
  method: number
  crc32: number
  compressedSize: number
  size: number
  /** Offset of the entry's data (after its local header). */
  dataOffset: number
  /** True when the entry is a directory (name ends in `/`). */
  directory: boolean
}

export type ZipDirectory = { entries: ZipEntryInfo[]; byName: Map<string, ZipEntryInfo> }

const u16 = (data: Uint8Array, at: number) => data[at] | (data[at + 1] << 8)
const u32 = (data: Uint8Array, at: number) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0

const CP437_HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ '

const decodeName = (raw: Uint8Array, utf8Flag: boolean): string => {
  let ascii = true
  for (const byte of raw) if (byte >= 0x80) ascii = false
  if (ascii) return String.fromCharCode(...raw)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    if (utf8Flag) throw new FanoteError('bad-entry-name', 'Entry name is not valid UTF-8')
  }
  let text = ''
  for (const byte of raw) text += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]
  return text
}

/** Reads and checks the central directory. Nothing is inflated here. */
export const readZipDirectory = (data: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipDirectory => {
  if (data.length > limits.maxArchiveBytes) throw new FanoteError('too-large', `Archive larger than ${limits.maxArchiveBytes} bytes`)
  if (data.length < 22) throw new FanoteError('not-zip', 'Too short for a ZIP archive')
  let end = -1
  const lowest = Math.max(0, data.length - 22 - 0xffff)
  for (let at = data.length - 22; at >= lowest; at -= 1) {
    if (u32(data, at) === END_SIG && at + 22 + u16(data, at + 20) === data.length) {
      end = at
      break
    }
  }
  if (end < 0) throw new FanoteError('not-zip', 'No ZIP end record')
  if (end >= 20 && u32(data, end - 20) === ZIP64_LOCATOR_SIG) throw new FanoteError('zip64', 'ZIP64 archives are not supported')
  const disk = u16(data, end + 4)
  const centralDisk = u16(data, end + 6)
  const onDisk = u16(data, end + 8)
  const count = u16(data, end + 10)
  const centralSize = u32(data, end + 12)
  const centralStart = u32(data, end + 16)
  if (disk !== 0 || centralDisk !== 0 || onDisk !== count) throw new FanoteError('corrupt', 'Multi-disk archives are not supported')
  if (count === 0xffff || centralSize === MAX_U32 || centralStart === MAX_U32) throw new FanoteError('zip64', 'ZIP64 archives are not supported')
  if (count > limits.maxEntries) throw new FanoteError('too-many-entries', `More than ${limits.maxEntries} entries`)
  if (centralStart + centralSize !== end) throw new FanoteError('corrupt', 'Central directory does not end at the end record')

  const entries: ZipEntryInfo[] = []
  const byName = new Map<string, ZipEntryInfo>()
  const folded = new Set<string>()
  const ranges: Array<[number, number]> = []
  let total = 0
  let at = centralStart
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || u32(data, at) !== CENTRAL_SIG) throw new FanoteError('corrupt', 'Bad central directory entry')
    const madeBy = u16(data, at + 4)
    const flags = u16(data, at + 8)
    const method = u16(data, at + 10)
    const crc = u32(data, at + 16)
    const compressedSize = u32(data, at + 20)
    const size = u32(data, at + 24)
    const nameLength = u16(data, at + 28)
    const extraLength = u16(data, at + 30)
    const commentLength = u16(data, at + 32)
    const diskStart = u16(data, at + 34)
    const external = u32(data, at + 38)
    const localOffset = u32(data, at + 42)
    const next = at + 46 + nameLength + extraLength + commentLength
    if (next > end) throw new FanoteError('corrupt', 'Central directory entry overruns')
    const rawName = data.subarray(at + 46, at + 46 + nameLength)
    if (flags & 0x0001 || flags & 0x0040) throw new FanoteError('encrypted', 'Encrypted entries are not supported')
    if (method !== METHOD_STORED && method !== METHOD_DEFLATED) throw new FanoteError('unsupported-method', `Compression method ${method} is not supported`)
    if (compressedSize === MAX_U32 || size === MAX_U32 || localOffset === MAX_U32) throw new FanoteError('zip64', 'ZIP64 entries are not supported')
    if (diskStart !== 0) throw new FanoteError('corrupt', 'Multi-disk archives are not supported')
    const name = decodeName(rawName, (flags & FLAG_UTF8) !== 0)
    const fileType = (external >>> 16) & 0o170000
    if (madeBy >>> 8 === 3 && fileType === 0o120000) throw new FanoteError('symlink', `Entry ${JSON.stringify(name)} is a symbolic link`)
    const normalized = name.normalize('NFC')
    const problem = entryNameProblem(normalized)
    if (problem) throw new FanoteError('bad-entry-name', `Bad entry name ${JSON.stringify(name)}: ${problem}`)
    const directory = normalized.endsWith('/')
    if (directory && size !== 0) throw new FanoteError('corrupt', `Directory entry ${JSON.stringify(name)} has data`)
    if (method === METHOD_STORED && compressedSize !== size) throw new FanoteError('corrupt', `Stored entry ${JSON.stringify(name)} has two sizes`)
    if (size > limits.maxEntryBytes) throw new FanoteError('too-large', `Entry ${JSON.stringify(name)} is larger than ${limits.maxEntryBytes} bytes`)
    total += size
    if (total > limits.maxTotalBytes) throw new FanoteError('too-large', `Entries add up to more than ${limits.maxTotalBytes} bytes`)
    const key = directory ? normalized : entryFoldKey(normalized)
    if (byName.has(normalized) || folded.has(key)) throw new FanoteError('duplicate-entry', `Entry ${JSON.stringify(name)} appears twice`)

    if (localOffset + 30 > centralStart || u32(data, localOffset) !== LOCAL_SIG) throw new FanoteError('corrupt', `Bad local header for ${JSON.stringify(name)}`)
    const localFlags = u16(data, localOffset + 6)
    const localMethod = u16(data, localOffset + 8)
    const localNameLength = u16(data, localOffset + 26)
    const localExtraLength = u16(data, localOffset + 28)
    const localName = data.subarray(localOffset + 30, localOffset + 30 + localNameLength)
    if (localMethod !== method || (localFlags & 0x0001) || localNameLength !== nameLength || !localName.every((byte, i) => byte === rawName[i])) {
      throw new FanoteError('corrupt', `Local header of ${JSON.stringify(name)} does not match the directory`)
    }
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    const dataEnd = dataOffset + compressedSize
    if (dataEnd > centralStart) throw new FanoteError('corrupt', `Entry ${JSON.stringify(name)} runs into the directory`)
    ranges.push([localOffset, dataEnd])

    const info: ZipEntryInfo = { name: normalized, method, crc32: crc, compressedSize, size, dataOffset, directory }
    entries.push(info)
    byName.set(normalized, info)
    folded.add(key)
    at = next
  }
  if (at !== end) throw new FanoteError('corrupt', 'Central directory size does not match its entries')
  ranges.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i][0] < ranges[i - 1][1]) throw new FanoteError('overlap', 'Entries overlap')
  }
  return { entries, byName }
}

const checkedEntry = (entry: ZipEntryInfo, bytes: Uint8Array, crc: number): Uint8Array => {
  if (crc !== entry.crc32) throw new FanoteError('crc-mismatch', `Entry ${entry.name} is damaged (CRC mismatch)`)
  return bytes
}
const sizedEntry = (entry: ZipEntryInfo, bytes: Uint8Array): Uint8Array => {
  if (bytes.length !== entry.size) throw new FanoteError('size-mismatch', `Entry ${entry.name} has the wrong size`)
  return bytes
}
const packedEntry = (data: Uint8Array, entry: ZipEntryInfo) => data.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize)

/** Uncompressed bytes of one entry, CRC-checked. Never allocates more than the declared size. */
export const extractZipEntry = (data: Uint8Array, entry: ZipEntryInfo): Uint8Array => {
  const raw = packedEntry(data, entry)
  const bytes = sizedEntry(entry, entry.method === METHOD_STORED ? raw.slice() : inflateRaw(raw, entry.size))
  return checkedEntry(entry, bytes, crc32(bytes))
}

/** The same bytes and the same errors as `extractZipEntry`, for code that may wait. */
export const extractZipEntryAsync = async (data: Uint8Array, entry: ZipEntryInfo): Promise<Uint8Array> => {
  const raw = packedEntry(data, entry)
  const bytes = sizedEntry(entry, entry.method === METHOD_STORED ? raw.slice() : await inflateRawAsync(raw, entry.size))
  return checkedEntry(entry, bytes, await crc32Async(bytes))
}
