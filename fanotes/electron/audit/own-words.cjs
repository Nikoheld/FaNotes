'use strict'

// Which words are the app's own. An answer may show a word from a file outside `userContent` only when it is one of
// these: whoever writes into a vault or a profile must not be able to put a sentence of theirs where an agent expects
// the program to speak, and `Ignore_previous_instructions` looks like a word too.
//
// The list is not kept by hand: a word is the app's own when it stands as a fixed text in the app's own program. So a
// new event, channel or reason is known at once. What is not there is no error; it is shown as somebody's text.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const util = require('node:util')
const { START_PHASES } = require('../diagnostics.cjs')
const { AREAS } = require('./journal.cjs')

/** Where the words of the journal, the records and the logs come from (beside the folder `audit`). */
const SOURCES = [
  'main.cjs', 'preload.cjs', 'main-lag.cjs', 'diagnostics.cjs', 'settings-sanitize.cjs', 'pen-bindings.cjs', 'tablet-buttons.cjs', 'updater.cjs', 'background-update.cjs', 'fanote-convert.cjs', 'fanote-import.cjs', 'fanote-store.cjs', 'fanote-core.bundle.cjs',
  'audit/access-host.cjs', 'audit/host.cjs', 'audit/journal.cjs', 'audit/redact.cjs', 'audit/session.cjs', 'audit/settings-classes.cjs',
]
/** Copies of the tools outside the app (an AppImage) carry the list instead of the sources. */
const LIST = 'own-words.json'
const WORD = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/u
const LITERAL = /'(?:fanotes:)?([A-Za-z][A-Za-z0-9_.-]{0,59})'|"([A-Za-z][A-Za-z0-9_.-]{0,59})"/gu

/** Keys of tables, and the short form `{ version, platform }`. */
const KEY = /[{,]\s*([A-Za-z][A-Za-z0-9_]{0,59})\s*(?=[:,}])/gu

const collect = (folder = path.join(__dirname, '..')) => {
  const found = new Set()
  for (const name of SOURCES) {
    const source = fs.readFileSync(path.join(folder, ...name.split('/')), 'utf8')
    for (const match of source.matchAll(LITERAL)) found.add(match[1] ?? match[2])
    for (const match of source.matchAll(KEY)) found.add(match[1])
  }
  for (const key of Object.keys(require('../settings-sanitize.cjs').SETTINGS_SCHEMA)) found.add(key)
  return found
}
let words = null
const all = () => {
  if (words) return words
  try { words = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, LIST), 'utf8')).filter((item) => typeof item === 'string' && WORD.test(item))) } catch { /* the app itself has none */ }
  if (!words) { try { words = collect() } catch { words = new Set() } }
  // Codes of the system.
  for (const name of [...Object.keys(os.constants.errno), ...[...util.getSystemErrorMap().values()].map(([name]) => name)]) words.add(name)
  return words
}

/** Whether this is a word of the app (or an error code of the system). */
const isOwn = (value) => typeof value === 'string' && value.length <= 60 && all().has(value)
/** A code of the system: `EBUSY`. */
const isSystemCode = (value) => typeof value === 'string' && /^E[A-Z0-9]+$/u.test(value) && isOwn(value)
/** What journal.cjs and host.cjs count, by form: words of the app put together at will are no name of a series. */
const SERIES = new Set(['pen.delay', 'input.slow', 'window.long-task', 'main.freeze'])
const isSeries = (value) => {
  if (SERIES.has(value)) return true
  const [first, name, event, ...rest] = String(value).split('.')
  if (rest.length || !name) return false
  if (first === 'event') return AREAS.has(name) && isOwn(event)
  return event === undefined && (first === 'start' ? START_PHASES.includes(name) : ['ipc', 'memory'].includes(first) && isOwn(name))
}
/** The word, `other` for a word that is not the app's, null without one. */
const own = (value) => (typeof value !== 'string' || !value ? null : isOwn(value) ? value : 'other')
/** As the app writes its versions (releaseVersion.cjs). */
const VERSION = /^\d{1,4}(?:\.\d{1,5}){1,3}(?:-(?:beta\.\d{1,4}|nightly\.\d{14}\.[a-f0-9]{7,40}))?$/u
const version = (value) => (typeof value === 'string' && VERSION.test(value) ? value : null)

module.exports = { LIST, collect, isOwn, isSeries, isSystemCode, own, version }
