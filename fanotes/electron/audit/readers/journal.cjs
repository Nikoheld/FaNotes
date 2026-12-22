'use strict'

// Reads what journal.cjs wrote: events and hourly figures, also packed ones. A line that is no event of the journal is
// skipped, whatever else is in the file.

const path = require('node:path')
const zlib = require('node:zlib')
const { AREAS, JOURNAL_FILE, METRICS_FILE, journalFolder, readChoice } = require('../journal.cjs')
const { BOUNDS } = require('../metrics.cjs')
const { NOTE_ID } = require('../pseudonyms.cjs')
const { isSeries, version } = require('../own-words.cjs')
const { isObject, listDir, passing, readBytes, readText, rootOf, statOf, versionOf, wordOf } = require('../readonly.cjs')

/** The journal's own limit is 2 MB per file; packed text grows about sixfold. */
const FILE_BYTES = 8 * 1024 * 1024
const MAX_LINES = 400_000
const LEVELS = ['error', 'warn', 'info', 'debug']
const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u
/** What the journal takes as the name of a detail (DETAIL there). */
const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/u
const START = /^[0-9a-f]{8}$/u
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}$/u

/** The app writes a few short words and numbers. More than that did not come from it, and would fill the whole answer. */
const detail = (value) => (typeof value === 'string' ? (value.length > 2000 ? '…' : value) : value !== null && typeof value === 'object' ? (JSON.stringify(value).length > 4000 ? '…' : value) : value)

const event = (line) => {
  if (!isObject(line) || !Number.isFinite(line.t) || !(Math.abs(line.t) < 8.64e15) || !START.test(line.s) || !Number.isInteger(line.q) || !LEVELS.includes(line.l) || !AREAS.has(line.a) || typeof line.e !== 'string' || !WORD.test(line.e)) return null
  return {
    t: line.t, s: line.s, q: line.q, l: line.l, a: line.a, e: line.e,
    ...(typeof line.n === 'string' && NOTE_ID.test(line.n) ? { n: line.n } : {}),
    ...(Number.isFinite(line.ms) ? { ms: line.ms } : {}),
    ...(Number.isFinite(line.b) ? { b: line.b } : {}),
    ...(typeof line.c === 'string' && WORD.test(line.c) ? { c: line.c } : {}),
    ...(isObject(line.d) ? { d: Object.fromEntries(Object.entries(line.d).filter(([key]) => KEY.test(key)).slice(0, 20).map(([key, value]) => [key, detail(value)])) } : {}),
  }
}
const numbers = (value) => (isObject(value) ? Object.entries(value).filter(([name, item]) => WORD.test(name) && Number.isFinite(item)) : [])
/** Of the series only those the app itself writes: nobody else's name for one gets into an answer. */
const ofApp = (list) => list.filter(([name]) => isSeries(name))
const figure = (line) => {
  if (!isObject(line) || typeof line.h !== 'string' || !HOUR.test(line.h)) return null
  const at = Date.parse(`${line.h}:00:00Z`)
  if (!Number.isFinite(at)) return null
  const m = Object.entries(isObject(line.m) ? line.m : {}).flatMap(([name, item]) => {
    if (!WORD.test(name) || !Array.isArray(item) || !item.slice(0, 3).every((value) => value >= 0 && Number.isFinite(value))) return []
    const buckets = new Array(BOUNDS.length + 1).fill(0)
    for (const [index, count] of numbers(item[3])) if (index in buckets) buckets[index] += count
    return [[name, { n: item[0], sum: item[1], max: item[2], buckets }]]
  })
  return { at, version: version(line.v), m: ofApp(m), c: ofApp(numbers(line.c)), g: ofApp(numbers(line.g)) }
}

/** Keeps what it read of files that have not changed since. */
function createJournalReader(userData) {
  const profile = rootOf(userData)
  const inside = (file) => profile.at(path.relative(userData, file).split(path.sep).join('/'))
  const folder = inside(journalFolder(userData))
  let kept = new Map()

  const linesOf = (name, info, parse) => {
    const id = versionOf(info)
    const known = kept.get(name)
    if (known?.id === id) return known
    const found = { id, items: [], broken: 0 }
    let text = ''
    try {
      const { bytes } = readBytes(folder.at(name), FILE_BYTES)
      text = (name.endsWith('.gz') ? zlib.gunzipSync(bytes, { maxOutputLength: FILE_BYTES }) : bytes).toString('utf8')
    } catch (error) { found.error = wordOf(error); if (found.error === 'gone') return { ...found, error: undefined }; if (passing(found.error)) return found }
    for (const line of text.split('\n')) {
      if (!line) continue
      let item = null
      try { item = parse(JSON.parse(line)) } catch { /* cut off by a crash */ }
      if (item) found.items.push(item)
      else found.broken += 1
    }
    kept.set(name, found)
    return found
  }

  /**
   * `events` in the order they happened, `figures` by hour. A file and its packed form are there together for a moment
   * while the app packs it, so an event is known by its start and number.
   */
  const read = () => {
    const events = []
    const figures = []
    const seen = new Set()
    const packed = new Set()
    const result = { on: readChoice(userData, (file) => readText(inside(file), 4096)), files: 0, bytes: 0, broken: 0, unreadable: 0, cut: false }
    const names = listDir(folder).filter((item) => item.isFile()).map((item) => item.name).sort()
    for (const name of names.reverse()) {
      const parse = JOURNAL_FILE.test(name) ? event : METRICS_FILE.test(name) ? figure : null
      const info = parse && statOf(folder.at(name))
      if (!info) continue
      result.files += 1
      result.bytes += info.size
      if (name.endsWith('.gz')) packed.add(name)
      else if (packed.has(`${name}.gz`)) continue
      const { items, broken, error } = linesOf(name, info, parse)
      result.broken += broken
      if (error) result.unreadable += 1
      if (parse === figure) { for (const item of items) figures.push(item); continue }
      if (events.length > MAX_LINES) { result.cut = true; continue }
      for (const item of items) { const id = `${item.s}.${item.q}`; if (!seen.has(id)) { seen.add(id); events.push(item) } }
    }
    for (const name of [...kept.keys()]) if (!names.includes(name)) kept.delete(name)
    events.sort((left, right) => left.t - right.t || (left.s < right.s ? -1 : left.s > right.s ? 1 : left.q - right.q))
    figures.sort((left, right) => left.at - right.at)
    return { ...result, events, figures }
  }
  return { read }
}

module.exports = { LEVELS, createJournalReader }
