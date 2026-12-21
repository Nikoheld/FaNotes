'use strict'

/**
 * Readings of handwritten pages for the search, on this device only: `<userData>/ink-readings/<key>.txt`.
 *
 * The key names the ink itself (SHA-256 over the reader version and every point), so a reading can never answer for
 * ink that changed, and a note that was moved keeps its reading. A file holds transcript lines ("0.3120<TAB>text") and
 * nothing about the note. The folder is a cache: it may be deleted at any time, the page is then read again when its
 * note is opened. Nothing here is written into a note or synced. Which notes are searched is decided by the callers
 * (they look a reading up for a note they list), so a deleted or hidden note has no hits from here.
 */

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

/** `SEARCH_READER_VERSION` in `src/lib/pageReading.ts`. */
const SEARCH_READER_VERSION = 1
const MAX_ENTRIES = 6_000
const MAX_BYTES = 48 * 1024 * 1024
const MAX_READING_CHARS = 500_000
const KEY = /^[0-9a-f]{64}$/u

/** The strokes a reader reads: everything but drawings. */
const handwriting = (strokes) => (Array.isArray(strokes) ? strokes.filter((stroke) => stroke && stroke.purpose !== 'art' && Array.isArray(stroke.points)) : [])

/** Twin of `inkReadingKey` in `src/lib/pageReadingKey.ts` and `PageReading.kt`; the note file's own 1/65535 grid. */
const inkReadingKey = (strokes, version = SEARCH_READER_VERSION) => {
  const hash = crypto.createHash('sha256')
  const head = (first, second) => {
    const bytes = Buffer.allocUnsafe(8)
    bytes.writeInt32LE(first, 0)
    bytes.writeInt32LE(second, 4)
    hash.update(bytes)
  }
  const own = handwriting(strokes)
  head(version, own.length)
  for (const { points } of own) {
    head(points.length, 0)
    const grid = new Uint16Array(points.length * 2)
    for (let index = 0; index < points.length; index += 1) {
      grid[index * 2] = Math.round(Math.min(1, Math.max(0, Number(points[index]?.x) || 0)) * 65535)
      grid[index * 2 + 1] = Math.round(Math.min(1, Math.max(0, Number(points[index]?.y) || 0)) * 65535)
    }
    hash.update(grid)
  }
  return hash.digest('hex')
}

const WORDS = /[\p{L}\p{N}]+/gu
const POSITION = /^[ \t]*\d+(?:\.\d+)?\t/u
const wordsOf = (line) => line.replace(POSITION, '').toLocaleLowerCase('de-DE').match(WORDS) ?? []

/** Twin of `searchableTranscript` in `src/lib/pageReading.ts`. */
const searchableTranscript = (stored, reading) => {
  if (!reading?.trim()) return stored
  const known = new Set(reading.split('\n').flatMap(wordsOf))
  return [reading, ...stored.split('\n').filter((line) => wordsOf(line).some((word) => !known.has(word)))].join('\n')
}

const createInkReadings = ({ directory, maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES }) => {
  /** Key -> size, in the order of the last write or read (oldest first); null until the folder was listed. */
  let known = null
  let listing = null
  let bytes = 0
  const list = () => {
    listing ??= (async () => {
      const found = []
      for (const name of await fsp.readdir(directory).catch(() => [])) {
        const key = name.slice(0, -4)
        if (!name.endsWith('.txt') || !KEY.test(key)) continue
        const info = await fsp.lstat(path.join(directory, name)).catch(() => null)
        if (info?.isFile()) found.push({ key, size: info.size, at: info.mtimeMs })
      }
      found.sort((left, right) => left.at - right.at)
      known = new Map(found.map(({ key, size }) => [key, size]))
      bytes = found.reduce((sum, entry) => sum + entry.size, 0)
    })()
    return listing
  }
  const fileOf = (key) => path.join(directory, `${key}.txt`)
  const forget = async (key) => {
    bytes -= known.get(key) ?? 0
    known.delete(key)
    await fsp.rm(fileOf(key), { force: true }).catch(() => {})
  }

  const has = async (key) => { await list(); return known.has(key) }
  /** Which readings there are: `{ has(key) }`, always as of now. */
  const keys = async () => { await list(); return { has: (key) => known.has(key) } }
  /**
   * `text`: the reading of exactly this ink, by an older reader when this one has not read it yet (null: none).
   * `missing`: the name of the ink when this reader still has to read it.
   */
  const read = async (strokes) => {
    await list()
    if (!handwriting(strokes).length) return { missing: null, text: null }
    let missing = null
    for (let version = SEARCH_READER_VERSION; version > 0; version -= 1) {
      const key = inkReadingKey(strokes, version)
      if (known.has(key)) {
        try {
          return { missing, text: (await fsp.readFile(fileOf(key), 'utf8')).slice(0, MAX_READING_CHARS) }
        } catch {
          await forget(key)
        }
      }
      missing ??= key
    }
    return { missing, text: null }
  }
  const save = async (key, text) => {
    if (typeof key !== 'string' || !KEY.test(key) || typeof text !== 'string') throw new Error('Ungültige Lesung.')
    await list()
    const value = text.slice(0, MAX_READING_CHARS)
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
    const temporary = `${fileOf(key)}.${process.pid}.tmp`
    await fsp.writeFile(temporary, value, { mode: 0o600 })
    await fsp.rename(temporary, fileOf(key))
    bytes -= known.get(key) ?? 0
    known.delete(key)
    const size = Buffer.byteLength(value)
    known.set(key, size)
    bytes += size
    while (known.size > 1 && (known.size > maxEntries || bytes > maxBytes)) await forget(known.keys().next().value)
  }
  return { has, keys, read, save, stats: async () => { await list(); return { entries: known.size, bytes } } }
}

module.exports = { SEARCH_READER_VERSION, createInkReadings, inkReadingKey, searchableTranscript }
